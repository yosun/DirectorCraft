import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isFalError } from './fal';
import { createHostedFalGateway, HOSTED_ERROR_CODES, HOSTED_OUT_OF_CREDIT_WORDS, toHostedFalError, type HostedArtService, type HostedCharge, type HostedErrorCode, type HostedJob } from './hosted';
import { fakeClock } from './testkit';

/** Stands in for the account add-on's error class: same name and fields, which is all `hosted.ts` relies on. */
class PlatformError extends Error {
  readonly code: HostedErrorCode;
  readonly status: number | undefined;
  constructor(code: HostedErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'PlatformError';
    this.code = code;
    this.status = status;
  }
}
type FalJobResponse = HostedJob;
type HostedGateway = HostedArtService;

const OUT = { images: [{ url: 'https://v3.fal.media/files/a.png' }] };
const job = (o: Partial<FalJobResponse> = {}): FalJobResponse => ({ jobId: 'j1', status: 'completed', result: OUT, quoteMicroUsd: 160_000, refunded: false, ...o });

function fakeGateway(over: Partial<HostedGateway> = {}): HostedGateway & { calls: string[] } {
  const calls: string[] = [];
  const g: HostedGateway & { calls: string[] } = {
    calls,
    submit: vi.fn(async (req) => { calls.push(`submit ${req.endpointId}`); return { jobId: 'j1', quoteMicroUsd: 160_000, balanceMicroUsd: 3_840_000 }; }),
    getJob: vi.fn(async (id) => { calls.push(`job ${id}`); return job(); }),
    cancelJob: vi.fn(async (id) => { calls.push(`cancel ${id}`); return job({ status: 'cancelled', refunded: true, result: undefined }); }),
    uploadReference: vi.fn(async () => 'https://v3.fal.media/files/ref.png'),
    ...over,
  };
  return g;
}
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const mk = (g: HostedGateway, o: Partial<Parameters<typeof createHostedFalGateway>[0]> = {}) => {
  const fetch = vi.fn(async () => new Response(png, { status: 200 }));
  return { fetch, hosted: createHostedFalGateway({ gateway: g, fetch, clock: fakeClock(), ...o }) };
};

describe('hosted fal gateway', () => {
  it('makes no call when it is created', () => {
    const g = fakeGateway();
    mk(g);
    expect(g.calls).toEqual([]);
    expect(g.submit).not.toHaveBeenCalled();
  });

  it('run: submit, poll to completion, return the output and the job id, and report the charge', async () => {
    const g = fakeGateway();
    const charges: HostedCharge[] = [];
    const { hosted } = mk(g, { onCharge: (c) => void charges.push(c) });
    const r = await hosted.run('fal-ai/nano-banana-pro', { prompt: 'x' });
    expect(r.requestId).toBe('j1');
    expect(r.output.images?.[0]?.url).toBe('https://v3.fal.media/files/a.png');
    expect(g.calls).toEqual(['submit fal-ai/nano-banana-pro', 'job j1']);
    expect(charges).toEqual([{ jobId: 'j1', quoteMicroUsd: 160_000, balanceMicroUsd: 3_840_000 }]);
  });

  it('sends redrawOf only when the pipeline names an earlier picture, and reports a free redraw', async () => {
    const submit = vi.fn(async (req: { endpointId: string; redrawOf?: string }) => ({ jobId: 'j2', quoteMicroUsd: req.redrawOf ? 0 : 160_000, balanceMicroUsd: 3_840_000, ...(req.redrawOf ? { freeRedraw: true } : {}) }));
    const g = fakeGateway({ submit });
    const charges: HostedCharge[] = [];
    const { hosted } = mk(g, { onCharge: (c) => void charges.push(c) });
    await hosted.run('fal-ai/nano-banana-pro', { prompt: 'x' });
    await hosted.run('fal-ai/nano-banana-pro', { prompt: 'x' }, { redrawOf: 'j1' });
    expect(submit.mock.calls.map((c) => c[0])).toEqual([
      { endpointId: 'fal-ai/nano-banana-pro', input: { prompt: 'x' } },
      { endpointId: 'fal-ai/nano-banana-pro', input: { prompt: 'x' }, redrawOf: 'j1' },
    ]);
    expect(charges.map((c) => [c.quoteMicroUsd, c.freeRedraw])).toEqual([[160_000, undefined], [0, true]]);
  });

  it('polls while queued and running, and reports status in the words the pipeline already knows', async () => {
    const seq = ['queued', 'running', 'completed'] as const;
    let i = 0;
    const g = fakeGateway({ getJob: vi.fn(async () => job({ status: seq[i++]! })) });
    const seen: string[] = [];
    const { hosted } = mk(g);
    await hosted.run('fal-ai/nano-banana-pro', {}, { onStatus: (s) => void seen.push(s.status) });
    expect(seen).toEqual(['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED']);
  });

  it('out of credit is a fatal quota error in plain words and nothing is polled', async () => {
    const g = fakeGateway({ submit: vi.fn(async () => { throw new PlatformError('insufficient_credit', 'You have $0.10 left; this picture costs $0.16.', 402); }) });
    const stops: string[] = [];
    const { hosted } = mk(g, { onCreditOut: (m) => void stops.push(m) });
    const e = await hosted.run('fal-ai/nano-banana-pro', {}).catch((x: unknown) => x);
    expect(stops).toEqual([`You have $0.10 left; this picture costs $0.16. ${HOSTED_OUT_OF_CREDIT_WORDS}`]);
    expect(isFalError(e) && e.kind).toBe('quota');
    expect((e as Error).message).toBe(`You have $0.10 left; this picture costs $0.16. ${HOSTED_OUT_OF_CREDIT_WORDS}`);
    expect(g.calls).toEqual([]);
    expect(g.getJob).not.toHaveBeenCalled();
  });

  it('signed out is a fatal auth error that says where to sign in', async () => {
    const g = fakeGateway({ submit: vi.fn(async () => { throw new PlatformError('unauthenticated', 'Sign in first.', 401); }) });
    const e = await mk(g).hosted.run('fal-ai/nano-banana-pro', {}).catch((x: unknown) => x);
    expect(isFalError(e) && e.kind).toBe('auth');
    expect((e as Error).message).toMatch(/Sign in under Account/);
  });

  it('a network failure on submit is NOT repeated (the job may already have been charged)', async () => {
    const submit = vi.fn(async () => { throw new PlatformError('unavailable', 'The browser could not reach the DirectorCraft service.'); });
    const e = await mk(fakeGateway({ submit })).hosted.run('fal-ai/nano-banana-pro', {}).catch((x: unknown) => x);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(isFalError(e) && e.retryable).toBe(false);
  });

  it('a rate limit on submit is repeated after a wait: nothing was charged', async () => {
    let n = 0;
    const submit = vi.fn(async () => {
      if (++n === 1) throw new PlatformError('rate_limited', 'Too many requests.', 429);
      return { jobId: 'j1', quoteMicroUsd: 1, balanceMicroUsd: 2 };
    });
    const r = await mk(fakeGateway({ submit })).hosted.run('fal-ai/nano-banana-pro', {});
    expect(r.requestId).toBe('j1');
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('a job that fails is reported with the server reason, says it was not charged, and reports the refund', async () => {
    const refunds: unknown[] = [];
    const g = fakeGateway({ getJob: vi.fn(async () => job({ status: 'failed', result: undefined, error: 'fal could not draw that.', refunded: true })) });
    const { hosted } = mk(g, { onRefund: (r) => void refunds.push(r) });
    const e = await hosted.run('fal-ai/nano-banana-pro', {}).catch((x: unknown) => x);
    expect((e as Error).message).toBe('fal could not draw that. You were not charged for it.');
    expect(refunds).toEqual([{ jobId: 'j1', quoteMicroUsd: 160_000 }]);
  });

  it('a content-policy failure keeps its kind', async () => {
    const g = fakeGateway({ getJob: vi.fn(async () => job({ status: 'failed', result: undefined, error: 'content_policy_violation', refunded: true })) });
    const e = await mk(g).hosted.run('fal-ai/nano-banana-pro', {}).catch((x: unknown) => x);
    expect(isFalError(e) && e.kind).toBe('content_policy');
  });

  it('cancel while waiting cancels the job on the server and reports the refund', async () => {
    const ac = new AbortController();
    const refunds: unknown[] = [];
    const g = fakeGateway({ getJob: vi.fn(async () => { ac.abort(); return job({ status: 'running', result: undefined }); }) });
    const { hosted } = mk(g, { onRefund: (r) => void refunds.push(r) });
    const e = await hosted.run('fal-ai/nano-banana-pro', {}, { signal: ac.signal }).catch((x: unknown) => x);
    expect(isFalError(e) && e.kind).toBe('cancelled');
    expect(g.cancelJob).toHaveBeenCalledWith('j1');
    expect(refunds).toHaveLength(1);
  });

  it('a result that is not an image list is a bad answer, not a crash', async () => {
    const g = fakeGateway({ getJob: vi.fn(async () => job({ result: { nope: true } })) });
    const e = await mk(g).hosted.run('fal-ai/nano-banana-pro', {}).catch((x: unknown) => x);
    expect(isFalError(e) && e.kind).toBe('bad_response');
  });

  it('a polling read that fails a few times is tried again before the job is given up on', async () => {
    let n = 0;
    const g = fakeGateway({ getJob: vi.fn(async () => { if (++n < 3) throw new PlatformError('rate_limited', 'Slow down.', 429); return job(); }) });
    const r = await mk(g).hosted.run('fal-ai/nano-banana-pro', {});
    expect(r.requestId).toBe('j1');
    expect(n).toBe(3);
  });

  it('uploads go through the gateway once per picture and must land on the media host', async () => {
    const g = fakeGateway();
    const { hosted } = mk(g);
    expect(await hosted.uploadReference(png, 'image/png')).toBe('https://v3.fal.media/files/ref.png');
    await hosted.uploadReference(png, 'image/png');
    expect(g.uploadReference).toHaveBeenCalledTimes(1);
    const bad = fakeGateway({ uploadReference: vi.fn(async () => 'https://evil.example/x.png') });
    await expect(mk(bad).hosted.uploadReference(png)).rejects.toMatchObject({ kind: 'blocked_host' });
  });

  it('downloads only from the media host, with no token, cookies or referrer', async () => {
    const { hosted, fetch } = mk(fakeGateway());
    const bytes = await hosted.downloadImage('https://v3.fal.media/files/a.png');
    expect(bytes.length).toBe(png.length);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(JSON.stringify(init.headers ?? {})).not.toMatch(/authorization|bearer/i);
    await expect(hosted.downloadImage('https://evil.example/a.png')).rejects.toMatchObject({ kind: 'blocked_host' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cache keys and the pipeline hold no user id or token', () => {
    for (const f of ['cache.ts', 'pipeline.ts', 'hash.ts']) expect(readFileSync(join(import.meta.dirname, f), 'utf8'), f).not.toMatch(/userId|Bearer|getToken|clerk/i);
  });

  it('error mapping covers every platform code with plain words and no raw codes', () => {
    for (const code of HOSTED_ERROR_CODES) {
      const e = toHostedFalError(new PlatformError(code, 'Plain words here.'));
      expect(e.message.length).toBeGreaterThan(5);
      expect(e.message).not.toMatch(/_/);
    }
    expect(toHostedFalError(new Error('boom sk_secret')).message).not.toContain('sk_secret');
  });
});
