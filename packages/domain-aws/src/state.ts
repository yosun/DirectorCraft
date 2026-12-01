import { z } from 'zod';
import type { Job, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID, OP, UNIT_WEIGHT } from './ids';

export type TargetHealth = 'initial' | 'healthy' | 'unhealthy';

/** Domain state owned by the reducer. Membership is NOT here: it lives in typed `member-of` edges. */
export interface AwsState {
  /** Last observed fleet desired size (projection of the fleet.desired observation). Never written by a command (R-a). */
  readonly observedDesired: number;
  /** Last observed target health per unit id (projection of target.health observations). */
  readonly health: Readonly<Record<string, TargetHealth>>;
}

/** Seed baseline: the simulator starts with desired 2, both original units in service and healthy. */
export const initialAwsState = (): AwsState => ({ observedDesired: 2, health: { [ID.unit1]: 'healthy', [ID.unit2]: 'healthy' } });

export const HealthSchema = z.enum(['initial', 'healthy', 'unhealthy']);
export const DESIRED_EVENT = 'fleet-desired-set';
export const HEALTH_EVENT = 'target-health-set';
/** A terminated unit leaves the target group: its health entry is dropped (additive event; old journals never contain it). */
export const HEALTH_DROP_EVENT = 'target-health-dropped';
export const domainEvents = [
  { type: DESIRED_EVENT, schema: z.object({ desired: z.number().int().min(0) }) },
  { type: HEALTH_EVENT, schema: z.object({ targets: z.record(z.string(), HealthSchema) }) },
  { type: HEALTH_DROP_EVENT, schema: z.object({ ids: z.array(z.string()) }) },
] as const;

export function reduceAws(state: unknown, e: { type: string; payload: unknown }): AwsState {
  const s = state as AwsState;
  if (e.type === DESIRED_EVENT) return { ...s, observedDesired: (e.payload as { desired: number }).desired };
  if (e.type === HEALTH_EVENT) return { ...s, health: { ...s.health, ...(e.payload as { targets: Record<string, TargetHealth> }).targets } };
  if (e.type === HEALTH_DROP_EVENT) {
    const gone = new Set((e.payload as { ids: string[] }).ids);
    return { ...s, health: Object.fromEntries(Object.entries(s.health).filter(([id]) => !gone.has(id))) };
  }
  return s;
}

// ------------------------------------------------------------------ raw observed fleet
export interface RawFleet {
  readonly desired: number;
  /** In-service members: ids with a `member-of` edge to the barracks, sorted. */
  readonly inService: readonly string[];
  readonly health: Readonly<Record<string, TargetHealth>>;
}

export function readFleet(view: StateView): RawFleet {
  const s = view.domainState<AwsState>(DOMAIN);
  const inService = view
    .edges({ type: 'member-of', to: ID.asg })
    .map((e) => e.from)
    .sort();
  return { desired: s.observedDesired, inService, health: s.health };
}

/** Units that are both in service and healthy. */
export const readyOf = (f: RawFleet): string[] => f.inService.filter((id) => f.health[id] === 'healthy');

const OPEN: ReadonlySet<string> = new Set(['requested', 'running']);

/** The capacity-write job still open (requested/running), if any. Latest by job id wins. */
export function openCapacityJob(view: StateView): Job | undefined {
  const jobs = Object.values(view.state.jobs).filter((j) => j.operation === OP.setCapacity && OPEN.has(j.state));
  return jobs.sort((a, b) => a.jobId.localeCompare(b.jobId)).at(-1);
}

export const requestedSize = (job: Job | undefined): number | null => {
  const n = (job?.input as { size?: unknown } | null | undefined)?.size;
  return typeof n === 'number' ? n : null;
};

export type CapacityChange = 'reinforce' | 'scale-in' | 'terminate';

/** What an open capacity job does. Jobs written before scale-in existed carry no `change` and are Reinforce. */
export const capacityChange = (job: Job | undefined): CapacityChange | null => {
  if (!job || job.operation !== OP.setCapacity) return null;
  const c = (job.input as { change?: unknown } | null | undefined)?.change;
  return c === 'scale-in' || c === 'terminate' ? c : 'reinforce';
};

/** R-a: the job is confirmed only when observed desired = T, in-service = T and healthy = T. */
export const isConverged = (f: RawFleet, target: number): boolean => f.desired === target && f.inService.length === target && readyOf(f).length === target;

// ------------------------------------------------------------------ selector for HUD / objective / probe
export interface FleetStatus {
  /** Requested size of the open capacity job (from the command), else null. */
  readonly requested: number | null;
  readonly jobId: string | null;
  readonly jobState: string | null;
  readonly observedDesired: number;
  readonly inService: readonly string[];
  /** Targets observed healthy (independent of membership). */
  readonly healthy: readonly string[];
  /** In service AND healthy. */
  readonly ready: readonly string[];
  /** T: requested size of the open job, else observed desired (R-a). */
  readonly target: number;
  /**
   * "2 of 3 ready" ONLY when T units are in service (spec text). Before that the label says what it counts:
   * "2 healthy of 3 requested, 2 in service".
   */
  readonly objective: string;
  /** What the open capacity job does, else null. */
  readonly change: CapacityChange | null;
  /** True once a Reinforce (capacity job, open or settled) exists. Before that the fleet is idle and no objective is shown. */
  readonly objectiveActive: boolean;
  readonly converged: boolean;
  /** Fleet capacity in weight units (unit weight 1). */
  readonly weight: number;
}

/** The objective string. "N of T ready" appears only when T units are in service; otherwise it states what it counts. */
export function objectiveLabel(c: { ready: number; inService: number; target: number; requested: boolean }): string {
  if (c.inService === c.target) return `${c.ready} of ${c.target} ready`;
  // More units in service than the size asked for: a scale-in or terminate is removing them ("4 healthy of 1 requested" read as a shortfall, RA1 L-6).
  if (c.inService > c.target) return `Scaling in to ${c.target}: ${c.ready} healthy, ${c.inService} in service`;
  return `${c.ready} healthy of ${c.target} ${c.requested ? 'requested' : 'desired'}, ${c.inService} in service`;
}

export function selectFleet(view: StateView): FleetStatus {
  const f = readFleet(view);
  const job = openCapacityJob(view);
  const requested = requestedSize(job);
  const target = requested ?? f.desired;
  const ready = readyOf(f);
  return {
    requested,
    jobId: job?.jobId ?? null,
    jobState: job?.state ?? null,
    observedDesired: f.desired,
    inService: f.inService,
    healthy: Object.entries(f.health).filter(([, h]) => h === 'healthy').map(([id]) => id).sort(),
    ready,
    target,
    objective: objectiveLabel({ ready: ready.length, inService: f.inService.length, target, requested: requested !== null }),
    change: capacityChange(job),
    objectiveActive: Object.values(view.state.jobs).some((j) => j.operation === OP.setCapacity),
    converged: isConverged(f, target),
    weight: f.inService.length * UNIT_WEIGHT,
  };
}

export const unitCount = (view: StateView): number => view.entities({ archetype: ARCH.unit }).length;
