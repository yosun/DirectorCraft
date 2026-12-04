/** Typed client for the local bridge. Every failure becomes a `BridgeError` whose message is plain English and says what to do. */
import type { z } from 'zod';
import {
  ApplyResponseSchema,
  DiscoverResponseSchema,
  ErrorBodySchema,
  IdentityResponseSchema,
  OperationStatusSchema,
  PlanResponseSchema,
  RefreshResponseSchema,
  type ApplyRequest,
  type ApplyResponse,
  type DiscoverRequest,
  type DiscoverResponse,
  type IdentityResponse,
  type OperationStatus,
  type PlanRequest,
  type PlanResponse,
  type RefreshRequest,
  type RefreshResponse,
} from './protocol';

export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:8788';

export type BridgeErrorCode = 'unreachable' | 'timeout' | 'aborted' | 'unauthorized' | 'origin' | 'read-only' | 'rate-limited' | 'bad-response' | 'bridge';
export class BridgeError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string,
    /** The bridge's own error code (account-changed, cost-confirmation-required, throttled...) when it sent one. */
    readonly bridgeCode?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

export interface BridgeClient {
  readonly baseUrl: string;
  identity(opts?: CallOptions): Promise<IdentityResponse>;
  discover(req: DiscoverRequest, opts?: CallOptions): Promise<DiscoverResponse>;
  refresh(req: RefreshRequest, opts?: CallOptions): Promise<RefreshResponse>;
  plan(req: PlanRequest, opts?: CallOptions): Promise<PlanResponse>;
  apply(req: ApplyRequest, opts?: CallOptions): Promise<ApplyResponse>;
  operation(token: string, opts?: CallOptions): Promise<OperationStatus>;
}
export interface CallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}
export interface BridgeClientOptions {
  readonly baseUrl?: string;
  readonly token: string;
  readonly fetch?: typeof fetch;
  /** Default timeout of a call; discovery uses a longer one. */
  readonly timeoutMs?: number;
}

const where = (baseUrl: string): string => {
  try { return new URL(baseUrl).host; } catch { return baseUrl; }
};

export function createBridgeClient(opts: BridgeClientOptions): BridgeClient {
  const baseUrl = (opts.baseUrl ?? DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const defaultTimeout = opts.timeoutMs ?? 30_000;

  async function call<S extends z.ZodType>(method: 'GET' | 'POST', path: string, schema: S, body?: unknown, o: CallOptions = {}, timeoutMs = defaultTimeout): Promise<z.infer<S>> {
    const ctl = new AbortController();
    const limit = o.timeoutMs ?? timeoutMs;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, limit);
    const onAbort = () => ctl.abort();
    if (o.signal?.aborted) ctl.abort();
    o.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let res: Response;
      try {
        res = await doFetch(`${baseUrl}${path}`, {
          method,
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          headers: { authorization: `Bearer ${opts.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: ctl.signal,
        });
      } catch {
        if (timedOut) throw new BridgeError('timeout', `The bridge at ${where(baseUrl)} did not answer within ${Math.round(limit / 1000)} seconds. AWS may be slow; try again, or check the terminal where the bridge runs.`);
        if (o.signal?.aborted) throw new BridgeError('aborted', 'The request was cancelled.');
        throw new BridgeError('unreachable', `The bridge is not running on ${where(baseUrl)}. Start it with: node scripts/aws-bridge.mjs --profile <name>`);
      }
      const raw: unknown = await res.json().catch(() => undefined);
      if (!res.ok) throw httpError(res.status, raw, baseUrl);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new BridgeError('bad-response', 'The bridge answered with something this app does not understand. The app and the bridge may be different versions: update both.', undefined, res.status);
      return parsed.data;
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    baseUrl,
    identity: (o) => call('GET', '/v1/identity', IdentityResponseSchema, undefined, o),
    discover: (req, o) => call('POST', '/v1/discover', DiscoverResponseSchema, req, o, 300_000),
    refresh: (req, o) => call('POST', '/v1/refresh', RefreshResponseSchema, req, o, 60_000),
    plan: (req, o) => call('POST', '/v1/plan', PlanResponseSchema, req, o),
    apply: (req, o) => call('POST', '/v1/apply', ApplyResponseSchema, req, o, 120_000),
    operation: (token, o) => call('GET', `/v1/operations/${encodeURIComponent(token)}`, OperationStatusSchema, undefined, o),
  };
}

function httpError(status: number, raw: unknown, baseUrl: string): BridgeError {
  const body = ErrorBodySchema.safeParse(raw);
  const code = body.success ? body.data.error.code : undefined;
  const message = body.success ? body.data.error.message : `The bridge answered HTTP ${status}.`;
  if (status === 401) return new BridgeError('unauthorized', 'The bridge rejected the token. Paste the token the bridge printed when it started (it changes every time).', code, status);
  if (status === 403 && code === 'origin-not-allowed') return new BridgeError('origin', `The bridge does not allow this page's origin. Restart it with: --origin ${typeof location === 'undefined' ? '<this page origin>' : location.origin}`, code, status);
  if (status === 403 && code === 'bad-host') return new BridgeError('bridge', `The bridge only answers on 127.0.0.1 or localhost with the port it listens on (${where(baseUrl)}).`, code, status);
  if (status === 403 && code === 'read-only') return new BridgeError('read-only', 'The bridge is read-only. Restart it with --allow-write to apply changes.', code, status);
  if (status === 429) return new BridgeError('rate-limited', code === 'throttled' ? message : 'The bridge is rate limiting requests. Wait a moment and try again.', code, status);
  return new BridgeError('bridge', message, code, status);
}
