/**
 * Observation kinds of the world layer (stage 2). Each projector is pure and idempotent: the same observation applied to the state it
 * produced changes nothing. Entities enter the world here (R-s), never from a command.
 *
 * resource.discovered   one resource of the account. New: entity.created + edges. Known: entity.updated with the props that changed.
 * resource.reconciled   end of a discovery batch: what was not seen is gone, edges whose target arrived later are added.
 * resource.created      the result of a create: the entity appears in `creating` (or `pending`), with its remaining lifecycle steps.
 * resource.lifecycle    one lifecycle step of an existing resource; the last step settles the job that started it.
 * resource.configured   a configuration change (legacy payload {entityId, props} still accepted).
 * resource.deleted      the resource is gone (legacy payload {entityId} still accepted).
 * resource.invoked      the result of a simulated test invoke of a Lambda function.
 * resource.connected    a relation made by an operation (S3 trigger, registered target).
 */
import { z } from 'zod';
import type { Effect, Entity, ObservationKindRegistration, Observation, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID, KIND, edgeId, entityIdOf } from '../ids';
import { EDITABLE_PROPS } from '../edit';
import { MoveObjectSchema, moveProblem, storageCountsOf, STORAGE_CLASS_NAMES } from '../s3Storage';
import { archetypeIds, relationships } from '../model';
import { ontologyTypeOf, typeDef } from '../ontology';
import { HEALTHS, LIFECYCLES, ResourceRecordSchema, type ResourceRecord } from './contract';
import { containerForRecord, freeSlot } from './layout';
import { cfnTypeOf, dependentsOf } from './plan';
import { MIRRORS, applicationOf, driftOf, environmentOf, newEntityProps } from './props';

// ------------------------------------------------------------------ payloads
export const StepSchema = z.object({ lifecycle: z.enum(LIFECYCLES), health: z.enum(HEALTHS).optional() });
export type Step = z.infer<typeof StepSchema>;
/** What is left to do to a resource, kept on the entity (`props.pending`) so the next simulator step can be computed from state alone. */
export const PendingSchema = z.object({ job: z.string().optional(), steps: z.array(StepSchema), failure: z.string().optional() });
export type Pending = z.infer<typeof PendingSchema>;

/**
 * What a reconciliation covers: the account and its regions (the Local simulator), or one listing of the Live backend,
 * written "<account>|<region>|<cfnType>" (the list call that was made: only entities of that type and region can be missing from it).
 */
const ScopeSchema = z.union([
  z.object({ account: z.string().min(1), regions: z.array(z.string().min(1)), cfnType: z.string().min(1).optional() }),
  z.string().regex(/^[^|]+\|[^|]+\|[^|]+$/, 'a scope is "<account>|<region>|<cfnType>"').transform((s) => {
    const [account, region, cfnType] = s.split('|') as [string, string, string];
    return { account, regions: [region], cfnType };
  }),
]);
export const ReconciledPayload = z.object({
  scope: ScopeSchema,
  /** Entity ids seen in this discovery. */
  seen: z.array(z.string()),
});
export const LifecyclePayload = z.object({
  entityId: z.string().min(1),
  lifecycle: z.enum(LIFECYCLES),
  health: z.enum(HEALTHS).optional(),
  /** Job to settle when no step is left. */
  job: z.string().optional(),
  /** Steps still to come after this one. */
  steps: z.array(StepSchema).default([]),
  /** Reason shown when the last step is `failed`. */
  failure: z.string().optional(),
});
export const CreatedPayload = z.object({
  record: ResourceRecordSchema,
  commandId: z.string().optional(),
  job: z.string().optional(),
  steps: z.array(StepSchema).default([]),
  failure: z.string().optional(),
});
/** Legacy {entityId, props} plus the additive fields of a generic update. */
export const ConfiguredPayload = z.object({
  entityId: z.string().min(1),
  props: z.record(z.string(), z.unknown()),
  job: z.string().optional(),
  lifecycle: z.enum(LIFECYCLES).optional(),
  steps: z.array(StepSchema).optional(),
});
export const DeletedPayload = z.object({ entityId: z.string().min(1), job: z.string().optional() });
export const InvokedPayload = z.object({
  entityId: z.string().min(1),
  job: z.string().optional(),
  requestId: z.string(),
  statusCode: z.number().int(),
  durationMs: z.number().nonnegative(),
  billedMs: z.number().nonnegative(),
  memoryMb: z.number().int().positive(),
  error: z.string().optional(),
});
export const ConnectedPayload = z.object({ type: z.string().min(1), from: z.string().min(1), to: z.string().min(1), job: z.string().optional() });

// ------------------------------------------------------------------ shared pieces
const OPEN_JOB = new Set(['requested', 'running']);
const settle = (view: StateView, job: string | undefined, state: 'confirmed' | 'failed', reason?: string): Effect[] => {
  const j = job ? view.job(job) : undefined;
  return j && OPEN_JOB.has(j.state) ? [{ kind: 'job.updated', jobId: j.jobId, state, ...(reason ? { reason } : {}) }] : [];
};
/** Health a resource has after entering a lifecycle state, when the step does not say. */
const HEALTH_AT: Readonly<Record<string, string>> = { available: 'healthy', stopped: 'unknown', failed: 'critical', degraded: 'warning' };
const pendingOf = (job: string | undefined, steps: readonly Step[], failure: string | undefined): Pending | null =>
  steps.length ? { ...(job ? { job } : {}), steps: [...steps], ...(failure ? { failure } : {}) } : null;

const isWorld = (e: Entity): boolean => typeof e.props['cfnType'] === 'string';

interface RelRule {
  readonly from: readonly string[] | undefined;
  readonly to: readonly string[] | undefined;
  readonly validate: ((edge: { id: string; type: string; from: string; to: string }, view: StateView) => true | string) | undefined;
}
const RULES: ReadonlyMap<string, RelRule> = new Map(relationships.map((r) => [r.type, { from: r.from, to: r.to, validate: r.validate as RelRule['validate'] }]));

/** Would core accept this edge? The same three checks core makes (registered type, endpoint archetypes, the relation's own rule), so one bad edge never costs a whole observation. */
function edgeOk(view: StateView, edge: { id: string; type: string; from: string; to: string }, fromArch: string, toArch: string): boolean {
  const rule = RULES.get(edge.type);
  if (!rule) return false;
  if (rule.from && !rule.from.includes(fromArch)) return false;
  if (rule.to && !rule.to.includes(toArch)) return false;
  return rule.validate ? rule.validate(edge, view) === true : true;
}

interface Rel {
  readonly type: string;
  readonly to: string;
  readonly toCfnType?: string | undefined;
}
const relsOf = (e: Pick<Entity, 'props'>): Rel[] => (Array.isArray(e.props['relations']) ? (e.props['relations'] as Rel[]) : []);

/** Entities of the world by primary identifier. */
function indexByResource(view: StateView): Map<string, Entity[]> {
  const m = new Map<string, Entity[]>();
  const ents = view.entities({ domain: DOMAIN });
  for (const e of ents) {
    const rid = e.props['resourceId'];
    if (typeof rid === 'string') m.set(rid, [...(m.get(rid) ?? []), e]);
  }
  // A relation may name its target by ARN (the Live backend does): the identifier wins, the ARN is the fallback.
  for (const e of ents) {
    const arn = e.props['arn'];
    if (typeof arn === 'string' && arn !== e.props['resourceId']) m.set(arn, [...(m.get(arn) ?? []), e]);
  }
  return m;
}
const resolve = (index: Map<string, Entity[]>, rel: Rel): Entity | undefined => {
  const hits = index.get(rel.to) ?? [];
  return rel.toCfnType ? hits.find((e) => ontologyTypeOf(e.archetype) === rel.toCfnType) : hits[0];
};

interface Self {
  readonly id: string;
  readonly archetype: string;
}
/** Edges of one entity, outgoing from its own relations and incoming from entities that named it before it existed. Skips edges that exist and edges core would refuse. */
function edgesFor(view: StateView, self: Self, selfRelations: readonly Rel[], selfIds: readonly string[], selfCfn: string, index: Map<string, Entity[]>, have: Set<string>): Effect[] {
  const out: Effect[] = [];
  const add = (type: string, from: Self, to: Self): void => {
    const id = edgeId(type, from.id, to.id);
    if (have.has(id)) return;
    if (!edgeOk(view, { id, type, from: from.id, to: to.id }, from.archetype, to.archetype)) return;
    have.add(id);
    out.push({ kind: 'edge.added', edge: { id, type, from: from.id, to: to.id, props: { discovered: true } } });
  };
  for (const r of selfRelations) {
    const t = resolve(index, r);
    if (t && t.id !== self.id) add(r.type, self, t);
  }
  for (const [, list] of index) {
    for (const other of list) {
      if (other.id === self.id) continue;
      for (const r of relsOf(other)) if (selfIds.includes(r.to) && (!r.toCfnType || r.toCfnType === selfCfn)) add(r.type, other, self);
    }
  }
  return out;
}

// ------------------------------------------------------------------ resource.discovered
function projectRecord(o: Observation, rec: ResourceRecord, view: StateView, origin: 'discovered' | 'created', createdBy: string): Effect[] {
  const id = entityIdOf(rec);
  const ent = view.entity(id);
  const out: Effect[] = [];
  const index = indexByResource(view);
  const have = new Set(view.edges().map((e) => e.id));
  let self: Self;
  if (!ent) {
    if (!archetypeIds.has(rec.cfnType)) return [];
    let { x, y } = rec;
    if ((x === undefined || y === undefined) && typeDef(rec.cfnType) && !['AWS::Region', 'AWS::EC2::VPC', 'AWS::EC2::AvailabilityZone', 'AWS::EC2::Subnet'].includes(rec.cfnType)) {
      const slot = freeSlot(view, containerForRecord(view, rec), rec.cfnType);
      if (slot) ({ x, y } = slot);
    }
    out.push({ kind: 'entity.created', entity: { id, archetype: rec.cfnType, domain: DOMAIN, label: rec.name, createdBy, props: newEntityProps(rec, origin, { x, y }) } });
    self = { id, archetype: rec.cfnType };
    index.set(rec.resourceId, [...(index.get(rec.resourceId) ?? []), { id, archetype: rec.cfnType, domain: DOMAIN, props: {} }]);
  } else {
    const drift = driftOf(ent, rec);
    if (Object.keys(drift).length) out.push({ kind: 'entity.updated', entityId: id, props: drift });
    self = { id, archetype: ent.archetype };
    // Edges this discovery added earlier and the account no longer reports.
    const wanted = new Set(rec.relations.flatMap((r) => { const t = resolve(index, r); return t ? [edgeId(r.type, id, t.id)] : []; }));
    if (ent.props['modified'] !== true) for (const e of view.edges({ from: id })) if (e.props?.['discovered'] === true && !wanted.has(e.id)) { out.push({ kind: 'edge.removed', edgeId: e.id }); have.delete(e.id); }
  }
  out.push(...edgesFor(view, self, rec.relations, [rec.resourceId, ...(rec.arn ? [rec.arn] : [])], rec.cfnType, index, have));
  void o;
  return out;
}

const discovered: ObservationKindRegistration = {
  kind: KIND.discovered,
  schema: ResourceRecordSchema,
  project: (o, p, view) => projectRecord(o, p as ResourceRecord, view, 'discovered', o.eventId),
};

// ------------------------------------------------------------------ resource.reconciled
const reconciled: ObservationKindRegistration = {
  kind: KIND.reconciled,
  schema: ReconciledPayload,
  project: (_o, p, view) => {
    const { scope, seen } = p as { scope: { account: string; regions: string[]; cfnType?: string | undefined }; seen: string[] };
    const seenSet = new Set(seen);
    const regions = new Set(scope.regions);
    const inScope = (e: Entity): boolean =>
      isWorld(e) && e.props['account'] === scope.account && regions.has(String(e.props['region'])) && e.props['origin'] === 'discovered' && (!scope.cfnType || e.props['cfnType'] === scope.cfnType);
    const mine = view.entities({ domain: DOMAIN }).filter(inScope).sort((a, b) => a.id.localeCompare(b.id));
    const out: Effect[] = [];
    const gone = mine.filter((e) => !seenSet.has(e.id));
    for (const e of gone) out.push({ kind: 'entity.removed', entityId: e.id });
    // Edges whose target arrived after the resource that names it.
    const goneIds = new Set(gone.map((e) => e.id));
    const index = indexByResource(view);
    for (const [, list] of index) for (const e of list) if (goneIds.has(e.id)) list.splice(list.indexOf(e), 1);
    const have = new Set(view.edges().map((e) => e.id));
    for (const e of mine) {
      if (goneIds.has(e.id)) continue;
      for (const r of relsOf(e)) {
        const t = resolve(index, r);
        if (!t || t.id === e.id) continue;
        const id = edgeId(r.type, e.id, t.id);
        if (have.has(id) || !edgeOk(view, { id, type: r.type, from: e.id, to: t.id }, e.archetype, t.archetype)) continue;
        have.add(id);
        out.push({ kind: 'edge.added', edge: { id, type: r.type, from: e.id, to: t.id, props: { discovered: true } } });
      }
    }
    // What a later discovery must not bring back: everything this account has listed so far, minus what it no longer lists.
    const region = view.entity(ID.region);
    if (region) {
      const was = (region.props['known'] as string[] | undefined) ?? [];
      const known = new Set(was);
      for (const id of seen) known.add(id);
      for (const id of goneIds) known.delete(id);
      const next = [...known].sort();
      if (next.join('\n') !== [...was].sort().join('\n')) out.push({ kind: 'entity.updated', entityId: ID.region, props: { known: next } });
    }
    return out;
  },
};

// ------------------------------------------------------------------ resource.created
const created: ObservationKindRegistration = {
  kind: KIND.created,
  schema: CreatedPayload,
  project: (o, p, view) => {
    const { record, commandId, job, steps, failure } = p as z.infer<typeof CreatedPayload>;
    const id = entityIdOf(record);
    if (view.entity(id)) return []; // replayed or repeated: never a second resource
    const pending = pendingOf(job, steps, failure);
    const effects = projectRecord(o, record, view, 'created', commandId ?? o.eventId);
    const first = effects[0];
    if (first?.kind === 'entity.created' && pending) return [{ ...first, entity: { ...first.entity, props: { ...first.entity.props, pending, modified: true } } }, ...effects.slice(1)];
    return [...effects, ...(effects.length ? settle(view, job, 'confirmed') : settle(view, job, 'failed', 'this type of resource is not known to the sandbox'))];
  },
};


// ------------------------------------------------------------------ broken relationships
/**
 * What a removal leaves behind on the resources that depended on the removed one: `props.broken` lists each removed resource and how the
 * relationship worked, so the inspector can say "S3 bucket x was deleted: the function is triggered by it". Additive; no prop is read for state.
 */
const brokenBy = (view: StateView, removedId: string): Effect[] => {
  const gone = view.entity(removedId);
  if (!gone) return [];
  return dependentsOf(view, 'delete', removedId).flatMap((d) => {
    const dep = view.entity(d.entityId);
    if (!dep) return [];
    const was = Array.isArray(dep.props['broken']) ? (dep.props['broken'] as unknown[]) : [];
    return [{ kind: 'entity.updated', entityId: d.entityId, props: { broken: [...was, { id: removedId, label: gone.label ?? removedId, cfnType: cfnTypeOf(gone), via: d.via, impact: d.impact }] } } as Effect];
  });
};

// ------------------------------------------------------------------ resource.lifecycle
/** Lifecycle states that end an operation. */
const TERMINAL: ReadonlySet<string> = new Set(['available', 'stopped', 'deleted', 'failed']);
const lifecycle: ObservationKindRegistration = {
  kind: KIND.lifecycle,
  schema: LifecyclePayload,
  project: (o, p, view) => {
    const { entityId, lifecycle: to, health, steps, failure } = p as z.infer<typeof LifecyclePayload>;
    // The job to settle: the one the payload names (the simulator), else the one the observation is linked to (the Live backend).
    const job = (p as z.infer<typeof LifecyclePayload>).job ?? (TERMINAL.has(to) && steps.length === 0 ? o.linkedJobId : undefined);
    const ent = view.entity(entityId);
    // An absent resource is already gone: a second delete is harmless; any other step has nothing to act on.
    if (!ent) return to === 'deleted' ? settle(view, job, 'confirmed') : settle(view, job, 'failed', 'the resource no longer exists');
    if (to === 'deleted') return [...brokenBy(view, entityId), { kind: 'entity.removed', entityId }, ...settle(view, job, 'confirmed')];
    const done = steps.length === 0;
    const h = health ?? HEALTH_AT[to];
    return [
      { kind: 'entity.updated', entityId, props: { lifecycle: to, ...(h ? { health: h } : {}), pending: pendingOf(job, steps, failure), modified: true } },
      ...(done && job ? settle(view, job, to === 'failed' || failure ? 'failed' : 'confirmed', to === 'failed' || failure ? (failure ?? 'The operation failed') : undefined) : []),
    ];
  },
};

// ------------------------------------------------------------------ resource.configured (generic and legacy)
const configured: ObservationKindRegistration = {
  kind: KIND.configured,
  schema: ConfiguredPayload,
  project: (o, p, view) => {
    const { entityId, props, job, lifecycle: to, steps } = p as z.infer<typeof ConfiguredPayload>;
    const jobId = job ?? o.linkedJobId;
    const ent = view.entity(entityId);
    if (!ent) return settle(view, jobId, 'failed', 'the resource no longer exists');
    if (!isWorld(ent)) {
      // Legacy payload on an entity made by the first palette: only the properties its archetype lets the user change.
      const allowed = EDITABLE_PROPS[ent.archetype] ?? [];
      const clean = Object.fromEntries(Object.entries(props).filter(([k]) => allowed.includes(k)));
      return [...(Object.keys(clean).length ? [{ kind: 'entity.updated', entityId, props: clean } as Effect] : []), ...settle(view, jobId, 'confirmed')];
    }
    const updatable = new Set(typeDef(String(ent.props['cfnType']))?.updatableProps ?? []);
    const clean = Object.fromEntries(Object.entries(props).filter(([k]) => updatable.has(k)));
    if (!Object.keys(clean).length) return settle(view, jobId, 'failed', 'none of these properties can be changed after creation');
    const mirrors: Record<string, unknown> = Object.fromEntries(Object.entries(clean).flatMap(([k, v]) => (MIRRORS[k] ? [[MIRRORS[k]!, v]] : [])));
    // Tags are also read as a map, and `Environment` and `Application` are what the filters read.
    if (Array.isArray(clean['Tags'])) {
      const tags = Object.fromEntries((clean['Tags'] as { Key?: unknown; Value?: unknown }[]).flatMap((t) => (typeof t?.Key === 'string' ? [[t.Key, String(t.Value ?? '')]] : [])));
      mirrors['tags'] = tags;
      mirrors['environment'] = environmentOf(tags) ?? null;
      mirrors['application'] = applicationOf(tags) ?? null;
    }
    const rest = steps ?? [];
    return [
      {
        kind: 'entity.updated',
        entityId,
        props: { config: { ...((ent.props['config'] as object | undefined) ?? {}), ...clean }, ...mirrors, lifecycle: to ?? 'updating', health: HEALTH_AT[to ?? 'updating'] ?? ent.props['health'], pending: pendingOf(jobId, rest.length ? rest : [{ lifecycle: 'available' }], undefined), modified: true },
      },
    ];
  },
};

// ------------------------------------------------------------------ resource.deleted (generic and legacy)
const deleted: ObservationKindRegistration = {
  kind: KIND.deleted,
  schema: DeletedPayload,
  project: (o, p, view) => {
    const { entityId, job } = p as z.infer<typeof DeletedPayload>;
    const jobId = job ?? o.linkedJobId;
    const ent = view.entity(entityId);
    if (!ent) return settle(view, jobId, 'confirmed'); // never deleted twice
    // The first palette only ever removed what it had created; the world layer removes any resource of the account.
    const removable = isWorld(ent) || (!!ent.createdBy && (ent.archetype === ARCH.bucket || ent.archetype === ARCH.rds));
    return removable ? [...brokenBy(view, entityId), { kind: 'entity.removed', entityId }, ...settle(view, jobId, 'confirmed')] : settle(view, jobId, 'confirmed');
  },
};

// ------------------------------------------------------------------ resource.invoked
const invoked: ObservationKindRegistration = {
  kind: KIND.invoked,
  schema: InvokedPayload,
  project: (_o, p, view) => {
    const i = p as z.infer<typeof InvokedPayload>;
    const ent = view.entity(i.entityId);
    if (!ent) return settle(view, i.job, 'failed', 'the function no longer exists');
    const ok = i.statusCode === 200 && !i.error;
    const summary = ok ? `Test invoke succeeded: status ${i.statusCode}, ${i.durationMs} ms (billed ${i.billedMs} ms at ${i.memoryMb} MB), request ${i.requestId}` : `Test invoke failed: ${i.error ?? `status ${i.statusCode}`}`;
    return [{ kind: 'entity.updated', entityId: i.entityId, props: { lastInvocation: { requestId: i.requestId, statusCode: i.statusCode, durationMs: i.durationMs, billedMs: i.billedMs, ...(i.error ? { error: i.error } : {}) } } }, ...settle(view, i.job, ok ? 'confirmed' : 'failed', summary)];
  },
};

// ------------------------------------------------------------------ resource.connected
const connected: ObservationKindRegistration = {
  kind: KIND.connected,
  schema: ConnectedPayload,
  project: (o, p, view) => {
    const c = p as z.infer<typeof ConnectedPayload>;
    const jobId = c.job ?? o.linkedJobId;
    const a = view.entity(c.from);
    const b = view.entity(c.to);
    if (!a || !b) return settle(view, jobId, 'failed', 'one end of the connection no longer exists');
    const id = edgeId(c.type, c.from, c.to);
    if (view.edges().some((e) => e.id === id)) return settle(view, jobId, 'confirmed');
    if (!edgeOk(view, { id, type: c.type, from: c.from, to: c.to }, a.archetype, b.archetype)) return settle(view, jobId, 'failed', `${a.label ?? a.id} cannot be connected to ${b.label ?? b.id} this way`);
    return [{ kind: 'edge.added', edge: { id, type: c.type, from: c.from, to: c.to } }, ...settle(view, jobId, 'confirmed')];
  },
};

const ReclassifiedPayload = MoveObjectSchema.extend({ entityId: z.string().min(1) });
const reclassified: ObservationKindRegistration = {
  kind: KIND.objectReclassified,
  schema: ReclassifiedPayload,
  project: (o, p, view) => {
    const move = p as z.infer<typeof ReclassifiedPayload>;
    const entity = view.entity(move.entityId);
    const counts = storageCountsOf(entity?.props ?? {});
    const reason = moveProblem(counts, move);
    if (!entity || cfnTypeOf(entity) !== 'AWS::S3::Bucket' || !counts || reason) return settle(view, o.linkedJobId, 'failed', reason ?? 'The bucket no longer exists.');
    const next = { ...counts, [move.from]: counts[move.from]! - 1, [move.to]: (counts[move.to] ?? 0) + 1 };
    return [
      { kind: 'entity.updated', entityId: entity.id, props: { objectStorageClasses: next, objectInventoryModified: true } },
      ...settle(view, o.linkedJobId, 'confirmed', `Moved one simulated object from ${STORAGE_CLASS_NAMES[move.from]} to ${STORAGE_CLASS_NAMES[move.to]}.`),
    ];
  },
};

export const worldKinds: readonly ObservationKindRegistration[] = [discovered, reconciled, created, lifecycle, configured, deleted, invoked, connected, reclassified];
