import type { Observation, StateView } from '@directorcraft/core';
import { ID, KIND, SRC } from './ids';
import { requestedSize } from './state';
import { asgOfJob, instancesIn, isInstance, launchSubnetsOf, openCapacityJobOf, readFleetOf, type FleetReading } from './world/fleets';

const nextSeq = (view: StateView, source: string): number => (view.state.ledger.lastSeq[source] ?? -1) + 1;

/**
 * The Local simulator's next observation for the open capacity job, derived purely from observed state. One step per call:
 *   1 fleet.desired (-> T), 2 fleet.membership (one new unit per step), 3 target.health initial (warming),
 *   4 target.health healthy. Each kind has its own source id, event id and monotonic seq.
 * `derive` makes event ids and the new unit id deterministic from the advancing command id (R-j, tech.md: no random ids).
 * Scale-in and terminate use the same walk: fleet.desired first, then one membership step per unit that leaves (the
 * terminated instance and its target-health entry go with it); the job confirms when desired = in-service = healthy = T (R-p).
 * Returns null when there is nothing to advance.
 * shortcut: one unit joins or leaves and one health change per step; batch several per step when a scenario needs it.
 */
export function nextObservation(view: StateView, derive: (suffix: string) => string): Observation | null {
  const job = openCapacityJobOf(view);
  const size = requestedSize(job);
  if (!job || size === null) return null;
  // Any Auto Scaling group: the job names it, and a job written before stage 2 means the seeded one.
  const asg = asgOfJob(job);
  const f = readFleetOf(view, asg);
  const obs = (source: string, kind: string, payload: unknown, tag: string): Observation => ({ source, eventId: derive(tag), seq: nextSeq(view, source), kind, payload });

  if (f.desired !== size) return obs(SRC.fleet, KIND.desired, { desired: size, ...(asg === ID.asg ? {} : { asg }) }, 'desired');

  if (f.inService.length > size) {
    const victim = pickVictim(view, f, (job.input as { terminate?: unknown } | null)?.terminate);
    return obs(SRC.membership, KIND.membership, { asg, members: f.inService.filter((m) => m !== victim), placements: {} }, 'membership');
  }

  if (f.inService.length < size) {
    const unit = derive('unit');
    // New unit goes to the launch subnet whose zone has fewer instances (tie: the first, zone a for the seeded group).
    const subnets = launchSubnetsOf(view, asg);
    const subnet = subnets.reduce((best, s) => (instancesIn(view, s) < instancesIn(view, best) ? s : best), subnets[0] ?? ID.subnetAPrivate);
    return obs(SRC.membership, KIND.membership, { asg, members: [...f.inService, unit].sort(), placements: { [unit]: subnet } }, 'membership');
  }

  const unknown = f.inService.find((id) => f.health[id] === undefined);
  if (unknown) return obs(SRC.health, KIND.health, { targets: { [unknown]: 'initial' } }, 'health');
  const warming = f.inService.find((id) => f.health[id] === 'initial');
  if (warming) return obs(SRC.health, KIND.health, { targets: { [warming]: 'healthy' } }, 'health');
  return null;
}

/**
 * Which unit leaves. An explicit Terminate target wins. Otherwise the Auto Scaling default: the zone with the most
 * units loses one (tie: the zone of the newest unit), and within it the newest unit goes. Pure and deterministic.
 */
function pickVictim(view: StateView, f: FleetReading, wanted: unknown): string {
  if (typeof wanted === 'string' && f.inService.includes(wanted)) return wanted;
  const order = view.entities().filter((u) => isInstance(u.archetype)).map((u) => u.id);
  const members = f.inService.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const zoneOf = (id: string) => String(view.entity(id)?.props['az'] ?? '');
  const count = (z: string) => members.filter((m) => zoneOf(m) === z).length;
  const newest = members[members.length - 1]!;
  const crowded = members.filter((m) => count(zoneOf(m)) === Math.max(...members.map((x) => count(zoneOf(x)))));
  return crowded.includes(newest) ? newest : crowded[crowded.length - 1]!;
}

/** True when a simulator step would produce an observation. The clock panel uses it to enable Step and stop auto-advance. */
export const simulatorPending = (view: StateView): boolean => nextObservation(view, (s) => `probe:${s}`) !== null;
