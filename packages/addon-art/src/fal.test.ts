import { describe, expect, it } from 'vitest';
import { createCredentialStore } from './credentials';
import { DEFAULT_RETRY, FAL_ERROR_TEXT, FalError, classifyHttp, createFalClient, createLimiter, retryDelayMs, withRetry, type FetchLike } from './fal';
import { FAKE_KEY, fakeClock, fakeFal, rawBytes, makeSprite } from './testkit';

const input = { prompt: 'a worker' };
const ENDPOINT = 'fal-ai/flux-2/klein/9b/edit';

function setup(o: Parameters<typeof fakeFal>[0] = {}, extra: { key?: string | null; proxy?: string } = {}) {
  const server = fakeFal(o);
  const clock = fakeClock();
  const creds = createCredentialStore();
  if (extra.key !== null) creds.setKey(extra.key ?? FAKE_KEY);
  if (extra.proxy) creds.setProxyUrl(extra.proxy);
  const client = createFalClient({ fetch: server.fetch, credentials: creds, clock });
  return { server, clock, creds, client };
}

const asText = (b: string | Uint8Array | undefined): string => (typeof b === 'string' ? b : '');

describe('queue protocol (recorded-shape fixtures from the brief)', () => {
  it('submits to queue.fal.run, polls the returned status_url, then fetches the returned response_url', async () => {
    const { server, client } = setup();
    const { output, requestId } = await client.run(ENDPOINT, input);
    expect(requestId).toBe('req-0');
    expect(output.images?.[0]?.url).toBe('https://v3.fal.media/files/result.png');
    const [submit, ...rest] = server.requests;
    expect(submit).toMatchObject({ method: 'POST', url: `https://queue.fal.run/${ENDPOINT}` });
    expect(JSON.parse(asText(submit!.body))).toEqual(input);
    expect(submit!.headers.authorization).toBe(`Key ${FAKE_KEY}`);
    expect(submit!.headers['content-type']).toBe('application/json');
    expect(rest.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET https://queue.fal.run/fal-ai/flux-2/requests/req-0/status',
      'GET https://queue.fal.run/fal-ai/flux-2/requests/req-0/status',
      'GET https://queue.fal.run/fal-ai/flux-2/requests/req-0/status',
      'GET https://queue.fal.run/fal-ai/flux-2/requests/req-0',
    ]);
  });

  it('uses the returned urls verbatim: the server returns owner/app urls and a hand-built full-path url would be 405', async () => {
    const { server, client } = setup();
    await client.run(ENDPOINT, input);
    expect(server.requests.some((r) => r.url.includes('/klein/9b/edit/requests/'))).toBe(false);
    expect(server.requests.some((r) => r.url.includes('/fal-ai/flux-2/requests/'))).toBe(true);
  });

  it('polls with backoff 1.5 s x1.3 capped at 5 s', async () => {
    const { clock, client } = setup({ statuses: Array(8).fill('IN_PROGRESS').concat('COMPLETED') });
    await client.run(ENDPOINT, input);
    const polls = clock.sleeps;
    expect(polls[0]).toBe(1500);
    expect(polls[1]).toBeCloseTo(1950, 5);
    expect(polls[2]).toBeCloseTo(2535, 5);
    expect(Math.max(...polls)).toBe(5000);
    expect(polls.slice(-3)).toEqual([5000, 5000, 5000]);
  });

  it('reports queue progress', async () => {
    const { client } = setup();
    const seen: string[] = [];
    await client.run(ENDPOINT, input, { onStatus: (s) => void seen.push(s.status) });
    expect(seen).toEqual(['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED']);
  });

  it('stops at the deadline, cancels the request on fal and says it took too long', async () => {
    const { server, client } = setup({ statuses: ['IN_PROGRESS'] });
    await expect(client.run(ENDPOINT, input, { deadlineMs: 20_000 })).rejects.toMatchObject({ kind: 'timeout', message: FAL_ERROR_TEXT.timeout });
    expect(server.requests.at(-1)).toMatchObject({ method: 'PUT', url: 'https://queue.fal.run/fal-ai/flux-2/requests/req-0/cancel' });
  });

  it('cancels on abort: sends the cancel PUT and throws a cancelled error', async () => {
    const { server, client } = setup({ statuses: ['IN_PROGRESS'] });
    const ctl = new AbortController();
    const p = client.run(ENDPOINT, input, { signal: ctl.signal, onStatus: () => ctl.abort() });
    await expect(p).rejects.toMatchObject({ kind: 'cancelled' });
    expect(server.requests.some((r) => r.method === 'PUT' && r.url.endsWith('/cancel'))).toBe(true);
  });

  it('maps cancel responses: 200 and 202 cancelled, 400 already completed, 404 unknown', async () => {
    for (const [status, want] of [[200, 'cancelled'], [202, 'cancelled'], [400, 'already-completed'], [404, 'not-found']] as const) {
      const { client } = setup({ cancelStatus: status });
      const h = await client.submit(ENDPOINT, input);
      expect(await client.cancel(h)).toBe(want);
    }
  });

  it('a finished job that reports an error is a failure with a plain message and is not retried', async () => {
    const { server, client } = setup({ statuses: ['COMPLETED'], statusBody: () => ({ status: 'COMPLETED', error: 'blocked', error_type: 'content_policy_violation' }) });
    await expect(client.run(ENDPOINT, input)).rejects.toMatchObject({ kind: 'content_policy', retryable: false });
    expect(server.submits).toBe(1);
  });

  it('rejects an output that has no images', async () => {
    const server = fakeFal();
    const base = server.fetch;
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    const bad: FetchLike = async (url, init) => (url.endsWith('/req-0') ? new Response('{"nothing":true}', { status: 200 }) : base(url, init));
    const client = createFalClient({ fetch: bad, credentials: creds, clock: fakeClock() });
    await expect(client.run(ENDPOINT, input)).rejects.toMatchObject({ kind: 'bad_response' });
  });
});

describe('retry policy by error class', () => {
  it('retries 429 and 5xx with exponential backoff, then succeeds', async () => {
    const { clock, client, server } = setup({ submit: (n) => (n < 2 ? { status: n === 0 ? 429 : 503, json: { detail: 'busy' } } : undefined) });
    await client.run(ENDPOINT, input);
    expect(server.submits).toBe(3);
    expect(clock.sleeps.slice(0, 2)).toEqual([2000, 4000]);
  });

  it('honours X-Fal-needs-retry on a raw 429 and Retry-After, within the cap', () => {
    const e = new FalError('rate_limit', { retryAfterMs: 9000 });
    expect(retryDelayMs(e, 1)).toBe(9000);
    expect(retryDelayMs(new FalError('rate_limit', { retryAfterMs: 999_999 }), 1)).toBe(DEFAULT_RETRY.maxMs);
    expect(classifyHttp(429, '')).toBe('rate_limit');
    expect(classifyHttp(400, '', { get: (n) => (n === 'x-fal-needs-retry' ? '1' : null) })).toBe('rate_limit');
  });

  it('gives up after the attempt budget', async () => {
    const { client, server } = setup({ submit: () => ({ status: 500, json: {} }) });
    await expect(client.run(ENDPOINT, input)).rejects.toMatchObject({ kind: 'server' });
    expect(server.submits).toBe(DEFAULT_RETRY.maxAttempts);
  });

  it('does not retry auth, invalid input, content policy, quota or not found', async () => {
    const cases: [number, unknown, string][] = [
      [401, { detail: 'Unauthorized' }, 'auth'],
      [403, { detail: 'User is locked. Reason: Exhausted balance.' }, 'quota'],
      [422, { detail: [{ msg: 'bad', type: 'value_error' }] }, 'invalid_input'],
      [422, { detail: [{ type: 'content_policy_violation', msg: 'no' }] }, 'content_policy'],
      [404, { detail: 'Not found' }, 'not_found'],
    ];
    for (const [status, body, kind] of cases) {
      const { client, server } = setup({ submit: () => ({ status, json: body }) });
      await expect(client.run(ENDPOINT, input)).rejects.toMatchObject({ kind, message: FAL_ERROR_TEXT[kind as keyof typeof FAL_ERROR_TEXT] });
      expect(server.submits).toBe(1);
    }
  });

  it('a network failure is retried and then reported in plain words', async () => {
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    let n = 0;
    const client = createFalClient({ fetch: () => { n++; return Promise.reject(new TypeError(`Failed to fetch ${FAKE_KEY}`)); }, credentials: creds, clock: fakeClock() });
    const err = (await client.run(ENDPOINT, input).catch((e: unknown) => e)) as FalError;
    expect(err.kind).toBe('network');
    expect(err.message).toBe(FAL_ERROR_TEXT.network);
    expect(err.detail).not.toContain(FAKE_KEY);
    expect(n).toBe(DEFAULT_RETRY.maxAttempts);
  });

  it('withRetry stops on a cancel signal during the wait', async () => {
    const ctl = new AbortController();
    const clock = fakeClock();
    let calls = 0;
    await expect(withRetry(async () => { calls++; ctl.abort(); throw new FalError('server'); }, { clock, signal: ctl.signal })).rejects.toMatchObject({ kind: 'cancelled' });
    expect(calls).toBe(1);
  });
});

describe('limiter', () => {
  it('never runs more than the limit at once and releases in order', async () => {
    const limiter = createLimiter({ maxConcurrent: 2, clock: fakeClock() });
    let active = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const task = (): Promise<void> => limiter.run(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((r) => gates.push(r));
      active--;
    });
    const all = [task(), task(), task(), task()];
    await Promise.resolve();
    await Promise.resolve();
    expect(limiter.active).toBe(2);
    expect(limiter.pending).toBe(2);
    while (gates.length) {
      gates.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    await Promise.all(all);
    expect(peak).toBe(2);
  });

  it('removes a waiting task when its signal aborts', async () => {
    const limiter = createLimiter({ maxConcurrent: 1, clock: fakeClock() });
    let release: () => void = () => undefined;
    const first = limiter.run(() => new Promise<void>((r) => (release = r)));
    const ctl = new AbortController();
    const waiting = limiter.run(async () => 'never', ctl.signal);
    ctl.abort();
    await expect(waiting).rejects.toMatchObject({ kind: 'cancelled' });
    release();
    await first;
    expect(limiter.pending).toBe(0);
  });

  it('spaces starts when a minimum spacing is set', async () => {
    const clock = fakeClock();
    const limiter = createLimiter({ maxConcurrent: 3, minSpacingMs: 250, clock });
    await Promise.all([limiter.run(async () => 1), limiter.run(async () => 2), limiter.run(async () => 3)]);
    expect(clock.sleeps).toEqual([250, 250]); // fake time advances while sleeping, so starts happen at 0, 250 and 500
  });

  it('the client limits concurrent runs to the configured count (default 2)', async () => {
    const server = fakeFal();
    let inFlight = 0;
    let peak = 0;
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    const wrapped: FetchLike = async (url, init) => {
      if (init?.method === 'POST' && url.startsWith('https://queue.fal.run')) {
        inFlight++;
        peak = Math.max(peak, inFlight);
      }
      const r = await server.fetch(url, init);
      if (url.endsWith('/req-0') || /req-\d$/.test(url)) inFlight = Math.max(0, inFlight - 1);
      return r;
    };
    const client = createFalClient({ fetch: wrapped, credentials: creds, clock: fakeClock() });
    await Promise.all([1, 2, 3, 4, 5].map(() => client.run(ENDPOINT, input)));
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe('the key goes only where it should', () => {
  it('sends the key to queue, rest and api hosts and to nothing else', async () => {
    const { server, client } = setup();
    await client.uploadReference(new Uint8Array([1, 2, 3]));
    await client.run(ENDPOINT, input);
    const url = await client.downloadImage('https://v3.fal.media/files/result.png');
    expect(url.length).toBeGreaterThan(0);
    await client.checkConnection();
    for (const r of server.requests) {
      const host = new URL(r.url).host;
      const hasKey = JSON.stringify(r.headers).includes('s3cr3t') || asText(r.body).includes('s3cr3t') || r.url.includes('s3cr3t');
      if (['queue.fal.run', 'rest.fal.ai', 'api.fal.ai'].includes(host)) expect(r.headers.authorization, r.url).toBe(`Key ${FAKE_KEY}`);
      else {
        expect(hasKey, r.url).toBe(false);
        expect(r.headers.authorization, r.url).toBeUndefined();
      }
    }
    expect(server.hostsSeen().sort()).toEqual(['api.fal.ai', 'queue.fal.run', 'rest.fal.ai', 'v3.fal.media']);
  });

  it('the key never appears in a url or a request body', async () => {
    const { server, client } = setup();
    await client.run(ENDPOINT, input);
    for (const r of server.requests) {
      expect(r.url).not.toContain('s3cr3t');
      expect(asText(r.body)).not.toContain('s3cr3t');
    }
  });

  it('refuses to follow a status url on a host that is not on the list, and never sends the key there', async () => {
    const { server, client } = setup({ submit: (n) => ({ status: 200, json: { request_id: 'r', response_url: 'https://evil.example/r', status_url: 'https://evil.example/s', cancel_url: 'https://evil.example/c' } }) });
    await expect(client.run(ENDPOINT, input)).rejects.toMatchObject({ kind: 'blocked_host' });
    expect(server.requests.some((r) => r.url.includes('evil.example'))).toBe(false);
  });

  it('refuses to download from a host outside the media list', async () => {
    const { server, client } = setup();
    await expect(client.downloadImage('https://evil.example/a.png')).rejects.toMatchObject({ kind: 'blocked_host' });
    expect(server.requests).toHaveLength(0);
  });

  it('with no key set it stops before any request', async () => {
    const { server, client } = setup({}, { key: null });
    await expect(client.run(ENDPOINT, input)).rejects.toMatchObject({ kind: 'no_key', message: FAL_ERROR_TEXT.no_key });
    expect(server.requests).toHaveLength(0);
  });

  it('server text that echoes the key is redacted from error detail and never in the message', async () => {
    const { client } = setup({ submit: () => ({ status: 401, json: { detail: `bad key ${FAKE_KEY}` } }) });
    const err = (await client.run(ENDPOINT, input).catch((e: unknown) => e)) as FalError;
    expect(err.kind).toBe('auth');
    expect(err.message).not.toContain('s3cr3t');
    expect(String(err.detail)).not.toContain('s3cr3t');
    expect(JSON.stringify(err)).not.toContain('s3cr3t');
    expect(err.stack ?? '').not.toContain('s3cr3t');
  });

  it('with a proxy, requests go to the proxy with a target header and carry no key', async () => {
    const { server, client } = setup({}, { proxy: 'https://proxy.example.com/fal' });
    const seen: string[] = [];
    const inner = server.fetch;
    const proxyFetch: FetchLike = async (url, init) => {
      seen.push(url);
      const target = new Headers(init?.headers).get('x-fal-target-url');
      return target ? inner(target, { ...init, headers: {} }) : inner(url, init);
    };
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    creds.setProxyUrl('https://proxy.example.com/fal');
    const proxied = createFalClient({ fetch: proxyFetch, credentials: creds, clock: fakeClock() });
    await proxied.run(ENDPOINT, input);
    expect(client).toBeDefined();
    expect(seen.filter((u) => u.startsWith('https://proxy.example.com/fal')).length).toBeGreaterThan(2);
    expect(seen.some((u) => u.startsWith('https://queue.fal.run'))).toBe(false);
  });

  it('the proxy path sends no Authorization header from the page', async () => {
    const headersSeen: Headers[] = [];
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    creds.setProxyUrl('https://proxy.example.com/fal');
    const server = fakeFal();
    const f: FetchLike = async (url, init) => {
      headersSeen.push(new Headers(init?.headers));
      return server.fetch(new Headers(init?.headers).get('x-fal-target-url') ?? url, { ...init, headers: {} });
    };
    await createFalClient({ fetch: f, credentials: creds, clock: fakeClock() }).run(ENDPOINT, input);
    expect(headersSeen.every((h) => h.get('authorization') === null)).toBe(true);
  });
});

describe('reference upload and download', () => {
  it('uploads with initiate (key) then PUT to the signed url (no key) and reuses the url for the same bytes', async () => {
    const { server, client } = setup();
    const bytes = await rawBytes(makeSprite({ size: 16 }));
    const a = await client.uploadReference(bytes, 'image/png');
    const b = await client.uploadReference(bytes, 'image/png');
    expect(a).toBe('https://v3.fal.media/files/ref-1.png');
    expect(b).toBe(a);
    expect(server.requests).toHaveLength(2);
    const [init, put] = server.requests;
    expect(init).toMatchObject({ method: 'POST', url: 'https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3' });
    expect(JSON.parse(asText(init!.body))).toMatchObject({ content_type: 'image/png' });
    expect(init!.headers.authorization).toBe(`Key ${FAKE_KEY}`);
    expect(put).toMatchObject({ method: 'PUT', url: 'https://v3.fal.media/upload/1' });
    expect(put!.headers.authorization).toBeUndefined();
    expect(put!.headers['content-type']).toBe('image/png');
    client.forgetUploads();
    await client.uploadReference(bytes, 'image/png');
    expect(server.requests).toHaveLength(4);
  });

  it('refuses an initiate answer that points outside the media host', async () => {
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    const f: FetchLike = async () => new Response(JSON.stringify({ file_url: 'https://evil.example/f.png', upload_url: 'https://evil.example/u' }), { status: 200 });
    await expect(createFalClient({ fetch: f, credentials: creds, clock: fakeClock() }).uploadReference(new Uint8Array([1]))).rejects.toMatchObject({ kind: 'blocked_host' });
  });

  it('downloads image bytes without any credential', async () => {
    const { server, client } = setup();
    const bytes = await client.downloadImage('https://v3.fal.media/files/result.png');
    expect(bytes.length).toBeGreaterThan(12);
    expect(server.requests[0]!.headers.authorization).toBeUndefined();
  });

  it('refuses an oversized or empty download', async () => {
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    const f: FetchLike = async () => new Response(new Uint8Array(0), { status: 200 });
    await expect(createFalClient({ fetch: f, credentials: creds, clock: fakeClock() }).downloadImage('https://v3.fal.media/a.png')).rejects.toMatchObject({ kind: 'bad_response' });
    const big = createFalClient({ fetch: async () => new Response(new Uint8Array(100), { status: 200 }), credentials: creds, clock: fakeClock(), maxDownloadBytes: 10 });
    await expect(big.downloadImage('https://v3.fal.media/a.png')).rejects.toMatchObject({ kind: 'bad_response' });
  });
});

describe('endpoint ids', () => {
  it('rejects a malformed endpoint before any request', async () => {
    const { server, client } = setup();
    for (const bad of ['', 'no-slash', '../x/y', 'fal-ai//x', 'https://evil.example/x/y', 'fal-ai/x?y=1']) await expect(client.submit(bad, input)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(server.requests).toHaveLength(0);
  });
});
