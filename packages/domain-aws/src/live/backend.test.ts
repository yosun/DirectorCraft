import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, createManualClock, createMemoryStore, defineCapability, type Job, type Observation } from '@directorcraft/core';
import { z } from 'zod';
import { LiveJobInputSchema, NOT_CONFIGURED_REASON, liveAdapters, liveBackend } from './backend';
import { BridgeError, type BridgeClient } from './client';
import { LIVE_KIND, LIVE_SRC } from './observations';
import type { DiscoverResponse, OperationStatus, PlanResponse } from './protocol';
import { clearLiveClient, getLiveClient, liveBackendAvailable, liveStatus, refreshLiveStatus, setLiveClient, subscribeLiveStatus } from './session';
import { ASG, INSTANCE, LAMBDA, typeDef } from './testkit';
import { resourceEntityId } from '../world/contract';

const ACCOUNT = '123456789012';
const TYPES = [LAMBDA, ASG, INSTANCE];
const H = (c: string) => c.repeat(64);

function fakeClient(over: Partial<BridgeClient> = {}): BridgeClient & { [K in keyof BridgeClient]: BridgeClient[K] } {
  return {
    baseUrl: 'http://127.0.0.1:8788',
    identity: vi.fn(async () => ({ profile: 'lab', accountMasked: '********9012', arnMasked: 'arn:aws:iam::********9012:user/dev', writable: true, maxMonthlyUsd: 100 })),
    discover: vi.fn(async (): Promise<DiscoverResponse> => ({ account: ACCOUNT, resources: [], errors: [], truncated: [] })),
    refresh: vi.fn(async (r) => ({ account: ACCOUNT, resource: { cfnType: r.cfnType, region: r.region, identifier: r.identifier, properties: { FunctionName: r.identifier, State: 'Active' } } })),
    plan: vi.fn(async (): Promise<PlanResponse> => { throw new Error('plan not stubbed'); }),
    apply: vi.fn(async () => { throw new Error('apply not stubbed'); }),
    operation: vi.fn(async (): Promise<OperationStatus> => { throw new Error('operation not stubbed'); }),
    ...over,
  };
}
const lambdaRes = (id: string, extra: Record<string, unknown> = {}) => ({ cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: id, properties: { FunctionName: id, State: 'Active', Role: `arn:aws:iam::${ACCOUNT}:role/r`, ...extra } });

beforeEach(() => clearLiveClient());

describe('session status and the verified flag', () => {
  it('starts not-configured and unverified; configuring a client alone verifies nothing', () => {
    expect(liveBackendAvailable()).toBe(false);
    expect(liveStatus()).toEqual({ state: 'not-configured', verified: false });
    setLiveClient(fakeClient());
    expect(liveBackendAvailable()).toBe(true);
    expect(liveStatus()).toEqual({ state: 'connected', verified: false });
  });

  it('refreshLiveStatus: writable or read-only from the bridge, with the masked account; still unverified until a discovery', async () => {
    setLiveClient(fakeClient());
    expect(await refreshLiveStatus()).toEqual({ state: 'writable', accountMasked: '********9012', verified: false });
    setLiveClient(fakeClient({ identity: vi.fn(async () => ({ profile: 'lab', accountMasked: '********9012', arnMasked: 'a', writable: false, maxMonthlyUsd: 100 })) }));
    expect((await refreshLiveStatus()).state).toBe('read-only');
  });

  it('unreachable with the reason when the bridge does not answer', async () => {
    setLiveClient(fakeClient({ identity: vi.fn(async () => { throw new BridgeError('unreachable', 'The bridge is not running on 127.0.0.1:8788. Start it with: node scripts/aws-bridge.mjs --profile <name>'); }) }));
    const st = await refreshLiveStatus();
    expect(st.state).toBe('unreachable');
    expect(st.message).toMatch(/Start it with/);
  });

  it('becomes verified only after an identity AND a first discovery whose account matches', async () => {
    const client = fakeClient({ discover: vi.fn(async () => ({ account: ACCOUNT, resources: [lambdaRes('f')], errors: [], truncated: [] })) });
    setLiveClient(client);
    await refreshLiveStatus();
    expect(liveStatus().verified).toBe(false);
    const b = liveBackend(client, { types: TYPES });
    expect(b.info).toMatchObject({ id: 'live-bridge', label: 'Live AWS: not verified', verified: false, modes: ['planning', 'live'] });
    await b.discover({ mode: 'planning', regions: ['us-east-1'] });
    expect(liveStatus()).toMatchObject({ verified: true, accountMasked: '********9012' });
    expect(b.info).toMatchObject({ label: 'Live AWS', verified: true });
    clearLiveClient();
    expect(liveStatus().verified).toBe(false);
  });

  it('a discovery of another account than the identity does not verify', async () => {
    const client = fakeClient({ discover: vi.fn(async () => ({ account: '999999999999', resources: [], errors: [], truncated: [] })) });
    setLiveClient(client);
    await liveBackend(client, { types: TYPES }).discover({ mode: 'planning', regions: ['us-east-1'] });
    expect(liveStatus().verified).toBe(false);
  });

  it('notifies subscribers', () => {
    const fn = vi.fn();
    const off = subscribeLiveStatus(fn);
    setLiveClient(fakeClient());
    clearLiveClient();
    off();
    setLiveClient(fakeClient());
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('discovery', () => {
  it('returns records and observations: discovered per record, then a drift pass per type and region that listed completely', async () => {
    const client = fakeClient({
      discover: vi.fn(async () => ({
        account: ACCOUNT,
        resources: [lambdaRes('b'), lambdaRes('a'), { cfnType: 'AWS::EC2::Instance', region: 'us-east-1', identifier: 'i-1', properties: { SubnetId: 'subnet-1', Tags: [{ Key: 'Name', Value: 'web-1' }] } }],
        errors: [{ cfnType: 'AWS::AutoScaling::AutoScalingGroup', region: 'us-east-1', code: 'access-denied', message: 'Access denied' }],
        truncated: [],
      })),
    });
    setLiveClient(client);
    const r = await liveBackend(client, { types: TYPES, seqStart: 100 }).discover({ mode: 'live', regions: ['us-east-1'] });
    expect(r.records.map((x) => x.resourceId)).toEqual(['i-1', 'a', 'b'].sort((x, y) => (resourceEntityId(ACCOUNT, 'us-east-1', x === 'i-1' ? 'AWS::EC2::Instance' : 'AWS::Lambda::Function', x) < resourceEntityId(ACCOUNT, 'us-east-1', y === 'i-1' ? 'AWS::EC2::Instance' : 'AWS::Lambda::Function', y) ? -1 : 1)));
    const kinds = r.observations.map((o) => o.kind);
    expect(kinds.slice(0, 3)).toEqual([LIVE_KIND.discovered, LIVE_KIND.discovered, LIVE_KIND.discovered]);
    const reconciled = r.observations.filter((o) => o.kind === LIVE_KIND.reconciled).map((o) => (o.payload as { scope: string }).scope);
    // The Auto Scaling group errored: it must NOT be reconciled (an empty "seen" would delete every group the world knows).
    expect(reconciled.sort()).toEqual([`${ACCOUNT}|us-east-1|AWS::EC2::Instance`, `${ACCOUNT}|us-east-1|AWS::Lambda::Function`].sort());
    expect(r.errors).toHaveLength(1);
    expect(r.summary.join('\n')).toMatch(/Discovered 3 resources of 2 types in 1 region/);
    expect(r.summary.join('\n')).toMatch(/1 error: AWS::AutoScaling::AutoScalingGroup in us-east-1: Access denied/);
    const seen = (r.observations.find((o) => o.kind === LIVE_KIND.reconciled && (o.payload as { scope: string }).scope.endsWith('Lambda::Function'))!.payload as { seen: string[] }).seen;
    expect(seen.sort()).toEqual([resourceEntityId(ACCOUNT, 'us-east-1', 'AWS::Lambda::Function', 'a'), resourceEntityId(ACCOUNT, 'us-east-1', 'AWS::Lambda::Function', 'b')]);
  });

  it('observations come from the observer source with strictly increasing seq and unique event ids', async () => {
    const client = fakeClient({ discover: vi.fn(async () => ({ account: ACCOUNT, resources: [lambdaRes('a'), lambdaRes('b')], errors: [], truncated: [] })) });
    setLiveClient(client);
    const r = await liveBackend(client, { types: [LAMBDA], seqStart: 500 }).discover({ mode: 'planning', regions: ['us-east-1'] });
    expect(r.observations.every((o) => o.source === LIVE_SRC.observed)).toBe(true);
    expect(r.observations.map((o) => o.seq)).toEqual([501, 502, 503]);
    expect(new Set(r.observations.map((o) => o.eventId)).size).toBe(3);
  });

  it('does not reconcile a type that was cut short, and lists it as incomplete', async () => {
    const client = fakeClient({ discover: vi.fn(async () => ({ account: ACCOUNT, resources: [lambdaRes('a')], errors: [], truncated: [{ cfnType: 'AWS::Lambda::Function', region: 'us-east-1', reason: 'Stopped after 50 pages; more resources exist.' }] })) });
    setLiveClient(client);
    const r = await liveBackend(client, { types: [LAMBDA] }).discover({ mode: 'planning', regions: ['us-east-1'] });
    expect(r.observations.filter((o) => o.kind === LIVE_KIND.reconciled)).toHaveLength(0);
    expect(r.summary.join('\n')).toMatch(/Incomplete: AWS::Lambda::Function in us-east-1/);
  });

  it('a type with a failing property read is still reconciled (the resource list itself was complete)', async () => {
    const client = fakeClient({ discover: vi.fn(async () => ({ account: ACCOUNT, resources: [lambdaRes('a')], errors: [{ cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'a', code: 'access-denied', message: 'Properties are incomplete' }], truncated: [] })) });
    setLiveClient(client);
    const r = await liveBackend(client, { types: [LAMBDA] }).discover({ mode: 'planning', regions: ['us-east-1'] });
    expect(r.observations.filter((o) => o.kind === LIVE_KIND.reconciled)).toHaveLength(1);
  });

  it('asks only for types Live can list, reports the rest with reasons, and shows resources of unknown types as not shown', async () => {
    const noList = typeDef('AWS::EC2::Route', { discovery: { mechanism: 'cloudcontrol', listApi: '', handlers: ['create'], reconcile: 'none' } });
    const client = fakeClient({ discover: vi.fn(async () => ({ account: ACCOUNT, resources: [lambdaRes('a'), { cfnType: 'AWS::Mystery::Thing', region: 'us-east-1', identifier: 'm', properties: {} }], errors: [], truncated: [] })) });
    setLiveClient(client);
    const r = await liveBackend(client).discover({ mode: 'planning', regions: ['us-east-1'], types: [LAMBDA, noList, typeDef('AWS::EC2::Region', { pseudo: true })] });
    expect(client.discover).toHaveBeenCalledWith({ regions: ['us-east-1'], types: [{ cfnType: 'AWS::Lambda::Function' }] }, {});
    expect(r.skipped.map((s) => s.cfnType)).toEqual(['AWS::EC2::Route', 'AWS::EC2::Region']);
    expect(r.unmapped).toEqual([{ cfnType: 'AWS::Mystery::Thing', region: 'us-east-1', identifier: 'm' }]);
    expect(r.summary.join('\n')).toMatch(/2 types not discovered: AWS::EC2::Route \(.+\); AWS::EC2::Region \(.+\)/);
    expect(r.summary.join('\n')).toMatch(/1 resource of a type the ontology does not define/);
  });

  it('Sandbox never touches the bridge', async () => {
    const client = fakeClient();
    setLiveClient(client);
    const b = liveBackend(client, { types: TYPES });
    await expect(b.discover({ mode: 'sandbox' as never, regions: ['us-east-1'] })).rejects.toThrow(/Sandbox mode never uses the bridge/);
    await expect(b.plan([], 'sandbox' as never)).rejects.toThrow(/Sandbox mode never uses the bridge/);
    expect(client.identity).not.toHaveBeenCalled();
    expect(client.discover).not.toHaveBeenCalled();
    expect(client.plan).not.toHaveBeenCalled();
  });

  it('a global type is reconciled in region "global"', async () => {
    const role = typeDef('AWS::IAM::Role', { scope: 'global' });
    const client = fakeClient({ discover: vi.fn(async () => ({ account: ACCOUNT, resources: [{ cfnType: 'AWS::IAM::Role', region: 'global', identifier: 'admin', properties: { RoleName: 'admin' } }], errors: [], truncated: [] })) });
    setLiveClient(client);
    const r = await liveBackend(client).discover({ mode: 'planning', regions: ['us-east-1', 'us-west-2'], types: [role] });
    expect(client.discover).toHaveBeenCalledWith({ regions: ['us-east-1', 'us-west-2'], types: [{ cfnType: 'AWS::IAM::Role', global: true }] }, {});
    expect(r.observations.filter((o) => o.kind === LIVE_KIND.reconciled).map((o) => (o.payload as { scope: string }).scope)).toEqual([`${ACCOUNT}|global|AWS::IAM::Role`]);
  });
});

const planOf = (over: Partial<PlanResponse> = {}): PlanResponse => ({
  planHash: H('a'),
  items: [{ id: 'u1', hash: H('1'), operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', destructive: false, reversible: true, requiresConfirmName: false, warnings: [], costDeltaMonthlyUsd: 0 }],
  totalCostDeltaMonthlyUsd: 0,
  maxMonthlyUsd: 100,
  requiresConfirmCost: false,
  writable: true,
  applicable: true,
  ...over,
});
const op = (over: Partial<OperationStatus> = {}): OperationStatus => ({ token: 'tok-1', operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', status: 'IN_PROGRESS', lifecycle: 'updating', removed: false, terminal: false, ...over });

describe('apply gating (before any call reaches the bridge)', () => {
  async function discovered(client: BridgeClient) {
    setLiveClient(client);
    const b = liveBackend(client, { types: TYPES, seqStart: 1000 });
    await b.discover({ mode: 'live', regions: ['us-east-1'] });
    return b;
  }

  it('Planning mode can never apply, even with a writable bridge and a good plan', async () => {
    const client = fakeClient();
    const b = await discovered(client);
    await expect(b.apply({ mode: 'planning', plan: planOf(), items: [{ id: 'u1' }] })).rejects.toThrow(/needs live mode; this is planning/);
    expect(client.apply).not.toHaveBeenCalled();
  });

  it('a read-only bridge refuses before the call; so does a plan made in Planning mode', async () => {
    const ro = fakeClient({ identity: vi.fn(async () => ({ profile: 'lab', accountMasked: '********9012', arnMasked: 'a', writable: false, maxMonthlyUsd: 100 })) });
    const b = await discovered(ro);
    await expect(b.apply({ mode: 'live', plan: planOf(), items: [{ id: 'u1' }] })).rejects.toMatchObject({ code: 'read-only' });
    expect(ro.apply).not.toHaveBeenCalled();
    const rw = fakeClient();
    const b2 = await discovered(rw);
    await expect(b2.apply({ mode: 'live', plan: planOf({ applicable: false }), items: [{ id: 'u1' }] })).rejects.toThrow(/Plan it again in Live mode/);
    await expect(b2.apply({ mode: 'live', plan: planOf(), items: [{ id: 'nope' }] })).rejects.toThrow(/not part of plan/);
    expect(rw.apply).not.toHaveBeenCalled();
  });

  it('sends the plan hash and the per-item hash from the plan, never one the caller made up; follows what started', async () => {
    const client = fakeClient({ apply: vi.fn(async (r) => ({ planHash: r.planHash, results: [{ id: 'u1', status: 'started' as const, token: 'tok-1' }] })) });
    const b = await discovered(client);
    const res = await b.apply({ mode: 'live', plan: planOf(), items: [{ id: 'u1' }], confirmCost: true, jobId: 'job-7' });
    expect(client.apply).toHaveBeenCalledWith({ planHash: H('a'), mode: 'live', confirmCost: true, items: [{ id: 'u1', hash: H('1') }] });
    expect(res.results[0]!.token).toBe('tok-1');
    expect(b.pending()).toEqual([{ token: 'tok-1', entityId: resourceEntityId(ACCOUNT, 'us-east-1', 'AWS::Lambda::Function', 'orders'), jobId: 'job-7' }]);
  });
});

describe('pollOperation: what the bridge reports becomes observations', () => {
  async function started(client: BridgeClient, entity = true) {
    setLiveClient(client);
    const b = liveBackend(client, { types: TYPES, seqStart: 2000, now: () => 10_000 });
    await b.discover({ mode: 'live', regions: ['us-east-1'] });
    b.watch('tok-1', { ...(entity ? { entityId: resourceEntityId(ACCOUNT, 'us-east-1', 'AWS::Lambda::Function', 'orders') } : {}), jobId: 'job-7' });
    return b;
  }
  const entity = resourceEntityId(ACCOUNT, 'us-east-1', 'AWS::Lambda::Function', 'orders');
  const payloads = (o: Observation[]) => o.map((x) => [x.kind, x.payload, x.linkedJobId]);

  it('reports a lifecycle change once, not on every poll', async () => {
    let status = op();
    const b = await started(fakeClient({ operation: vi.fn(async () => status) }));
    expect(payloads(await b.pollOperation('tok-1'))).toEqual([[LIVE_KIND.lifecycle, { entityId: entity, lifecycle: 'updating' }, 'job-7']]);
    expect(await b.pollOperation('tok-1')).toEqual([]);
    status = op({ status: 'PENDING', lifecycle: 'pending' });
    expect(payloads(await b.pollOperation('tok-1'))).toEqual([[LIVE_KIND.lifecycle, { entityId: entity, lifecycle: 'pending' }, 'job-7']]);
    expect(b.pending()).toHaveLength(1);
  });

  it('success reads the resource back and reports it as discovered (drift), then stops following', async () => {
    const client = fakeClient({ operation: vi.fn(async () => op({ status: 'SUCCESS', lifecycle: 'available', terminal: true })) });
    const b = await started(client);
    const out = await b.pollOperation('tok-1');
    expect(client.refresh).toHaveBeenCalledWith({ cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders' }, {});
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: LIVE_KIND.discovered, linkedJobId: 'job-7', payload: { resourceId: 'orders', lifecycle: 'available', account: ACCOUNT } });
    expect(b.pending()).toEqual([]);
    expect(await b.pollOperation('tok-1')).toEqual([]);
  });

  it('a created resource appears when Cloud Control reports success (its id is only known then)', async () => {
    const client = fakeClient({ operation: vi.fn(async () => op({ operation: 'create', identifier: 'new-fn', status: 'SUCCESS', lifecycle: 'available', terminal: true })) });
    const b = await started(client, false);
    const out = await b.pollOperation('tok-1');
    expect(out[0]).toMatchObject({ kind: LIVE_KIND.discovered, payload: { resourceId: 'new-fn' } });
  });

  it('success of a delete removes the entity', async () => {
    const b = await started(fakeClient({ operation: vi.fn(async () => op({ operation: 'delete', status: 'SUCCESS', lifecycle: 'deleted', removed: true, terminal: true })) }));
    expect(payloads(await b.pollOperation('tok-1'))).toEqual([[LIVE_KIND.lifecycle, { entityId: entity, lifecycle: 'deleted' }, 'job-7']]);
  });

  it('failure marks the entity failed and keeps the others independent', async () => {
    const client = fakeClient({ operation: vi.fn(async (t: string) => (t === 'tok-1' ? op({ status: 'FAILED', lifecycle: 'failed', terminal: true, message: 'role cannot be assumed' }) : op({ token: t, status: 'IN_PROGRESS', lifecycle: 'updating' }))) });
    const b = await started(client);
    b.watch('tok-2', { entityId: 'other', jobId: 'job-8' });
    const out = await b.pollAll();
    expect(payloads(out)).toEqual([[LIVE_KIND.lifecycle, { entityId: entity, lifecycle: 'failed' }, 'job-7'], [LIVE_KIND.lifecycle, { entityId: 'other', lifecycle: 'updating' }, 'job-8']]);
    expect(b.pending().map((p) => p.token)).toEqual(['tok-2']);
  });

  it('if the read-back fails, the entity is still reported available', async () => {
    const client = fakeClient({ operation: vi.fn(async () => op({ status: 'SUCCESS', lifecycle: 'available', terminal: true })), refresh: vi.fn(async () => { throw new BridgeError('bridge', 'Access denied'); }) });
    const b = await started(client);
    expect(payloads(await b.pollOperation('tok-1'))).toEqual([[LIVE_KIND.lifecycle, { entityId: entity, lifecycle: 'available' }, 'job-7']]);
  });

  it('a bridge that stops answering keeps the operation followed for the next poll', async () => {
    let up = false;
    const client = fakeClient({ operation: vi.fn(async () => { if (!up) throw new BridgeError('unreachable', 'down'); return op({ status: 'SUCCESS', lifecycle: 'available', terminal: true }); }) });
    const b = await started(client);
    expect(await b.pollAll()).toEqual([]);
    expect(b.pending()).toHaveLength(1);
    expect(liveStatus().state).toBe('unreachable');
    up = true;
    expect((await b.pollAll())[0]!.kind).toBe(LIVE_KIND.discovered);
  });

  it('pollAll waits out RetryAfter', async () => {
    let now = 10_000;
    const client = fakeClient({ operation: vi.fn(async () => op({ retryAfterMs: 5000 })) });
    setLiveClient(client);
    const b = liveBackend(client, { types: TYPES, now: () => now });
    b.watch('tok-1', { entityId: entity });
    await b.pollAll();
    await b.pollAll();
    expect(client.operation).toHaveBeenCalledTimes(1);
    now += 5001;
    await b.pollAll();
    expect(client.operation).toHaveBeenCalledTimes(2);
  });

  it('an unknown token yields nothing and calls nothing', async () => {
    const client = fakeClient();
    setLiveClient(client);
    expect(await liveBackend(client).pollOperation('nope')).toEqual([]);
    expect(client.operation).not.toHaveBeenCalled();
  });
});

describe('the Live adapter', () => {
  const live = liveAdapters.find((a) => a.id === LIVE_SRC.live)!;
  const observer = liveAdapters.find((a) => a.id === LIVE_SRC.observed)!;
  const job = (input: unknown): Job => ({ jobId: 'job-1', commandId: 'c1', adapter: LIVE_SRC.live, operation: 'apply', input, state: 'requested', source: 'Live AWS', observationKeys: [] });
  const input = { mode: 'live', planHash: H('a'), itemId: 'u1' };

  it('is labelled "Live AWS: not verified" and the observer takes no jobs', async () => {
    expect(live.label).toBe('Live AWS: not verified');
    expect(observer.label).toBe('Live AWS: not verified');
    expect(await observer.submit(job({}))).toMatchObject({ state: 'unresolved' });
  });

  it('fails clearly when nothing is configured, when the input is not an approved plan item, and when the plan is unknown', async () => {
    expect(await live.submit(job(input))).toEqual({ state: 'failed', reason: NOT_CONFIGURED_REASON });
    setLiveClient(fakeClient());
    expect(await live.submit(job({ nonsense: true }))).toMatchObject({ state: 'failed', reason: expect.stringMatching(/not an approved plan item/) });
    expect(await live.submit(job(input))).toMatchObject({ state: 'failed', reason: expect.stringMatching(/Plan the change again/) });
    expect(LiveJobInputSchema.safeParse({ ...input, mode: 'planning' }).success).toBe(false);
  });

  it('submits an approved item through the shared backend and returns running with the job followed', async () => {
    const client = fakeClient({
      plan: vi.fn(async () => planOf()),
      apply: vi.fn(async (r) => ({ planHash: r.planHash, results: [{ id: 'u1', status: 'started' as const, token: 'tok-9' }] })),
    });
    setLiveClient(client);
    await refreshLiveStatus();
    const b = liveBackend(client, { types: TYPES });
    await b.plan([{ id: 'u1', operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', patch: [{ op: 'replace', path: '/MemorySize', value: 1 }] }], 'live');
    expect(await live.submit(job(input))).toEqual({ state: 'running' });
    expect(b.pending()).toEqual([{ token: 'tok-9', jobId: 'job-1' }]);
  });

  it('a refused item fails the job with the bridge reason', async () => {
    const client = fakeClient({ plan: vi.fn(async () => planOf()), apply: vi.fn(async (r) => ({ planHash: r.planHash, results: [{ id: 'u1', status: 'refused' as const, code: 'confirm-name', message: 'Type the resource name to confirm: orders' }] })) });
    setLiveClient(client);
    await refreshLiveStatus();
    await liveBackend(client).plan([{ id: 'u1', operation: 'delete', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders' }], 'live');
    expect(await live.submit(job(input))).toEqual({ state: 'failed', reason: 'Type the resource name to confirm: orders' });
  });
});

describe('replay and reload never call the bridge', () => {
  it('a live dispatch calls the adapter once; reloading the same journal calls it zero times', async () => {
    const client = fakeClient({
      plan: vi.fn(async () => planOf()),
      apply: vi.fn(async (r) => ({ planHash: r.planHash, results: [{ id: 'u1', status: 'started' as const, token: 'tok-1' }] })),
    });
    setLiveClient(client);
    await refreshLiveStatus();
    await liveBackend(client).plan([{ id: 'u1', operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', patch: [{ op: 'replace', path: '/MemorySize', value: 1 }] }], 'live');

    const adapterCalls: Job[] = [];
    const registration = () => ({
      domain: 'awslive',
      label: 'Live test domain',
      initialState: () => ({}),
      domainEvents: [],
      reduce: (s: unknown) => s,
      capabilities: [
        defineCapability({
          id: 'apply-plan-item',
          label: 'Apply',
          argsSchema: z.object({}).default({}),
          execute: () => ({ jobs: [{ adapter: LIVE_SRC.live, operation: 'apply', input: { mode: 'live', planHash: H('a'), itemId: 'u1' } }] }),
        }),
      ],
      adapters: liveAdapters.map((a) => ({ id: a.id, label: a.label, submit: (j: Job) => { adapterCalls.push(j); return a.submit(j); } })),
      observations: [],
    });
    const store = createMemoryStore();
    const first = createCore({ registrations: [registration()], clock: createManualClock(10), store });
    const r = first.dispatch({ commandId: 'go', domain: 'awslive', capability: 'apply-plan-item', entityIds: [], args: {}, origin: 'typed' });
    expect(r.ok).toBe(true);
    await first.settled();
    expect(adapterCalls).toHaveLength(1);
    expect(client.apply).toHaveBeenCalledTimes(1);

    const restored = createCore({ registrations: [registration()], clock: createManualClock(10), store });
    restored.replay();
    await new Promise((res) => setTimeout(res, 10));
    await restored.settled();
    expect(adapterCalls).toHaveLength(1);
    expect(client.apply).toHaveBeenCalledTimes(1);
    expect(client.identity).toHaveBeenCalledTimes(1); // only the explicit refreshLiveStatus above
    expect(restored.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(getLiveClient()).toBe(client);
  });
});
