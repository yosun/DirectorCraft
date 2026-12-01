import { createCore, createManualClock, createMemoryStore, type Core, type EventStore, type Job, type Session } from '@directorcraft/core';
import { ID } from './ids';
import { registerAws, simulatorPending } from './index';

/** Test helper: an AWSCraft core whose adapter submissions are recorded (so tests can assert zero capacity writes). */
export function mkAws(opts: { store?: EventStore; session?: Session } = {}) {
  const calls: Job[] = [];
  const reg = registerAws();
  const registration = { ...reg, adapters: (reg.adapters ?? []).map((a) => ({ ...a, submit: (j: Job) => (calls.push(j), a.submit(j)) })) };
  const store = opts.store ?? createMemoryStore();
  const core = createCore({ registrations: [registration], clock: createManualClock(10), store, ...(opts.session ? { session: opts.session } : {}) });
  return { core, calls, store, capacityWrites: () => calls.filter((c) => c.operation === 'setCapacity') };
}

let n = 0;
export const reinforce = (core: Core, commandId: string, args?: unknown, origin: 'command-card' | 'typed' | 'sdk' = 'command-card') =>
  core.dispatch({ commandId, domain: 'aws', capability: 'reinforce', entityIds: [ID.asg], ...(args === undefined ? {} : { args }), origin });

export const tick = (core: Core, commandId = `tick-${++n}`) =>
  core.dispatch({ commandId, domain: 'aws', capability: 'advance-simulator', entityIds: [], args: {}, origin: 'system' });

export const scaleIn = (core: Core, commandId: string, args?: unknown) =>
  core.dispatch({ commandId, domain: 'aws', capability: 'scale-in', entityIds: [ID.asg], ...(args === undefined ? {} : { args }), origin: 'command-card' });

export const terminate = (core: Core, commandId: string, unitId: string) =>
  core.dispatch({ commandId, domain: 'aws', capability: 'terminate', entityIds: [unitId], args: {}, origin: 'command-card' });

/** Step the simulator clock until it has nothing left to do; returns the number of steps. */
export function settle(core: Core, prefix = 'settle'): number {
  let steps = 0;
  while (simulatorPending(core.view()) && steps < 30) {
    tick(core, `${prefix}-${++steps}`);
  }
  return steps;
}
