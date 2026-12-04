/**
 * How a command becomes either jobs or a change set (stage 2, WORLD-B). One place, so every mutating capability obeys the mode
 * the same way and approving a change set builds the same jobs the direct path would have built.
 *
 * Job builders by kind of item:
 *  - capacity (set-desired-capacity, terminate-instance): the existing `setCapacity` job {asg, size, ...}, so the fleet machinery and journals stay.
 *  - legacy palette resources (the S3 bucket and RDS database made from the palette, archetypes s3-bucket / rds-instance): the provisioning observation they always used.
 *  - everything else: the Local simulator world (`sandboxJob`).
 */
import type { ExecContext, ExecResult, JobRequest, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID, KIND, OP, SRC } from '../ids';
import { privateSubnetAt } from '../rds';
import { CHANGE_SET_PROPOSED_EVENT } from '../state';
import type { ChangeSet, PlanItem } from './contract';
import { selectMode, routeOperation } from './mode';
import { ASG_TYPE, asgBounds, asgOfInstance, desiredOf, membersOf, planOf, specOfItem, type OpSpec } from './plan';
import { LIVE_SRC } from '../live';
import { simulatorPending } from '../sim';
import { sandboxJob, worldPending } from './sandbox';

const nextProvisionSeq = (view: StateView): number => (view.state.ledger.lastSeq[SRC.provision] ?? -1) + 1;

/** Ontology operation ids the simulator world knows under another name. */
const WORLD_OPERATION: Readonly<Record<string, string>> = { 'register-targets': 'register-target' };

/** The first job of a command keeps the plain id suffix (`:bucket`), so the direct path builds exactly the jobs it always built; later ones are numbered. */
const sfx = (base: string, index: number): string => (index === 0 ? base : `${base}${index}`);

/** Marks an item of a legacy palette resource. The generic path must never see these args. */
export const LEGACY_ARG = 'legacy';

/** A job for a legacy resource: the entity, its edges and every change appear through the provisioning observation (R-s). */
const provisioned = (view: StateView, offset: number, operation: string, input: Record<string, unknown>, kind: string, payload: unknown, eventId: string): JobRequest => ({
  adapter: SRC.sim,
  operation,
  input: { ...input, observation: { source: SRC.provision, eventId, seq: nextProvisionSeq(view) + offset, kind, payload } },
});

export type BuiltJob = { readonly job: JobRequest } | { readonly reason: string };

/** The legacy resource an item acts on: only things made from the palette (`createdBy`) of the two legacy archetypes. */
const isLegacyEntity = (view: StateView, id: string | undefined): boolean => {
  const e = id ? view.entity(id) : undefined;
  return !!e && !!e.createdBy && (e.archetype === ARCH.bucket || e.archetype === ARCH.rds);
};

/** The capacity job of an item. `size` is computed now, from observed state, and captured in the job input. */
function capacityJob(view: StateView, item: PlanItem, spec: OpSpec): BuiltJob {
  if (item.operation === 'set-desired-capacity') {
    const asg = String(spec.args['asg'] ?? spec.entityId ?? '');
    const size = Number(spec.args['desiredCapacity']);
    return { job: { adapter: SRC.sim, operation: OP.setCapacity, input: { asg, size, change: 'set-desired-capacity' } } };
  }
  const instance = spec.entityId ?? '';
  const asg = String(spec.args['asg'] ?? asgOfInstance(view, instance) ?? ID.asg);
  return { job: { adapter: SRC.sim, operation: OP.setCapacity, input: { asg, size: desiredOf(view, asg) - 1, change: 'terminate', terminate: instance } } };
}

/**
 * Build the job of one plan item against the state now. Returns a reason instead of throwing when the item cannot be built
 * (a resource that is gone, a subnet that is not private), so an approval can refuse with a plain sentence.
 * `offset` separates the sequence numbers of several legacy provisioning observations in one command.
 */
export function jobOf(view: StateView, item: PlanItem, spec: OpSpec, derive: (s: string) => string, index: number, offset: { n: number }): BuiltJob {
  if (item.operation === 'set-desired-capacity' || item.operation === 'terminate-instance') return capacityJob(view, item, spec);
  const a = item.args;
  if (a[LEGACY_ARG] === 'create-bucket') {
    const id = derive(sfx('bucket', index));
    const name = String(a['name']);
    return { job: provisioned(view, offset.n++, OP.provisionBucket, { bucketId: id, name }, KIND.bucket, { bucketId: id, name, objectStorageClasses: {}, x: a['x'], y: a['y'], commandId: spec.commandId }, derive(sfx('provisioned', index))) };
  }
  if (a[LEGACY_ARG] === 'create-rds') {
    const id = derive(sfx('rds', index));
    const where = privateSubnetAt({ x: Number(a['x']), y: Number(a['y']) }, view);
    if ('reason' in where) return { reason: where.reason };
    const payload = { rdsId: id, name: a['name'], x: a['x'], y: a['y'], subnet: where.subnet, engine: a['engine'], instanceClass: a['instanceClass'], multiAz: false, backupRetentionDays: 7, commandId: spec.commandId };
    return { job: provisioned(view, offset.n++, OP.provisionRds, { rdsId: id, name: a['name'] }, KIND.rds, payload, derive(sfx('provisioned', index))) };
  }
  if (isLegacyEntity(view, spec.entityId)) {
    const entityId = spec.entityId!;
    if (item.operation === 'delete') return { job: provisioned(view, offset.n++, OP.deleteResource, { entityId }, KIND.deleted, { entityId }, derive(sfx('deleted', index))) };
    if (item.operation === 'update') return { job: provisioned(view, offset.n++, OP.configureResource, { entityId }, KIND.configured, { entityId, props: { ...a } }, derive(sfx('configured', index))) };
  }
  if (spec.entityId && !view.entity(spec.entityId)) return { reason: `"${spec.entityId}" no longer exists` };
  try {
    // The ontology names the operation `register-targets`; the simulator world calls it `register-target`.
    const j = sandboxJob(view, WORLD_OPERATION[spec.operation] ? { ...spec, operation: WORLD_OPERATION[spec.operation]! } : spec, derive, index);
    return { job: { adapter: j.adapter, operation: j.operation, input: j.input } };
  } catch (err) {
    return { reason: (err as Error).message };
  }
}

/** Build every job of a change set, or the first reason one cannot be built. */
export function jobsOf(view: StateView, items: readonly PlanItem[], commandId: string, derive: (s: string) => string): { jobs: JobRequest[] } | { reason: string } {
  const jobs: JobRequest[] = [];
  const offset = { n: 0 };
  for (const [i, item] of items.entries()) {
    const built = jobOf(view, item, specOfItem(item, commandId), derive, i, offset);
    if ('reason' in built) return { reason: `${item.summary}: ${built.reason}` };
    jobs.push(built.job);
  }
  return { jobs };
}

/**
 * The Live jobs of an approved change set: one `apply` per item, each naming the bridge plan (by its hash) the person approved.
 * A destructive item carries the resource name the person typed. Nothing here talks to AWS; the Live adapter does, on a live dispatch only.
 */
export function liveJobsOf(items: readonly PlanItem[], plan: { planHash: string; confirmCost?: boolean | undefined }, names: ReadonlyMap<string, string>): JobRequest[] {
  return items.map((it) => ({
    adapter: LIVE_SRC.live,
    operation: 'apply',
    input: { mode: 'live', planHash: plan.planHash, itemId: it.id, ...(it.destructive && names.get(it.id) ? { confirmName: names.get(it.id) } : {}), ...(plan.confirmCost ? { confirmCost: true } : {}) },
  }));
}

// ------------------------------------------------------------------ the result of a command
/** A proposal: the change set is authored, nothing is submitted. */
export function proposalResult(plan: ChangeSet, extraEffects: ExecResult['effects'] = []): ExecResult {
  return {
    effects: [
      { kind: 'domain', domain: DOMAIN, type: CHANGE_SET_PROPOSED_EVENT, payload: { id: plan.id, author: plan.author, mode: plan.mode, items: plan.items, totalCostDeltaMonthlyUsd: plan.totalCostDeltaMonthlyUsd } },
      ...(extraEffects ?? []),
    ],
    outcome: { state: 'confirmed' },
  };
}

/**
 * The one routing point. In the sandbox a non-destructive operation becomes jobs now; a destructive one, and every mutating
 * operation in Planning and Live, becomes a proposed change set.
 */
export function operate(ctx: Pick<ExecContext, 'view' | 'derive' | 'actor'>, specs: readonly OpSpec[], opts: { mutating?: boolean; author?: string } = {}): ExecResult {
  const plan = planOf(ctx.view, specs, opts.author ?? 'user', ctx.derive);
  const route = routeOperation(selectMode(ctx.view), { destructive: plan.items.some((i) => i.destructive), mutating: opts.mutating ?? true });
  if (route === 'propose') return proposalResult(plan);
  const built = jobsOf(ctx.view, plan.items, specs[0]?.commandId ?? '', ctx.derive);
  // A prerequisite already checked this; if the state changed in between, fail the command with the reason instead of throwing.
  if ('reason' in built) return { outcome: { state: 'failed', reason: built.reason } };
  return { jobs: built.jobs };
}

/** For prerequisites: why the specs cannot be turned into jobs now, or null. Pure. */
export function whyNotBuildable(view: StateView, specs: readonly OpSpec[], derive: (s: string) => string): string | null {
  const plan = planOf(view, specs, 'user', derive);
  const built = jobsOf(view, plan.items, specs[0]?.commandId ?? '', derive);
  return 'reason' in built ? built.reason : null;
}

/** Instances currently in a group, and whether one more can be removed without going under the group's minimum. */
export function removalProblem(view: StateView, asg: string): string | null {
  const members = membersOf(view, asg).length;
  const { min } = asgBounds(view.entity(asg));
  if (desiredOf(view, asg) <= Math.max(1, min) || members <= 1) return 'the group cannot go below its minimum size: this is the last instance it may keep';
  return null;
}

/** True when a clock step would do something: a fleet step for an open capacity job, or the next lifecycle step of the world. */
export const clockPending = (view: StateView): boolean => simulatorPending(view) || worldPending(view);

export { ASG_TYPE };
