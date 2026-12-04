/**
 * fal.ai queue protocol over plain `fetch` (art-models.md section 4). No SDK, no dependency.
 *
 *   POST queue.fal.run/<endpoint>  -> { request_id, status_url, response_url, cancel_url }
 *   GET  <status_url>              -> { status: IN_QUEUE | IN_PROGRESS | COMPLETED, error?, error_type? }
 *   GET  <response_url>            -> model output
 *   PUT  <cancel_url>              -> 200/202 cancelled, 400 already completed, 404 unknown
 *
 * The URLs returned by submit are used as given. Hand-built URLs for multi-segment endpoint ids answer 405.
 * The key goes only to hosts on KEY_HOSTS; downloads from the media CDN never carry it.
 * Nothing here runs until a method is called: no network at import, none on construction.
 *
 * UNVERIFIED (no live key): every authenticated call end to end, the proxy header protocol, upload initiate/PUT shapes.
 */
import { z } from 'zod';
import { hostAllowedForKey, isMediaUrl, redact, type CredentialStore } from './credentials';
import { sha256Hex } from './hash';
import { FalImagesOutputSchema, type FalImagesOutput } from './models';

export const QUEUE_BASE = 'https://queue.fal.run';
export const STORAGE_INITIATE_URL = 'https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3';
export const PRICING_URL = 'https://api.fal.ai/v1/models/pricing';
/** Header the fal proxy convention uses to name the real target. UNVERIFIED here (taken from memory of fal's proxy docs). */
export const PROXY_TARGET_HEADER = 'x-fal-target-url';

// ------------------------------------------------------------------ clock

export interface Clock {
  now(): number;
  /** Resolves after `ms`; rejects with an AbortError when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

// ------------------------------------------------------------------ errors

export type FalErrorKind =
  | 'no_key' | 'auth' | 'quota' | 'rate_limit' | 'content_policy' | 'invalid_input' | 'not_found' | 'server' | 'timeout' | 'cancelled' | 'network' | 'bad_response' | 'blocked_host' | 'unknown';

/** Plain words shown to people. No codes, no key, no raw server text. */
export const FAL_ERROR_TEXT: Readonly<Record<FalErrorKind, string>> = {
  no_key: 'Add your fal key first.',
  auth: 'fal did not accept the key. It may be wrong, expired, or not allowed to use this model.',
  quota: 'The fal account has no credit left. Add credit on fal.ai and try again.',
  rate_limit: 'fal is busy or the request limit was reached. Waiting a little and trying again.',
  content_policy: 'fal refused this prompt or image on content grounds. Reword the prompt and try again.',
  invalid_input: 'fal could not use this request. A setting or the prompt may be out of range.',
  not_found: 'fal does not know this model or request.',
  server: 'fal had a problem on its side.',
  timeout: 'fal took too long to answer.',
  cancelled: 'Cancelled.',
  network: 'The browser could not reach fal. Check the connection, or set a proxy if the browser blocks the call.',
  bad_response: 'fal sent an answer that could not be read.',
  blocked_host: 'fal named a web address that is not on the trusted list, so nothing was sent there.',
  unknown: 'fal returned an error that was not expected.',
};
const RETRYABLE: ReadonlySet<FalErrorKind> = new Set(['rate_limit', 'server', 'network']);

export class FalError extends Error {
  readonly kind: FalErrorKind;
  readonly retryable: boolean;
  readonly status?: number | undefined;
  readonly retryAfterMs?: number | undefined;
  /** Redacted, truncated diagnostic text for logs. Never contains the key. Not shown in the UI. */
  readonly detail?: string | undefined;
  constructor(kind: FalErrorKind, o: { status?: number | undefined; retryAfterMs?: number | undefined; detail?: string | undefined; secrets?: readonly (string | undefined)[]; retryable?: boolean } = {}) {
    super(FAL_ERROR_TEXT[kind]);
    this.name = 'FalError';
    this.kind = kind;
    this.status = o.status;
    this.retryAfterMs = o.retryAfterMs;
    this.retryable = o.retryable ?? RETRYABLE.has(kind);
    this.detail = o.detail === undefined ? undefined : redact(o.detail, o.secrets).slice(0, 300);
  }
}
export const isFalError = (e: unknown): e is FalError => e instanceof FalError;

/** Classify an HTTP failure. `text` is the raw body (may be empty). */
export function classifyHttp(status: number, text: string, headers?: { get(n: string): string | null }): FalErrorKind {
  const lower = text.toLowerCase();
  if (headers?.get('x-fal-needs-retry') === '1' || status === 429) return 'rate_limit';
  if (lower.includes('content_policy') || lower.includes('content policy')) return 'content_policy';
  if (/exhausted balance|insufficient|user is locked|out of credit/.test(lower)) return 'quota';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 400 || status === 422 || status === 413) return 'invalid_input';
  if (status === 405) return 'bad_response';
  if (status >= 500) return 'server';
  return 'unknown';
}

// ------------------------------------------------------------------ retry and limiter

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseMs: number;
  readonly factor: number;
  readonly maxMs: number;
}
export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseMs: 2000, factor: 2, maxMs: 30000 };

/** Delay before the next attempt, or undefined when the error class or the attempt count says stop. No jitter: no RNG. */
export function retryDelayMs(err: FalError, attemptsDone: number, policy: RetryPolicy = DEFAULT_RETRY): number | undefined {
  if (!err.retryable || attemptsDone >= policy.maxAttempts) return undefined;
  const backoff = Math.min(policy.baseMs * policy.factor ** (attemptsDone - 1), policy.maxMs);
  return Math.min(Math.max(backoff, err.retryAfterMs ?? 0), policy.maxMs);
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, o: { policy?: RetryPolicy; clock: Clock; signal?: AbortSignal | undefined }): Promise<T> {
  const policy = o.policy ?? DEFAULT_RETRY;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      const delay = isFalError(e) ? retryDelayMs(e, attempt, policy) : undefined;
      if (delay === undefined) throw e;
      await sleepOrCancel(o.clock, delay, o.signal);
    }
  }
}

async function sleepOrCancel(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await clock.sleep(ms, signal);
  } catch {
    throw new FalError('cancelled');
  }
  if (signal?.aborted) throw new FalError('cancelled');
}

export interface Limiter {
  run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  setMaxConcurrent(n: number): void;
  readonly active: number;
  readonly pending: number;
}

/** Concurrency limit (fal gives new accounts 2) plus optional spacing between starts. */
export function createLimiter(o: { maxConcurrent: number; minSpacingMs?: number; clock: Clock }): Limiter {
  let max = Math.max(1, Math.floor(o.maxConcurrent));
  let active = 0;
  let nextStart = 0;
  const queue: { start: () => void; cancel: () => void }[] = [];
  const pump = (): void => {
    while (active < max && queue.length) {
      active++;
      queue.shift()!.start();
    }
  };
  return {
    get active() {
      return active;
    },
    get pending() {
      return queue.length;
    },
    setMaxConcurrent(n) {
      max = Math.max(1, Math.floor(n));
      pump();
    },
    run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (signal?.aborted) return reject(new FalError('cancelled'));
        const entry = {
          start: () => {
            signal?.removeEventListener('abort', entry.cancel);
            const spacing = o.minSpacingMs ?? 0;
            const now = o.clock.now();
            const at = Math.max(now, nextStart);
            nextStart = at + spacing;
            (at > now ? sleepOrCancel(o.clock, at - now, signal) : Promise.resolve())
              .then(fn)
              .then(resolve, reject)
              .finally(() => {
                active--;
                pump();
              });
          },
          cancel: () => {
            const i = queue.indexOf(entry);
            if (i >= 0) queue.splice(i, 1);
            reject(new FalError('cancelled'));
          },
        };
        signal?.addEventListener('abort', entry.cancel, { once: true });
        queue.push(entry);
        pump();
      });
    },
  };
}

// ------------------------------------------------------------------ protocol shapes

export const QueueHandleSchema = z.looseObject({ request_id: z.string().min(1), response_url: z.url(), status_url: z.url(), cancel_url: z.url() });
export type QueueHandle = z.infer<typeof QueueHandleSchema>;
const StatusSchema = z.looseObject({ status: z.string(), error: z.unknown().optional(), error_type: z.string().optional(), queue_position: z.number().optional() });
export type QueueStatus = z.infer<typeof StatusSchema>;
const InitiateSchema = z.looseObject({ file_url: z.url(), upload_url: z.url() });

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface RunOptions {
  signal?: AbortSignal | undefined;
  /** Hard deadline for one request, queue wait included. Default 5 minutes. */
  deadlineMs?: number | undefined;
  onStatus?: ((s: { status: string; queuePosition?: number | undefined }) => void) | undefined;
  /** Hosted generation only: the request id of the earlier picture this call redraws because the automatic check rejected it. The server decides whether the redraw is free. */
  redrawOf?: string | undefined;
}

/** What the pipeline needs from fal. The real client implements it; tests fake it. */
export interface FalGateway {
  run(endpoint: string, input: Record<string, unknown>, opts?: RunOptions): Promise<{ output: FalImagesOutput; requestId: string }>;
  uploadReference(bytes: Uint8Array, contentType?: string): Promise<string>;
  downloadImage(url: string, signal?: AbortSignal): Promise<Uint8Array>;
}

export interface FalClientDeps {
  readonly fetch: FetchLike;
  readonly credentials: CredentialStore;
  readonly clock?: Clock;
  readonly retry?: RetryPolicy;
  /** Concurrent requests (default 2, fal's limit for new accounts). */
  readonly maxConcurrent?: number;
  readonly minSpacingMs?: number;
  readonly pollStartMs?: number;
  readonly pollFactor?: number;
  readonly pollMaxMs?: number;
  readonly defaultDeadlineMs?: number;
  /** Per HTTP request timeout (real timer via AbortSignal.timeout where available). Default 60 s. */
  readonly requestTimeoutMs?: number;
  /** Extra media host suffixes accepted for downloads. */
  readonly extraMediaHosts?: readonly string[];
  readonly maxDownloadBytes?: number;
}

export interface FalClient extends FalGateway {
  /** Like `run`, for any endpoint: the answer is checked against `schema` and a mismatch is a plain-words `bad_response`. */
  runJson<T>(endpoint: string, input: Record<string, unknown>, schema: z.ZodType<T>, opts?: RunOptions): Promise<{ output: T; requestId: string }>;
  submit(endpoint: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<QueueHandle>;
  cancel(handle: QueueHandle): Promise<'cancelled' | 'already-completed' | 'not-found'>;
  limiter: Limiter;
  /** Explicit user action only: a read-only call that shows whether the key and the browser can reach fal. */
  checkConnection(signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error: FalError }>;
  forgetUploads(): void;
}

const isAbort = (e: unknown): boolean => e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');

export function createFalClient(deps: FalClientDeps): FalClient {
  const clock = deps.clock ?? systemClock;
  const creds = deps.credentials;
  const retry = deps.retry ?? DEFAULT_RETRY;
  const pollStart = deps.pollStartMs ?? 1500;
  const pollFactor = deps.pollFactor ?? 1.3;
  const pollMax = deps.pollMaxMs ?? 5000;
  const deadline = deps.defaultDeadlineMs ?? 5 * 60_000;
  const reqTimeout = deps.requestTimeoutMs ?? 60_000;
  const maxBytes = deps.maxDownloadBytes ?? 40 * 1024 * 1024;
  const limiter = createLimiter({ maxConcurrent: deps.maxConcurrent ?? 2, ...(deps.minSpacingMs !== undefined ? { minSpacingMs: deps.minSpacingMs } : {}), clock });
  const uploads = new Map<string, string>();
  const err = (kind: FalErrorKind, o: ConstructorParameters<typeof FalError>[1] = {}): FalError => new FalError(kind, { ...o, secrets: [creds.getKey()] });

  // shortcut: the per-request timeout uses AbortSignal.timeout (a real timer, not the injected clock); upgrade if tests need to drive it.
  function signalWithTimeout(signal?: AbortSignal): AbortSignal | undefined {
    const t = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(reqTimeout) : undefined;
    if (!t) return signal;
    return signal && 'any' in AbortSignal ? AbortSignal.any([signal, t]) : (signal ?? t);
  }

  /** One HTTP call. `auth` calls carry the key (or go through the proxy) and are refused for hosts off the list. */
  async function send(method: 'GET' | 'POST' | 'PUT', url: string, o: { body?: unknown; raw?: { bytes: Uint8Array; type: string }; signal?: AbortSignal | undefined; auth: boolean }): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let target = url;
    if (o.auth) {
      if (!hostAllowedForKey(url)) throw err('blocked_host');
      const proxy = creds.getProxyUrl();
      if (proxy) {
        target = proxy;
        headers[PROXY_TARGET_HEADER] = url;
      } else {
        const key = creds.getKey();
        if (!key) throw err('no_key');
        headers.Authorization = `Key ${key}`;
      }
    }
    let body: BodyInit | undefined;
    if (o.raw) {
      headers['Content-Type'] = o.raw.type;
      body = o.raw.bytes as unknown as BodyInit;
    } else if (o.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(o.body);
    }
    try {
      return await deps.fetch(target, { method, headers, ...(body !== undefined ? { body } : {}), credentials: 'omit', referrerPolicy: 'no-referrer', ...(o.signal || reqTimeout ? { signal: signalWithTimeout(o.signal) } : {}) });
    } catch (e) {
      if (o.signal?.aborted) throw err('cancelled');
      if (e instanceof Error && e.name === 'TimeoutError') throw err('timeout');
      if (isAbort(e)) throw err('cancelled');
      throw err('network', { detail: e instanceof Error ? e.message : String(e) });
    }
  }

  async function failure(res: Response): Promise<FalError> {
    let text = '';
    try {
      text = (await res.text()).slice(0, 2000);
    } catch {
      /* body unreadable: classify on status alone */
    }
    const retryAfter = Number(res.headers.get('retry-after'));
    return err(classifyHttp(res.status, text, res.headers), { status: res.status, detail: text, retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined });
  }

  async function json<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
    if (!res.ok) throw await failure(res);
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw err('bad_response', { status: res.status });
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw err('bad_response', { status: res.status, detail: parsed.error.issues.map((i) => i.path.join('.')).join(', ') });
    return parsed.data;
  }

  const callJson = <T>(method: 'GET' | 'POST', url: string, schema: z.ZodType<T>, o: { body?: unknown; signal?: AbortSignal | undefined }): Promise<T> =>
    withRetry(async () => json(await send(method, url, { ...o, auth: true }), schema), { policy: retry, clock, signal: o.signal });

  const checkHandle = (h: QueueHandle): QueueHandle => {
    for (const u of [h.status_url, h.response_url, h.cancel_url]) if (!hostAllowedForKey(u)) throw err('blocked_host');
    return h;
  };

  async function submit(endpoint: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<QueueHandle> {
    if (!/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+$/i.test(endpoint)) throw err('invalid_input');
    return checkHandle(await callJson('POST', `${QUEUE_BASE}/${endpoint}`, QueueHandleSchema, { body: input, signal }));
  }

  async function cancel(h: QueueHandle): Promise<'cancelled' | 'already-completed' | 'not-found'> {
    const res = await send('PUT', h.cancel_url, { auth: true });
    if (res.status === 200 || res.status === 202) return 'cancelled';
    if (res.status === 400) return 'already-completed';
    if (res.status === 404) return 'not-found';
    throw await failure(res);
  }
  const cancelQuietly = (h: QueueHandle): Promise<void> => cancel(h).then(() => undefined, () => undefined);

  async function waitFor(h: QueueHandle, o: RunOptions): Promise<void> {
    const start = clock.now();
    const limit = o.deadlineMs ?? deadline;
    let wait = pollStart;
    let transient = 0;
    for (;;) {
      if (o.signal?.aborted) {
        await cancelQuietly(h);
        throw err('cancelled');
      }
      if (clock.now() - start > limit) {
        await cancelQuietly(h);
        throw err('timeout');
      }
      try {
        await clock.sleep(wait, o.signal);
      } catch {
        await cancelQuietly(h);
        throw err('cancelled');
      }
      wait = Math.min(wait * pollFactor, pollMax);
      let st: QueueStatus;
      try {
        st = await json(await send('GET', h.status_url, { auth: true, signal: o.signal }), StatusSchema);
      } catch (e) {
        if (isFalError(e) && e.kind === 'cancelled') {
          await cancelQuietly(h);
          throw e;
        }
        if (isFalError(e) && e.retryable && ++transient <= 3) continue;
        throw e;
      }
      transient = 0;
      o.onStatus?.({ status: st.status, queuePosition: st.queue_position });
      if (st.status === 'COMPLETED') {
        if (st.error) {
          const kind = classifyHttp(0, `${st.error_type ?? ''} ${typeof st.error === 'string' ? st.error : ''}`);
          // A finished job that failed is not retried here: it may already be billed. The pipeline decides.
          throw err(kind === 'unknown' ? 'server' : kind, { detail: `${st.error_type ?? ''} ${typeof st.error === 'string' ? st.error : ''}`, retryable: false });
        }
        return;
      }
    }
  }

  async function runJson<T>(endpoint: string, input: Record<string, unknown>, schema: z.ZodType<T>, opts: RunOptions = {}): Promise<{ output: T; requestId: string }> {
    return limiter.run(async () => {
      const handle = await submit(endpoint, input, opts.signal);
      await waitFor(handle, opts);
      const output = await callJson('GET', handle.response_url, schema, { signal: opts.signal });
      return { output, requestId: handle.request_id };
    }, opts.signal);
  }
  const run = (endpoint: string, input: Record<string, unknown>, opts: RunOptions = {}): Promise<{ output: FalImagesOutput; requestId: string }> => runJson(endpoint, input, FalImagesOutputSchema, opts);

  async function uploadReference(bytes: Uint8Array, contentType = 'image/png'): Promise<string> {
    const id = `${contentType}:${sha256Hex(bytes)}`;
    const known = uploads.get(id);
    if (known) return known;
    const ext = contentType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
    const init = await callJson('POST', STORAGE_INITIATE_URL, InitiateSchema, { body: { content_type: contentType, file_name: `reference-${id.slice(-12)}.${ext}` } });
    if (!isMediaUrl(init.file_url, deps.extraMediaHosts) || !init.upload_url.startsWith('https://')) throw err('blocked_host');
    const put = await send('PUT', init.upload_url, { raw: { bytes, type: contentType }, auth: false });
    if (!put.ok) throw await failure(put);
    uploads.set(id, init.file_url);
    return init.file_url;
  }

  async function downloadImage(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    if (!isMediaUrl(url, deps.extraMediaHosts)) throw err('blocked_host');
    const res = await withRetry(async () => {
      const r = await send('GET', url, { auth: false, signal });
      if (!r.ok) throw await failure(r);
      return r;
    }, { policy: retry, clock, signal });
    const len = Number(res.headers.get('content-length'));
    if (len > maxBytes) throw err('bad_response');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) throw err('bad_response');
    return bytes;
  }

  return {
    submit,
    cancel,
    run,
    runJson,
    uploadReference,
    downloadImage,
    limiter,
    forgetUploads: () => uploads.clear(),
    async checkConnection(signal) {
      try {
        await json(await send('GET', `${PRICING_URL}?endpoint_id=fal-ai/nano-banana/edit`, { auth: true, signal }), z.looseObject({}));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: isFalError(e) ? e : err('unknown') };
      }
    },
  };
}
