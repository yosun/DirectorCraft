/**
 * Auto Scaling group fleets for any group, not only the seeded one. Pure readers over the view; WORLD-B (state.ts, capabilities.ts) calls these.
 *
 * The seeded group (`ID.asg`) keeps its desired size in domain state (`AwsState.observedDesired`) and its units' target health in
 * `AwsState.health`, because journals written before stage 2 say so. Every other group keeps its desired size in its entity
 * (`config.DesiredCapacity`) and reads a member's health from the entity when the domain state has no reading for it.
 */
import type { Job, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, FLEET_MAX, ID, OP } from '../ids';
import { ontologyTypeOf } from '../ontology';
import type { AwsState, TargetHealth } from '../state';

const ASG_TYPE = 'AWS::AutoScaling::AutoScalingGroup';
const INSTANCE_TYPE = 'AWS::EC2::Instance';

export interface FleetReading {
  readonly asg: string;
  readonly desired: number;
  /** Ids of the instances with a `member-of` edge to the group, sorted. */
  readonly inService: readonly string[];
  readonly health: Readonly<Record<string, TargetHealth>>;
}

/** Entity ids of every Auto Scaling group in the world, seeded first. */
export const asgIds = (view: StateView): string[] =>
  view
    .entities({ domain: DOMAIN })
    .filter((e) => ontologyTypeOf(e.archetype) === ASG_TYPE)
    .map((e) => e.id)
    .sort((a, b) => (a === ID.asg ? -1 : b === ID.asg ? 1 : a.localeCompare(b)));

export const isInstance = (archetype: string): boolean => archetype === ARCH.unit || archetype === INSTANCE_TYPE;

/** The group a capacity job acts on. Jobs written before stage 2 carry no `asg` and mean the seeded group. */
export const asgOfJob = (job: Pick<Job, 'input'> | undefined): string => {
  const a = (job?.input as { asg?: unknown } | null | undefined)?.asg;
  return typeof a === 'string' && a ? a : ID.asg;
};

/**
 * Health of a member the domain state has no reading for. Only an instance that was already running when it was discovered has a reading
 * from the account itself; a member the fleet launched has none until a target.health observation arrives (that is the step the simulator takes).
 */
function healthOfEntity(view: StateView, id: string): TargetHealth | undefined {
  const p = view.entity(id)?.props ?? {};
  if (p['origin'] !== 'discovered') return undefined;
  return p['lifecycle'] === 'available' && p['health'] !== 'critical' ? 'healthy' : 'unhealthy';
}

/** The observed fleet of one group. */
export function readFleetOf(view: StateView, asgId: string): FleetReading {
  const s = view.domainState<AwsState>(DOMAIN);
  const inService = view
    .edges({ type: 'member-of', to: asgId })
    .map((e) => e.from)
    .sort();
  const health: Record<string, TargetHealth> = {};
  for (const id of inService) {
    const h = s.health[id] ?? healthOfEntity(view, id);
    if (h) health[id] = h;
  }
  // Readings for units that are no longer members stay visible in the seeded fleet, as they always did.
  if (asgId === ID.asg) for (const [id, h] of Object.entries(s.health)) if (!(id in health)) health[id] = h;
  const cfg = view.entity(asgId)?.props['config'] as { DesiredCapacity?: unknown } | undefined;
  const desired = asgId === ID.asg ? s.observedDesired : typeof cfg?.DesiredCapacity === 'number' ? cfg.DesiredCapacity : inService.length;
  return { asg: asgId, desired, inService, health };
}

/** Smallest and largest size the group allows, from the group itself. */
export function asgBounds(view: StateView, asgId: string): { min: number; max: number } {
  const p = view.entity(asgId)?.props ?? {};
  const cfg = (p['config'] ?? {}) as { MinSize?: unknown; MaxSize?: unknown };
  const min = typeof p['min'] === 'number' ? p['min'] : typeof cfg.MinSize === 'number' ? cfg.MinSize : 0;
  const max = typeof p['max'] === 'number' ? p['max'] : typeof cfg.MaxSize === 'number' ? cfg.MaxSize : FLEET_MAX;
  return { min, max };
}

/** Target groups the group registers its instances with. The seeded group registers with the seeded target group. */
export function targetGroupsOf(view: StateView, asgId: string): string[] {
  const tgs = view.edges({ type: 'registers-with', from: asgId }).map((e) => e.to);
  return tgs.length || asgId !== ID.asg ? tgs.sort() : [ID.targetGroup];
}

/** Subnets the group launches into, in a stable order: its `placed-in` edges; the seeded group's two private subnets when it has none yet. */
export function launchSubnetsOf(view: StateView, asgId: string): string[] {
  const subs = view
    .edges({ type: 'placed-in', from: asgId })
    .map((e) => e.to)
    .filter((id) => ontologyTypeOf(view.entity(id)?.archetype ?? '') === 'AWS::EC2::Subnet')
    .sort();
  if (subs.length) return subs;
  return asgId === ID.asg ? [ID.subnetAPrivate, ID.subnetBPrivate] : [];
}

/** How many instances stand in a subnet. */
export const instancesIn = (view: StateView, subnetId: string): number => view.edges({ type: 'placed-in', to: subnetId }).filter((e) => isInstance(view.entity(e.from)?.archetype ?? '')).length;

/** The open capacity job (requested or running), latest by id, for any group. */
export function openCapacityJobOf(view: StateView): Job | undefined {
  const jobs = Object.values(view.state.jobs).filter((j) => j.operation === OP.setCapacity && (j.state === 'requested' || j.state === 'running'));
  return jobs.sort((a, b) => a.jobId.localeCompare(b.jobId)).at(-1);
}
