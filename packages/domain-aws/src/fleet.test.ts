import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '@directorcraft/core';
import { KIND, ID, ORIGINAL_UNITS, SRC } from './ids';
import { selectFleet, simulatorPending } from './index';
import { mkAws, reinforce, tick } from './testkit';

const fleet = (core: ReturnType<typeof mkAws>['core']) => selectFleet(core.view());
const desiredObs = (n: number, seq = 1) => ({ source: SRC.fleet, eventId: `d${seq}`, seq, kind: KIND.desired, payload: { desired: n } });
const membersObs = (members: string[], seq = 1) => ({ source: SRC.membership, eventId: `m${seq}`, seq, kind: KIND.membership, payload: { asg: ID.asg, members, placements: { u3: ID.subnetAPrivate } } });
const healthObs = (targets: Record<string, string>, seq = 1) => ({ source: SRC.health, eventId: `h${seq}`, seq, kind: KIND.health, payload: { targets } });

describe('seeded Local simulator baseline', () => {
  it('starts with desired 2, two in service, two healthy', () => {
    const { core } = mkAws();
    expect(fleet(core)).toMatchObject({ requested: null, observedDesired: 2, inService: [ID.unit1, ID.unit2], ready: [ID.unit1, ID.unit2], objective: '2 of 2 ready', converged: true, objectiveActive: false });
    expect(simulatorPending(core.view())).toBe(false);
  });
});

describe('Reinforce to 3 (R-a)', () => {
  it('submits ONE capacity write; requested 3 is shown separately from observed desired 2', () => {
    const { core, capacityWrites } = mkAws();
    const r = reinforce(core, 'r1');
    expect(r.ok && r.outcome).toMatchObject({ state: 'running', source: 'Local simulator' });
    expect(capacityWrites().length).toBe(1);
    expect(capacityWrites()[0]!.input).toEqual({ asg: ID.asg, size: 3 });
    expect(fleet(core)).toMatchObject({ requested: 3, observedDesired: 2, inService: [ID.unit1, ID.unit2], objective: '2 healthy of 3 requested, 2 in service', converged: false, jobState: 'running', objectiveActive: true });
    // the command never wrote observed desired
    expect((core.getState().domain['aws'] as { observedDesired: number }).observedDesired).toBe(2);
  });

  it('walks desired -> in-service -> warming -> healthy by single steps; job confirms only when all three counts are 3', () => {
    const { core } = mkAws();
    reinforce(core, 'r1');

    expect(tick(core, 't1').ok).toBe(true);
    expect(fleet(core)).toMatchObject({ requested: 3, observedDesired: 3, inService: [ID.unit1, ID.unit2], objective: '2 healthy of 3 requested, 2 in service', jobState: 'running' });

    expect(tick(core, 't2').ok).toBe(true);
    const f2 = fleet(core);
    expect(f2.inService).toEqual([ID.unit1, ID.unit2, 't2:unit']); // id derived from the advancing command id
    expect(f2.ready).toEqual([ID.unit1, ID.unit2]);
    expect(f2.objective).toBe('2 of 3 ready'); // three in service, two healthy
    expect(f2.jobState).toBe('running');
    expect(core.view().entity('t2:unit')).toMatchObject({ archetype: 'ec2-unit', props: { weight: 1, parentService: 'Amazon EC2' } });
    expect(core.view().edges({ type: 'routes-to', from: ID.targetGroup, to: 't2:unit' }).length).toBe(1);

    expect(tick(core, 't3').ok).toBe(true); // third target warming up
    expect(fleet(core)).toMatchObject({ objective: '2 of 3 ready', jobState: 'running' });

    expect(tick(core, 't4').ok).toBe(true);
    expect(fleet(core)).toMatchObject({ requested: null, observedDesired: 3, objective: '3 of 3 ready', converged: true, jobState: null });
    expect(core.probe.outcome('r1')).toMatchObject({ state: 'confirmed', source: 'Local simulator' });

    const again = tick(core, 't5'); // nothing left to advance
    expect(!again.ok && again.rejection.reason).toMatch(/nothing to advance/);
  });

  it('rejects above the fleet maximum (4), below 1 and non-integers with an explanation, with no side effects', () => {
    const { core, calls } = mkAws();
    const before = core.probe.hash();
    for (const [i, size] of [5, 0, 2.5].entries()) {
      const r = reinforce(core, `bad${i}`, { size });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.rejection.code).toBe('invalid_args');
    }
    const r5 = reinforce(core, 'bad-max', { size: 5 });
    expect(!r5.ok && (r5.rejection.issues ?? []).join(' ')).toMatch(/fleet maximum is 4/);
    expect(core.probe.hash()).toBe(before);
    expect(calls.length).toBe(0);
  });

  it('handles requested == observed, below observed, and a second request while one is open', () => {
    const { core, calls } = mkAws();
    const same = reinforce(core, 'same', { size: 2 });
    expect(!same.ok && same.rejection.reason).toMatch(/already at 2/);
    const below = reinforce(core, 'below', { size: 1 });
    expect(!below.ok && below.rejection.reason).toMatch(/adds units/);
    expect(calls.length).toBe(0);
    expect(reinforce(core, 'r1').ok).toBe(true);
    const second = reinforce(core, 'r2', { size: 4 });
    expect(!second.ok && second.rejection.reason).toMatch(/already running/);
    expect(calls.length).toBe(1);
  });

  it('defaults to size 3 when the card sends no args; click, typed and sdk payloads are equal', () => {
    const { core } = mkAws();
    reinforce(core, 'a', undefined, 'command-card');
    const a = core.getState().ledger.commands['a']!.canonical;
    const b = mkAws();
    reinforce(b.core, 'b', { size: 3 }, 'typed');
    expect(b.core.getState().ledger.commands['b']!.canonical).toBe(a);
  });

  it('can reinforce to 4 (maximum)', () => {
    const { core } = mkAws();
    expect(reinforce(core, 'r4', { size: 4 }).ok).toBe(true);
    expect(fleet(core).requested).toBe(4);
  });
});

describe('authorization (R-k)', () => {
  it('an actor without aws:capacity:write is denied before any job or adapter call', () => {
    const { core, calls } = mkAws({ session: { actor: 'guest', grants: ['aws:read'] } });
    const before = core.probe.hash();
    const r = reinforce(core, 'r1');
    expect(!r.ok && r.rejection.code).toBe('unauthorized');
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.jobs().length).toBe(0);
    expect(calls.length).toBe(0);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    core.setSession({ actor: 'operator', grants: ['aws:capacity:write'] });
    expect(reinforce(core, 'r2').ok).toBe(true);
    expect(calls.length).toBe(1);
  });
});

describe('three independent observations (T-153, T-196)', () => {
  const start = () => {
    const k = mkAws();
    reinforce(k.core, 'r1');
    return k;
  };

  it('fleet desired size alone changes only the observed desired', () => {
    const { core } = start();
    expect(core.ingest(desiredObs(3)).status).toBe('applied');
    expect(fleet(core)).toMatchObject({ observedDesired: 3, inService: [ID.unit1, ID.unit2], ready: [ID.unit1, ID.unit2], jobState: 'running' });
  });

  it('in-service membership alone changes only membership (new unit rolls out, health unknown)', () => {
    const { core } = start();
    expect(core.ingest(membersObs([ID.unit1, ID.unit2, 'u3'])).status).toBe('applied');
    expect(fleet(core)).toMatchObject({ observedDesired: 2, inService: [ID.unit1, ID.unit2, 'u3'], ready: [ID.unit1, ID.unit2], objective: '2 of 3 ready' });
    expect(core.view().entity('u3')?.archetype).toBe('ec2-unit');
  });

  it('target health alone changes only health; a healthy target that is not in service is not ready', () => {
    const { core } = start();
    expect(core.ingest(healthObs({ u3: 'healthy' })).status).toBe('applied');
    expect(fleet(core)).toMatchObject({ observedDesired: 2, inService: [ID.unit1, ID.unit2], healthy: [ID.unit1, ID.unit2, 'u3'], ready: [ID.unit1, ID.unit2] });
    core.ingest(healthObs({ [ID.unit2]: 'unhealthy' }, 2));
    expect(fleet(core).ready).toEqual([ID.unit1]);
    expect(fleet(core).objective).toBe('1 healthy of 3 requested, 2 in service');
  });

  it('readiness and job confirmation are the same for any delivery order across sources', () => {
    const orders = fc.shuffledSubarray(['desired', 'membership', 'health'], { minLength: 3, maxLength: 3 });
    fc.assert(
      fc.property(orders, (order) => {
        const { core } = start();
        for (const which of order) {
          if (which === 'desired') core.ingest(desiredObs(3));
          if (which === 'membership') core.ingest(membersObs([ID.unit1, ID.unit2, 'u3']));
          if (which === 'health') {
            core.ingest(healthObs({ u3: 'initial' }, 1));
            core.ingest(healthObs({ u3: 'healthy' }, 2));
          }
        }
        const f = fleet(core);
        expect(f).toMatchObject({ objective: '3 of 3 ready', converged: true, observedDesired: 3 });
        expect(core.probe.outcome('r1')?.state).toBe('confirmed');
      }),
      { numRuns: 30 },
    );
  });

  it('job is not confirmed until desired, in-service and healthy all equal the request', () => {
    const { core } = start();
    core.ingest(desiredObs(3));
    core.ingest(membersObs([ID.unit1, ID.unit2, 'u3']));
    expect(core.probe.outcome('r1')?.state).toBe('running');
    core.ingest(healthObs({ u3: 'initial' }));
    expect(core.probe.outcome('r1')?.state).toBe('running');
    core.ingest(healthObs({ u3: 'healthy' }, 2));
    expect(core.probe.outcome('r1')?.state).toBe('confirmed');
  });

  it('exactly once by (source, eventId); stale seq is journaled and not projected', () => {
    const { core } = start();
    core.ingest(healthObs({ [ID.unit1]: 'unhealthy' }, 2));
    const hash = core.probe.hash();
    expect(core.ingest(healthObs({ [ID.unit1]: 'unhealthy' }, 2)).status).toBe('duplicate');
    expect(core.probe.hash()).toBe(hash);
    const stale = core.ingest({ ...healthObs({ [ID.unit1]: 'healthy' }, 1), eventId: 'old' });
    expect(stale.status).toBe('stale');
    expect(core.probe.hash()).toBe(hash);
    expect(core.probe.journal().some((e) => e.kind === 'observation.stale')).toBe(true);
    expect(fleet(core).ready).toEqual([ID.unit2]);
  });

  it('the three kinds use three distinct registered sources with independent seq counters', () => {
    const { core } = start();
    expect(core.ingest(desiredObs(3, 1)).status).toBe('applied');
    expect(core.ingest(membersObs([ID.unit1, ID.unit2, 'u3'], 1)).status).toBe('applied'); // seq 1 again, other source: not stale
    expect(core.ingest({ source: 'unknown-src', eventId: 'x', seq: 1, kind: KIND.desired, payload: { desired: 1 } }).status).toBe('unverified_source');
  });

  it('membership change comes from edges: dropping a member removes member-of and routes-to edges', () => {
    const { core } = start();
    core.ingest(membersObs([ID.unit1, ID.unit2, 'u3']));
    expect(core.view().edges({ type: 'member-of', to: ID.asg }).length).toBe(3);
    core.ingest(membersObs([ID.unit1, ID.unit2], 2));
    expect(fleet(core).inService).toEqual([ID.unit1, ID.unit2]);
    expect(core.view().edges({ type: 'routes-to', to: 'u3' }).length).toBe(0);
  });

  it('a membership observation over the fleet maximum (5 units) is invalid and applies nothing', () => {
    const { core } = start();
    const hash = core.probe.hash();
    const r = core.ingest(membersObs([ID.unit1, ID.unit2, 'u3', 'u4', 'u5']));
    expect(r.status).toBe('invalid');
    expect(r.reason).toMatch(/fleet maximum is 4/);
    expect(core.probe.hash()).toBe(hash);
  });
});

describe('replay and groups (INV-014, T-154, T-155)', () => {
  it('replay and reload issue zero capacity writes and reproduce state; original units are untouched', () => {
    const store = createMemoryStore();
    const live = mkAws({ store });
    reinforce(live.core, 'r1');
    for (const id of ['t1', 't2', 't3', 't4']) tick(live.core, id);
    expect(live.capacityWrites().length).toBe(1);
    const fullHash = live.core.probe.fullHash();

    const liveCalls = live.calls.length; // 1 capacity write + 4 simulator ticks
    expect(liveCalls).toBe(5);
    expect(live.core.replay()).toBe(fullHash);
    expect(live.calls.length).toBe(liveCalls); // replay made no adapter call
    expect(live.capacityWrites().length).toBe(1);

    const restored = mkAws({ store });
    expect(restored.core.probe.fullHash()).toBe(fullHash);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(restored.calls.length).toBe(0);
    expect(restored.capacityWrites().length).toBe(0);
    expect(selectFleet(restored.core.view())).toMatchObject({ objective: '3 of 3 ready', observedDesired: 3 });

    // re-sending the journal's observations after reload is a no-op, and re-sending the command does not write again
    const obs = restored.core.probe.journal().filter((e) => e.kind === 'observation.applied');
    expect(obs.length).toBe(4);
    for (const e of obs) if (e.kind === 'observation.applied') expect(restored.core.ingest(e.observation).status).toBe('duplicate');
    reinforce(restored.core, 'r1');
    expect(restored.capacityWrites().length).toBe(0);

    // group 1 saved the two original IDs (view state): they still exist, unchanged, next to the new unit
    for (const id of ORIGINAL_UNITS) expect(restored.core.view().entity(id)?.archetype).toBe('ec2-unit');
    expect(restored.core.view().entities({ archetype: 'ec2-unit' }).map((e) => e.id).sort()).toEqual([ID.unit1, ID.unit2, 't2:unit']);
  });

  it('two independent runs of the same commands give identical hashes (no random ids)', () => {
    const run = () => {
      const k = mkAws();
      reinforce(k.core, 'r1');
      for (const id of ['t1', 't2', 't3', 't4']) tick(k.core, id);
      return k.core.probe.fullHash();
    };
    expect(run()).toBe(run());
  });
});
