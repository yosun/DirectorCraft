import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BridgeError, createBridgeClient } from './client';
import { ApplyRequestSchema, DiscoverRequestSchema, OpSpecSchema, PlanRequestSchema, RefreshRequestSchema } from './protocol';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/protocol-cases.json', import.meta.url), 'utf8')) as Record<string, { valid: unknown[]; invalid: unknown[] }>;

describe('protocol schemas (the bridge validators are checked against the same fixtures in scripts/aws-bridge.test.mjs)', () => {
  const schemas = { discoverRequest: DiscoverRequestSchema, refreshRequest: RefreshRequestSchema, opSpec: OpSpecSchema, planRequest: PlanRequestSchema, applyRequest: ApplyRequestSchema };
  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name}: accepts the valid cases and rejects the invalid ones`, () => {
      const f = fixtures[name]!;
      for (const v of f.valid) expect(schema.safeParse(v).success, JSON.stringify(v)).toBe(true);
      for (const v of f.invalid) expect(schema.safeParse(v).success, JSON.stringify(v)).toBe(false);
    });
  }
});

const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const identityBody = { profile: 'lab', accountMasked: '********9012', arnMasked: 'arn:aws:iam::********9012:user/dev', writable: false, maxMonthlyUsd: 100 };
const client = (f: typeof fetch, extra: { timeoutMs?: number } = {}) => createBridgeClient({ token: 'tok', fetch: f, ...extra });
const failsWith = async (p: Promise<unknown>): Promise<BridgeError> => {
  try { await p; } catch (e) { return e as BridgeError; }
  throw new Error('expected a BridgeError');
};

describe('bridge client', () => {
  it('sends the bearer token, no cookies, and parses a typed answer', async () => {
    const f = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => reply(200, identityBody));
    const id = await client(f as unknown as typeof fetch).identity();
    expect(id.accountMasked).toBe('********9012');
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:8788/v1/identity');
    expect(init).toMatchObject({ method: 'GET', credentials: 'omit', headers: { authorization: 'Bearer tok' } });
  });

  it('says how to start the bridge when nothing answers', async () => {
    const e = await failsWith(client((async () => { throw new TypeError('fetch failed'); }) as typeof fetch).identity());
    expect(e.code).toBe('unreachable');
    expect(e.message).toBe('The bridge is not running on 127.0.0.1:8788. Start it with: node scripts/aws-bridge.mjs --profile <name>');
  });

  it('names the host and port it was configured with', async () => {
    const c = createBridgeClient({ baseUrl: 'http://127.0.0.1:9001/', token: 't', fetch: (async () => { throw new TypeError('x'); }) as typeof fetch });
    expect((await failsWith(c.identity())).message).toContain('127.0.0.1:9001');
  });

  it('turns HTTP failures into plain English', async () => {
    const f = (status: number, code: string, message = 'm', extra = {}) => client((async () => reply(status, { error: { code, message, ...extra } })) as typeof fetch);
    expect((await failsWith(f(401, 'unauthorized').identity())).message).toMatch(/rejected the token.*Paste the token/);
    expect((await failsWith(f(403, 'origin-not-allowed').identity())).code).toBe('origin');
    expect((await failsWith(f(403, 'read-only').apply({ planHash: 'a'.repeat(64), mode: 'live', items: [{ id: 'a', hash: 'b'.repeat(64) }] }))).message).toMatch(/read-only.*--allow-write/);
    const rate = await failsWith(f(429, 'throttled', 'AWS is throttling this account.').identity());
    expect(rate).toMatchObject({ code: 'rate-limited', bridgeCode: 'throttled', message: 'AWS is throttling this account.' });
    const acct = await failsWith(f(409, 'account-changed', 'The profile now resolves to account ********3456.').identity());
    expect(acct).toMatchObject({ code: 'bridge', bridgeCode: 'account-changed', status: 409 });
    expect(acct.message).toContain('********3456');
  });

  it('a reply this app does not understand is a version problem, not a crash', async () => {
    const e = await failsWith(client((async () => reply(200, { hello: 'world' })) as typeof fetch).identity());
    expect(e.code).toBe('bad-response');
    expect(e.message).toMatch(/different versions/);
  });

  it('times out with the number of seconds and honours an abort signal', async () => {
    const hang = ((_u: unknown, init?: RequestInit) => new Promise((_r, rej) => { const stop = () => rej(new DOMException('aborted', 'AbortError')); if (init?.signal?.aborted) stop(); else init?.signal?.addEventListener('abort', stop); })) as unknown as typeof fetch;
    const slow = await failsWith(client(hang).identity({ timeoutMs: 20 }));
    expect(slow.code).toBe('timeout');
    expect(slow.message).toMatch(/did not answer within \d+ seconds/);
    const ctl = new AbortController();
    const p = failsWith(client(hang).discover({ regions: ['us-east-1'], types: [{ cfnType: 'AWS::Lambda::Function' }] }, { signal: ctl.signal }));
    ctl.abort();
    expect((await p).code).toBe('aborted');
    const pre = new AbortController();
    pre.abort();
    expect((await failsWith(client(hang).identity({ signal: pre.signal }))).code).toBe('aborted');
  });

  it('encodes the operation token in the path', async () => {
    const f = vi.fn(async (_url: RequestInfo | URL) => reply(200, { token: 'a/b', operation: 'update', cfnType: 'AWS::X::Y', region: 'us-east-1', status: 'SUCCESS', lifecycle: 'available', removed: false, terminal: true }));
    await client(f as unknown as typeof fetch).operation('a/b');
    expect(f.mock.calls[0]![0]).toBe('http://127.0.0.1:8788/v1/operations/a%2Fb');
  });
});
