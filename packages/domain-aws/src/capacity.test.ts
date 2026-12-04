import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '@directorcraft/core';
import { FLEET_MAX, ID } from './ids';
import { capacityLabel, objectiveLabel, selectFleet, stepsOfJob } from './index';
import { setDesiredCapacityShortcut } from './shortcuts';
import { mkAws, reinforce, scaleIn, settle, terminate, tick } from './testkit';

const fleet = (core: ReturnType<typeof mkAws>['core']) => selectFleet(core.view());
const units = (core: ReturnType<typeof mkAws>['core']) => core.view().entities({ archetype: 'ec2-unit' }).map((u) => u.id);

describe('Reinforce to N (R-p)', () => {
  it.each([1, 2, 3, 4].filter((n) => n > 2))('reinforce to %i walks to N of N ready and confirms from observations only', (n) => {
    const { core } = mkAws();
    expect(reinforce(core, 'r', { size: n }).ok).toBe(true);
    expect(fleet(core)).toMatchObject({ requested: n, observedDesired: 2, change: 'reinforce' });
    settle(core);
    expect(fleet(core)).toMatchObject({ requested: null, observedDesired: n, objective: `${n} of ${n} ready`, converged: true });
    expect(core.probe.outcome('r')?.state).toBe('confirmed');
  });

  it('the job input of a plain Reinforce is {asg, size} exactly as before scale-in existed', () => {
    const { core, capacityWrites } = mkAws();
    reinforce(core, 'r');
    expect(capacityWrites()[0]!.input).toEqual({ asg: ID.asg, size: 3 });
  });
});

describe('objective label (spec text: "2 of 3 ready" only with three in service)', () => {
  it('states what it counts until T units are in service', () => {
    const { core } = mkAws();
    reinforce(core, 'r');
    expect(fleet(core).objective).toBe('2 healthy of 3 requested, 2 in service');
    tick(core, 't1'); // desired 3, still two in service
    expect(fleet(core).objective).toBe('2 healthy of 3 requested, 2 in service');
    tick(core, 't2'); // third unit in service, not yet healthy
    expect(fleet(core).objective).toBe('2 of 3 ready');
    settle(core);
    expect(fleet(core).objective).toBe('3 of 3 ready');
  });

  it('spec-text parity: "N of T ready" appears only when in service = T; property over all counts', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 4 }), fc.integer({ min: 1, max: 4 }), fc.boolean(), (ready, extra, target, requested) => {
        const inService = Math.min(4, ready + extra);
        const text = objectiveLabel({ ready, inService, target, requested });
        const readyForm = text === `${ready} of ${target} ready`;
        expect(readyForm).toBe(inService === target);
        if (!readyForm && inService > target) expect(text).toBe(`Scaling in to ${target}: ${ready} healthy, ${inService} in service`);
        else if (!readyForm) expect(text).toBe(`${ready} healthy of ${target} ${requested ? 'requested' : 'desired'}, ${inService} in service`);
      }),
    );
  });

  it('scale-in labels the same way: more in service than requested', () => {
    const { core } = mkAws();
    scaleIn(core, 's', { size: 1 });
    expect(fleet(core).objective).toBe('Scaling in to 1: 2 healthy, 2 in service');
  });

  it('results and queue rows read the real N', () => {
    expect(capacityLabel('reinforce', { size: 4 })).toBe('Reinforce to 4');
    expect(capacityLabel('reinforce')).toBe('Reinforce to 3');
    expect(capacityLabel('scale-in', { size: 1 })).toBe('Scale in to 1');
    expect(capacityLabel('terminate')).toBe('Terminate unit');
  });
});

describe('Scale in (R-p)', () => {
  const grow = (n: number) => {
    const k = mkAws();
    reinforce(k.core, 'grow', { size: n });
    settle(k.core, 'g');
    return k;
  };

  it('4 -> 1: jobs and observations only; the newest units leave first; confirms at desired = in-service = healthy = 1', () => {
    const { core, calls } = grow(4);
    const before = core.probe.hash();
    const r = scaleIn(core, 'si', { size: 1 });
    expect(r.ok && r.outcome).toMatchObject({ state: 'running', source: 'Local simulator' });
    // the command wrote no observed state and removed no unit
    expect(core.probe.hash()).not.toBe(before); // job recorded
    expect((core.getState().domain['aws'] as { observedDesired: number }).observedDesired).toBe(4);
    expect(units(core).length).toBe(4);
    expect(fleet(core)).toMatchObject({ requested: 1, change: 'scale-in', objective: 'Scaling in to 1: 4 healthy, 4 in service' });
    const writes = calls.filter((c) => c.operation === 'setCapacity').length;
    settle(core, 's');
    expect(calls.filter((c) => c.operation === 'setCapacity').length).toBe(writes);
    expect(fleet(core)).toMatchObject({ requested: null, observedDesired: 1, objective: '1 of 1 ready', converged: true });
    expect(core.probe.outcome('si')?.state).toBe('confirmed');
    expect(units(core).length).toBe(1);
    expect(core.view().edges({ type: 'member-of', to: ID.asg }).length).toBe(1);
    expect(core.view().edges({ type: 'routes-to', from: ID.targetGroup }).length).toBe(1);
  });

  it('without a size it scales in by one unit (resolved into the payload)', () => {
    const { core } = mkAws();
    expect(scaleIn(core, 'si').ok).toBe(true);
    expect(core.getState().ledger.commands['si']!.canonical).toContain('"size":1');
    settle(core);
    expect(fleet(core)).toMatchObject({ observedDesired: 1, inService: [expect.any(String)] });
  });

  it('rejects: not below current, below 1, above max, while another capacity job is open; no side effects', () => {
    const { core, calls } = mkAws();
    const before = core.probe.hash();
    const same = scaleIn(core, 'a', { size: 2 });
    expect(!same.ok && same.rejection.reason).toMatch(/Scale in removes units: 2 is not below the current fleet size 2/);
    const zero = scaleIn(core, 'b', { size: 0 });
    expect(!zero.ok && (zero.rejection.issues ?? []).join(' ')).toMatch(/cannot go below 1/);
    const big = scaleIn(core, 'c', { size: 5 });
    expect(big.ok).toBe(false);
    expect(core.probe.hash()).toBe(before);
    expect(calls.length).toBe(0);
    reinforce(core, 'r');
    const open = scaleIn(core, 'd', { size: 1 });
    expect(!open.ok && open.rejection.reason).toMatch(/already running: wait until it finishes/);
    expect(calls.length).toBe(1);
  });

  it('Reinforce below the current size points to Scale in', () => {
    const { core } = mkAws();
    const r = reinforce(core, 'r', { size: 1 });
    expect(!r.ok && r.rejection.reason).toMatch(/Use Scale in to remove units/);
  });

  it('is not undoable', () => {
    const { core } = mkAws();
    scaleIn(core, 'si', { size: 1 });
    const u = core.undo('u', 'si');
    expect(!u.ok && u.rejection.code).toBe('not_undoable');
  });
});

describe('Terminate one unit (R-p)', () => {
  it('removes exactly the chosen unit through a job and observations; the fleet shrinks by one', () => {
    const { core } = mkAws();
    const r = terminate(core, 'tm', ID.unit1);
    expect(r.ok && r.outcome).toMatchObject({ state: 'running' });
    expect(fleet(core)).toMatchObject({ requested: 1, change: 'terminate' });
    expect(units(core)).toContain(ID.unit1); // the command removed nothing
    settle(core);
    expect(units(core)).toEqual([ID.unit2]);
    expect(fleet(core)).toMatchObject({ observedDesired: 1, inService: [ID.unit2], ready: [ID.unit2], objective: '1 of 1 ready', converged: true });
    expect(core.probe.outcome('tm')?.state).toBe('confirmed');
    expect((core.getState().domain['aws'] as { health: Record<string, string> }).health).toEqual({ [ID.unit2]: 'healthy' });
  });

  it('cannot take the fleet below 1', () => {
    const { core } = mkAws();
    terminate(core, 't1', ID.unit1);
    settle(core);
    const hash = core.probe.hash();
    const last = terminate(core, 't2', ID.unit2);
    expect(!last.ok && last.rejection.reason).toMatch(/cannot go below 1 unit/);
    expect(core.probe.hash()).toBe(hash);
  });

  it('rejects a unit that is not in service and a second capacity job while one is open', () => {
    const { core } = mkAws();
    reinforce(core, 'r');
    const busy = terminate(core, 't', ID.unit1);
    expect(!busy.ok && busy.rejection.reason).toMatch(/already running/);
    const k = mkAws();
    const notUnit = terminate(k.core, 'x', ID.rds);
    expect(notUnit.ok).toBe(false);
  });

  it('after Reinforce to 3 and a Terminate of a unit, the next new unit takes a free slot and a fresh label', () => {
    const { core } = mkAws();
    reinforce(core, 'r');
    settle(core);
    terminate(core, 'tm', ID.unit1);
    settle(core, 'a');
    reinforce(core, 'r2');
    settle(core, 'b');
    const all = core.view().entities({ archetype: 'ec2-unit' });
    expect(all.length).toBe(3);
    expect(new Set(all.map((u) => u.label)).size).toBe(3);
    const pos = all.map((u) => `${u.props['x']},${u.props['y']}`);
    expect(new Set(pos).size).toBe(3);
  });

  it('is not undoable', () => {
    const { core } = mkAws();
    terminate(core, 'tm', ID.unit1);
    const u = core.undo('u', 'tm');
    expect(!u.ok && u.rejection.code).toBe('not_undoable');
  });
});

describe('authorization: a session without aws:capacity:write (R-k)', () => {
  it('is denied for scale-in and terminate before any job or adapter call', () => {
    const { core, calls } = mkAws({ session: { actor: 'guest', grants: ['aws:read'] } });
    const before = core.probe.hash();
    const a = scaleIn(core, 'a', { size: 1 });
    const b = terminate(core, 'b', ID.unit1);
    expect(!a.ok && a.rejection.code).toBe('unauthorized');
    expect(!b.ok && b.rejection.code).toBe('unauthorized');
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(calls.length).toBe(0);
  });
});

describe('replay makes zero capacity writes and zero adapter calls for every capacity command', () => {
  it('also later: a reload and a replay submit nothing after a macrotask and settled() (RA2 mutation M6)', async () => {
    const store = createMemoryStore();
    const live = mkAws({ store });
    reinforce(live.core, 'r', { size: 3 });
    settle(live.core, 'a');
    await live.core.settled();
    const restored = mkAws({ store });
    restored.core.replay();
    await new Promise((r) => setTimeout(r, 10)); // a deferred resubmit would land here
    await restored.core.settled();
    expect(restored.calls.length).toBe(0);
    expect(restored.capacityWrites().length).toBe(0);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });
  it('Reinforce, Scale in and Terminate: reload and replay reproduce the state with no submissions', () => {
    const store = createMemoryStore();
    const live = mkAws({ store });
    reinforce(live.core, 'r', { size: 4 });
    settle(live.core, 'a');
    scaleIn(live.core, 'si', { size: 2 });
    settle(live.core, 'b');
    terminate(live.core, 'tm', ID.unit1);
    settle(live.core, 'c');
    expect(fleet(live.core)).toMatchObject({ observedDesired: 1, objective: '1 of 1 ready' });
    expect(live.capacityWrites().length).toBe(3);
    const full = live.core.probe.fullHash();
    const callsBefore = live.calls.length;
    expect(live.core.replay()).toBe(full);
    expect(live.calls.length).toBe(callsBefore);

    const restored = mkAws({ store });
    expect(restored.core.probe.fullHash()).toBe(full);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(restored.calls.length).toBe(0);
    // re-sending the recorded commands after reload is a recorded outcome, not a new write
    reinforce(restored.core, 'r', { size: 4 });
    scaleIn(restored.core, 'si', { size: 2 });
    terminate(restored.core, 'tm', ID.unit1);
    expect(restored.capacityWrites().length).toBe(0);
    expect(restored.calls.length).toBe(0);
  });
});

describe('fleet invariants over random capacity sequences (unit weight 1, min 1, max 4)', () => {
  const op = fc.oneof(
    fc.record({ kind: fc.constant('reinforce' as const), n: fc.integer({ min: 1, max: 5 }) }),
    fc.record({ kind: fc.constant('scale-in' as const), n: fc.integer({ min: 0, max: 4 }) }),
    fc.record({ kind: fc.constant('terminate' as const), n: fc.integer({ min: 0, max: 3 }) }),
  );
  it('the fleet stays within 1..4, every accepted job confirms, every rejected command leaves the hash alone', () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 8 }), (ops) => {
        const { core, calls } = mkAws();
        ops.forEach((o, i) => {
          const id = `c${i}`;
          const before = core.probe.hash();
          const callsBefore = calls.length;
          const members = fleet(core).inService;
          const r = o.kind === 'reinforce' ? reinforce(core, id, { size: o.n }) : o.kind === 'scale-in' ? scaleIn(core, id, { size: o.n }) : terminate(core, id, members[o.n % members.length]!);
          if (!r.ok) {
            expect(core.probe.hash()).toBe(before);
            expect(calls.length).toBe(callsBefore);
            return;
          }
          settle(core, `s${i}`);
          const f = fleet(core);
          expect(f.inService.length).toBeGreaterThanOrEqual(1);
          expect(f.inService.length).toBeLessThanOrEqual(FLEET_MAX);
          expect(f).toMatchObject({ converged: true, jobId: null });
          expect(core.probe.outcome(id)?.state).toBe('confirmed');
        });
      }),
      { numRuns: 40 },
    );
  });
});

describe('queue support: steps fold under their capacity job', () => {
  it('every simulator step records the capacity job it advances, with a plain sentence', () => {
    const { core } = mkAws();
    reinforce(core, 'r');
    const jobId = core.probe.jobs().find((j) => j.operation === 'setCapacity')!.jobId;
    settle(core);
    const steps = stepsOfJob(core.view(), jobId);
    expect(steps.map((s) => s.text)).toEqual(['Fleet size set to 3', 'Fleet membership changed', 'An instance is warming up', 'An instance passed its health check']);
  });
});

describe('typed shortcuts', () => {
  it('"set desired capacity of <group> to N" builds the same command the card does, up or down', () => {
    const { core } = mkAws();
    const ctx = { view: core.view(), selection: [], group: () => [], playhead: 0 };
    expect(setDesiredCapacityShortcut.parse('Set desired capacity of the group to 1', ctx)).toEqual({ ok: true, command: { domain: 'aws', capability: 'set-desired-capacity', entityIds: [ID.asg], args: { desiredCapacity: 1 } } });
    expect(setDesiredCapacityShortcut.parse('set desired capacity of asg-barracks to 4', ctx)).toEqual({ ok: true, command: { domain: 'aws', capability: 'set-desired-capacity', entityIds: [ID.asg], args: { desiredCapacity: 4 } } });
    expect(setDesiredCapacityShortcut.parse('scale out barracks', ctx)).toBeNull();
  });
});
