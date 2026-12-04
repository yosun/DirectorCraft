/**
 * Change sets (stage 2, WORLD-B). Pure: `planOf` turns operation specs into the plan a person approves, `selectChangeSets`
 * reads them back with their progress. Nothing here reads a clock or a random source; ids come from `derive`.
 *
 * What a plan holds per item: the dependents (found by walking the typed edges), the monthly cost delta, the IAM actions, the
 * support label from the ontology, and warnings (cannot be undone, bucket not empty, last instance in a group, Multi-AZ loss...).
 * Once approved, the state of a change set is projected from its jobs: applying, applied, partial or failed. It is never stored.
 */
import type { Entity, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID } from '../ids';
import { storageCountsOf } from '../s3Storage';
import { opDef, ontologyTypeOf, typeDef } from '../ontology';
import type { AwsState, StoredChangeSet } from '../state';
import type { ChangeSet, ChangeSetState, PlanDependent, PlanItem, Support } from './contract';
import { selectMode } from './mode';
import type { OpSpec } from './sandbox';

export type { OpSpec };

export const ASG_TYPE = 'AWS::AutoScaling::AutoScalingGroup';
export const INSTANCE_TYPE = 'AWS::EC2::Instance';
const BUCKET_TYPE = 'AWS::S3::Bucket';
const RDS_TYPE = 'AWS::RDS::DBInstance';

/** Operations the ontology defines on the Auto Scaling group even when they act on an instance: where to look up their definition. */
const OWNER_TYPE: Readonly<Record<string, string>> = { 'terminate-instance': ASG_TYPE, 'set-desired-capacity': ASG_TYPE };

/** Used only when the ontology has no entry (an unknown type or operation): the safe reading, never the permissive one. */
const FALLBACK = { destructive: false, reversible: true, support: 'unsupported' as Support, permissions: [] as readonly string[], label: '' };

export const cfnTypeOf = (e: Pick<Entity, 'archetype' | 'props'>): string => {
  const t = e.props['cfnType'];
  return typeof t === 'string' && t ? t : ontologyTypeOf(e.archetype);
};

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const cents = (n: number): number => Math.round(n * 100) / 100;

/** Operation metadata from the ontology. `owner` is the type that defines the operation (the Auto Scaling group for terminate-instance). */
export function operationMeta(cfnType: string, operation: string) {
  const def = opDef(OWNER_TYPE[operation] ?? cfnType, operation);
  if (!def) return FALLBACK;
  return { destructive: def.destructive, reversible: def.reversible, support: def.support, permissions: def.permissions, label: def.label };
}

// ------------------------------------------------------------------ capacity helpers shared with the capabilities
/** Members of an Auto Scaling group: instances with a `member-of` edge to it, sorted. */
export const membersOf = (view: StateView, asg: string): string[] =>
  view
    .edges({ type: 'member-of', to: asg })
    .map((x) => x.from)
    .sort();

/** Minimum and maximum size of a group, read from the entity: the seeded group carries `min`/`max`, a discovered one `MinSize`/`MaxSize` in its config. */
export function asgBounds(e: Entity | undefined): { min: number; max: number } {
  const cfg = (e?.props['config'] ?? {}) as Record<string, unknown>;
  const min = num(e?.props['min']) ?? num(cfg['MinSize']) ?? num(cfg['minSize']) ?? 0;
  const max = num(e?.props['max']) ?? num(cfg['MaxSize']) ?? num(cfg['maxSize']) ?? 16;
  return { min, max };
}

/** Observed desired capacity of a group. The seeded group's lives in domain state (R-a); a discovered group's in its config. */
export function desiredOf(view: StateView, asg: string): number {
  if (asg === ID.asg) return view.domainState<AwsState>(DOMAIN).observedDesired;
  const e = view.entity(asg);
  const cfg = (e?.props['config'] ?? {}) as Record<string, unknown>;
  return num(e?.props['desired']) ?? num(cfg['DesiredCapacity']) ?? num(cfg['desiredCapacity']) ?? membersOf(view, asg).length;
}

/** The group an instance belongs to, if any. */
export const asgOfInstance = (view: StateView, instance: string): string | undefined => view.edges({ type: 'member-of', from: instance })[0]?.to;

// ------------------------------------------------------------------ dependents
type Impact = PlanDependent['impact'];
/** When the target of an edge goes away, what happens to the resource at the other end. The dependent is the edge's `from`. */
const INBOUND: Readonly<Record<string, { impact: Impact; via: string }>> = {
  'placed-in': { impact: 'orphans', via: 'is placed in it' },
  'attached-to': { impact: 'orphans', via: 'is attached to it' },
  'part-of': { impact: 'orphans', via: 'is part of it' },
  'in-zone': { impact: 'orphans', via: 'lies in it' },
  in: { impact: 'orphans', via: 'is in it' },
  'member-of': { impact: 'breaks', via: 'is a member of it' },
  'routes-to': { impact: 'degrades', via: 'routes traffic to it' },
  'forwards-to': { impact: 'breaks', via: 'forwards to it' },
  'has-listener': { impact: 'degrades', via: 'has it as a listener' },
  'alias-of': { impact: 'breaks', via: 'is a DNS alias of it' },
  'launched-from': { impact: 'degrades', via: 'launches instances from it' },
  'registers-with': { impact: 'degrades', via: 'registers instances with it' },
  assumes: { impact: 'breaks', via: 'runs as it' },
  'secured-by': { impact: 'degrades', via: 'is secured by it' },
  queries: { impact: 'breaks', via: 'queries it' },
  'reads-from': { impact: 'breaks', via: 'reads from it' },
  'writes-to': { impact: 'breaks', via: 'writes to it' },
  polls: { impact: 'breaks', via: 'polls it' },
  invokes: { impact: 'breaks', via: 'delivers events to it' },
  triggers: { impact: 'degrades', via: 'sends events to it' },
  serves: { impact: 'breaks', via: 'serves content from it' },
};
/** Edges that leave the removed resource: what the resource at the far end loses. The dependent is the edge's `to`. */
const OUTBOUND: Readonly<Record<string, { impact: Impact; via: string }>> = {
  triggers: { impact: 'breaks', via: 'is triggered by it' },
  'has-listener': { impact: 'orphans', via: 'is its listener' },
  'forwards-to': { impact: 'orphans', via: 'lost the listener that forwarded to it' },
  'member-of': { impact: 'degrades', via: 'loses one instance of capacity' },
  'registers-with': { impact: 'degrades', via: 'loses an instance registration source' },
};
/** Containment edges point child -> container, so a removed container orphans its children (inbound) and never harms its own container. */
const REMOVING = new Set(['delete', 'terminate-instance']);

const label = (view: StateView, id: string): string => view.entity(id)?.label ?? id;

/** The resources an operation on `entityId` harms, found by walking the typed edges. Reads state only. */
export function dependentsOf(view: StateView, operation: string, entityId: string | undefined): PlanDependent[] {
  if (!entityId || !view.entity(entityId)) return [];
  const removing = REMOVING.has(operation);
  const stopping = operation === 'stop';
  if (!removing && !stopping) return [];
  const seen = new Set<string>();
  const out: PlanDependent[] = [];
  const add = (id: string, impact: Impact, via: string) => {
    if (id === entityId || seen.has(id) || !view.entity(id)) return;
    seen.add(id);
    // A stopped instance still exists: what depended on it degrades, it does not break or lose its place.
    out.push({ entityId: id, label: label(view, id), impact: stopping && impact !== 'none' ? 'degrades' : impact, via });
  };
  for (const e of view.edges({ to: entityId })) {
    const r = INBOUND[e.type] ?? { impact: 'degrades' as Impact, via: `depends on it (${e.type.replace(/-/g, ' ')})` };
    add(e.from, r.impact, r.via);
  }
  for (const e of view.edges({ from: entityId })) {
    const r = OUTBOUND[e.type];
    if (r) add(e.to, r.impact, r.via);
  }
  return out.sort((a, b) => a.entityId.localeCompare(b.entityId));
}

// ------------------------------------------------------------------ cost
const monthly = (e: Entity | undefined): number => {
  if (!e) return 0;
  const own = num(e.props['monthlyCostUsd']);
  if (own !== undefined) return own;
  return typeDef(cfnTypeOf(e))?.cost.defaultMonthlyUsd ?? 0;
};
/** The instance price a group's change is measured with: the cost of one existing member, else the instance default. */
const instanceCost = (view: StateView, asg: string): number => {
  const m = membersOf(view, asg)[0];
  return m ? monthly(view.entity(m)) : (typeDef(INSTANCE_TYPE)?.cost.defaultMonthlyUsd ?? 0);
};

function costDelta(view: StateView, spec: OpSpec, e: Entity | undefined): number {
  switch (spec.operation) {
    case 'create':
      return typeDef(spec.cfnType)?.cost.defaultMonthlyUsd ?? 0;
    case 'delete': {
      // Deleting a group also terminates its members: their cost goes with it.
      const members = spec.cfnType === ASG_TYPE && e ? membersOf(view, e.id).reduce((s, m) => s + monthly(view.entity(m)), 0) : 0;
      return -(monthly(e) + members);
    }
    case 'terminate-instance':
      return -monthly(e);
    case 'stop':
      return -monthly(e);
    case 'start':
      return monthly(e);
    case 'set-desired-capacity': {
      const asg = String(spec.args['asg'] ?? spec.entityId ?? '');
      const want = num(spec.args['desiredCapacity']);
      return want === undefined ? 0 : (want - desiredOf(view, asg)) * instanceCost(view, asg);
    }
    default:
      return 0;
  }
}

// ------------------------------------------------------------------ warnings and summary
function warningsOf(view: StateView, spec: OpSpec, e: Entity | undefined, meta: { reversible: boolean; destructive: boolean; support: Support }): string[] {
  const w: string[] = [];
  if (meta.support === 'unsupported') w.push('This operation is not supported for this resource type.');
  if (!meta.reversible) w.push('Cannot be undone.');
  const cfg = (e?.props['config'] ?? {}) as Record<string, unknown>;
  if (spec.operation === 'delete' && spec.cfnType === BUCKET_TYPE) {
    const counts = storageCountsOf(e?.props ?? {});
    const n = counts ? Object.values(counts).reduce((sum, count) => sum + count, 0) : num(e?.props['objectCount']) ?? num(cfg['objectCount']);
    if (n !== undefined && n > 0) w.push(`The bucket is not empty (${n} object${n === 1 ? '' : 's'}): AWS refuses to delete a bucket until its objects are removed.`);
  }
  if (spec.operation === 'delete' && spec.cfnType === ASG_TYPE && e) {
    const n = membersOf(view, e.id).length;
    if (n) w.push(`Deleting the group terminates its ${n} instance${n === 1 ? '' : 's'}.`);
  }
  if (spec.operation === 'delete' && spec.cfnType === RDS_TYPE) w.push('Deleting a database without a final snapshot loses its data for good.');
  if (spec.operation === 'terminate-instance' && e) {
    const asg = String(spec.args['asg'] ?? asgOfInstance(view, e.id) ?? '');
    const n = membersOf(view, asg).length;
    const min = asgBounds(view.entity(asg)).min;
    if (n <= 1) w.push('This is the last instance in its Auto Scaling group.');
    else if (n - 1 < min) w.push(`The group would fall below its minimum size of ${min}.`);
  }
  if (spec.operation === 'stop' && e && asgOfInstance(view, e.id)) w.push('The instance is in an Auto Scaling group: the group may replace it as unhealthy.');
  if (spec.operation === 'update' && spec.cfnType === RDS_TYPE && (spec.args['MultiAZ'] === false || spec.args['multiAz'] === false)) w.push('Turning off Multi-AZ removes the standby: an outage in the primary Availability Zone then interrupts the database.');
  if (spec.operation === 'set-desired-capacity') {
    const asg = String(spec.args['asg'] ?? spec.entityId ?? '');
    const want = num(spec.args['desiredCapacity']);
    const now = desiredOf(view, asg);
    if (want !== undefined && want < now) w.push(`${now - want} instance${now - want === 1 ? '' : 's'} will be terminated and cannot be brought back.`);
  }
  return w;
}

const named = (e: Entity | undefined, fallback: string) => (e ? `"${e.label ?? e.id}"` : fallback);

export function summaryOf(view: StateView, spec: OpSpec): string {
  const e = spec.entityId ? view.entity(spec.entityId) : undefined;
  const t = typeDef(spec.cfnType)?.name ?? spec.cfnType;
  const a = spec.args;
  switch (spec.operation) {
    case 'create':
      return `Create ${t} ${typeof a['name'] === 'string' ? `"${a['name']}"` : ''}`.trim();
    case 'delete':
      return `Delete ${t} ${named(e, 'a resource')}`;
    case 'terminate-instance': {
      const asg = String(a['asg'] ?? asgOfInstance(view, spec.entityId ?? '') ?? '');
      return `Terminate instance ${named(e, 'an instance')} in Auto Scaling group ${named(view.entity(asg), 'its group')}`;
    }
    case 'set-desired-capacity': {
      const asg = String(a['asg'] ?? spec.entityId ?? '');
      return `Set desired capacity of ${named(view.entity(asg), 'the group')} from ${desiredOf(view, asg)} to ${String(a['desiredCapacity'])}`;
    }
    case 'start':
      return `Start instance ${named(e, 'an instance')}`;
    case 'stop':
      return `Stop instance ${named(e, 'an instance')}`;
    case 'invoke':
      return `Test invoke function ${named(e, 'a function')}`;
    case 'connect-trigger':
      return `Send events of bucket ${named(view.entity(String(a['bucket'] ?? '')), 'a bucket')} to function ${named(view.entity(String(a['function'] ?? '')), 'a function')}`;
    case 'register-targets':
      return `Register instance ${named(view.entity(String(a['instance'] ?? '')), 'an instance')} with target group ${named(view.entity(String(a['targetGroup'] ?? '')), 'a target group')}`;
    default: {
      const changed = Object.keys(a).filter((k) => k !== 'asg' && k !== 'name').slice(0, 4).join(', ');
      return `${opDef(spec.cfnType, spec.operation)?.label ?? spec.operation} ${named(e, t)}${changed ? `: ${changed}` : ''}`;
    }
  }
}

// ------------------------------------------------------------------ the plan
/**
 * Build the change set for some operations. `derive` gives deterministic ids (`${commandId}:...`); the same specs on the same
 * state always give the same plan, so a replay re-derives it from the journal and submits nothing.
 */
export function planOf(view: StateView, specs: readonly OpSpec[], author: string, derive: (suffix: string) => string): ChangeSet {
  const items: PlanItem[] = specs.map((spec, i) => {
    const e = spec.entityId ? view.entity(spec.entityId) : undefined;
    const meta = operationMeta(spec.cfnType, spec.operation);
    return {
      id: derive(`item${i}`),
      operation: spec.operation,
      cfnType: spec.cfnType,
      ...(spec.entityId ? { entityId: spec.entityId } : {}),
      summary: summaryOf(view, spec),
      args: { ...spec.args },
      destructive: meta.destructive,
      reversible: meta.reversible,
      support: meta.support,
      dependents: dependentsOf(view, spec.operation, spec.entityId),
      costDeltaMonthlyUsd: cents(costDelta(view, spec, e)),
      permissions: [...meta.permissions],
      warnings: warningsOf(view, spec, e, meta),
    };
  });
  return { id: derive('change-set'), author, mode: selectMode(view), state: 'proposed', items, totalCostDeltaMonthlyUsd: cents(items.reduce((s, x) => s + x.costDeltaMonthlyUsd, 0)) };
}

/** Back from a stored item to the spec the backend takes. `commandId` is the approving command, so replay of the approval is idempotent. */
export const specOfItem = (item: PlanItem, commandId: string): OpSpec => ({ operation: item.operation, cfnType: item.cfnType, ...(item.entityId ? { entityId: item.entityId } : {}), args: item.args, commandId });

// ------------------------------------------------------------------ projection from jobs
export type ItemState = 'waiting' | 'running' | 'confirmed' | 'failed';
export interface ItemOutcome {
  readonly itemId: string;
  readonly state: ItemState;
  readonly reason?: string;
}

/** Per-item outcome of an approved change set, read from the job that carries the item. */
export function itemOutcomes(view: StateView, cs: StoredChangeSet): ItemOutcome[] {
  return cs.items.map((it) => {
    const job = cs.jobs?.[it.id] ? view.job(cs.jobs[it.id]!) : undefined;
    if (!job) return { itemId: it.id, state: 'waiting' as ItemState };
    const state: ItemState = job.state === 'confirmed' ? 'confirmed' : job.state === 'failed' ? 'failed' : 'running';
    return { itemId: it.id, state, ...(job.reason ? { reason: job.reason } : {}) };
  });
}

/** The state a change set shows. Before approval it is what was stored; after, it follows its jobs. */
export function stateOf(view: StateView, cs: StoredChangeSet): ChangeSetState {
  if (cs.state === 'proposed' || cs.state === 'rejected') return cs.state;
  const o = itemOutcomes(view, cs);
  if (o.some((x) => x.state === 'waiting' || x.state === 'running')) return 'applying';
  const failed = o.filter((x) => x.state === 'failed').length;
  if (failed === 0) return 'applied';
  return failed === o.length ? 'failed' : 'partial';
}

/** Every change set in the order it was proposed, with its projected state. */
export function selectChangeSets(view: StateView): ChangeSet[] {
  const all = view.domainState<AwsState>(DOMAIN).changeSets ?? {};
  return Object.values(all).map((cs) => ({ id: cs.id, author: cs.author, mode: cs.mode, state: stateOf(view, cs), items: cs.items, totalCostDeltaMonthlyUsd: cs.totalCostDeltaMonthlyUsd }));
}

export const storedChangeSet = (view: StateView, id: string): StoredChangeSet | undefined => view.domainState<AwsState>(DOMAIN).changeSets?.[id];

/** Newest change set still waiting for a decision, if any. */
export const latestProposed = (view: StateView): StoredChangeSet | undefined => Object.values(view.domainState<AwsState>(DOMAIN).changeSets ?? {}).filter((c) => c.state === 'proposed').at(-1);

/** Resources an agent has marked (they show `props.agent`). */
export const agentMarked = (view: StateView): Entity[] => view.entities({ domain: DOMAIN }).filter((e) => typeof e.props['agent'] === 'string' && e.props['agent']);

/** Seeded archetype id for an instance; exported so callers do not repeat the literal. */
export const SEED_INSTANCE = ARCH.unit;
