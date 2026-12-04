import { z } from 'zod';
import { StorageCountsSchema } from './s3Storage';
import type { Effect, Observation, ObservationKindRegistration, Point, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID, KIND, SANDBOX_ACCOUNT_ID, edgeId } from './ids';
import { SUBNET_RECTS, unitSlot } from './layout';
import { freeSlot } from './world/layout';
import { DESIRED_EVENT, HEALTH_DROP_EVENT, HEALTH_EVENT, HealthSchema, isConverged, requestedSize, type TargetHealth } from './state';
import { asgOfJob, instancesIn, isInstance, launchSubnetsOf, openCapacityJobOf, readFleetOf, targetGroupsOf, type FleetReading } from './world/fleets';
import { awsId } from './world/stable';
import { newEntityProps } from './world/props';
import { INSTANCE_MONTHLY_USD } from './world/sandboxAccount';

/** `asg` is absent for the seeded group (journals written before stage 2 never carry it). */
export const DesiredPayload = z.object({ desired: z.number().int().min(0).max(16), asg: z.string().min(1).optional() });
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
  objectStorageClasses: StorageCountsSchema.optional(),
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

/** Confirm the open capacity job only when the observed fleet of ITS group matches the requested size (R-a). Derived, never scripted. */
function confirmIfConverged(view: StateView, asg: string, after: FleetReading): Effect[] {
  const job = openCapacityJobOf(view);
  const size = requestedSize(job);
  if (!job || size === null || asgOfJob(job) !== asg || !isConverged(after, size)) return [];
  return [{ kind: 'job.updated', jobId: job.jobId, state: 'confirmed' }];
}

/** The numbered name a new member of a group takes: the group's members' common name, next number ("storefront-web-3"). */
function memberName(view: StateView, asg: string): string {
  const members = readFleetOf(view, asg).inService.map((id) => view.entity(id)?.label ?? '');
  const numbered = members.map((l) => /^(.*?)-?(\d+)$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
  const prefix = numbered[0]?.[1] ?? (view.entity(asg)?.label ?? 'instance').replace(/-asg$/, '');
  // Units named by journals written before stage 2 ("EC2 unit 3") still count, so a new unit never takes a number twice.
  const old = view.entities({ archetype: ARCH.unit }).map((u) => Number(/^EC2 unit (\d+)$/.exec(u.label ?? '')?.[1] ?? 0));
  const n = Math.max(0, ...numbered.map((m) => Number(m[2])), ...(asg === ID.asg ? old : []));
  return `${prefix.replace(/-$/, '')}-${n + 1}`;
}

/** Where a new member stands: the first free slot of the seeded layout in its subnet, else the layout engine's first free slot. */
function memberSlot(view: StateView, subnet: string, taken: readonly Point[]): Point {
  if (SUBNET_RECTS[subnet]) {
    for (let k = 0; k < 4; k += 1) {
      const s = unitSlot(subnet, k);
      if (!taken.some((t) => Math.hypot(t.x - s.x, t.y - s.y) < 0.5)) return s;
    }
  }
  return freeSlot(view, subnet, 'AWS::EC2::Instance') ?? unitSlot(ID.subnetAPrivate, 0);
}

/** The entity of a new member of a group: the seeded group's units keep their archetype, every other group's instances are world instances. */
function memberEntity(view: StateView, asg: string, subnet: string, id: string, name: string, at: Point, o: Pick<Observation, 'source' | 'eventId'>): { archetype: string; props: Record<string, unknown> } {
  const g = view.entity(asg);
  const sn = view.entity(subnet);
  const lt = view.edges({ type: 'launched-from', from: asg })[0]?.to;
  const ltCfg = (view.entity(lt ?? '')?.props['config'] as { LaunchTemplateData?: { InstanceType?: string; ImageId?: string } } | undefined)?.LaunchTemplateData;
  const type = ltCfg?.InstanceType ?? 't3.micro';
  const tags = (g?.props['tags'] ?? {}) as Record<string, string>;
  const region = String(g?.props['region'] ?? 'us-east-1');
  const az = String((sn?.props['config'] as { AvailabilityZone?: unknown } | undefined)?.AvailabilityZone ?? (subnet.includes('-b-') ? `${region}b` : `${region}a`));
  const props = newEntityProps(
    {
      cfnType: 'AWS::EC2::Instance',
      account: String(g?.props['account'] ?? SANDBOX_ACCOUNT_ID),
      region,
      resourceId: awsId('i', id),
      name,
      lifecycle: 'creating',
      health: 'unknown',
      tags: { ...tags, Name: name },
      config: { InstanceType: type, ImageId: ltCfg?.ImageId ?? '', SubnetId: String(sn?.props['resourceId'] ?? subnet), AvailabilityZone: az, AutoScalingGroupName: String(g?.props['resourceId'] ?? asg) },
      monthlyCostUsd: INSTANCE_MONTHLY_USD[type] ?? 70,
      utilization: 0,
      exposure: 'private',
      findings: 0,
      relations: [{ type: 'placed-in', to: String(sn?.props['resourceId'] ?? subnet), toCfnType: 'AWS::EC2::Subnet' }, { type: 'member-of', to: String(g?.props['resourceId'] ?? asg), toCfnType: 'AWS::AutoScaling::AutoScalingGroup' }],
    },
    'created',
    at,
  );
  return {
    archetype: asg === ID.asg ? ARCH.unit : 'AWS::EC2::Instance',
    props: { ...props, weight: 1, subnet, launchTemplate: lt ?? ID.launchTemplate, launchedBy: o.eventId, rolledOutBy: `${o.source}|${o.eventId}` },
  };
}

export const observationKinds: readonly ObservationKindRegistration[] = [
  {
    kind: KIND.desired,
    schema: DesiredPayload,
    project: (_o, p, view) => {
      const { desired, asg = ID.asg } = p as z.infer<typeof DesiredPayload>;
      const after = { ...readFleetOf(view, asg), desired };
      // The seeded group's desired size lives in domain state; any other group keeps it in its own configuration.
      const write: Effect[] = asg === ID.asg
        ? [{ kind: 'domain', domain: DOMAIN, type: DESIRED_EVENT, payload: { desired } }]
        : view.entity(asg) ? [{ kind: 'entity.updated', entityId: asg, props: { config: { ...((view.entity(asg)!.props['config'] as object | undefined) ?? {}), DesiredCapacity: desired } } }] : [];
      return [...write, ...confirmIfConverged(view, asg, after)];
    },
  },
  {
    kind: KIND.membership,
    schema: MembershipPayload,
    project: (o, p, view) => {
      const { asg, members, placements } = p as z.infer<typeof MembershipPayload>;
      const before = readFleetOf(view, asg);
      const base = asg === ID.asg;
      const next = [...new Set(members)].sort();
      const out: Effect[] = [];
      const groupTargets = targetGroupsOf(view, asg).filter((tg) => view.entity(tg));
      const taken: Point[] = view.entities().filter((u) => isInstance(u.archetype)).map((u) => ({ x: Number(u.props['x']), y: Number(u.props['y']) }));
      const have = new Set(view.edges().map((x) => x.id));
      for (const id of next.filter((m) => !before.inService.includes(m))) {
        if (!view.entity(id)) {
          const subnet = placements[id] ?? launchSubnetsOf(view, asg)[0] ?? ID.subnetAPrivate;
          const name = memberName(view, asg);
          const pos = memberSlot(view, subnet, taken);
          taken.push(pos);
          const { archetype, props } = memberEntity(view, asg, subnet, id, name, pos, o);
          out.push({ kind: 'entity.created', entity: { id, archetype, domain: DOMAIN, label: name, createdBy: o.eventId, props } });
          out.push({ kind: 'edge.added', edge: { id: edgeId('placed-in', id, subnet), type: 'placed-in', from: id, to: subnet } });
          const rds = base ? view.entities({ archetype: ARCH.rds })[0] : undefined;
          if (rds) out.push({ kind: 'edge.added', edge: { id: edgeId('queries', id, rds.id), type: 'queries', from: id, to: rds.id } });
        }
        out.push({ kind: 'edge.added', edge: { id: edgeId('member-of', id, asg), type: 'member-of', from: id, to: asg } });
        for (const tg of groupTargets) out.push({ kind: 'edge.added', edge: { id: edgeId('routes-to', tg, id), type: 'routes-to', from: tg, to: id } });
      }
      const leaving = before.inService.filter((m) => !next.includes(m));
      for (const id of leaving) {
        // A unit that leaves the fleet is terminated: it leaves its target groups, its instance is gone and so are its edges.
        for (const tg of groupTargets) if (have.has(edgeId('routes-to', tg, id))) out.push({ kind: 'edge.removed', edgeId: edgeId('routes-to', tg, id) });
        if (have.has(edgeId('member-of', id, asg))) out.push({ kind: 'edge.removed', edgeId: edgeId('member-of', id, asg) });
        if (view.entity(id)) out.push({ kind: 'entity.removed', entityId: id });
      }
      if (leaving.length) out.push({ kind: 'domain', domain: DOMAIN, type: HEALTH_DROP_EVENT, payload: { ids: leaving } });
      return [...out, ...confirmIfConverged(view, asg, { ...before, inService: next })];
    },
  },
  {
    kind: KIND.health,
    schema: HealthPayload,
    project: (_o, p, view) => {
      const { targets } = p as z.infer<typeof HealthPayload>;
      const asg = asgOfJob(openCapacityJobOf(view));
      const before = readFleetOf(view, asg);
      const after = { ...before, health: { ...before.health, ...(targets as Record<string, TargetHealth>) } };
      // An instance of the world also says so on itself: warming up is `creating`, passing the check is `available`.
      const own: Effect[] = Object.entries(targets as Record<string, TargetHealth>).flatMap(([id, h]): Effect[] => {
        const e = view.entity(id);
        if (!e || typeof e.props['cfnType'] !== 'string') return [];
        const props = h === 'healthy' ? { lifecycle: 'available', health: 'healthy' } : h === 'initial' ? { lifecycle: 'creating', health: 'unknown' } : { lifecycle: 'degraded', health: 'critical' };
        return [{ kind: 'entity.updated', entityId: id, props }];
      });
      return [{ kind: 'domain', domain: DOMAIN, type: HEALTH_EVENT, payload: { targets } }, ...own, ...confirmIfConverged(view, asg, after)];
    },
  },
  {
    kind: KIND.bucket,
    schema: BucketPayload,
    project: (o, p, view) => {
      const { bucketId, name, x, y, commandId, objectStorageClasses } = p as z.infer<typeof BucketPayload>;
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
            props: { name, x, y, ...(objectStorageClasses ? { objectStorageClasses } : {}), service: 'Amazon S3', resourceType: 'Bucket', parentService: 'Amazon S3', region: 'us-east-1', status: 'available', versioning: 'Disabled', encryption: 'SSE-S3', blockPublicAccess: true },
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
];
