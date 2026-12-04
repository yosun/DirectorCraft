// Tests of scripts/aws-bridge.mjs. Every AWS call goes to a fake runner: nothing here touches AWS, credentials or the network
// (one test binds a loopback port on 127.0.0.1 to check the real server wrapper).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DiscoverRequestSchema, RefreshRequestSchema, OpSpecSchema, PlanRequestSchema, ApplyRequestSchema } from '../packages/domain-aws/src/live/protocol';
import { createBridge, displayName, mapProgress, parseArgs, redact, scrubProperties, validate, MAX_BODY_BYTES } from './aws-bridge.mjs';

const TOKEN = 'test-token-0123456789';
const PORT = 8788;
const ACCOUNT = '123456789012';
const fixtures = JSON.parse(readFileSync(resolve(import.meta.dirname, '../packages/domain-aws/src/live/fixtures/protocol-cases.json'), 'utf8'));

/** A fake `aws` CLI: handlers by "service command"; every call is recorded. */
function fakeAws(handlers) {
  const calls = [];
  const runner = async (args) => {
    calls.push(args);
    const o = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; }));
    const h = handlers[`${args[0]} ${args[1]}`];
    if (!h) return { stdout: '', stderr: `fake: no handler for ${args[0]} ${args[1]}`, code: 255 };
    const r = await h(o, args, calls.length);
    return r && 'code' in r ? { stdout: '', stderr: '', ...r } : { stdout: JSON.stringify(r), stderr: '', code: 0 };
  };
  return { runner, calls };
}
const fail = (stderr) => ({ code: 254, stderr });
const identity = (account = ACCOUNT) => ({ Account: account, Arn: `arn:aws:iam::${account}:user/dev`, UserId: 'AIDAXXXXXXXXXXXXXXXXX' });

function mk(handlers, opts = {}) {
  const aws = fakeAws({ 'sts get-caller-identity': () => identity(), ...handlers });
  const logs = [];
  const bridge = createBridge({ profile: 'lab', token: TOKEN, port: PORT, runner: aws.runner, sleep: async () => {}, log: (l) => logs.push(l), ...opts });
  const call = (method, path, body, h = {}) => bridge.handle({ method, url: path, headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}`, ...h }, body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
  const json = async (method, path, body, h) => { const r = await call(method, path, body, h); return { status: r.status, body: r.body ? JSON.parse(r.body) : undefined, headers: r.headers, raw: r.body }; };
  return { bridge, aws, logs, call, json };
}

const lambda = (name, extra = {}) => ({ Identifier: name, Properties: JSON.stringify({ FunctionName: name, Role: 'arn:aws:iam::123456789012:role/r', ...extra }) });

describe('protocol mirror: the bridge validators agree with the zod schemas on the shared fixtures', () => {
  const pairs = [
    ['discoverRequest', DiscoverRequestSchema, validate.discoverRequest],
    ['refreshRequest', RefreshRequestSchema, validate.refreshRequest],
    ['opSpec', OpSpecSchema, validate.opSpec],
    ['planRequest', PlanRequestSchema, validate.planRequest],
    ['applyRequest', ApplyRequestSchema, validate.applyRequest],
  ];
  for (const [name, schema, check] of pairs) {
    it(`${name}: valid cases pass both, invalid cases fail both`, () => {
      for (const v of fixtures[name].valid) {
        expect(schema.safeParse(v).success, `zod accepts ${JSON.stringify(v)}`).toBe(true);
        expect(check(v).ok, `bridge accepts ${JSON.stringify(v)}`).toBe(true);
      }
      for (const v of fixtures[name].invalid) {
        expect(schema.safeParse(v).success, `zod rejects ${JSON.stringify(v)}`).toBe(false);
        expect(check(v).ok, `bridge rejects ${JSON.stringify(v)}`).toBe(false);
      }
    });
  }
  it('displayName: the Name tag, then Name, then the identifier (same rule as the browser mapping)', () => {
    expect(displayName({ Tags: [{ Key: 'Name', Value: 'web-1' }], Name: 'n' }, 'i-1')).toBe('web-1');
    expect(displayName({ Name: 'n' }, 'i-1')).toBe('n');
    expect(displayName({}, 'i-1')).toBe('i-1');
  });
});

describe('startup arguments', () => {
  it('rejects a hostile profile, origin, port and a negative cost cap', () => {
    for (const profile of ['a b', '--profile', 'x;rm -rf /', '$(id)', '', 'a\nb']) expect(() => createBridge({ profile }), profile).toThrow(/profile/);
    expect(() => createBridge({ profile: 'lab', origins: ['*'] })).toThrow(/origin/i);
    expect(() => createBridge({ profile: 'lab', origins: ['http://x/y'] })).toThrow(/origin/i);
    expect(() => createBridge({ profile: 'lab', maxMonthlyUsd: -1 })).toThrow(/max-monthly-usd/);
    expect(() => parseArgs(['--profile', 'lab', '--port', '99999'])).toThrow(/port/);
    expect(() => parseArgs([])).toThrow(/--profile/);
    expect(() => parseArgs(['--profile', 'lab', '--nope'])).toThrow(/Unknown option/);
    expect(parseArgs(['--profile', 'lab', '--allow-write', '--origin', 'https://x.example', '--max-monthly-usd', '5'])).toMatchObject({ profile: 'lab', allowWrite: true, origins: ['https://x.example'], maxMonthlyUsd: 5, port: 8788 });
  });
  it('defaults: read-only, only the local dev origin', async () => {
    const { bridge, json } = mk({});
    expect(bridge.origins).toEqual(['http://localhost:5173']);
    expect((await json('GET', '/v1/identity')).body.writable).toBe(false);
  });
});

describe('authentication, origin and host', () => {
  it('refuses a request with no token or a wrong token, and runs nothing', async () => {
    const { call, aws } = mk({});
    expect((await call('GET', '/v1/identity', undefined, { authorization: '' })).status).toBe(401);
    expect((await call('GET', '/v1/identity', undefined, { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await call('GET', '/v1/identity', undefined, { authorization: TOKEN })).status).toBe(401);
    expect(aws.calls).toHaveLength(0);
  });
  it('a wrong Origin is refused before anything runs and gets no CORS grant; an allowed one is echoed', async () => {
    const { call, aws } = mk({});
    const evil = await call('GET', '/v1/identity', undefined, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const sameSiteLookalike = await call('GET', '/v1/identity', undefined, { origin: 'http://localhost:5173.evil.example' });
    expect(sameSiteLookalike.status).toBe(403);
    expect(aws.calls).toHaveLength(0);
    const good = await call('GET', '/v1/identity', undefined, { origin: 'http://localhost:5173' });
    expect(good.status).toBe(200);
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
  it('a deployed origin is allowed only when passed explicitly', async () => {
    const closed = mk({});
    expect((await closed.call('GET', '/v1/identity', undefined, { origin: 'https://directorcraft.tech' })).status).toBe(403);
    const open = mk({}, { origins: ['http://localhost:5173', 'https://directorcraft.tech'] });
    expect((await open.call('GET', '/v1/identity', undefined, { origin: 'https://directorcraft.tech' })).status).toBe(200);
  });
  it('answers a preflight for an allowed origin without a token (and with Private Network Access), refuses it for another', async () => {
    const { call } = mk({});
    const ok = await call('OPTIONS', '/v1/discover', undefined, { origin: 'http://localhost:5173', authorization: '', 'access-control-request-private-network': 'true' });
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-headers']).toMatch(/authorization/);
    expect(ok.headers['access-control-allow-private-network']).toBe('true');
    expect((await call('OPTIONS', '/v1/discover', undefined, { origin: 'https://evil.example', authorization: '' })).status).toBe(403);
  });
  it('refuses a Host that is not the loopback address and port (DNS rebinding)', async () => {
    const { call } = mk({});
    expect((await call('GET', '/v1/identity', undefined, { host: 'evil.example:8788' })).status).toBe(403);
    expect((await call('GET', '/v1/identity', undefined, { host: '127.0.0.1:9999' })).status).toBe(403);
    expect((await call('GET', '/v1/identity', undefined, { host: `localhost:${PORT}` })).status).toBe(200);
  });
  it('rate limits requests and repeated wrong tokens', async () => {
    const t = { now: 1_000_000 };
    const a = mk({}, { rateMax: 3, rateWindowMs: 1000, now: () => t.now });
    for (let i = 0; i < 3; i++) expect((await a.call('GET', '/v1/identity')).status).toBe(200);
    expect((await a.call('GET', '/v1/identity')).status).toBe(429);
    t.now += 1500;
    expect((await a.call('GET', '/v1/identity')).status).toBe(200);
    const b = mk({}, { maxAuthFailures: 3, now: () => t.now });
    for (let i = 0; i < 3; i++) expect((await b.call('GET', '/v1/identity', undefined, { authorization: 'Bearer x' })).status).toBe(401);
    expect((await b.call('GET', '/v1/identity')).status).toBe(429);
  });
  it('refuses a body above the size limit', async () => {
    const { call } = mk({});
    expect((await call('POST', '/v1/plan', 'x'.repeat(MAX_BODY_BYTES + 1))).status).toBe(413);
  });
});

describe('identity and the account pin', () => {
  it('masks the account id to its last four digits', async () => {
    const { json } = mk({});
    const r = await json('GET', '/v1/identity');
    expect(r.body).toMatchObject({ profile: 'lab', accountMasked: '********9012', writable: false });
    expect(r.raw).not.toContain(ACCOUNT);
    expect(r.body.arnMasked).toBe('arn:aws:iam::********9012:user/dev');
  });
  it('refuses a later change of account until restart', async () => {
    let account = ACCOUNT;
    const { json } = mk({ 'sts get-caller-identity': () => identity(account), 'cloudcontrol list-resources': () => ({ ResourceDescriptions: [] }) });
    expect((await json('GET', '/v1/identity')).status).toBe(200);
    account = '999999999999';
    const again = await json('GET', '/v1/identity');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('account-changed');
    expect(again.raw).not.toContain('999999999999');
    const d = await json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::Lambda::Function' }] });
    expect(d.status).toBe(409);
  });
  it('says what to do when the profile has no credentials', async () => {
    const { json } = mk({ 'sts get-caller-identity': () => fail('Unable to locate credentials. You can configure credentials by running "aws configure".') });
    const r = await json('GET', '/v1/identity');
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('credentials');
    expect(r.body.error.message).toContain('aws sso login --profile lab');
  });
});

describe('discovery', () => {
  const body = { regions: ['us-east-1'], types: [{ cfnType: 'AWS::Lambda::Function' }] };

  it('follows pagination and returns every page', async () => {
    const { json, aws } = mk({
      'cloudcontrol list-resources': (o) => (o['starting-token'] === 'T2' ? { ResourceDescriptions: [lambda('c'), lambda('d')] } : o['starting-token'] === 'T1' ? { ResourceDescriptions: [lambda('b')], NextToken: 'T2' } : { ResourceDescriptions: [lambda('a')], NextToken: 'T1' }),
    });
    const r = await json('POST', '/v1/discover', body);
    expect(r.status).toBe(200);
    expect(r.body.resources.map((x) => x.identifier)).toEqual(['a', 'b', 'c', 'd']);
    expect(r.body.account).toBe(ACCOUNT);
    const lists = aws.calls.filter((c) => c[1] === 'list-resources');
    expect(lists).toHaveLength(3);
    expect(lists.every((c) => c.includes('--no-paginate') && c.includes('--type-name=AWS::Lambda::Function') && c.includes('--profile=lab') && c.includes('--region=us-east-1'))).toBe(true);
  });

  it('reads a resource whose list entry carries only its identifier', async () => {
    const { json, aws } = mk({
      'cloudcontrol list-resources': () => ({ ResourceDescriptions: [{ Identifier: 'orders', Properties: '{"FunctionName":"orders"}' }] }),
      'cloudcontrol get-resource': () => ({ ResourceDescription: { Identifier: 'orders', Properties: JSON.stringify({ FunctionName: 'orders', MemorySize: 256, Runtime: 'nodejs22.x' }) } }),
    });
    const r = await json('POST', '/v1/discover', body);
    expect(r.body.resources[0].properties).toMatchObject({ MemorySize: 256 });
    expect(aws.calls.some((c) => c[1] === 'get-resource' && c.includes('--identifier=orders'))).toBe(true);
  });

  it('reports a failing type as an error and still returns the others', async () => {
    const { json } = mk({
      'cloudcontrol list-resources': (o) => (o['type-name'] === 'AWS::S3::Bucket' ? fail('An error occurred (AccessDeniedException): not authorized to perform cloudformation:ListResources') : { ResourceDescriptions: [lambda('a')] }),
    });
    const r = await json('POST', '/v1/discover', { regions: ['us-east-1', 'us-west-2'], types: [{ cfnType: 'AWS::S3::Bucket' }, { cfnType: 'AWS::Lambda::Function' }] });
    expect(r.status).toBe(200);
    expect(r.body.resources.map((x) => `${x.cfnType}@${x.region}`)).toEqual(['AWS::Lambda::Function@us-east-1', 'AWS::Lambda::Function@us-west-2']);
    expect(r.body.errors.map((e) => `${e.cfnType}@${e.region}:${e.code}`)).toEqual(['AWS::S3::Bucket@us-east-1:access-denied', 'AWS::S3::Bucket@us-west-2:access-denied']);
  });

  it('queries a global type once, in us-east-1, and reports it as region "global"', async () => {
    const { json, aws } = mk({ 'cloudcontrol list-resources': () => ({ ResourceDescriptions: [{ Identifier: 'admin', Properties: JSON.stringify({ RoleName: 'admin', Arn: 'x' }) }] }) });
    const r = await json('POST', '/v1/discover', { regions: ['eu-west-1', 'us-west-2'], types: [{ cfnType: 'AWS::IAM::Role', global: true }] });
    expect(r.body.resources.map((x) => x.region)).toEqual(['global']);
    expect(aws.calls.filter((c) => c[1] === 'list-resources')).toHaveLength(1);
    expect(aws.calls.find((c) => c[1] === 'list-resources')).toContain('--region=us-east-1');
  });

  // Cloud Control lists a record set only with HostedZoneId and a listener only with LoadBalancerArn in the ResourceModel: parents first, then one call per parent.
  const perParent = (parents, children, extra = {}) => ({
    'cloudcontrol list-resources': (o) => {
      const model = o['resource-model'] ? JSON.parse(o['resource-model']) : undefined;
      if (o['type-name'] === 'AWS::Route53::HostedZone') return { ResourceDescriptions: parents.map((id) => ({ Identifier: id, Properties: JSON.stringify({ Id: id }) })) };
      if (o['type-name'] === 'AWS::ElasticLoadBalancingV2::LoadBalancer') return { ResourceDescriptions: parents.map((id) => ({ Identifier: id, Properties: JSON.stringify({ LoadBalancerArn: id }) })) };
      return children(model, o);
    },
    ...extra,
  });

  it('lists Route 53 records per hosted zone: the zones first, then ListResources with HostedZoneId in the resource model, reported as global', async () => {
    const { json, aws } = mk(
      perParent(['Z1', 'Z2'], (model) => ({ ResourceDescriptions: [{ Identifier: `${model.HostedZoneId}|www.example.com.|A`, Properties: JSON.stringify({ HostedZoneId: model.HostedZoneId, Name: 'www.example.com.', Type: 'A', TTL: '300', ResourceRecords: ['192.0.2.1'] }) }] })),
    );
    const r = await json('POST', '/v1/discover', { regions: ['eu-west-1', 'us-west-2'], types: [{ cfnType: 'AWS::Route53::RecordSet', global: true }] });
    expect(r.body.errors).toEqual([]);
    expect(r.body.truncated).toEqual([]);
    expect(r.body.resources.map((x) => [x.cfnType, x.region, x.identifier])).toEqual([['AWS::Route53::RecordSet', 'global', 'Z1|www.example.com.|A'], ['AWS::Route53::RecordSet', 'global', 'Z2|www.example.com.|A']]);
    const lists = aws.calls.filter((c) => c[1] === 'list-resources');
    expect(lists.map((c) => [c[2], c.find((a) => a.startsWith('--resource-model='))])).toEqual([
      ['--type-name=AWS::Route53::HostedZone', undefined],
      ['--type-name=AWS::Route53::RecordSet', '--resource-model={"HostedZoneId":"Z1"}'],
      ['--type-name=AWS::Route53::RecordSet', '--resource-model={"HostedZoneId":"Z2"}'],
    ]);
    expect(lists.every((c) => c.includes('--region=us-east-1'))).toBe(true);
    expect(aws.calls.some((c) => c[1] === 'get-resource')).toBe(false); // a parent is listed for its identifier only
  });

  it('lists listeners per load balancer through Cloud Control with LoadBalancerArn in the resource model', async () => {
    const { json, aws } = mk(
      perParent(['arn:lb/1'], (model) => ({ ResourceDescriptions: [{ Identifier: `${model.LoadBalancerArn}/l1`, Properties: JSON.stringify({ ListenerArn: `${model.LoadBalancerArn}/l1`, LoadBalancerArn: model.LoadBalancerArn, Port: 443, Protocol: 'HTTPS' }) }] })),
    );
    const r = await json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::ElasticLoadBalancingV2::Listener' }] });
    expect(r.body.errors).toEqual([]);
    expect(aws.calls.some((c) => c[0] === 'elbv2')).toBe(false);
    expect(r.body.resources).toEqual([{ cfnType: 'AWS::ElasticLoadBalancingV2::Listener', region: 'us-east-1', identifier: 'arn:lb/1/l1', properties: expect.objectContaining({ Port: 443 }) }]);
  });

  it('a parent whose children cannot be listed is an error that blocks reconciliation of the type; the other parents still list', async () => {
    const { json } = mk(
      perParent(['Z1', 'Z2'], (model) => (model.HostedZoneId === 'Z1' ? fail('An error occurred (AccessDeniedException): not authorized to perform route53:ListResourceRecordSets') : { ResourceDescriptions: [{ Identifier: 'Z2|a.|A', Properties: JSON.stringify({ HostedZoneId: 'Z2', Name: 'a.', Type: 'A' }) }] })),
    );
    const r = await json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::Route53::RecordSet', global: true }] });
    expect(r.body.resources.map((x) => x.identifier)).toEqual(['Z2|a.|A']);
    expect(r.body.errors).toHaveLength(1);
    expect(r.body.errors[0]).toMatchObject({ cfnType: 'AWS::Route53::RecordSet', region: 'global', code: 'access-denied', message: expect.stringContaining('HostedZoneId Z1') });
    expect(r.body.errors[0].identifier).toBeUndefined(); // an entry without an identifier marks the whole type incomplete (backend.ts)
  });

  it('a parent list that stops early marks the children incomplete, in the same region label the resources use', async () => {
    const { json } = mk({
      'cloudcontrol list-resources': (o) => (o['type-name'] === 'AWS::Route53::HostedZone' ? { ResourceDescriptions: [{ Identifier: 'Z1', Properties: '{"Id":"Z1"}' }], NextToken: 'again' } : { ResourceDescriptions: [] }),
    });
    const r = await json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::Route53::RecordSet', global: true }] });
    expect(r.body.truncated).toHaveLength(1);
    expect(r.body.truncated[0]).toMatchObject({ cfnType: 'AWS::Route53::RecordSet', region: 'global', reason: expect.stringContaining('AWS::Route53::HostedZone list is incomplete') });
  });

  it('a type that cannot be listed and has no fallback is an error entry, not an abort', async () => {
    const { json } = mk({ 'cloudcontrol list-resources': () => fail('UnsupportedActionException: does not support LIST action') });
    const r = await json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::EC2::Route' }] });
    expect(r.status).toBe(200);
    expect(r.body.errors[0]).toMatchObject({ cfnType: 'AWS::EC2::Route', code: 'unsupported-type' });
  });

  it('stops at the page cap and says the result is incomplete', async () => {
    const { json } = mk({ 'cloudcontrol list-resources': () => ({ ResourceDescriptions: [lambda('a')], NextToken: 'again' }) });
    const r = await json('POST', '/v1/discover', body);
    expect(r.body.truncated).toEqual([{ cfnType: 'AWS::Lambda::Function', region: 'us-east-1', reason: expect.stringMatching(/more resources exist/) }]);
  });

  it('retries throttling with backoff and gives up with a clear error', async () => {
    let n = 0;
    const sleep = vi.fn(async () => {});
    const a = mk({ 'cloudcontrol list-resources': () => (++n < 3 ? fail('An error occurred (ThrottlingException): Rate exceeded') : { ResourceDescriptions: [lambda('a')] }) }, { sleep });
    expect((await a.json('POST', '/v1/discover', body)).body.resources).toHaveLength(1);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([500, 1000]);
    const b = mk({ 'cloudcontrol list-resources': () => fail('ThrottlingException: Rate exceeded') }, { sleep: async () => {} });
    const r = await b.json('POST', '/v1/discover', body);
    expect(r.body.errors[0]).toMatchObject({ code: 'throttled' });
  });

  it('rejects a malformed or hostile request body', async () => {
    const { json, aws } = mk({});
    expect((await json('POST', '/v1/discover', '{not json')).status).toBe(400);
    expect((await json('POST', '/v1/discover', { regions: ['us-east-1; id'], types: [{ cfnType: 'AWS::Lambda::Function' }] })).status).toBe(400);
    expect((await json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: '--type-name=x' }] })).status).toBe(400);
    expect(aws.calls).toHaveLength(0);
  });
});

describe('plan', () => {
  const del = { id: 'd1', operation: 'delete', cfnType: 'AWS::S3::Bucket', region: 'us-east-1', identifier: 'logs' };

  it('is allowed on a read-only bridge, hashes every item, and flags destructive ones', async () => {
    const { json } = mk({});
    const r = await json('POST', '/v1/plan', { mode: 'planning', items: [del, { id: 'c1', operation: 'create', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', desiredState: { FunctionName: 'f' }, costDeltaMonthlyUsd: 2 }] });
    expect(r.status).toBe(200);
    expect(r.body.planHash).toMatch(/^[a-f0-9]{64}$/);
    expect(r.body.items.map((i) => [i.id, i.destructive, i.requiresConfirmName])).toEqual([['d1', true, true], ['c1', false, false]]);
    expect(r.body).toMatchObject({ writable: false, applicable: false, totalCostDeltaMonthlyUsd: 2, requiresConfirmCost: false });
    expect(r.body.items[0].warnings.join(' ')).toMatch(/not discovered/);
    const same = await json('POST', '/v1/plan', { mode: 'planning', items: [del, { id: 'c1', operation: 'create', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', desiredState: { FunctionName: 'f' }, costDeltaMonthlyUsd: 2 }] });
    expect(same.body.planHash).toBe(r.body.planHash);
    const other = await json('POST', '/v1/plan', { mode: 'planning', items: [{ ...del, identifier: 'other' }] });
    expect(other.body.planHash).not.toBe(r.body.planHash);
  });

  it('a patch that removes a property is destructive', async () => {
    const { json } = mk({});
    const r = await json('POST', '/v1/plan', { mode: 'live', items: [{ id: 'u', operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'f', patch: [{ op: 'remove', path: '/Description' }] }] });
    expect(r.body.items[0]).toMatchObject({ destructive: true, requiresConfirmName: true });
  });
});

/** A writable bridge that has discovered one bucket, one Lambda function and one Auto Scaling group. */
async function writable(extra = {}, opts = {}) {
  const ops = {};
  const m = mk({
    'cloudcontrol list-resources': (o) => ({ ResourceDescriptions: o['type-name'] === 'AWS::S3::Bucket' ? [{ Identifier: 'logs', Properties: JSON.stringify({ BucketName: 'logs', Tags: [{ Key: 'Name', Value: 'audit-logs' }] }) }] : o['type-name'] === 'AWS::AutoScaling::AutoScalingGroup' ? [{ Identifier: 'web', Properties: JSON.stringify({ AutoScalingGroupName: 'web', DesiredCapacity: '2' }) }] : [lambda('orders')] }),
    'cloudcontrol create-resource': (o) => ({ ProgressEvent: { RequestToken: 'tok-create', Operation: 'CREATE', OperationStatus: 'IN_PROGRESS', TypeName: o['type-name'] } }),
    'cloudcontrol update-resource': (o) => ({ ProgressEvent: { RequestToken: 'tok-update', Operation: 'UPDATE', OperationStatus: 'IN_PROGRESS', Identifier: o.identifier } }),
    'cloudcontrol delete-resource': (o) => ({ ProgressEvent: { RequestToken: 'tok-delete', Operation: 'DELETE', OperationStatus: 'IN_PROGRESS', Identifier: o.identifier } }),
    'autoscaling set-desired-capacity': () => ({}),
    'cloudcontrol get-resource-request-status': (o) => ops[o['request-token']] ?? fail('ResourceNotFoundException'),
    ...extra,
  }, { allowWrite: true, ...opts });
  const d = await m.json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::S3::Bucket' }, { cfnType: 'AWS::Lambda::Function' }, { cfnType: 'AWS::AutoScaling::AutoScalingGroup' }] });
  expect(d.status).toBe(200);
  m.ops = ops;
  m.plan = async (items, mode = 'live') => (await m.json('POST', '/v1/plan', { mode, items })).body;
  m.apply = (plan, items, more = {}) => m.json('POST', '/v1/apply', { planHash: plan.planHash, mode: 'live', items: items.map((i) => ({ id: i.id, hash: i.hash, ...(i.confirmName ? { confirmName: i.confirmName } : {}) })), ...more });
  return m;
}
const delBucket = { id: 'd1', operation: 'delete', cfnType: 'AWS::S3::Bucket', region: 'us-east-1', identifier: 'logs' };

describe('apply', () => {
  it('every write endpoint is refused with 403 "read-only bridge" without --allow-write', async () => {
    const { json, aws } = mk({});
    const plan = await json('POST', '/v1/plan', { mode: 'live', items: [delBucket] });
    const r = await json('POST', '/v1/apply', { planHash: plan.body.planHash, mode: 'live', items: [{ id: 'd1', hash: plan.body.items[0].hash, confirmName: 'logs' }] });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('read-only');
    expect(r.body.error.message).toMatch(/read-only bridge/);
    expect(aws.calls.some((c) => /create-resource|update-resource|delete-resource|set-desired-capacity/.test(c.join(' ')))).toBe(false);
  });

  it('refuses an unknown plan hash and a mode that is not live; runs nothing', async () => {
    const m = await writable();
    const before = m.aws.calls.length;
    expect((await m.json('POST', '/v1/apply', { planHash: 'a'.repeat(64), mode: 'live', items: [{ id: 'd1', hash: 'b'.repeat(64) }] })).status).toBe(409);
    expect((await m.json('POST', '/v1/apply', { planHash: 'a'.repeat(64), mode: 'planning', items: [{ id: 'd1', hash: 'b'.repeat(64) }] })).status).toBe(400);
    expect(m.aws.calls).toHaveLength(before);
  });

  it('refuses an item whose hash does not match the approved plan, and applies the matching one', async () => {
    const m = await writable();
    const plan = await m.plan([{ id: 'u1', operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', patch: [{ op: 'replace', path: '/MemorySize', value: 512 }] }]);
    const r = await m.apply(plan, [{ id: 'u1', hash: 'c'.repeat(64) }]);
    expect(r.body.results[0]).toMatchObject({ id: 'u1', status: 'refused', code: 'hash-mismatch' });
    expect(m.aws.calls.some((c) => c[1] === 'update-resource')).toBe(false);
    const ok = await m.apply(plan, [plan.items[0]]);
    expect(ok.body.results[0]).toMatchObject({ id: 'u1', status: 'started', token: 'tok-update' });
    const update = m.aws.calls.find((c) => c[1] === 'update-resource');
    expect(update).toContain('--identifier=orders');
    expect(update).toContain('--patch-document=[{"op":"replace","path":"/MemorySize","value":512}]');
    expect(update.some((a) => a.startsWith('--client-token='))).toBe(true);
    const twice = await m.apply(plan, [plan.items[0]]);
    expect(twice.body.results[0]).toMatchObject({ status: 'refused', code: 'already-applied' });
  });

  it('a destructive item needs the typed resource name (the name or the identifier), and a wrong one is refused', async () => {
    const m = await writable();
    const plan = await m.plan([delBucket]);
    expect((await m.apply(plan, [plan.items[0]])).body.results[0]).toMatchObject({ status: 'refused', code: 'confirm-name' });
    expect((await m.apply(plan, [{ ...plan.items[0], confirmName: 'wrong' }])).body.results[0]).toMatchObject({ status: 'refused', code: 'confirm-name' });
    expect(m.aws.calls.some((c) => c[1] === 'delete-resource')).toBe(false);
    const ok = await m.apply(plan, [{ ...plan.items[0], confirmName: 'audit-logs' }]);
    expect(ok.body.results[0]).toMatchObject({ status: 'started', token: 'tok-delete' });
    expect(m.aws.calls.filter((c) => c[1] === 'delete-resource')).toHaveLength(1);
  });

  it('refuses to delete or change anything not discovered in this session', async () => {
    const m = await writable();
    const plan = await m.plan([{ ...delBucket, id: 'x', identifier: 'someone-elses-bucket' }, { id: 's', operation: 'set-desired-capacity', cfnType: 'AWS::AutoScaling::AutoScalingGroup', region: 'us-east-1', identifier: 'unknown-asg', desiredCapacity: 1 }]);
    const r = await m.apply(plan, [{ ...plan.items[0], confirmName: 'someone-elses-bucket' }, plan.items[1]]);
    expect(r.body.results.map((x) => x.code)).toEqual(['not-discovered', 'not-discovered']);
    expect(m.aws.calls.some((c) => /delete-resource|set-desired-capacity/.test(c.join(' ')))).toBe(false);
  });

  it('each item has its own result: one refused, one started', async () => {
    const m = await writable();
    const plan = await m.plan([delBucket, { id: 'c1', operation: 'create', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', desiredState: { FunctionName: 'new' } }]);
    const r = await m.apply(plan, [plan.items[0], plan.items[1]]);
    expect(r.body.results.map((x) => [x.id, x.status])).toEqual([['d1', 'refused'], ['c1', 'started']]);
    const create = m.aws.calls.find((c) => c[1] === 'create-resource');
    expect(create).toContain('--desired-state={"FunctionName":"new"}');
  });

  it('sets an Auto Scaling desired capacity with the service call and follows it to InService', async () => {
    let inService = 2;
    const m = await writable({ 'autoscaling describe-auto-scaling-groups': () => ({ AutoScalingGroups: [{ AutoScalingGroupName: 'web', Instances: Array.from({ length: inService }, (_, i) => ({ InstanceId: `i-${i}`, LifecycleState: 'InService' })) }] }) });
    const plan = await m.plan([{ id: 's', operation: 'set-desired-capacity', cfnType: 'AWS::AutoScaling::AutoScalingGroup', region: 'us-east-1', identifier: 'web', desiredCapacity: 3 }]);
    const r = await m.apply(plan, [plan.items[0]]);
    expect(r.body.results[0].status).toBe('started');
    const set = m.aws.calls.find((c) => c[1] === 'set-desired-capacity');
    expect(set).toEqual(expect.arrayContaining(['--auto-scaling-group-name=web', '--desired-capacity=3']));
    const token = r.body.results[0].token;
    expect((await m.json('GET', `/v1/operations/${token}`)).body).toMatchObject({ status: 'IN_PROGRESS', lifecycle: 'updating', terminal: false, message: '2 of 3 instances in service' });
    inService = 3;
    expect((await m.json('GET', `/v1/operations/${token}`)).body).toMatchObject({ status: 'SUCCESS', lifecycle: 'available', terminal: true });
  });
});

describe('cost cap', () => {
  const big = { id: 'c1', operation: 'create', cfnType: 'AWS::RDS::DBInstance', region: 'us-east-1', desiredState: { DBInstanceIdentifier: 'big' }, costDeltaMonthlyUsd: 250 };
  it('an approved change set above the cap needs confirmCost', async () => {
    const m = await writable();
    const plan = await m.plan([big]);
    expect(plan).toMatchObject({ totalCostDeltaMonthlyUsd: 250, maxMonthlyUsd: 100, requiresConfirmCost: true });
    const r = await m.apply(plan, [plan.items[0]]);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('cost-confirmation-required');
    expect(m.aws.calls.some((c) => c[1] === 'create-resource')).toBe(false);
    const ok = await m.apply(plan, [plan.items[0]], { confirmCost: true });
    expect(ok.body.results[0].status).toBe('started');
  });
  it('the cap is configurable and compares the plan total, not one item', async () => {
    const m = await writable({}, { maxMonthlyUsd: 10 });
    const plan = await m.plan([{ ...big, id: 'a', costDeltaMonthlyUsd: 6 }, { ...big, id: 'b', costDeltaMonthlyUsd: 6 }]);
    expect(plan).toMatchObject({ totalCostDeltaMonthlyUsd: 12, maxMonthlyUsd: 10, requiresConfirmCost: true });
    const under = await m.plan([{ ...big, id: 'a', costDeltaMonthlyUsd: 6 }]);
    expect(under.requiresConfirmCost).toBe(false);
  });
});

describe('account pin on apply', () => {
  it('refuses to apply after the profile resolved to another account', async () => {
    let account = ACCOUNT;
    const m = await writable({ 'sts get-caller-identity': () => identity(account) });
    const plan = await m.plan([{ id: 'u', operation: 'update', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', patch: [{ op: 'replace', path: '/MemorySize', value: 256 }] }]);
    account = '210987654321';
    const r = await m.apply(plan, [plan.items[0]]);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('account-changed');
    expect(m.aws.calls.some((c) => c[1] === 'update-resource')).toBe(false);
  });
});

describe('argument safety', () => {
  const HOSTILE = 'x"; touch /tmp/pwned; $(id) `id` && echo --region=evil --profile=other';
  const allowedWord = /^[a-z0-9-]+$/;

  it('hostile identifiers and names stay one argument each, bound to their option with "=", never interpreted', async () => {
    const m = await writable({ 'cloudcontrol list-resources': () => ({ ResourceDescriptions: [{ Identifier: HOSTILE, Properties: JSON.stringify({ Name: HOSTILE }) }] }) });
    await m.json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::S3::Bucket' }] });
    const plan = await m.plan([{ id: 'd', operation: 'delete', cfnType: 'AWS::S3::Bucket', region: 'us-east-1', identifier: HOSTILE }, { id: 'u', operation: 'update', cfnType: 'AWS::S3::Bucket', region: 'us-east-1', identifier: HOSTILE, patch: [{ op: 'add', path: '/Tags/0', value: { Key: HOSTILE, Value: '--profile=other' } }] }]);
    await m.apply(plan, [{ ...plan.items[0], confirmName: HOSTILE }, plan.items[1]]);
    const written = m.aws.calls.filter((c) => /^(delete|update)-resource$/.test(c[1]));
    expect(written).toHaveLength(2);
    for (const args of m.aws.calls) {
      expect(args[0]).toMatch(allowedWord);
      expect(args[1]).toMatch(allowedWord);
      for (const a of args.slice(2)) expect(a, `argument ${a}`).toMatch(/^--[a-z-]+(=|$)/);
      // exactly one profile and one region option, whatever the data said
      expect(args.filter((a) => a.startsWith('--profile='))).toEqual(['--profile=lab']);
      expect(args.filter((a) => a.startsWith('--region=')).length).toBeLessThanOrEqual(1);
    }
    expect(written[0]).toContain(`--identifier=${HOSTILE}`);
    expect(written[0].filter((a) => a.includes('touch /tmp/pwned'))).toHaveLength(1);
  });

  it('an identifier that looks like an option cannot become one', async () => {
    const m = await writable({ 'cloudcontrol list-resources': () => ({ ResourceDescriptions: [{ Identifier: '--region=evil', Properties: '{"Name":"--debug"}' }] }) });
    await m.json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::S3::Bucket' }] });
    const plan = await m.plan([{ id: 'd', operation: 'delete', cfnType: 'AWS::S3::Bucket', region: 'us-east-1', identifier: '--region=evil' }]);
    await m.apply(plan, [{ ...plan.items[0], confirmName: '--region=evil' }]);
    const del = m.aws.calls.find((c) => c[1] === 'delete-resource');
    expect(del).toContain('--identifier=--region=evil');
    expect(del.filter((a) => a.startsWith('--region='))).toEqual(['--region=us-east-1']);
  });

  it('refuses identifiers with control characters', async () => {
    const m = await writable();
    expect((await m.json('POST', '/v1/plan', { mode: 'live', items: [{ ...delBucket, identifier: 'a\nb' }] })).status).toBe(400);
  });
});

describe('operation status mapping', () => {
  it('mapProgress covers every Cloud Control status', () => {
    expect(mapProgress('CREATE', 'PENDING')).toMatchObject({ lifecycle: 'pending', terminal: false });
    expect(mapProgress('CREATE', 'IN_PROGRESS')).toMatchObject({ lifecycle: 'creating', terminal: false });
    expect(mapProgress('UPDATE', 'IN_PROGRESS')).toMatchObject({ lifecycle: 'updating', terminal: false });
    expect(mapProgress('DELETE', 'IN_PROGRESS')).toMatchObject({ lifecycle: 'deleting', terminal: false });
    expect(mapProgress('CREATE', 'SUCCESS')).toMatchObject({ lifecycle: 'available', removed: false, terminal: true });
    expect(mapProgress('UPDATE', 'SUCCESS')).toMatchObject({ lifecycle: 'available', removed: false, terminal: true });
    expect(mapProgress('DELETE', 'SUCCESS')).toMatchObject({ lifecycle: 'deleted', removed: true, terminal: true });
    expect(mapProgress('UPDATE', 'FAILED')).toMatchObject({ lifecycle: 'failed', terminal: true });
    expect(mapProgress('UPDATE', 'CANCEL_COMPLETE')).toMatchObject({ lifecycle: 'failed', terminal: true });
    expect(mapProgress('DELETE', 'CANCEL_IN_PROGRESS')).toMatchObject({ lifecycle: 'deleting', terminal: false });
    expect(mapProgress('CREATE', 'SOMETHING_NEW')).toMatchObject({ lifecycle: 'unknown', terminal: false });
  });

  it('polls an operation: creating, then failed with the status message', async () => {
    const m = await writable();
    const plan = await m.plan([{ id: 'c1', operation: 'create', cfnType: 'AWS::Lambda::Function', region: 'us-east-1', desiredState: { FunctionName: 'new' } }]);
    await m.apply(plan, [plan.items[0]]);
    m.ops['tok-create'] = { ProgressEvent: { RequestToken: 'tok-create', Operation: 'CREATE', OperationStatus: 'IN_PROGRESS', Identifier: 'new', TypeName: 'AWS::Lambda::Function' } };
    expect((await m.json('GET', '/v1/operations/tok-create')).body).toMatchObject({ status: 'IN_PROGRESS', lifecycle: 'creating', terminal: false, identifier: 'new' });
    m.ops['tok-create'] = { ProgressEvent: { RequestToken: 'tok-create', Operation: 'CREATE', OperationStatus: 'FAILED', StatusMessage: 'The role defined for the function cannot be assumed by Lambda.', ErrorCode: 'InvalidRequest' } };
    const failed = (await m.json('GET', '/v1/operations/tok-create')).body;
    expect(failed).toMatchObject({ lifecycle: 'failed', terminal: true, errorCode: 'InvalidRequest', message: 'The role defined for the function cannot be assumed by Lambda.' });
    const calls = m.aws.calls.length;
    await m.json('GET', '/v1/operations/tok-create');
    expect(m.aws.calls).toHaveLength(calls); // a finished operation is not asked again
  });

  it('a successful delete is removed, and the resource is no longer deletable', async () => {
    const m = await writable();
    const plan = await m.plan([delBucket]);
    await m.apply(plan, [{ ...plan.items[0], confirmName: 'logs' }]);
    m.ops['tok-delete'] = { ProgressEvent: { RequestToken: 'tok-delete', Operation: 'DELETE', OperationStatus: 'SUCCESS', Identifier: 'logs' } };
    expect((await m.json('GET', '/v1/operations/tok-delete')).body).toMatchObject({ lifecycle: 'deleted', removed: true, terminal: true });
    const again = await m.plan([{ ...delBucket, id: 'd2' }]);
    expect((await m.apply(again, [{ ...again.items[0], confirmName: 'logs' }])).body.results[0].code).toBe('not-discovered');
  });

  it('honours RetryAfter and a request token it never issued is unknown', async () => {
    const t = 1_700_000_000_000;
    const m = await writable({}, { now: () => t });
    const plan = await m.plan([delBucket]);
    await m.apply(plan, [{ ...plan.items[0], confirmName: 'logs' }]);
    m.ops['tok-delete'] = { ProgressEvent: { RequestToken: 'tok-delete', Operation: 'DELETE', OperationStatus: 'IN_PROGRESS', RetryAfter: (t + 4000) / 1000 } };
    expect((await m.json('GET', '/v1/operations/tok-delete')).body.retryAfterMs).toBe(4000);
    expect((await m.json('GET', '/v1/operations/never-issued')).status).toBe(404);
  });

  it('a throttled poll answers 429 with a retry hint instead of failing the operation', async () => {
    const m = await writable({ 'cloudcontrol get-resource-request-status': () => fail('ThrottlingException: Rate exceeded') });
    const plan = await m.plan([delBucket]);
    await m.apply(plan, [{ ...plan.items[0], confirmName: 'logs' }]);
    const r = await m.json('GET', '/v1/operations/tok-delete');
    expect(r.status).toBe(429);
    expect(r.body.error).toMatchObject({ code: 'throttled', retryAfterMs: 5000 });
  });
});

describe('secrets never reach a response or a log', () => {
  const SECRET_KEY = 'AKIAIOSFODNN7EXAMPLE';
  // AWS's documented example secret, split so the repository secret scan does not read it as a real key
  const SECRET_VAL = 'wJalrXUtnFEMI/K7MDENG/' + 'bPxRfiCYEXAMPLEKEY';

  it('redact removes keys, session tokens, authorization and the bridge token', () => {
    const text = `x ${SECRET_KEY} aws_secret_access_key=${SECRET_VAL} Authorization: Bearer abcdefghijkl1234 ${TOKEN}`;
    const out = redact(text, [TOKEN]);
    for (const s of [SECRET_KEY, SECRET_VAL, 'abcdefghijkl1234', TOKEN]) expect(out).not.toContain(s);
  });

  it('scrubProperties hides passwords, tokens and Lambda environment values but keeps names and ARNs', () => {
    const out = scrubProperties({ MasterUserPassword: 'hunter2', ApiKey: 'k', SecretArn: 'arn:aws:secretsmanager:x', Environment: { Variables: { DB_URL: 'postgres://u:p@h/db', MODE: 'prod' } }, Nested: { AccessToken: 't', TokenName: 'ok' } });
    expect(out).toEqual({ MasterUserPassword: '[redacted]', ApiKey: '[redacted]', SecretArn: 'arn:aws:secretsmanager:x', Environment: { Variables: { DB_URL: '[redacted]', MODE: '[redacted]' } }, Nested: { AccessToken: '[redacted]', TokenName: 'ok' } });
  });

  it('error text from the CLI is redacted in responses, and the logs hold only method, route, status and time', async () => {
    const m = mk({
      'cloudcontrol list-resources': (o) => (o['type-name'] === 'AWS::S3::Bucket' ? fail(`An error occurred (AccessDenied): ${SECRET_KEY} aws_secret_access_key=${SECRET_VAL}`) : { ResourceDescriptions: [{ Identifier: 'f', Properties: JSON.stringify({ FunctionName: 'f', Environment: { Variables: { PASSWORD: 'pw-123' } }, DBPassword: 'pw-456' }) }] }),
    }, { allowWrite: true });
    const d = await m.json('POST', '/v1/discover', { regions: ['us-east-1'], types: [{ cfnType: 'AWS::S3::Bucket' }, { cfnType: 'AWS::Lambda::Function' }] });
    await m.json('GET', '/v1/identity');
    await m.call('GET', '/v1/identity', undefined, { authorization: 'Bearer wrong-token-value' });
    await m.call('GET', '/v1/operations/some-token');
    const everything = [d.raw, ...m.logs].join('\n');
    for (const s of [SECRET_KEY, SECRET_VAL, 'pw-123', 'pw-456', TOKEN, 'wrong-token-value']) expect(everything, s).not.toContain(s);
    expect(m.logs.length).toBeGreaterThanOrEqual(4);
    for (const line of m.logs) expect(line).toMatch(/^\S+ [A-Z]+ \/\S* \d{3} \d+ms$/);
    expect(m.logs.join('\n')).toContain('/v1/operations/:token');
  });
});

describe('real server wrapper', () => {
  it('binds 127.0.0.1 only, serves with the token, and a taken port fails instead of moving', async () => {
    const aws = fakeAws({ 'sts get-caller-identity': () => identity() });
    const a = createBridge({ profile: 'lab', token: TOKEN, port: 0, runner: aws.runner, log: () => {} });
    const addr = await a.listen(0);
    try {
      expect(addr.address).toBe('127.0.0.1');
      const ok = await fetch(`http://127.0.0.1:${addr.port}/v1/identity`, { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(ok.status).toBe(200);
      expect((await ok.json()).accountMasked).toBe('********9012');
      expect((await fetch(`http://127.0.0.1:${addr.port}/v1/identity`)).status).toBe(401);
      const big = await fetch(`http://127.0.0.1:${addr.port}/v1/plan`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: 'x'.repeat(MAX_BODY_BYTES + 10) }).catch(() => null);
      if (big) expect(big.status).toBe(413);
      const b = createBridge({ profile: 'lab', token: TOKEN, port: addr.port, runner: aws.runner, log: () => {} });
      await expect(b.listen(addr.port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await a.close();
    }
  });
});
