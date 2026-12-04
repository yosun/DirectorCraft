/**
 * Hosted generation: the same `FalGateway` the pipeline already uses, backed by a hosted drawing service instead of a person's own fal key.
 * The page sends a job to the service, which prices it, takes the credit, draws it with the service's own key and gives back the picture's
 * address. This file never sees a sign-in object or a token, and it imports no account or platform code: `HostedArtService` below says
 * what it needs, and the host's optional account add-on supplies an implementation.
 *
 * - No request at import or construction. Each call happens inside `run`, `uploadReference` or `downloadImage`.
 * - A job is never retried after a network failure on submit (it may already have been charged). A job the server refunded is not billed.
 * - Out of credit is a `quota` error, which the pipeline treats as fatal: the batch stops, finished pictures are kept.
 * - Cache keys are built by the pipeline from the model, prompt, seed and reference hashes. No user id or token reaches them.
 */
import { isMediaUrl } from './credentials';
import { classifyHttp, createLimiter, FalError, systemClock, withRetry, DEFAULT_RETRY, type Clock, type FalErrorKind, type FalGateway, type FetchLike, type Limiter, type RunOptions } from './fal';
import { sha256Hex } from './hash';
import { FalImagesOutputSchema, type FalImagesOutput } from './models';
import { sniffMime } from './pipeline';

/** Error codes a hosted service answers with. An unknown code is read as `unknown`. */
export const HOSTED_ERROR_CODES = ['unauthenticated', 'forbidden', 'bad_request', 'not_found', 'insufficient_credit', 'unsupported_endpoint', 'too_expensive', 'rate_limited', 'conflict', 'upstream_failed', 'unavailable'] as const;
export type HostedErrorCode = (typeof HOSTED_ERROR_CODES)[number];
/** Picture types a hosted service accepts as references. */
export const HOSTED_UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type HostedUploadType = (typeof HOSTED_UPLOAD_TYPES)[number];

export interface HostedCallOptions {
  readonly signal?: AbortSignal | undefined;
}
export interface HostedJob {
  readonly jobId: string;
  readonly status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly result?: unknown;
  readonly error?: string | undefined;
  readonly quoteMicroUsd: number;
  readonly refunded: boolean;
}
export interface HostedSubmitted {
  readonly jobId: string;
  readonly quoteMicroUsd: number;
  readonly balanceMicroUsd: number;
  readonly freeRedraw?: boolean | undefined;
}
/** What hosted drawing needs from a hosted service. Each method rejects with an error named `PlatformError` that has a `code`. */
export interface HostedArtService {
  submit(req: { readonly endpointId: string; readonly input: Record<string, unknown>; readonly redrawOf?: string | undefined }, opts?: HostedCallOptions): Promise<HostedSubmitted>;
  getJob(jobId: string, opts?: HostedCallOptions): Promise<HostedJob>;
  cancelJob(jobId: string, opts?: HostedCallOptions): Promise<HostedJob>;
  uploadReference(bytes: Uint8Array, contentType: HostedUploadType, opts?: HostedCallOptions): Promise<string>;
}

interface ServiceError {
  readonly code: HostedErrorCode;
  readonly message: string;
  readonly status: number | undefined;
}
/** The service's own error, recognised by shape (its class lives in the add-on, which this package does not import). */
const isServiceError = (e: unknown): e is ServiceError =>
  e instanceof Error && e.name === 'PlatformError' && typeof (e as { code?: unknown }).code === 'string';

/** Said on every screen that names the hosted source, so nobody mistakes it for the bring-your-own-key path. */
export const HOSTED_HONEST_LINE = 'Generated art is AI generated (fal.ai), drawn by the DirectorCraft service and paid with your credit. Nothing is sent until you press Generate.';
export const HOSTED_SIGN_IN_WORDS = 'Sign in under Account to draw with hosted generation.';
export const HOSTED_OUT_OF_CREDIT_WORDS = 'Your credit ran out, so the batch stopped here. Pictures that finished are kept. Add credit under Account to carry on.';

const KIND_FOR_CODE: Readonly<Record<HostedErrorCode, FalErrorKind>> = {
  unauthenticated: 'auth',
  forbidden: 'auth',
  bad_request: 'invalid_input',
  not_found: 'not_found',
  insufficient_credit: 'quota',
  unsupported_endpoint: 'invalid_input',
  too_expensive: 'invalid_input',
  rate_limited: 'rate_limit',
  conflict: 'unknown',
  upstream_failed: 'server',
  unavailable: 'server',
};

/** A `FalError` that carries the platform's plain-words message instead of the fal key wording. */
export class HostedFalError extends FalError {
  readonly code: HostedErrorCode | undefined;
  constructor(kind: FalErrorKind, message: string, o: { code?: HostedErrorCode | undefined; retryable?: boolean | undefined; status?: number | undefined } = {}) {
    super(kind, { ...(o.retryable !== undefined ? { retryable: o.retryable } : {}), ...(o.status !== undefined ? { status: o.status } : {}) });
    this.message = message;
    this.name = 'HostedFalError';
    this.code = o.code;
  }
}

/** Turn whatever the gateway threw into the error the pipeline understands. Aborts become `cancelled`. */
export function toHostedFalError(e: unknown, signal?: AbortSignal): FalError {
  if (e instanceof FalError) return e;
  if (signal?.aborted || (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError') && signal?.aborted)) return new HostedFalError('cancelled', 'Cancelled.');
  if (isServiceError(e)) {
    const kind = KIND_FOR_CODE[e.code] ?? 'unknown';
    if (e.code === 'insufficient_credit') return new HostedFalError(kind, `${e.message} ${HOSTED_OUT_OF_CREDIT_WORDS}`, { code: e.code, retryable: false, status: e.status });
    if (e.code === 'unauthenticated') return new HostedFalError(kind, HOSTED_SIGN_IN_WORDS, { code: e.code, retryable: false, status: e.status });
    return new HostedFalError(kind, e.message, { code: e.code, status: e.status });
  }
  if (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')) return new HostedFalError('timeout', 'The DirectorCraft service took too long to answer.');
  return new HostedFalError('unknown', 'Something went wrong while drawing. Nothing more was charged; try again.', { retryable: false });
}

export interface HostedCharge {
  readonly jobId: string;
  /** What this one picture costs, in micro-USD of our price. */
  readonly quoteMicroUsd: number;
  /** The balance after the charge. */
  readonly balanceMicroUsd: number;
  /** True when the server drew this picture again for nothing because the automatic check rejected the earlier one. */
  readonly freeRedraw?: boolean | undefined;
}

export interface HostedFalDeps {
  readonly gateway: HostedArtService;
  /** For downloading finished pictures from fal's public media host (no token goes there). */
  readonly fetch: FetchLike;
  readonly clock?: Clock;
  /** Jobs in flight at once (default 2; the server allows 3). */
  readonly maxConcurrent?: number;
  readonly pollStartMs?: number;
  readonly pollFactor?: number;
  readonly pollMaxMs?: number;
  readonly defaultDeadlineMs?: number;
  readonly extraMediaHosts?: readonly string[];
  readonly maxDownloadBytes?: number;
  /** A job was accepted and its price taken. */
  readonly onCharge?: ((c: HostedCharge) => void) | undefined;
  /** A job was refused because the credit ran out. Gives the plain-words stop message (the pipeline may stop quietly with what finished). */
  readonly onCreditOut?: ((message: string) => void) | undefined;
  /** A job failed or was cancelled and the server returned its price. */
  readonly onRefund?: ((r: { readonly jobId: string; readonly quoteMicroUsd: number }) => void) | undefined;
}

export interface HostedFalGateway extends FalGateway {
  readonly limiter: Limiter;
  /** Cancel every job this gateway still has open (used by the panel's Cancel). */
  forgetUploads(): void;
}

const isUploadType = (t: string): t is HostedUploadType => (HOSTED_UPLOAD_TYPES as readonly string[]).includes(t);

export function createHostedFalGateway(deps: HostedFalDeps): HostedFalGateway {
  const clock = deps.clock ?? systemClock;
  const pollStart = deps.pollStartMs ?? 1500;
  const pollFactor = deps.pollFactor ?? 1.3;
  const pollMax = deps.pollMaxMs ?? 5000;
  const deadline = deps.defaultDeadlineMs ?? 5 * 60_000;
  const maxBytes = deps.maxDownloadBytes ?? 40 * 1024 * 1024;
  const limiter = createLimiter({ maxConcurrent: deps.maxConcurrent ?? 2, clock });
  const uploads = new Map<string, string>();
  const g = deps.gateway;

  const cancelQuietly = (jobId: string): Promise<void> => g.cancelJob(jobId).then((j) => { if (j.refunded) deps.onRefund?.({ jobId, quoteMicroUsd: j.quoteMicroUsd }); }, () => undefined);

  async function waitFor(jobId: string, o: RunOptions): Promise<HostedJob> {
    const start = clock.now();
    const limit = o.deadlineMs ?? deadline;
    let wait = pollStart;
    let transient = 0;
    for (;;) {
      if (o.signal?.aborted) {
        await cancelQuietly(jobId);
        throw new HostedFalError('cancelled', 'Cancelled.');
      }
      if (clock.now() - start > limit) {
        await cancelQuietly(jobId);
        throw new HostedFalError('timeout', 'The picture took too long. If the server drew nothing, the credit is returned.');
      }
      try {
        await clock.sleep(wait, o.signal);
      } catch {
        await cancelQuietly(jobId);
        throw new HostedFalError('cancelled', 'Cancelled.');
      }
      wait = Math.min(wait * pollFactor, pollMax);
      let job: HostedJob;
      try {
        job = await g.getJob(jobId, { signal: o.signal });
      } catch (e) {
        if (o.signal?.aborted) {
          await cancelQuietly(jobId);
          throw new HostedFalError('cancelled', 'Cancelled.');
        }
        const err = toHostedFalError(e, o.signal);
        // A reading failure is not a drawing failure: look again a few times before giving up (the server still holds the job).
        if (err.retryable && ++transient <= 3) continue;
        throw err;
      }
      transient = 0;
      o.onStatus?.({ status: job.status === 'queued' ? 'IN_QUEUE' : job.status === 'running' ? 'IN_PROGRESS' : job.status.toUpperCase() });
      if (job.status === 'completed') return job;
      if (job.status === 'failed' || job.status === 'cancelled') {
        if (job.refunded) deps.onRefund?.({ jobId, quoteMicroUsd: job.quoteMicroUsd });
        if (job.status === 'cancelled') throw new HostedFalError('cancelled', 'Cancelled.');
        const why = job.error?.trim() || 'The drawing service could not make this picture.';
        const kind = classifyHttp(0, why);
        const credit = job.refunded ? ' You were not charged for it.' : '';
        throw new HostedFalError(kind === 'unknown' ? 'server' : kind, `${why}${credit}`, { retryable: false });
      }
    }
  }

  async function run(endpoint: string, input: Record<string, unknown>, opts: RunOptions = {}): Promise<{ output: FalImagesOutput; requestId: string }> {
    return limiter.run(async () => {
      // Only a refusal that happened before any charge (rate limit) is safe to repeat. A network failure may have been charged: not retried.
      const accepted = await withRetry(
        async () => {
          try {
            return await g.submit({ endpointId: endpoint, input, ...(opts.redrawOf ? { redrawOf: opts.redrawOf } : {}) }, { signal: opts.signal });
          } catch (e) {
            const err = toHostedFalError(e, opts.signal);
            if (err.kind === 'quota') deps.onCreditOut?.(err.message);
            throw err instanceof HostedFalError && err.code === 'rate_limited' ? err : new HostedFalError(err.kind, err.message, { retryable: false });
          }
        },
        { policy: DEFAULT_RETRY, clock, signal: opts.signal },
      );
      deps.onCharge?.({ jobId: accepted.jobId, quoteMicroUsd: accepted.quoteMicroUsd, balanceMicroUsd: accepted.balanceMicroUsd, ...(accepted.freeRedraw ? { freeRedraw: true } : {}) });
      const job = await waitFor(accepted.jobId, opts);
      const parsed = FalImagesOutputSchema.safeParse(job.result);
      if (!parsed.success) throw new HostedFalError('bad_response', 'The drawing service sent an answer that could not be read.', { retryable: false });
      return { output: parsed.data, requestId: accepted.jobId };
    }, opts.signal);
  }

  async function uploadReference(bytes: Uint8Array, contentType = 'image/png'): Promise<string> {
    const type = isUploadType(contentType) ? contentType : (sniffMime(bytes) as HostedUploadType);
    const id = `${type}:${sha256Hex(bytes)}`;
    const known = uploads.get(id);
    if (known) return known;
    let url: string;
    try {
      url = await g.uploadReference(bytes, type);
    } catch (e) {
      throw toHostedFalError(e);
    }
    if (!isMediaUrl(url, deps.extraMediaHosts)) throw new HostedFalError('blocked_host', 'The service named a web address that is not on the trusted list, so nothing was sent there.');
    uploads.set(id, url);
    return url;
  }

  async function downloadImage(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    if (!isMediaUrl(url, deps.extraMediaHosts)) throw new HostedFalError('blocked_host', 'The service named a web address that is not on the trusted list, so nothing was downloaded.');
    let res: Response;
    try {
      // The picture's address is public: no token, no cookies, no referrer.
      res = await withRetry(
        async () => {
          const r = await deps.fetch(url, { method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}) });
          if (!r.ok) throw new HostedFalError(r.status >= 500 ? 'server' : 'not_found', 'The finished picture could not be downloaded.');
          return r;
        },
        { policy: DEFAULT_RETRY, clock, signal },
      );
    } catch (e) {
      if (signal?.aborted) throw new HostedFalError('cancelled', 'Cancelled.');
      throw e instanceof FalError ? e : new HostedFalError('network', 'The browser could not download the finished picture. Check the connection.');
    }
    const len = Number(res.headers.get('content-length'));
    if (len > maxBytes) throw new HostedFalError('bad_response', 'The finished picture is larger than allowed.');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) throw new HostedFalError('bad_response', 'The finished picture could not be read.');
    return bytes;
  }

  return { run, uploadReference, downloadImage, limiter, forgetUploads: () => uploads.clear() };
}
