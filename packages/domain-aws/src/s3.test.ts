import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMemoryStore, type Core } from '@directorcraft/core';
import { ARCH, ID, KIND, SRC } from './ids';
import { bucketNameProblem, previewBucket } from './index';
import { mkAws } from './testkit';

const SHORE_PT = { x: 18, y: 5 };
const bucketCmd = (core: Core, commandId: string, name: string, pt = SHORE_PT) => {
  const arch = core.registry.archetypes.get('aws/s3-bucket')!;
  return core.dispatch({ commandId, ...arch.placement!.toCommand(pt, { name }) });
};
const buckets = (core: Core) => core.view().entities({ archetype: ARCH.bucket });

describe('S3 bucket name rules (R-j, T-224)', () => {
  it.each([
    ['ab', /3 to 63/],
    ['a'.repeat(64), /3 to 63/],
    ['My-Bucket', /lowercase/],
    ['my_bucket', /lowercase/],
    ['-bucket', /start and end/],
    ['bucket-', /start and end/],
    ['.bucket', /start and end/],
    ['my..bucket', /adjacent dots/],
    ['192.168.1.1', /IP address/],
    ['a.-b', /hyphen next to a dot/],
    ['a-.b', /hyphen next to a dot/],
    ['a...b', /adjacent dots/],
  ])('rejects %s', (name, why) => expect(bucketNameProblem(name)).toMatch(why));
  it.each([['xn--thing', /cannot start with "xn--".*reserves/], ['sthree-data', /sthree-/], ['my-data-s3alias', /cannot end with "-s3alias"/], ['logs--ol-s3', /--ol-s3/]])('rejects the S3 reserved name %s (RA1 L-8)', (name, why) => expect(bucketNameProblem(name)).toMatch(why));

  it.each([
    ['xn--0a', /cannot start with "xn--"/],
    ['sthree-0a', /cannot start with "sthree-"/],
    ['amzn-s3-demo-x', /amzn-s3-demo-/],
    ['a0-s3alias', /cannot end with "-s3alias"/],
    ['a0--ol-s3', /--ol-s3/],
    ['a0--x-s3', /--x-s3/],
    ['a0--table-s3', /--table-s3/],
    ['a0.mrap', /\.mrap/],
  ])('rejects the reserved affix in %s (A3-7, G-RTS-179)', (name, why) => expect(bucketNameProblem(name)).toMatch(why));

  it.each(['abc', 'my-bucket', 'a.b.c', 'logs-2026.archive', 'a'.repeat(63), '123'])('accepts %s', (name) => expect(bucketNameProblem(name)).toBeNull());

  it('property: lowercase alnum/hyphen names with alnum ends are accepted; any uppercase letter is rejected', () => {
    // Names S3 reserves are not "plain" names: the generator leaves them out with its own regex, not with the validator under test (counterexample "xn--0a", seed 1768420723).
    const reserved = /^(xn--|sthree-|amzn-s3-demo-)|(-s3alias|--ol-s3|--x-s3|--table-s3)$/;
    fc.assert(fc.property(fc.stringMatching(/^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/).filter((n) => !reserved.test(n)), (n) => bucketNameProblem(n) === null));
    fc.assert(fc.property(fc.stringMatching(/^[a-z0-9]{2}[A-Z][a-z0-9]{2}$/), (n) => bucketNameProblem(n) !== null));
  });
});

describe('S3 creation fixture (INV-016, T-170..175)', () => {
  it('is discoverable in the build palette by "S3", "bucket" and "storage"', () => {
    const { core } = mkAws();
    for (const q of ['S3', 'bucket', 'storage']) expect(core.registry.searchArchetypes(q, 'aws').map((x) => x.archetype.id)).toContain(ARCH.bucket);
    expect(core.registry.searchArchetypes('ec2', 'aws').map((x) => x.archetype.id)).toEqual(['AWS::EC2::Instance']); // EC2 instances are creatable since stage 2
  });

  it('placement preview: valid on the regional services shore; invalid over a subnet (with reason), the VPC, and for bad names', () => {
    const { core } = mkAws();
    const v = core.view();
    expect(previewBucket(SHORE_PT, v, { name: 'my-bucket' })).toEqual({ valid: true });
    const onSubnet = previewBucket({ x: 9, y: 3.5 }, v, { name: 'my-bucket' });
    expect(onSubnet.valid).toBe(false);
    expect(!onSubnet.valid && onSubnet.reason).toMatch(/cannot be placed inside subnet Private subnet a/);
    expect(previewBucket({ x: 3, y: 1.5 }, v, {}).valid).toBe(false);
    expect(previewBucket({ x: 14.5, y: 5 }, v, {})).toMatchObject({ valid: false }); // gap between VPC and shore
    expect(previewBucket(SHORE_PT, v, { name: 'Bad_Name' })).toMatchObject({ valid: false });
  });

  it('creates a selectable, inspectable bucket via the dispatcher; edge is bucket -in-> region and there is no subnet edge', () => {
    const { core, calls } = mkAws();
    const r = bucketCmd(core, 'b1', 'my-first-bucket');
    expect(r.ok && r.outcome).toMatchObject({ state: 'confirmed', source: 'Local simulator' });
    const [b] = buckets(core);
    expect(b).toMatchObject({ id: 'b1:bucket', archetype: ARCH.bucket, label: 'my-first-bucket', createdBy: 'b1', props: { name: 'my-first-bucket', region: 'us-east-1', service: 'Amazon S3', status: 'available', x: 18, y: 5 } });
    expect(core.view().edges({ from: 'b1:bucket' }).map((e) => [e.type, e.to])).toEqual([['in', ID.region]]);
    expect(core.view().edges({ type: 'placed-in', from: 'b1:bucket' })).toEqual([]);
    expect(calls.map((c) => c.operation)).toEqual(['provisionBucket']);
    expect(core.probe.jobs()[0]).toMatchObject({ state: 'confirmed', source: 'Local simulator', observationKeys: [`${SRC.provision}|b1:provisioned`] });
    expect(core.getState().ledger.lastSeq[SRC.provision]).toBe(0);
  });

  it('replaying the creation command (same id) or the journal creates no second bucket and no second job', () => {
    const store = createMemoryStore();
    const k = mkAws({ store });
    bucketCmd(k.core, 'b1', 'my-first-bucket');
    const again = bucketCmd(k.core, 'b1', 'my-first-bucket');
    expect(again.ok && again.replayed).toBe(true);
    expect(buckets(k.core).length).toBe(1);
    expect(k.calls.length).toBe(1);
    const changed = bucketCmd(k.core, 'b1', 'other-bucket');
    expect(!changed.ok && changed.rejection.code).toBe('payload_mismatch');

    const restored = mkAws({ store });
    expect(buckets(restored.core).map((b) => b.id)).toEqual(['b1:bucket']);
    expect(restored.calls.length).toBe(0);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    bucketCmd(restored.core, 'b1', 'my-first-bucket');
    expect(buckets(restored.core).length).toBe(1);
    expect(restored.calls.length).toBe(0);
  });

  it('invalid creation has zero side effects: bad name, duplicate name, inside a subnet, outside the shore', () => {
    const { core, calls } = mkAws();
    bucketCmd(core, 'ok', 'taken-name');
    const hash = core.probe.hash();
    const jobs = core.probe.jobs().length;
    const attempts: [string, ReturnType<typeof bucketCmd>][] = [
      ['bad name', bucketCmd(core, 'x1', 'Bad_Name')],
      ['duplicate', bucketCmd(core, 'x2', 'taken-name', { x: 20, y: 8 })],
      ['subnet', bucketCmd(core, 'x3', 'fresh-name', { x: 9, y: 3.5 })],
      ['off shore', bucketCmd(core, 'x4', 'fresh-name', { x: 14.5, y: 5 })],
      ['occupied', bucketCmd(core, 'x5', 'fresh-name', { x: 18.3, y: 5.2 })],
      ['ip name', bucketCmd(core, 'x6', '10.0.0.1')],
    ];
    for (const [label, r] of attempts) expect([label, r.ok]).toEqual([label, false]);
    const dup = attempts[1]![1];
    expect(!dup.ok && dup.rejection.reason).toMatch(/already taken/);
    expect(core.probe.hash()).toBe(hash);
    expect(core.probe.jobs().length).toBe(jobs);
    expect(calls.length).toBe(1);
    expect(buckets(core).length).toBe(1);
  });

  it('two buckets get distinct derived ids and increasing provisioning seq; bucket creation is not undoable', () => {
    const { core } = mkAws();
    bucketCmd(core, 'b1', 'bucket-one');
    bucketCmd(core, 'b2', 'bucket-two', { x: 20, y: 8 });
    expect(buckets(core).map((b) => b.id).sort()).toEqual(['b1:bucket', 'b2:bucket']);
    expect(core.getState().ledger.lastSeq[SRC.provision]).toBe(1);
    const u = core.undo('u1', 'b1');
    expect(!u.ok && u.rejection.code).toBe('not_undoable');
  });

  it('a stray provisioning observation for an unknown bucket changes nothing', () => {
    const { core } = mkAws();
    const hash = core.probe.hash();
    core.ingest({ source: SRC.provision, eventId: 'zz', seq: 0, kind: KIND.bucket, payload: { bucketId: 'nope', name: 'nope-bucket' } });
    expect(core.probe.hash()).toBe(hash);
  });
});

describe('D2: argument-level reasons travel with the rejection', () => {
  it('an invalid bucket name is rejected with the naming rule in `issues`; Reinforce 5 names the fleet maximum', () => {
    const { core } = mkAws();
    const r = bucketCmd(core, 'bad', 'Bad_Name');
    expect(r.ok).toBe(false);
    if (!r.ok) expect((r.rejection.issues ?? []).join(' ')).toMatch(/lowercase|letters|digit|hyphen/i);
    const f = core.dispatch({ commandId: 'five', domain: 'aws', capability: 'reinforce', entityIds: [ID.asg], args: { size: 5 } });
    expect(f.ok).toBe(false);
    if (!f.ok) expect(f.rejection.issues?.join(' ')).toMatch(/fleet maximum is 4/);
    expect(core.getState().ledger.commands['five']!.rejected).toMatchObject({ domain: 'aws', capability: 'reinforce' });
  });
});
