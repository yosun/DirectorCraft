/** Typed client for the CrewCraft helper (the Kiro Crew bridge). Every failure becomes a `BridgeError` whose message is plain English and says what to do. */
import { z } from 'zod';
import {
  AcceptedSchema,
  ErrorBodySchema,
  HelloSchema,
  IdAnswerSchema,
  OkSchema,
  PairPollSchema,
  PairStartSchema,
  SnapshotSchema,
  StatusSchema,
  StoppedSchema,
  TranscriptSchema,
  type BridgeStatus,
  type Hello,
  type NewSessionBody,
  type PairPoll,
  type PairStart,
  type Snapshot,
  type Transcript,
} from './protocol';

/** The address the helper listens on by default (contract v2 section 1). Shipped as a literal so infra/deploy/validate-site.mjs can recognise it. */
export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:1337';

export type BridgeErrorCode = 'unreachable' | 'blocked-by-policy' | 'timeout' | 'aborted' | 'unauthorized' | 'origin' | 'not-helper' | 'read-only' | 'bad-response' | 'gateway' | 'bridge';
export class BridgeError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string,
    /** The helper's own error code (gateway-unreachable, not-found...) when it sent one. */
    readonly bridgeCode?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

export interface CallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface BridgeClient {
  readonly baseUrl: string;
  status(o?: CallOptions): Promise<BridgeStatus>;
  snapshot(o?: CallOptions): Promise<Snapshot>;
  transcript(kind: 'sessions' | 'subagents', id: string, after?: string, o?: CallOptions): Promise<Transcript>;
  createSession(body: NewSessionBody, o?: CallOptions): Promise<{ id: string }>;
  sendMessage(sessionId: string, text: string, o?: CallOptions): Promise<void>;
  stop(sessionId: string, o?: CallOptions): Promise<{ stopped: boolean }>;
  setFolder(sessionId: string, folderId: string | null, o?: CallOptions): Promise<void>;
  setTitle(sessionId: string, title: string, o?: CallOptions): Promise<void>;
  answerApproval(sessionId: string, approvalId: string, decision: 'approve' | 'deny', o?: CallOptions): Promise<void>;
  archive(sessionId: string, o?: CallOptions): Promise<void>;
  createFolder(name: string, o?: CallOptions): Promise<{ id: string }>;
  /** Ask the helper to forget this browser's permission (`POST /v1/revoke`). */
  revoke(o?: CallOptions): Promise<void>;
}

/** The helper's endpoints that need no key (contract v2 section 3). */
export interface HelperClient {
  readonly baseUrl: string;
  hello(o?: CallOptions): Promise<Hello>;
  pairStart(o?: CallOptions): Promise<PairStart>;
  pairPoll(pairId: string, o?: CallOptions): Promise<PairPoll>;
}

export interface BridgeClientOptions {
  readonly baseUrl?: string;
  readonly token: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}
export interface HelperClientOptions {
  readonly baseUrl?: string;
  /** The key kept from an earlier visit. Sent on `hello` only: the helper answers `paired: true` just for a request that proves a grant. */
  readonly token?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

const where = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
};

// ------------------------------------------------------------------ content security policy
let violated = false;
let listening = false;
/** Remember that the page's security policy refused a connection (the browser reports it as an event, not as a readable error). */
function listenForPolicy(): void {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('securitypolicyviolation', (e) => {
    if (e.violatedDirective.startsWith('connect-src')) violated = true;
  });
}
listenForPolicy();
/** True when the page's policy has refused a connection, so the helper cannot be reached from this page. */
export function policyBlocksBridge(): boolean {
  return violated;
}
/** For tests: forget a recorded violation. */
export const resetPolicyFlag = (): void => {
  violated = false;
};

export const POLICY_MESSAGE =
  "This site's security policy does not allow talking to a helper on your own computer, so Live mode cannot connect from here. Use one of the two working routes: run the app locally with pnpm dev and open the helper link, or start the helper with node scripts/crew-bridge.mjs --serve apps/host/dist and open the link it prints.";

/** One request to the helper. `token` null sends no key (the endpoints of contract v2 section 3). */
function makeCall(baseUrl: string, token: string | null, doFetch: typeof fetch, defaultTimeout: number) {
  return async function call<S extends z.ZodType>(method: 'GET' | 'POST', path: string, schema: S, body?: unknown, o: CallOptions = {}): Promise<z.infer<S>> {
    const ctl = new AbortController();
    const limit = o.timeoutMs ?? defaultTimeout;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, limit);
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
          headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: ctl.signal,
        });
      } catch {
        if (timedOut) throw new BridgeError('timeout', `The helper at ${where(baseUrl)} did not answer within ${limit >= 10_000 ? Math.round(limit / 1000) : Math.round(limit / 100) / 10} seconds.`);
        if (o.signal?.aborted) throw new BridgeError('aborted', 'The request was cancelled.');
        // The event for a blocked connection can arrive just after the rejection.
        await new Promise((r) => setTimeout(r, 0));
        if (policyBlocksBridge()) throw new BridgeError('blocked-by-policy', POLICY_MESSAGE);
        throw new BridgeError('unreachable', `No helper answered on ${where(baseUrl)}. Install it with the command shown, or start it again if you already did.`);
      }
      const raw: unknown = await res.json().catch(() => undefined);
      if (!res.ok) throw httpError(res.status, raw, baseUrl);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new BridgeError('bad-response', 'The helper answered with something this app does not understand. The app and the helper may be different versions: install the helper again with the command shown.', undefined, res.status);
      return parsed.data;
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    }
  };
}

const trimUrl = (u: string | undefined): string => (u ?? DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
const seg = encodeURIComponent;

export function createBridgeClient(opts: BridgeClientOptions): BridgeClient {
  const baseUrl = trimUrl(opts.baseUrl);
  const call = makeCall(baseUrl, opts.token, opts.fetch ?? globalThis.fetch.bind(globalThis), opts.timeoutMs ?? 15_000);
  const post = <S extends z.ZodType>(path: string, schema: S, body: unknown, o?: CallOptions) => call('POST', path, schema, body, o);
  return {
    baseUrl,
    status: (o) => call('GET', '/v1/status', StatusSchema, undefined, o),
    snapshot: (o) => call('GET', '/v1/snapshot', SnapshotSchema, undefined, o),
    transcript: (kind, id, after, o) => call('GET', `/v1/${kind}/${seg(id)}/transcript${after ? `?after=${seg(after)}` : ''}`, TranscriptSchema, undefined, o),
    createSession: (body, o) => post('/v1/sessions', IdAnswerSchema, body, o),
    sendMessage: async (id, text, o) => void (await post(`/v1/sessions/${seg(id)}/messages`, AcceptedSchema, { text }, o)),
    stop: (id, o) => post(`/v1/sessions/${seg(id)}/stop`, StoppedSchema, {}, o),
    setFolder: async (id, folderId, o) => void (await post(`/v1/sessions/${seg(id)}/folder`, OkSchema, { folderId }, o)),
    setTitle: async (id, title, o) => void (await post(`/v1/sessions/${seg(id)}/title`, OkSchema, { title }, o)),
    answerApproval: async (id, approvalId, decision, o) => void (await post(`/v1/sessions/${seg(id)}/approval`, OkSchema, { approvalId, decision }, o)),
    archive: async (id, o) => void (await post(`/v1/sessions/${seg(id)}/archive`, OkSchema, { confirm: true }, o)),
    createFolder: (name, o) => post('/v1/folders', IdAnswerSchema, { name }, o),
    revoke: async (o) => void (await post('/v1/revoke', z.unknown(), {}, o)),
  };
}

/** The first look for the helper is short: a helper that is not there refuses at once, so a longer wait means the browser is holding the request (a permission prompt) or blocking it. */
export const HELLO_TIMEOUT_MS = 1500;

export function createHelperClient(opts: HelperClientOptions = {}): HelperClient {
  const baseUrl = trimUrl(opts.baseUrl);
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const call = makeCall(baseUrl, null, doFetch, opts.timeoutMs ?? 15_000);
  const callWithKey = makeCall(baseUrl, opts.token ?? null, doFetch, opts.timeoutMs ?? 15_000);
  const notHelper = () => new BridgeError('not-helper', `Something answers on ${where(baseUrl)}, but it is not the current CrewCraft helper (it may be an older one). Install the helper again with the command shown, or set another address under Advanced.`);
  return {
    baseUrl,
    hello: async (o) => {
      try {
        try {
          return await callWithKey('GET', '/v1/hello', HelloSchema, undefined, { timeoutMs: HELLO_TIMEOUT_MS, ...o });
        } catch (e) {
          // A helper that answers a rejected key with 401 instead of `paired: false`: ask again without it.
          if (opts.token && e instanceof BridgeError && e.code === 'unauthorized') return await call('GET', '/v1/hello', HelloSchema, undefined, { timeoutMs: HELLO_TIMEOUT_MS, ...o });
          throw e;
        }
      } catch (e) {
        // An older helper (no /v1/hello) answers 401 or 404, and another program on this port answers something else.
        if (e instanceof BridgeError && (e.code === 'bad-response' || e.status === 404 || e.code === 'unauthorized')) throw notHelper();
        throw e;
      }
    },
    pairStart: (o) => call('POST', '/v1/pair/start', PairStartSchema, {}, o),
    pairPoll: (id, o) => call('GET', `/v1/pair/${seg(id)}`, PairPollSchema, undefined, o),
  };
}

/** Plain-words text for each error code of the contract. The helper's own message is appended when it adds something. */
function httpError(status: number, raw: unknown, baseUrl: string): BridgeError {
  const body = ErrorBodySchema.safeParse(raw);
  const code = body.success ? body.data.error.code : undefined;
  const message = body.success ? body.data.error.message : `The helper answered HTTP ${status}.`;
  if (status === 401 || code === 'unauthorized') return new BridgeError('unauthorized', 'The helper does not accept this browser any more (its permission may have been taken back, or the key was mistyped). Allow it again when the helper asks.', code, status);
  if (code === 'forbidden-origin') return new BridgeError('origin', `The helper does not allow this page's address. Start it again with: --origin ${typeof location === 'undefined' ? '<this page address>' : location.origin}`, code, status);
  if (code === 'read-only') return new BridgeError('read-only', 'The helper was started read-only, so it can show your sessions but not change them. Start it again without --read-only to send messages or make changes.', code, status);
  if (code === 'gateway-unreachable') return new BridgeError('gateway', `The helper is running but your Kiro Crew gateway did not answer. Make sure Kiro Crew is running, then try again. ${message}`.trim(), code, status);
  if (code === 'gateway-refused') return new BridgeError('gateway', `Kiro Crew refused the helper's access. Start the helper again in your own terminal so it can ask again. ${message}`.trim(), code, status);
  if (code === 'gateway-error') return new BridgeError('gateway', `Kiro Crew reported a problem: ${message}`, code, status);
  if (code === 'not-found') return new BridgeError('bridge', `That item no longer exists in Kiro Crew. ${message}`.trim(), code, status);
  if (code === 'bad-request') return new BridgeError('bridge', `The helper did not accept the request: ${message}`, code, status);
  return new BridgeError('bridge', `${message} (${where(baseUrl)})`, code, status);
}
