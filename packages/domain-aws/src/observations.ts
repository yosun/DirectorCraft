import { z } from 'zod';
import type { Effect, ObservationKindRegistration, Point, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID, KIND, edgeId } from './ids';
import { unitSlot } from './layout';
import { EDITABLE_PROPS } from './edit';
import { DESIRED_EVENT, HEALTH_DROP_EVENT, HEALTH_EVENT, HealthSchema, isConverged, openCapacityJob, readFleet, requestedSize, type RawFleet, type TargetHealth } from './state';

export const DesiredPayload = z.object({ desired: z.number().int().min(0).max(16) });
export const MembershipPayload = z.object({
  asg: z.string().min(1),
  /** Full in-service set after this observation. */
  members: z.array(z.string().min(1)),
  /** Subnet for each member that is new in this observation. */
  placements: z.record(z.string(), z.string()).default({}),
});
export const HealthPayload = z.object({ targets: z.record(z.string(), HealthSchema) });
/**
 * Bucket provisioned. The new fields are additive: journals written before bucket creation moved into the observation
 * carry only {bucketId, name} and confirm a bucket the command had already drawn (R-o).
 */
export const BucketPayload = z.object({
  bucketId: z.string().min(1),
  name: z.string().min(1),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  commandId: z.string().optional(),
});
export const RdsPayload = z.object({
  rdsId: z.string().min(1),
  name: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  subnet: z.string().min(1),
  engine: z.string().min(1),
  instanceClass: z.string().min(1),
  multiAz: z.boolean(),
  backupRetentionDays: z.number().int(),
  commandId: z.string().optional(),
});
export const ConfiguredPayload = z.object({ entityId: z.string().min(1), props: z.record(z.string(), z.unknown()) });
export const DeletedPayload = z.object({ entityId: z.string().min(1) });

/** Confirm the open capacity job only when the observed fleet matches the requested size (R-a). Derived, never scripted. */
function confirmIfConverged(view: StateView, after: RawFleet): Effect[] {
  const job = openCapacityJob(view);
  const size = requestedSize(job);
  if (!job || size === null || !isConverged(after, size)) return [];
  return [{ kind: 'job.updated', jobId: job.jobId, state: 'confirmed' }];
}

export const observationKinds: readonly ObservationKindRegistration[] = [
  {
    kind: KIND.desired,
    schema: DesiredPayload,
    project: (_o, p, view) => {
      const { desired } = p as z.infer<typeof DesiredPayload>;
      const after = { ...readFleet(view), desired };
      return [{ kind: 'domain', domain: DOMAIN, type: DESIRED_EVENT, payload: { desired } }, ...confirmIfConverged(view, after)];
    },
  },
  {
    kind: KIND.membership,
    schema: MembershipPayload,
    project: (o, p, view) => {
      const { asg, members, placements } = p as z.infer<typeof MembershipPayload>;
      const before = readFleet(view);
      const next = [...new Set(members)].sort();
      const out: Effect[] = [];
      const labelNo = (u: { label?: string | undefined }) => Number(/^EC2 unit (\d+)$/.exec(u.label ?? '')?.[1] ?? 0);
      let n = Math.max(0, ...view.entities({ archetype: ARCH.unit }).map(labelNo));
      const taken: Point[] = view.entities({ archetype: ARCH.unit }).map((u) => ({ x: Number(u.props['x']), y: Number(u.props['y']) }));
      for (const id of next.filter((m) => !before.inService.includes(m))) {
        if (!view.entity(id)) {
          const subnet = placements[id] ?? ID.subnetAPrivate;
          // First free slot in the subnet, so a unit that joins after another left never stands on a survivor.
          let k = 0;
          while (taken.some((t) => Math.hypot(t.x - unitSlot(subnet, k).x, t.y - unitSlot(subnet, k).y) < 0.5)) k += 1;
          const pos = unitSlot(subnet, k);
          taken.push(pos);
          n += 1;
          out.push({
            kind: 'entity.created',
            entity: {
              id,
              archetype: ARCH.unit,
              domain: DOMAIN,
              label: `EC2 unit ${n}`,
              createdBy: o.eventId,
              props: { service: 'Amazon EC2', resourceType: 'Instance', parentService: 'Amazon EC2', x: pos.x, y: pos.y, weight: 1, az: subnet.includes('-a-') ? 'a' : 'b', subnet, launchTemplate: ID.launchTemplate, launchedBy: o.eventId, rolledOutBy: `${o.source}|${o.eventId}` },
            },
          });
          out.push({ kind: 'edge.added', edge: { id: edgeId('placed-in', id, subnet), type: 'placed-in', from: id, to: subnet } });
          const rds = view.entities({ archetype: ARCH.rds })[0];
          if (rds) out.push({ kind: 'edge.added', edge: { id: edgeId('queries', id, rds.id), type: 'queries', from: id, to: rds.id } });
        }
        out.push({ kind: 'edge.added', edge: { id: edgeId('member-of', id, asg), type: 'member-of', from: id, to: asg } });
        out.push({ kind: 'edge.added', edge: { id: edgeId('routes-to', ID.targetGroup, id), type: 'routes-to', from: ID.targetGroup, to: id } });
      }
      const leaving = before.inService.filter((m) => !next.includes(m));
      for (const id of leaving) {
        // A unit that leaves the fleet is terminated: it leaves the target group, its instance is gone and so are its edges.
        out.push({ kind: 'edge.removed', edgeId: edgeId('routes-to', ID.targetGroup, id) });
        out.push({ kind: 'edge.removed', edgeId: edgeId('member-of', id, asg) });
        if (view.entity(id)) out.push({ kind: 'entity.removed', entityId: id });
      }
      if (leaving.length) out.push({ kind: 'domain', domain: DOMAIN, type: HEALTH_DROP_EVENT, payload: { ids: leaving } });
      return [...out, ...confirmIfConverged(view, { ...before, inService: next })];
    },
  },
  {
    kind: KIND.health,
    schema: HealthPayload,
    project: (_o, p, view) => {
      const { targets } = p as z.infer<typeof HealthPayload>;
      const before = readFleet(view);
      const after = { ...before, health: { ...before.health, ...(targets as Record<string, TargetHealth>) } };
      return [{ kind: 'domain', domain: DOMAIN, type: HEALTH_EVENT, payload: { targets } }, ...confirmIfConverged(view, after)];
    },
  },
  {
    kind: KIND.bucket,
    schema: BucketPayload,
    project: (o, p, view) => {
      const { bucketId, name, x, y, commandId } = p as z.infer<typeof BucketPayload>;
      const ent = view.entity(bucketId);
      const confirm: Effect[] = o.linkedJobId ? [{ kind: 'job.updated', jobId: o.linkedJobId, state: 'confirmed' }] : [];
      if (ent) return ent.props['name'] === name ? [{ kind: 'entity.updated', entityId: bucketId, props: { status: 'available' } }, ...confirm] : [];
      if (x === undefined || y === undefined) return []; // a stray observation for a bucket that does not exist
      return [
        {
          kind: 'entity.created',
          entity: {
            id: bucketId,
            archetype: ARCH.bucket,
            domain: DOMAIN,
            label: name,
            createdBy: commandId ?? o.eventId,
            props: { name, x, y, service: 'Amazon S3', resourceType: 'Bucket', parentService: 'Amazon S3', region: 'us-east-1', status: 'available', versioning: 'Disabled', encryption: 'SSE-S3', blockPublicAccess: true },
          },
        },
        // Logical relationship: the bucket is in the region/account. There is deliberately no subnet edge.
        { kind: 'edge.added', edge: { id: edgeId('in', bucketId, ID.region), type: 'in', from: bucketId, to: ID.region } },
        ...confirm,
      ];
    },
  },
  {
    kind: KIND.rds,
    schema: RdsPayload,
    project: (o, p, view) => {
      const r = p as z.infer<typeof RdsPayload>;
      const confirm: Effect[] = o.linkedJobId ? [{ kind: 'job.updated', jobId: o.linkedJobId, state: 'confirmed' }] : [];
      if (view.entity(r.rdsId)) return confirm; // replayed or repeated: never a second database
      return [
        {
          kind: 'entity.created',
          entity: {
            id: r.rdsId,
            archetype: ARCH.rds,
            domain: DOMAIN,
            label: r.name,
            createdBy: r.commandId ?? o.eventId,
            props: { name: r.name, x: r.x, y: r.y, service: 'Amazon RDS', resourceType: 'DB instance', parentService: 'Amazon RDS', engine: r.engine, instanceClass: r.instanceClass, subnet: r.subnet, multiAz: r.multiAz, backupRetentionDays: r.backupRetentionDays, storageEncrypted: true, status: 'available' },
          },
        },
        { kind: 'edge.added', edge: { id: edgeId('placed-in', r.rdsId, r.subnet), type: 'placed-in', from: r.rdsId, to: r.subnet } },
        ...confirm,
      ];
    },
  },
  {
    kind: KIND.configured,
    schema: ConfiguredPayload,
    project: (o, p, view) => {
      const { entityId, props } = p as z.infer<typeof ConfiguredPayload>;
      const confirm = (state: 'confirmed' | 'failed', reason?: string): Effect[] => (o.linkedJobId ? [{ kind: 'job.updated', jobId: o.linkedJobId, state, ...(reason ? { reason } : {}) }] : []);
      const ent = view.entity(entityId);
      if (!ent) return confirm('failed', 'the resource no longer exists');
      const allowed = EDITABLE_PROPS[ent.archetype] ?? [];
      const clean = Object.fromEntries(Object.entries(props).filter(([k]) => allowed.includes(k)));
      return [...(Object.keys(clean).length ? [{ kind: 'entity.updated', entityId, props: clean } as Effect] : []), ...confirm('confirmed')];
    },
  },
  {
    kind: KIND.deleted,
    schema: DeletedPayload,
    project: (o, p, view) => {
      const { entityId } = p as z.infer<typeof DeletedPayload>;
      const confirm: Effect[] = o.linkedJobId ? [{ kind: 'job.updated', jobId: o.linkedJobId, state: 'confirmed' }] : [];
      // Only a resource that was created from the palette can be removed; an absent one is already gone (never deleted twice).
      const ent = view.entity(entityId);
      return ent && ent.createdBy && (ent.archetype === ARCH.bucket || ent.archetype === ARCH.rds) ? [{ kind: 'entity.removed', entityId }, ...confirm] : confirm;
    },
  },
];
