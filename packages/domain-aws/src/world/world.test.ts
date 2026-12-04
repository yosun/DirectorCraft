/**
 * Stage 2, WORLD-B: modes, change sets, dependents and cost, approval and partial failure, the world capabilities, replay.
 * The Local simulator world (src/world/sandbox.ts, WORLD-A) is replaced by a tiny stand-in that returns one job per operation, so
 * these tests hold whatever state that stream is in: they test what this stream owns (routing, plans, approvals), not the simulator.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCore,
  createManualClock,
  createMemoryStore,
  type Core,
  type DomainRegistration,
  type EventStore,
  type Job,
  type RelationshipRegistration,
  type StateView,
} from '@directorcraft/core';
import { ID, OP, SRC } from '../ids';
import { registerAws, selectFleet, simulatorPending } from '../index';
import { selectMode } from './mode';
import { selectChangeSets, dependentsOf, planOf, itemOutcomes, storedChangeSet, latestProposed } from './plan';
import { approvalCapability, idleDevInstances, UPDATE_SCHEMAS } from './capabilities';
import { typeDef } from '../ontology';
import { clearLiveClient, setLiveClient, type BridgeClient } from '../live';
import { modeStatus } from './mode';

// A stand-in for the world backend: every operation becomes one job on the simulator adapter. A spec whose args say `fail` becomes a
// job the adapter refuses, so a change set can end partial. The discovery job is a read that confirms at once.
vi.mock('./sandbox', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sandbox')>();
  const confirm = (view: StateView, derive: (s: string) => string, n: number) => ({
    adapter: 'aws-sim',
    operation: 'advance',
    input: { observation: { source: 'aws-sim-health', eventId: derive(`stub${n}`), seq: (view.state.ledger.lastSeq['aws-sim-health'] ?? -1) + 1 + n, kind: 'target.health', payload: { targets: {} } } },
  });
  return {
    ...real,
    sandboxJob: (view: StateView, op: { operation: string; args: Record<string, unknown> }, derive: (s: string) => string, index = 0) =>
      op.args['fail'] ? { adapter: 'aws-sim', operation: 'refused', input: { operation: op.operation } } : { ...confirm(view, derive, index), input: { ...confirm(view, derive, index).input, stubFor: op.operation } },
    discoverJob: (view: StateView, _scope: unknown, derive: (s: string) => string) => confirm(view, derive, 0),
  };
});

// ------------------------------------------------------------------ a world with a bucket, a function, a role, a second group and dev instances
const E = (id: string, archetype: string, label: string, props: Record<string, unknown>) => ({ id, archetype, label, props: { cfnType: archetype, region: 'us-east-1', lifecycle: 'available', ...props } });
const EXTRA = [
  E('bucket-1', 'AWS::S3::Bucket', 'uploads', { monthlyCostUsd: 5, objectCount: 12 }),
  E('fn-1', 'AWS::Lambda::Function', 'resize-image', { monthlyCostUsd: 2, config: { MemorySize: 128 } }),
  E('role-1', 'AWS::IAM::Role', 'lambda-basic', {}),
  E('asg-2', 'AWS::AutoScaling::AutoScalingGroup', 'analytics-asg', { min: 0, max: 6, config: { DesiredCapacity: 2 } }),
  E('dev-1', 'AWS::EC2::Instance', 'dev-batch-1', { environment: 'dev', utilization: 0.01, monthlyCostUsd: 20 }),
  E('dev-2', 'AWS::EC2::Instance', 'dev-batch-2', { environment: 'dev', utilization: 0.02, monthlyCostUsd: 30 }),
  E('dev-busy', 'AWS::EC2::Instance', 'dev-busy', { environment: 'dev', utilization: 0.6, monthlyCostUsd: 30 }),
  E('prod-idle', 'AWS::EC2::Instance', 'prod-idle', { environment: 'prod', utilization: 0.01, monthlyCostUsd: 30 }),
];
const EDGES: [string, string, string][] = [
  ['triggers', 'bucket-1', 'fn-1'],
  ['assumes', 'fn-1', 'role-1'],
];

function withWorld(reg: DomainRegistration): DomainRegistration {
  const rels = [...(reg.relationships ?? [])];
  for (const type of new Set(EDGES.map((e) => e[0]))) {
    const seed = EDGES.filter((e) => e[0] === type).map(([t, from, to]) => ({ id: `${t}:${from}>${to}`, type: t, from, to }));
    const at = rels.findIndex((r) => r.type === type);
    if (at >= 0) rels[at] = { ...rels[at]!, seed: [...(rels[at]!.seed ?? []), ...seed] };
    else rels.push({ type, label: type, seed } as RelationshipRegistration);
  }
  return { ...reg, entities: [...(reg.entities ?? []), ...EXTRA], relationships: rels };
}

function mk(opts: { store?: EventStore; grants?: string[] } = {}) {
  const calls: Job[] = [];
  const reg = withWorld(registerAws());
  const registration = { ...reg, adapters: (reg.adapters ?? []).map((a) => ({ ...a, submit: (j: Job) => (calls.push(j), a.submit(j)) })) };
  const store = opts.store ?? createMemoryStore();
  const core = createCore({ registrations: [registration], clock: createManualClock(10), store, session: { actor: 'operator', grants: opts.grants ?? ['*'] } });
  return { core, calls, store };
}

let seq = 0;
/** Step the clock until the fleet has nothing left to do. */
const settleFleetForTests = (core: Core) => {
  for (let i = 0; i < 30 && simulatorPending(core.view()); i++) core.dispatch({ commandId: `settle-${++seq}`, domain: 'aws', capability: 'advance-simulator', entityIds: [], args: {}, origin: 'system' });
};
const send = (core: Core, capability: string, entityIds: string[] = [], args: unknown = {}) => core.dispatch({ commandId: `c${++seq}`, domain: 'aws', capability, entityIds, args, origin: 'command-card' });
const rejection = (r: ReturnType<Core['dispatch']>) => (r.ok ? null : r.rejection.reason);
const sets = (core: Core) => selectChangeSets(core.view());
const noJobs = (calls: Job[]) => calls.filter((c) => c.operation !== 'advance').length;

describe('modes', () => {
  it('a state with no mode is a sandbox, and a mode is authored by set-mode', () => {
    const { core } = mk();
    expect(selectMode(core.view())).toBe('sandbox');
    expect(send(core, 'set-mode', [], { mode: 'planning' }).ok).toBe(true);
    expect(selectMode(core.view())).toBe('planning');
    expect(rejection(send(core, 'set-mode', [], { mode: 'planning' }))).toMatch(/already in Planning/);
  });

  it('Live is selectable but cannot be entered: the reason is plain and nothing changes', () => {
    const { core } = mk();
    const before = core.probe.hash();
    expect(rejection(send(core, 'set-mode', [], { mode: 'live' }))).toMatch(/Live AWS is not available in this build.*not verified/);
    expect(core.probe.hash()).toBe(before);
    expect(selectMode(core.view())).toBe('sandbox');
  });

  it('entering Live needs the grant aws:live', () => {
    const { core } = mk({ grants: ['aws:capacity:write'] });
    const r = send(core, 'set-mode-live');
    expect(!r.ok && r.rejection.code).toBe('unauthorized');
    const granted = mk({ grants: ['aws:live'] });
    const g = send(granted.core, 'set-mode-live');
    expect(!g.ok && g.rejection.code).toBe('prerequisite_failed'); // the grant is there; the backend is not
  });

  it('planning: every mutating operation only creates a change set and submits zero jobs', () => {
    const { core, calls } = mk();
    send(core, 'set-mode', [], { mode: 'planning' });
    const before = calls.length;
    expect(send(core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 3 }).ok).toBe(true);
    expect(send(core, 'stop-instance', ['dev-1']).ok).toBe(true);
    expect(send(core, 'create-bucket', [], { name: 'plan-bucket', x: 20, y: 8 }).ok).toBe(true);
    expect(send(core, 'add-tag', ['fn-1'], { key: 'Team', value: 'media' }).ok).toBe(true);
    expect(calls.length).toBe(before);
    expect(core.probe.stats().jobsSubmitted).toBe(0);
    expect(sets(core).map((c) => [c.state, c.mode, c.items.map((i) => i.operation)])).toEqual([
      ['proposed', 'planning', ['set-desired-capacity']],
      ['proposed', 'planning', ['stop']],
      ['proposed', 'planning', ['create']],
      ['proposed', 'planning', ['update']],
    ]);
    expect(core.view().entities({ archetype: 's3-bucket' })).toEqual([]);
    expect(selectFleet(core.view())).toMatchObject({ requested: null, observedDesired: 2 });
  });

  it('planning cannot approve: it only proposes, and a rejected approval leaves the hash alone', () => {
    const { core } = mk();
    send(core, 'set-mode', [], { mode: 'planning' });
    send(core, 'stop-instance', ['dev-1']);
    const before = core.probe.hash();
    expect(rejection(send(core, 'approve-change-set'))).toMatch(/Planning mode only proposes/);
    expect(core.probe.hash()).toBe(before);
  });

  it('a change set proposed in Planning can be approved after switching to the sandbox', () => {
    const { core, calls } = mk();
    send(core, 'set-mode', [], { mode: 'planning' });
    send(core, 'stop-instance', ['dev-1']);
    send(core, 'set-mode', [], { mode: 'sandbox' });
    expect(send(core, 'approve-change-set').ok).toBe(true);
    expect(calls.filter((c) => c.operation === 'advance')).toHaveLength(1);
    expect(sets(core)[0]!.state).toBe('applied');
  });

  it('sandbox: a safe operation runs at once; a destructive one is never submitted without an approved change set', () => {
    const { core, calls } = mk();
    expect(send(core, 'stop-instance', ['dev-1']).ok).toBe(true);
    expect(calls.map((c) => c.operation)).toEqual(['advance']); // the stand-in world job: stop ran now
    const n = calls.length;
    // Terminate instance, Delete: destructive, so they only propose.
    expect(send(core, 'terminate-instance', [ID.unit1]).ok).toBe(true);
    expect(send(core, 'delete-resource', ['bucket-1']).ok).toBe(true);
    expect(calls.length).toBe(n);
    expect(core.probe.stats().jobsSubmitted).toBe(1);
    expect(core.probe.jobs().some((j) => j.operation === OP.setCapacity)).toBe(false);
    expect(sets(core).map((c) => [c.state, c.items[0]!.operation, c.items[0]!.destructive])).toEqual([
      ['proposed', 'terminate-instance', true],
      ['proposed', 'delete', true],
    ]);
  });
});

describe('change sets: the plan', () => {
  const planFor = (core: Core, operation: string, entityId: string, cfnType: string, args: Record<string, unknown> = {}) =>
    planOf(core.view(), [{ operation, cfnType, entityId, args, commandId: 'p' }], 'user', (s) => `p:${s}`).items[0]!;

  it('deleting a target group breaks the listener forward rule', () => {
    const { core } = mk();
    const item = planFor(core, 'delete', ID.targetGroup, 'AWS::ElasticLoadBalancingV2::TargetGroup');
    expect(item.dependents).toContainEqual({ entityId: ID.listener, label: 'Listener :443', impact: 'breaks', via: 'forwards to it' });
    expect(item).toMatchObject({ destructive: true, reversible: false, support: 'implemented' });
    expect(item.permissions).toContain('cloudformation:DeleteResource');
    expect(item.warnings).toContain('Cannot be undone.');
  });

  it('terminating an instance degrades its target group and its Auto Scaling group, and removes its monthly cost', () => {
    const { core } = mk();
    const item = planFor(core, 'terminate-instance', ID.unit1, 'AWS::EC2::Instance', { asg: ID.asg });
    expect(item.dependents.map((d) => [d.entityId, d.impact])).toEqual([[ID.asg, 'degrades'], [ID.targetGroup, 'degrades']].sort((a, b) => a[0]!.localeCompare(b[0]!)));
    expect(item.destructive).toBe(true);
    expect(item.permissions).toContain('autoscaling:TerminateInstanceInAutoScalingGroup');
    expect(item.costDeltaMonthlyUsd).toBeLessThanOrEqual(0);
  });

  it('deleting a subnet orphans the instances placed in it', () => {
    const { core } = mk();
    const item = planFor(core, 'delete', ID.subnetAPrivate, 'AWS::EC2::Subnet');
    expect(item.dependents).toContainEqual(expect.objectContaining({ entityId: ID.unit1, impact: 'orphans' }));
  });

  it('deleting an S3 bucket breaks the Lambda trigger that references it, warns when it is not empty, and credits its cost', () => {
    const { core } = mk();
    const item = planFor(core, 'delete', 'bucket-1', 'AWS::S3::Bucket');
    expect(item.dependents).toContainEqual({ entityId: 'fn-1', label: 'resize-image', impact: 'breaks', via: 'is triggered by it' });
    expect(item.warnings.join(' ')).toMatch(/not empty \(12 objects\)/);
    expect(item.costDeltaMonthlyUsd).toBe(-5);
  });

  it('deleting an IAM role breaks the functions that run as it', () => {
    const { core } = mk();
    expect(dependentsOf(core.view(), 'delete', 'role-1')).toEqual([{ entityId: 'fn-1', label: 'resize-image', impact: 'breaks', via: 'runs as it' }]);
  });

  it('stopping an instance only degrades what depends on it, and is reversible', () => {
    const { core } = mk();
    const item = planFor(core, 'stop', ID.unit1, 'AWS::EC2::Instance');
    expect(item.dependents.every((d) => d.impact === 'degrades')).toBe(true);
    expect(item).toMatchObject({ destructive: false, reversible: true });
    expect(item.warnings.join(' ')).toMatch(/the group may replace it as unhealthy/);
  });

  it('the last instance of a group is called out, and a group delete counts its members', () => {
    const { core } = mk();
    const k = mk();
    // remove one member so one is left
    send(k.core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 1 });
    for (let i = 0; i < 6; i++) send(k.core, 'advance-simulator');
    expect(planFor(k.core, 'terminate-instance', ID.unit1, 'AWS::EC2::Instance', { asg: ID.asg }).warnings.join(' ')).toMatch(/last instance in its Auto Scaling group/);
    expect(planFor(core, 'delete', ID.asg, 'AWS::AutoScaling::AutoScalingGroup').warnings.join(' ')).toMatch(/terminates its 2 instances/);
  });

  it('a change of desired capacity prices the instances it adds or removes', () => {
    const { core } = mk();
    const up = planFor(core, 'set-desired-capacity', 'asg-2', 'AWS::AutoScaling::AutoScalingGroup', { asg: 'asg-2', desiredCapacity: 5 });
    expect(up.costDeltaMonthlyUsd).toBeGreaterThan(0);
    const down = planFor(core, 'set-desired-capacity', 'asg-2', 'AWS::AutoScaling::AutoScalingGroup', { asg: 'asg-2', desiredCapacity: 0 });
    expect(down.costDeltaMonthlyUsd).toBeLessThan(0);
    expect(down.warnings.join(' ')).toMatch(/2 instances will be terminated/);
  });

  it('the plan is deterministic: the same specs on the same state give byte-identical plans', () => {
    const { core } = mk();
    const a = JSON.stringify(planFor(core, 'delete', 'bucket-1', 'AWS::S3::Bucket'));
    expect(JSON.stringify(planFor(core, 'delete', 'bucket-1', 'AWS::S3::Bucket'))).toBe(a);
  });

  it('a Multi-AZ loss is a warning on the database update', () => {
    const { core } = mk();
    const item = planFor(core, 'update', ID.rds, 'AWS::RDS::DBInstance', { MultiAZ: false });
    expect(item.warnings.join(' ')).toMatch(/Multi-AZ removes the standby/);
  });
});

describe('change sets: approval, rejection, partial failure', () => {
  it('approving a change set submits the jobs of its items and its state follows them', () => {
    const { core, calls } = mk();
    send(core, 'propose-change', [], { operations: [{ operation: 'stop', entityId: 'dev-1' }, { operation: 'stop', entityId: 'dev-2' }] });
    expect(sets(core)[0]).toMatchObject({ state: 'proposed', author: 'user' });
    expect(calls.length).toBe(0);
    const r = send(core, 'approve-change-set');
    expect(r.ok && r.outcome.state).toBe('confirmed');
    expect(calls).toHaveLength(2);
    const cs = sets(core)[0]!;
    expect(cs.state).toBe('applied');
    expect(itemOutcomes(core.view(), storedChangeSet(core.view(), cs.id)!).map((o) => o.state)).toEqual(['confirmed', 'confirmed']);
  });

  it('partial failure is reported per item and the change set reads partial', () => {
    const { core } = mk();
    send(core, 'propose-change', [], { operations: [{ operation: 'stop', entityId: 'dev-1' }, { operation: 'stop', entityId: 'dev-2', args: { fail: true } }] });
    const r = send(core, 'approve-change-set');
    expect(r.ok && r.outcome.state).toBe('failed');
    const cs = sets(core)[0]!;
    expect(cs.state).toBe('partial');
    const out = itemOutcomes(core.view(), storedChangeSet(core.view(), cs.id)!);
    expect(out.map((o) => o.state)).toEqual(['confirmed', 'failed']);
    expect(out[1]!.reason).toMatch(/unsupported simulator operation/);
  });

  it('every item failing reads failed', () => {
    const { core } = mk();
    send(core, 'propose-change', [], { operations: [{ operation: 'stop', entityId: 'dev-1', args: { fail: true } }] });
    send(core, 'approve-change-set');
    expect(sets(core)[0]!.state).toBe('failed');
  });

  it('a change set is decided once: approve twice, approve after reject, reject after approve are all refused with no change', () => {
    const { core } = mk();
    send(core, 'stop-instance', ['dev-1']); // runs now
    send(core, 'propose-change', [], { operations: [{ operation: 'stop', entityId: 'dev-2' }] });
    send(core, 'propose-change', [], { operations: [{ operation: 'start', entityId: 'dev-2' }] });
    const [first, second] = sets(core);
    expect(send(core, 'reject-change-set', [], { id: first!.id }).ok).toBe(true);
    expect(sets(core)[0]!.state).toBe('rejected');
    const hash = core.probe.hash();
    expect(rejection(send(core, 'approve-change-set', [], { id: first!.id }))).toMatch(/already rejected/);
    expect(send(core, 'approve-change-set', [], { id: second!.id }).ok).toBe(true);
    expect(rejection(send(core, 'approve-change-set', [], { id: second!.id }))).toMatch(/already applied/);
    expect(rejection(send(core, 'reject-change-set', [], { id: second!.id }))).toMatch(/already applied/);
    expect(rejection(send(core, 'approve-change-set', [], { id: 'nope' }))).toMatch(/does not exist/);
    expect(core.probe.hash()).not.toBe(hash); // the approval above did change state
    const h2 = core.probe.hash();
    expect(rejection(send(core, 'approve-change-set', [], { id: first!.id }))).toBeTruthy();
    expect(core.probe.hash()).toBe(h2);
  });

  it('a finished change set can be discarded; one still waiting cannot', () => {
    const { core } = mk();
    send(core, 'propose-change', [], { operations: [{ operation: 'stop', entityId: 'dev-1' }] });
    const id = latestProposed(core.view())!.id;
    expect(rejection(send(core, 'discard-change-set', [], { id }))).toMatch(/reject it first/);
    send(core, 'reject-change-set');
    expect(send(core, 'discard-change-set', [], { id }).ok).toBe(true);
    expect(sets(core)).toEqual([]);
  });

  it('an item whose resource is gone refuses the approval with a plain reason and changes nothing', () => {
    const { core } = mk();
    send(core, 'create-bucket', [], { name: 'scratch-bucket', x: 20, y: 8 });
    const id = core.view().entities({ archetype: 's3-bucket' })[0]!.id;
    send(core, 'delete-resource', [id]); // two change sets that delete the same bucket
    send(core, 'delete-resource', [id]);
    const [a, b] = sets(core);
    expect(send(core, 'approve-change-set', [], { id: a!.id }).ok).toBe(true);
    expect(core.view().entity(id)).toBeUndefined();
    const hash = core.probe.hash();
    expect(rejection(send(core, 'approve-change-set', [], { id: b!.id }))).toMatch(/no longer exists.*propose it again/);
    expect(core.probe.hash()).toBe(hash);
  });

  it('propose-change refuses an operation the ontology does not have, an unsupported one, and an unknown resource', () => {
    const { core } = mk();
    const before = core.probe.hash();
    expect(rejection(send(core, 'propose-change', [], { operations: [{ operation: 'explode', entityId: 'dev-1' }] }))).toMatch(/has no operation "explode"/);
    expect(rejection(send(core, 'propose-change', [], { operations: [{ operation: 'stop', entityId: 'ghost' }] }))).toMatch(/"ghost" does not exist/);
    expect(send(core, 'propose-change', [], { author: 'robot', operations: [{ operation: 'stop', entityId: 'dev-1' }] }).ok).toBe(false);
    expect(core.probe.hash()).toBe(before);
  });

  it('capacity changes are approved by the capability that needs aws:capacity:write', () => {
    const { core } = mk({ grants: ['aws:capacity:write'] });
    send(core, 'terminate-instance', [ID.unit1]);
    const cs = latestProposed(core.view())!;
    expect(approvalCapability(cs.items)).toBe('approve-capacity-change-set');
    expect(rejection(send(core, 'approve-change-set'))).toMatch(/Approve capacity change.*aws:capacity:write/);
    const restricted = mk({ grants: [] });
    const r = restricted.core.dispatch({ commandId: 'a', domain: 'aws', capability: 'approve-capacity-change-set', entityIds: [], args: {} });
    expect(!r.ok && r.rejection.code).toBe('unauthorized');
    expect(send(core, 'approve-capacity-change-set').ok).toBe(true);
  });

  it('Terminate instance: proposal, approval, then the fleet walks down from observations only', () => {
    const { core, calls } = mk();
    expect(send(core, 'terminate-instance', [ID.unit1]).ok).toBe(true);
    expect(calls.length).toBe(0);
    expect(selectFleet(core.view())).toMatchObject({ requested: null, observedDesired: 2 });
    expect(send(core, 'approve-capacity-change-set').ok).toBe(true);
    expect(calls.map((c) => c.operation)).toEqual([OP.setCapacity]);
    expect(calls[0]!.input).toEqual({ asg: ID.asg, size: 1, change: 'terminate', terminate: ID.unit1 });
    settleFleetForTests(core);
    expect(selectFleet(core.view())).toMatchObject({ inService: [ID.unit2], converged: true });
    expect(sets(core)[0]!.state).toBe('applied');
  });

  it('only one group size change at a time: a second approval waits, and one change set cannot carry two', () => {
    const { core } = mk();
    send(core, 'terminate-instance', [ID.unit1]);
    send(core, 'terminate-instance', [ID.unit2]);
    expect(send(core, 'approve-capacity-change-set', [], { id: sets(core)[0]!.id }).ok).toBe(true);
    expect(rejection(send(core, 'approve-capacity-change-set', [], { id: sets(core)[1]!.id }))).toMatch(/already (requested|running): wait until it finishes/);
    const k = mk();
    send(k.core, 'propose-change', [], { operations: [{ operation: 'terminate-instance', entityId: ID.unit1 }, { operation: 'terminate-instance', entityId: ID.unit2 }] });
    expect(rejection(send(k.core, 'approve-capacity-change-set'))).toMatch(/only one group size change at a time/);
  });
});

describe('Set desired capacity', () => {
  it('up and down on the original group: the job is {asg, size, change}, observed desired follows the observations', () => {
    const { core, calls } = mk();
    expect(send(core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 3 }).ok).toBe(true);
    expect(calls[0]!.input).toEqual({ asg: ID.asg, size: 3, change: 'set-desired-capacity' });
    settleFleetForTests(core);
    expect(selectFleet(core.view())).toMatchObject({ observedDesired: 3, objective: '3 of 3 ready', converged: true, change: null });
    expect(send(core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 1 }).ok).toBe(true); // lowering is not destructive: it runs now
    settleFleetForTests(core);
    expect(selectFleet(core.view())).toMatchObject({ observedDesired: 1, inService: [ID.unit1], converged: true });
  });

  it('on a second group: its own bounds decide, and the job carries its id', () => {
    const { core, calls } = mk();
    const r = send(core, 'set-desired-capacity', ['asg-2'], { desiredCapacity: 5 });
    expect(r.ok).toBe(true);
    expect(calls.at(-1)!.input).toEqual({ asg: 'asg-2', size: 5, change: 'set-desired-capacity' });
    const k = mk();
    expect(rejection(send(k.core, 'set-desired-capacity', ['asg-2'], { desiredCapacity: 7 }))).toMatch(/minimum size is 0 and its maximum size is 6/);
    expect(rejection(send(k.core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 0 }))).toMatch(/minimum size is 1 and its maximum size is 4/);
    expect(rejection(send(k.core, 'set-desired-capacity', ['asg-2'], { desiredCapacity: 2 }))).toMatch(/already has a desired capacity of 2/);
    expect(k.core.probe.stats().jobsSubmitted).toBe(0);
  });

  it('only a group can take it, and one at a time', () => {
    const { core } = mk();
    expect(rejection(send(core, 'set-desired-capacity', [ID.unit1], { desiredCapacity: 3 }))).toMatch(/cannot take/);
    send(core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 3 });
    expect(rejection(send(core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 4 }))).toMatch(/already (requested|running): wait until it finishes/);
  });

  it('the legacy reinforce payload still dispatches and replays to the same state', () => {
    const { core, store } = mk();
    send(core, 'reinforce', [ID.asg], { size: 3 });
    settleFleetForTests(core);
    const hash = core.probe.hash();
    const again = mk({ store });
    expect(again.core.probe.hash()).toBe(hash);
    expect(again.calls).toEqual([]);
  });
});

describe('world capabilities', () => {
  it('discover-account runs in every mode (it is a read), is labelled simulated, and takes optional regions', () => {
    const { core } = mk();
    send(core, 'set-mode', [], { mode: 'planning' });
    expect(send(core, 'discover-account', [], { regions: ['us-east-1'] }).ok).toBe(true);
    expect(core.probe.outcome(core.probe.jobs()[0]!.commandId)).toMatchObject({ source: 'Local simulator (simulated)' });
  });

  it('add-tag takes any mix of taggable resources; start and stop only instances, in the right lifecycle', () => {
    const { core } = mk();
    expect(send(core, 'add-tag', ['fn-1', 'bucket-1', 'dev-1'], { key: 'Team', value: 'media' }).ok).toBe(true);
    expect(rejection(send(core, 'add-tag', ['fn-1', ID.region], { key: 'Team', value: 'x' }))).toMatch(/cannot be tagged/);
    expect(rejection(send(core, 'stop-instance', ['dev-1', 'fn-1']))).toMatch(/cannot take/);
    expect(rejection(send(core, 'start-instance', ['dev-1']))).toMatch(/only a stopped instance can be started/);
    expect(send(core, 'stop-instance', ['dev-1', 'dev-2']).ok).toBe(true);
  });

  it('update-resource validates against the ontology and says what is wrong in plain words', () => {
    const { core } = mk();
    expect(rejection(send(core, 'update-resource', ['fn-1'], { changes: { MemorySize: 64 } }))).toMatch(/at least 128 MB/);
    expect(rejection(send(core, 'update-resource', ['fn-1'], { changes: { Role: 'x' } }))).toMatch(/Role cannot be changed on a lambda function/);
    expect(rejection(send(core, 'update-resource', ['fn-1'], { changes: { MemorySize: 128 } }))).toMatch(/Nothing to change/);
    expect(rejection(send(core, 'update-resource', ['asg-2'], { changes: { MinSize: 9 } }))).toMatch(/minimum size 9 cannot be larger than the maximum size 6/);
    expect(rejection(send(core, 'update-resource', [ID.region], { changes: {} }))).toMatch(/no settings that can be changed/);
    expect(send(core, 'update-resource', ['fn-1'], { changes: { MemorySize: 512, Timeout: 30 } }).ok).toBe(true);
  });

  it('every property an update form offers is an updatable property of its ontology type', () => {
    for (const [cfn, schema] of Object.entries(UPDATE_SCHEMAS)) {
      const allowed = typeDef(cfn)!.updatableProps;
      for (const key of Object.keys(schema.shape)) expect(allowed, `${cfn}.${key}`).toContain(key);
    }
  });

  it('connect-s3-trigger takes a bucket and a function; register-target a target group and an instance', () => {
    const { core } = mk();
    expect(rejection(send(core, 'connect-s3-trigger', ['bucket-1', 'fn-1']))).toMatch(/already sends events/);
    expect(rejection(send(core, 'connect-s3-trigger', ['bucket-1', 'dev-1']))).toMatch(/cannot take/);
    expect(rejection(send(core, 'register-target', [ID.targetGroup, ID.unit1]))).toMatch(/already routes traffic/);
    expect(send(core, 'register-target', [ID.targetGroup, 'dev-1']).ok).toBe(true);
  });

  it('invoke-lambda validates the test event and runs in the sandbox, not in Planning', () => {
    const { core, calls } = mk();
    expect(rejection(send(core, 'invoke-lambda', ['fn-1'], { payload: '{not json' }))).toMatch(/valid JSON/);
    expect(send(core, 'invoke-lambda', ['fn-1'], { payload: '{"k":1}' }).ok).toBe(true);
    expect(calls).toHaveLength(1);
    send(core, 'set-mode', [], { mode: 'planning' });
    send(core, 'invoke-lambda', ['fn-1'], { payload: '{}' });
    expect(calls).toHaveLength(1);
  });

  it('create-resource refuses a name that is taken and a type the palette does not offer', () => {
    const { core } = mk();
    expect(rejection(send(core, 'create-resource', [], { cfnType: 'AWS::EC2::Instance', name: 'dev-batch-1', x: 9, y: 3.5 }))).toBeTruthy();
    expect(rejection(send(core, 'create-resource', [], { cfnType: 'AWS::SQS::Queue', name: 'q', x: 9, y: 3.5 }))).toBeTruthy();
  });

  it('the cost agent proposes stopping the idle dev instances, marks them, and waits for a person', () => {
    const { core, calls } = mk();
    expect(idleDevInstances(core.view()).map((e) => e.id)).toEqual(['dev-1', 'dev-2']);
    expect(send(core, 'agent-propose-savings').ok).toBe(true);
    expect(calls).toEqual([]);
    const cs = sets(core)[0]!;
    expect(cs).toMatchObject({ author: 'agent:cost-optimizer', state: 'proposed' });
    expect(cs.items.map((i) => i.entityId)).toEqual(['dev-1', 'dev-2']);
    expect(cs.totalCostDeltaMonthlyUsd).toBe(-50);
    expect(core.view().entity('dev-1')!.props['agent']).toBe('cost-optimizer');
    expect(core.view().entity('dev-busy')!.props['agent']).toBeUndefined();
    // the person rejects it: the agent's mark goes away and nothing ran
    send(core, 'reject-change-set');
    expect(core.view().entity('dev-1')!.props['agent']).toBe('');
    expect(calls).toEqual([]);
  });

  it('the cost agent runs only in the sandbox, and only when there is something idle', () => {
    const { core } = mk();
    send(core, 'set-mode', [], { mode: 'planning' });
    expect(rejection(send(core, 'agent-propose-savings'))).toMatch(/sandbox only/);
    expect(sets(core)).toEqual([]);
  });

  it('an agent change set is approved like any other and its stops run', () => {
    const { core, calls } = mk();
    send(core, 'agent-propose-savings');
    expect(send(core, 'approve-change-set').ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(sets(core)[0]!.state).toBe('applied');
  });
});

describe('replay', () => {
  it('a journal with discovery, change sets, a mode switch and an approval replays to the same state with zero adapter calls', () => {
    const first = mk();
    send(first.core, 'discover-account');
    send(first.core, 'set-mode', [], { mode: 'planning' });
    send(first.core, 'stop-instance', ['dev-1']);
    send(first.core, 'set-mode', [], { mode: 'sandbox' });
    send(first.core, 'approve-change-set');
    send(first.core, 'agent-propose-savings');
    send(first.core, 'terminate-instance', [ID.unit1]);
    const hash = first.core.probe.hash();
    expect(first.calls.length).toBeGreaterThan(0);
    const replayed = mk({ store: first.store });
    expect(replayed.calls).toEqual([]);
    expect(replayed.core.probe.hash()).toBe(hash);
    expect(selectChangeSets(replayed.core.view()).map((c) => c.state)).toEqual(selectChangeSets(first.core.view()).map((c) => c.state));
    expect(selectMode(replayed.core.view())).toBe('sandbox');
  });

  it('the same command id sent again is an idempotent replay, not a second change set', () => {
    const { core } = mk();
    const a = core.dispatch({ commandId: 'same', domain: 'aws', capability: 'terminate-instance', entityIds: [ID.unit1], args: {}, origin: 'command-card' });
    const b = core.dispatch({ commandId: 'same', domain: 'aws', capability: 'terminate-instance', entityIds: [ID.unit1], args: {}, origin: 'command-card' });
    expect(a.ok && b.ok && b.replayed).toBe(true);
    expect(sets(core)).toHaveLength(1);
  });
});

describe('Live mode', () => {
  afterEach(() => clearLiveClient());
  const PLAN = 'a'.repeat(64);
  const goLive = (core: Core) => {
    setLiveClient({} as BridgeClient); // a bridge token was pasted: the session has a client (nothing is called in these tests)
    return send(core, 'set-mode-live');
  };

  it('without a bridge Live cannot be entered; with one it can, and it is still labelled not verified', () => {
    const { core } = mk();
    expect(rejection(send(core, 'set-mode-live'))).toMatch(/Live AWS is not available in this build.*no bridge.*not verified/);
    expect(goLive(core).ok).toBe(true);
    expect(selectMode(core.view())).toBe('live');
    expect(modeStatus(core.view())).toMatchObject({ mode: 'live', sourceLabel: 'Live AWS: not verified', verified: false, unavailable: {} });
  });

  it('plan then approve for everything: even a safe change only proposes, and nothing is submitted', () => {
    const { core, calls } = mk();
    goLive(core);
    expect(send(core, 'set-desired-capacity', [ID.asg], { desiredCapacity: 3 }).ok).toBe(true);
    expect(send(core, 'stop-instance', ['dev-1']).ok).toBe(true);
    expect(calls).toEqual([]);
    expect(sets(core).map((c) => [c.mode, c.state])).toEqual([['live', 'proposed'], ['live', 'proposed']]);
  });

  it('approving needs the bridge plan hash, and a destructive item needs its name typed; then one Live job per item names the plan', () => {
    const { core, calls } = mk({ grants: ['*'] });
    goLive(core);
    send(core, 'delete-resource', ['bucket-1']);
    const id = sets(core)[0]!.id;
    const before = core.probe.hash();
    expect(rejection(send(core, 'approve-change-set', [], { id }))).toMatch(/Plan this change set with the bridge first/);
    expect(rejection(send(core, 'approve-change-set', [], { id, planHash: PLAN }))).toMatch(/type the resource name "uploads"/);
    expect(rejection(send(core, 'approve-change-set', [], { id, planHash: PLAN, confirmName: 'uploads-2' }))).toMatch(/type the resource name "uploads"/);
    expect(rejection(send(core, 'approve-change-set', [], { id, planHash: 'nope', confirmName: 'uploads' }))).toBeTruthy();
    expect(core.probe.hash()).toBe(before);
    expect(calls).toEqual([]);
    const r = send(core, 'approve-change-set', [], { id, planHash: PLAN, confirmName: 'uploads' });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ adapter: 'aws-live', operation: 'apply', input: { mode: 'live', planHash: PLAN, itemId: sets(core)[0]!.items[0]!.id, confirmName: 'uploads' } });
    // the Live adapter answers later (it is asynchronous); until then the change set is applying, and the label says what it is
    expect(sets(core)[0]!.state).toBe('applying');
    expect(r.ok && r.outcome.source).toBe('Live AWS: not verified');
  });

  it('a change set proposed in the sandbox is not applied to real AWS: propose it again in Live', () => {
    const { core } = mk();
    send(core, 'terminate-instance', [ID.unit1]);
    goLive(core);
    expect(rejection(send(core, 'approve-capacity-change-set', [], { planHash: PLAN, confirmName: 'EC2 unit 1' }))).toMatch(/proposed in Sandbox mode: propose it again in Live mode/);
  });
});
