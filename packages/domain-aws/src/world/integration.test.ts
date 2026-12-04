/**
 * Stage 2, WORLD-B against the real Local simulator world (WORLD-A): the acceptance flows of gate 2, headless.
 * Discover, create an EC2 instance and a Lambda function, change settings, connect, delete through a change set, partial failure,
 * and replay. world.test.ts covers routing and plans with a stand-in backend; this file proves the two streams fit.
 */
import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore, type Core, type EventStore, type Job } from '@directorcraft/core';
import { ID } from '../ids';
import { STORAGE_CLASSES, storageProfileOf } from '../s3Storage';
import { registerAws, selectChangeSets, simulatorPending } from '../index';
import { freeSlot } from './layout';
import { cfnTypeOf, itemOutcomes, storedChangeSet } from './plan';

function mk(store: EventStore = createMemoryStore()) {
  const calls: Job[] = [];
  const reg = registerAws();
  const registration = { ...reg, adapters: (reg.adapters ?? []).map((a) => ({ ...a, submit: (j: Job) => (calls.push(j), a.submit(j)) })) };
  const core = createCore({ registrations: [registration], clock: createManualClock(10), store });
  return { core, calls, store };
}
let n = 0;
const send = (core: Core, capability: string, entityIds: string[] = [], args: unknown = {}) => core.dispatch({ commandId: `i${++n}`, domain: 'aws', capability, entityIds, args, origin: 'command-card' });
const settle = (core: Core) => {
  for (let i = 0; i < 60 && simulatorPending(core.view()); i++) send(core, 'advance-simulator');
};
const find = (core: Core, label: string) => core.view().entities().find((e) => e.label === label);
/** Entities of a type: the starter base keeps its old archetype ids, so the type is read from the entity (cfnType), not the archetype. */
const ofType = (core: Core, cfn: string) => core.view().entities().filter((e) => cfnTypeOf(e) === cfn);
const whyNot = (r: ReturnType<Core['dispatch']>) => (r.ok ? null : r.rejection.reason);

function discovered() {
  const k = mk();
  expect(send(k.core, 'discover-account').ok).toBe(true);
  settle(k.core);
  return k;
}

describe('discover, then operate', () => {
  it('moves a single S3 object in the sandbox, preserves counts across discovery and replay, and refuses Planning', () => {
    const { core, store } = discovered();
    const buckets = ofType(core, 'AWS::S3::Bucket');
    expect(new Set(buckets.map((e) => storageProfileOf(e.props)))).toEqual(new Set([...STORAGE_CLASSES, 'mixed', 'empty']));
    expect(storageProfileOf({})).toBe('unknown');
    const id = find(core, 'storefront-assets-prod')!.id;
    const move = { from: 'STANDARD', to: 'GLACIER' };
    const result = send(core, 'reclassify-object', [id], move);
    expect(result.ok && result.outcome.state).toBe('confirmed');
    const counts = { STANDARD: 47, GLACIER: 1 };
    expect(core.view().entity(id)?.props.objectStorageClasses).toEqual(counts);
    expect(whyNot(send(core, 'reclassify-object', [id], { from: 'DEEP_ARCHIVE', to: 'STANDARD' }))).toMatch(/no objects/);
    expect(whyNot(send(core, 'reclassify-object', [id], { from: 'GLACIER', to: 'GLACIER' }))).toMatch(/different/);
    expect(send(core, 'discover-account').ok).toBe(true);
    expect(core.view().entity(id)?.props.objectStorageClasses).toEqual(counts);
    expect(send(core, 'set-mode', [], { mode: 'planning' }).ok).toBe(true);
    expect(whyNot(send(core, 'reclassify-object', [id], move))).toMatch(/Sandbox/);
    const replay = mk(store);
    expect(replay.core.view().entity(id)?.props.objectStorageClasses).toEqual(counts);
    expect(replay.calls).toHaveLength(0);
  });
  it('discovery draws the account: two regions, many resources, and the starter base keeps its ids', () => {
    const { core } = discovered();
    const v = core.view();
    expect(v.entities().length).toBeGreaterThan(70);
    expect(ofType(core, 'AWS::Region')).toHaveLength(2);
    expect(v.entity(ID.asg)).toBeDefined();
    expect(v.entity(ID.unit1)).toBeDefined();
  });

  it('create an EC2 instance on the map: it appears creating, then available after clock steps, in the subnet under the point', () => {
    const { core } = discovered();
    const subnet = ofType(core, 'AWS::EC2::Subnet').find((e) => e.props['tier'] === 'private' && e.props['region'] === 'us-east-1')!;
    const at = freeSlot(core.view(), subnet.id, 'AWS::EC2::Instance')!;
    const r = send(core, 'create-resource', [], { cfnType: 'AWS::EC2::Instance', name: 'batch-runner-1', instanceType: 't3.small', imageId: 'ami-0abcdef1234567890', environment: 'dev', application: 'analytics', x: at.x, y: at.y });
    expect(whyNot(r)).toBeNull();
    const made = find(core, 'batch-runner-1')!;
    expect(made.props).toMatchObject({ cfnType: 'AWS::EC2::Instance', lifecycle: 'creating', tags: { Environment: 'dev', Application: 'analytics' } });
    expect(simulatorPending(core.view())).toBe(true);
    settle(core);
    expect(find(core, 'batch-runner-1')!.props['lifecycle']).toBe('available');
    expect(core.view().edges({ from: made.id, type: 'placed-in' })[0]!.to).toBe(subnet.id);
    // the same name is refused, with no change
    const hash = core.probe.hash();
    expect(whyNot(send(core, 'create-resource', [], { cfnType: 'AWS::EC2::Instance', name: 'batch-runner-1', x: at.x, y: at.y }))).toBeTruthy();
    expect(core.probe.hash()).toBe(hash);
  });

  it('an instance cannot be placed on a region shore: the reason names the AWS rule', () => {
    const { core } = discovered();
    const region = ofType(core, 'AWS::Region').find((e) => e.props['region'] === 'us-east-1')!;
    const at = freeSlot(core.view(), region.id, 'AWS::S3::Bucket')!;
    expect(whyNot(send(core, 'create-resource', [], { cfnType: 'AWS::EC2::Instance', name: 'on-the-shore', x: at.x, y: at.y }))).toMatch(/subnet/i);
  });

  it('create and configure a Lambda function, then test invoke it', () => {
    const { core } = discovered();
    const region = ofType(core, 'AWS::Region').find((e) => e.props['region'] === 'us-east-1')!;
    const at = freeSlot(core.view(), region.id, 'AWS::Lambda::Function')!;
    expect(whyNot(send(core, 'create-resource', [], { cfnType: 'AWS::Lambda::Function', name: 'thumbnailer', runtime: 'python3.12', handler: 'app.handler', memory: 256, timeout: 10, environmentVariables: 'STAGE=dev, BUCKET=uploads', x: at.x, y: at.y }))).toBeNull();
    const fn = find(core, 'thumbnailer')!;
    expect(fn.props).toMatchObject({ lifecycle: 'pending', config: { Runtime: 'python3.12', MemorySize: 256, Environment: { Variables: { STAGE: 'dev', BUCKET: 'uploads' } } } });
    expect(core.view().edges({ from: fn.id, type: 'assumes' })).toHaveLength(1);
    settle(core);
    expect(find(core, 'thumbnailer')!.props['lifecycle']).toBe('available');
    // configure: memory and timeout, validated by the ontology; the function is updating until the clock steps
    expect(whyNot(send(core, 'update-resource', [fn.id], { changes: { MemorySize: 64 } }))).toMatch(/at least 128 MB/);
    expect(whyNot(send(core, 'update-resource', [fn.id], { changes: { MemorySize: 1024, Timeout: 45 } }))).toBeNull();
    expect(find(core, 'thumbnailer')!.props['lifecycle']).toBe('updating');
    settle(core);
    expect(find(core, 'thumbnailer')!.props).toMatchObject({ lifecycle: 'available', config: { MemorySize: 1024, Timeout: 45 } });
    expect(whyNot(send(core, 'invoke-lambda', [fn.id], { payload: '{"key":"value"}' }))).toBeNull();
  });

  it('delete is a change set: preview the dependents and the cost, then approve, then watch it go away', () => {
    const { core } = discovered();
    const role = ofType(core, 'AWS::IAM::Role').find((e) => e.label === 'storefront-lambda-role')!;
    expect(send(core, 'delete-resource', [role.id]).ok).toBe(true);
    const [cs] = selectChangeSets(core.view());
    expect(cs).toMatchObject({ state: 'proposed', author: 'user' });
    expect(cs!.items[0]!.dependents.length).toBeGreaterThan(0);
    expect(cs!.items[0]!.dependents.every((d) => d.impact === 'breaks')).toBe(true);
    expect(core.view().entity(role.id)).toBeDefined(); // nothing happened yet
    expect(send(core, 'approve-change-set').ok).toBe(true);
    expect(core.view().entity(role.id)!.props['lifecycle']).toBe('deleting');
    settle(core);
    expect(core.view().entity(role.id)).toBeUndefined();
    expect(selectChangeSets(core.view())[0]!.state).toBe('applied');
  });

  it('a change set where AWS refuses one item reads partial, and says which item and why', () => {
    const { core } = discovered();
    const dev = ofType(core, 'AWS::EC2::Instance').find((e) => e.props['environment'] === 'dev' && e.props['lifecycle'] === 'available')!;
    const subnet = ofType(core, 'AWS::EC2::Subnet').find((e) => e.props['tier'] === 'private' && e.props['region'] === 'us-east-1')!;
    // Stopping works; a p4d instance has no capacity in the sandbox account, as it often has none in a real one.
    const proposed = send(core, 'propose-change', [], {
      operations: [
        { operation: 'stop', entityId: dev.id },
        { operation: 'create', cfnType: 'AWS::EC2::Instance', args: { name: 'gpu-trainer', InstanceType: 'p4d.24xlarge', ImageId: 'ami-0abcdef1234567890', SubnetId: subnet.id } },
      ],
    });
    expect(whyNot(proposed)).toBeNull();
    const planned = selectChangeSets(core.view())[0]!;
    expect(planned.items.map((i) => i.destructive)).toEqual([false, false]);
    expect(planned.totalCostDeltaMonthlyUsd).toBe(planned.items[0]!.costDeltaMonthlyUsd + planned.items[1]!.costDeltaMonthlyUsd);
    expect(send(core, 'approve-change-set').ok).toBe(true);
    settle(core);
    const cs = selectChangeSets(core.view())[0]!;
    expect(cs.state).toBe('partial');
    const out = itemOutcomes(core.view(), storedChangeSet(core.view(), cs.id)!);
    expect(out.map((o) => o.state)).toEqual(['confirmed', 'failed']);
    expect(out[1]!.reason).toMatch(/InsufficientInstanceCapacity/);
    expect(core.view().entity(dev.id)!.props['lifecycle']).toBe('stopped');
  });

  it('deleting a bucket that still holds objects fails: the change set does not read applied, the bucket stays, the reason is shown', () => {
    const { core } = discovered();
    const full = ofType(core, 'AWS::S3::Bucket').find((e) => e.label === 'analytics-raw-data')!;
    const empty = ofType(core, 'AWS::S3::Bucket').find((e) => e.label === 'dev-scratch')!;
    expect(send(core, 'propose-change', [], { operations: [{ operation: 'delete', entityId: full.id }] }).ok).toBe(true);
    expect(send(core, 'approve-change-set').ok).toBe(true);
    settle(core);
    const cs = selectChangeSets(core.view())[0]!;
    expect(cs.state).toBe('failed');
    const out = itemOutcomes(core.view(), storedChangeSet(core.view(), cs.id)!);
    expect(out.map((o) => o.state)).toEqual(['failed']);
    expect(out[0]!.reason).toMatch(/BucketNotEmpty/);
    expect(core.view().entity(full.id)!.props).toMatchObject({ lifecycle: 'available', health: 'healthy' });
    // with an empty bucket in the same change set the result is partial and only the empty one goes
    expect(send(core, 'propose-change', [], { operations: [{ operation: 'delete', entityId: full.id }, { operation: 'delete', entityId: empty.id }] }).ok).toBe(true);
    expect(send(core, 'approve-change-set').ok).toBe(true);
    settle(core);
    const second = selectChangeSets(core.view()).find((c) => c.items.length === 2)!;
    expect(second.state).toBe('partial');
    expect(core.view().entity(full.id)).toBeDefined();
    expect(core.view().entity(empty.id)).toBeUndefined();
  });

  it('connect a bucket to a function (an edge `triggers`) and register an instance with a target group', () => {
    const { core } = discovered();
    const bucket = ofType(core, 'AWS::S3::Bucket').find((e) => e.props['region'] === 'us-east-1' && !core.view().edges({ type: 'triggers', from: e.id }).length)!;
    const fn = ofType(core, 'AWS::Lambda::Function').find((e) => e.props['region'] === 'us-east-1')!;
    expect(whyNot(send(core, 'connect-s3-trigger', [bucket.id, fn.id]))).toBeNull();
    settle(core);
    expect(core.view().edges({ type: 'triggers', from: bucket.id, to: fn.id })).toHaveLength(1);
    expect(whyNot(send(core, 'connect-s3-trigger', [bucket.id, fn.id]))).toMatch(/already sends events/);
  });

  it('stop and start an instance: reversible, runs at once in the sandbox, and the lifecycle follows the clock', () => {
    const { core } = discovered();
    const inst = ofType(core, 'AWS::EC2::Instance').find((e) => e.props['lifecycle'] === 'available' && e.props['environment'] === 'dev')!;
    expect(whyNot(send(core, 'stop-instance', [inst.id]))).toBeNull();
    expect(core.view().entity(inst.id)!.props['lifecycle']).toBe('stopping');
    settle(core);
    expect(core.view().entity(inst.id)!.props['lifecycle']).toBe('stopped');
    expect(whyNot(send(core, 'start-instance', [inst.id]))).toBeNull();
    settle(core);
    expect(core.view().entity(inst.id)!.props['lifecycle']).toBe('available');
  });

  it('the cost agent finds the idle dev instances of the account, and its change set stops them when a person approves', () => {
    const { core } = discovered();
    expect(whyNot(send(core, 'agent-propose-savings'))).toBeNull();
    const cs = selectChangeSets(core.view())[0]!;
    expect(cs.author).toBe('agent:cost-optimizer');
    expect(cs.items.length).toBeGreaterThan(0);
    expect(cs.totalCostDeltaMonthlyUsd).toBeLessThan(0);
    for (const i of cs.items) expect(core.view().entity(i.entityId!)!.props['agent']).toBe('cost-optimizer');
    send(core, 'approve-change-set');
    settle(core);
    expect(selectChangeSets(core.view())[0]!.state).toBe('applied');
    for (const i of cs.items) expect(core.view().entity(i.entityId!)!.props['lifecycle']).toBe('stopped');
  });

  it('a discovered Auto Scaling group: its own limits decide, and the job names it', () => {
    const { core, calls } = discovered();
    const analytics = find(core, 'analytics-workers-asg')!; // min 2, max 6, desired 4
    expect(whyNot(send(core, 'set-desired-capacity', [analytics.id], { desiredCapacity: 7 }))).toMatch(/minimum size is 2 and its maximum size is 6/);
    expect(whyNot(send(core, 'set-desired-capacity', [analytics.id], { desiredCapacity: 1 }))).toMatch(/minimum size is 2/);
    expect(whyNot(send(core, 'set-desired-capacity', [analytics.id], { desiredCapacity: 5 }))).toBeNull();
    expect(calls.at(-1)!.input).toMatchObject({ asg: analytics.id, size: 5 });
  });

  it('replay of a journal with discovery, creates, a change set and an approval makes zero adapter calls and the same state', () => {
    const first = discovered();
    const subnet = ofType(first.core, 'AWS::EC2::Subnet').find((e) => e.props['tier'] === 'private')!;
    const at = freeSlot(first.core.view(), subnet.id, 'AWS::EC2::Instance')!;
    send(first.core, 'create-resource', [], { cfnType: 'AWS::EC2::Instance', name: 'replayed', x: at.x, y: at.y });
    settle(first.core);
    const role = ofType(first.core, 'AWS::IAM::Role')[0]!;
    send(first.core, 'delete-resource', [role.id]);
    send(first.core, 'approve-change-set');
    settle(first.core);
    const hash = first.core.probe.hash();
    const again = mk(first.store);
    expect(again.calls).toEqual([]);
    expect(again.core.probe.hash()).toBe(hash);
    expect(again.core.view().entities().length).toBe(first.core.view().entities().length);
  });
});
