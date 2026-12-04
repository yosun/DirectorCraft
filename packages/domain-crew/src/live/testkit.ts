/**
 * A fake Kiro Crew bridge for tests: in-memory, implements `.crew/crew-live-contract.md` and the v2 amendments (hello, pairing, revoke), and is NOT a real gateway. Nothing it says may be
 * presented as "verified" outside a test. `fetch` can be handed to `createBridgeClient` or `connect`.
 */
import type { Agent, Approval, Folder, Line, Session, SessionStatus, Snapshot, Subagent } from './protocol';

export interface FakeBridgeOptions {
  readonly token?: string;
  readonly verified?: boolean;
  readonly readOnly?: boolean;
  readonly gatewayVersion?: string;
  /** What `/v1/hello` reports (default true). */
  readonly kirocrewFound?: boolean;
}

export type PairState = 'pending' | 'approved' | 'denied' | 'expired';
export interface FakePair {
  readonly pairId: string;
  readonly code: string;
  status: PairState;
  /** The key minted when approved; handed out once, by the first poll that sees `approved`. */
  token: string | null;
}

export interface FakeBridge {
  readonly token: string;
  readonly fetch: typeof fetch;
  /** Every request, in order: "METHOD /path". */
  readonly calls: string[];
  readonly state: { folders: Folder[]; sessions: Session[]; subagents: Subagent[]; agents: Agent[]; seq: number; verified: boolean; readOnly: boolean; down: boolean;
    /** false: nothing listens, every request fails like a refused connection (or a browser block): `fetch` rejects with a TypeError. */
    helperUp: boolean;
    /** true: every request hangs until the caller's timeout aborts it (a permission prompt nobody answered). */
    hang: boolean;
    kirocrewFound: boolean;
  };
  /** Keys the helper accepts. Starts with `token`; approving a pairing adds one. */
  readonly grants: Set<string>;
  readonly pairs: Map<string, FakePair>;
  /** The newest pairing request (the one whose window "opened"), or null. */
  lastPair(): FakePair | null;
  /** What the person does in the approval window. Without an id, the newest pending request. Each returns the pair it acted on. */
  approve(pairId?: string): FakePair | null;
  deny(pairId?: string): FakePair | null;
  expire(pairId?: string): FakePair | null;
  /** Make an error answer next (once), e.g. { status: 502, code: 'gateway-unreachable' }. */
  failNext(status: number, code: string, message?: string): void;
  addFolder(name: string): string;
  addSession(s: Partial<Session> & { id: string }): void;
  addSubagent(a: Partial<Subagent> & { id: string }): void;
  setStatus(id: string, status: SessionStatus, activity?: string | null): void;
  /** Append a line to a session's (or subagent's) transcript. */
  say(id: string, line: Omit<Line, 'id' | 'at'> & { id?: string }): void;
  approval(sessionId: string, a: Approval | null): void;
  transcript(id: string): Line[];
}

const J = (status: number, body: unknown) => ({ status, body });

export function createFakeBridge(opts: FakeBridgeOptions = {}): FakeBridge {
  const token = opts.token ?? 'test-pairing-token';
  const state: FakeBridge['state'] = { folders: [], sessions: [], subagents: [], agents: [{ name: 'default', description: 'The default agent' }], seq: 1, verified: opts.verified ?? true, readOnly: opts.readOnly ?? false, down: false, helperUp: true, hang: false, kirocrewFound: opts.kirocrewFound ?? true };
  const grants = new Set<string>([token]);
  const pairs = new Map<string, FakePair>();
  const pending = (id?: string): FakePair | null => (id ? (pairs.get(id) ?? null) : ([...pairs.values()].reverse().find((p) => p.status === 'pending') ?? null));
  const lines = new Map<string, Line[]>();
  const approvals = new Map<string, Approval | null>();
  const calls: string[] = [];
  let next = 1;
  let failure: { status: number; code: string; message: string } | null = null;
  const bump = () => void (state.seq += 1);
  const nid = (p: string) => `${p}-${next++}`;

  const say: FakeBridge['say'] = (id, l) => {
    const list = lines.get(id) ?? [];
    list.push({ at: null, ...l, id: l.id ?? `l${list.length + 1}` } as Line);
    lines.set(id, list);
    bump();
  };

  function route(method: string, url: URL, body: Record<string, unknown>): { status: number; body: unknown } {
    const p = url.pathname;
    if (failure) {
      const f = failure;
      failure = null;
      return J(f.status, { error: { code: f.code, message: f.message } });
    }
    if (method === 'GET' && p === '/v1/status') return J(200, { bridge: { version: '1' }, gateway: { url: 'http://127.0.0.1:5476', reachable: !state.down, version: opts.gatewayVersion ?? '0.0-test' }, verified: state.verified && !state.down, readOnly: state.readOnly });
    if (method === 'GET' && p === '/v1/snapshot') {
      const counts = new Map<string, number>();
      for (const s of state.sessions) if (s.folderId) counts.set(s.folderId, (counts.get(s.folderId) ?? 0) + 1);
      const snap: Snapshot = { seq: state.seq, at: new Date(0).toISOString(), folders: state.folders.map((f) => ({ ...f, sessionCount: counts.get(f.id) ?? 0 })), sessions: state.sessions, subagents: state.subagents, agents: state.agents };
      return J(200, snap);
    }
    const t = /^\/v1\/(sessions|subagents)\/([^/]+)\/transcript$/.exec(p);
    if (method === 'GET' && t) {
      const id = decodeURIComponent(t[2]!);
      const all = lines.get(id) ?? [];
      const after = url.searchParams.get('after');
      const from = after === null ? Math.max(0, all.length - 200) : Number(after) || 0;
      return J(200, { cursor: String(all.length), lines: all.slice(from), pendingApproval: t[1] === 'sessions' ? (approvals.get(id) ?? null) : null });
    }
    if (method !== 'POST') return J(404, { error: { code: 'not-found', message: 'No such route.' } });
    if (state.readOnly) return J(403, { error: { code: 'read-only', message: 'The bridge is read-only.' } });
    if (p === '/v1/folders') {
      const id = nid('f');
      state.folders.push({ id, name: String(body.name), parentId: null, sessionCount: 0 });
      bump();
      return J(201, { id });
    }
    if (p === '/v1/sessions') {
      const id = nid('s');
      state.sessions.push({ id, title: String(body.title ?? 'New session'), folderId: (body.folderId as string | undefined) ?? null, agent: (body.agent as string | undefined) ?? 'default', model: null, status: body.prompt ? 'running' : 'idle', activity: body.prompt ? 'Thinking' : null, lastActivityAt: null, preview: null });
      if (body.prompt) say(id, { kind: 'user', text: String(body.prompt) });
      bump();
      return J(201, { id });
    }
    const m = /^\/v1\/sessions\/([^/]+)\/(messages|stop|folder|title|approval|archive)$/.exec(p);
    if (!m) return J(404, { error: { code: 'not-found', message: 'No such route.' } });
    const id = decodeURIComponent(m[1]!);
    const s = state.sessions.find((x) => x.id === id);
    if (!s) return J(404, { error: { code: 'not-found', message: `Session ${id} does not exist.` } });
    switch (m[2]) {
      case 'messages':
        say(id, { kind: 'user', text: String(body.text) });
        s.status = 'running';
        s.activity = 'Thinking';
        bump();
        return J(202, { accepted: true });
      case 'stop': {
        const was = s.status === 'running' || s.status === 'waiting-approval';
        if (was) {
          s.status = 'stopped';
          s.activity = null;
          bump();
        }
        return J(200, { stopped: was });
      }
      case 'folder':
        s.folderId = (body.folderId as string | null) ?? null;
        bump();
        return J(200, { ok: true });
      case 'title':
        s.title = String(body.title);
        bump();
        return J(200, { ok: true });
      case 'approval': {
        const pending = approvals.get(id);
        if (!pending || pending.id !== body.approvalId) return J(400, { error: { code: 'bad-request', message: 'That approval is not pending.' } });
        approvals.set(id, null);
        say(id, { kind: 'status', text: body.decision === 'approve' ? 'Approved.' : 'Denied.' });
        s.status = body.decision === 'approve' ? 'running' : 'idle';
        s.activity = body.decision === 'approve' ? `Running ${pending.tool}` : null;
        bump();
        return J(200, { ok: true });
      }
      default:
        state.sessions = state.sessions.filter((x) => x.id !== id);
        bump();
        return J(200, { ok: true });
    }
  }

  /** The endpoints that need no key (contract v2 section 3). */
  function open(method: string, p: string, bearer: string): { status: number; body: unknown } | null {
    if (method === 'GET' && p === '/v1/hello') return J(200, { name: 'directorcraft-crew-bridge', version: '2.0.0-test', port: 1337, gatewayReachable: !state.down, kirocrewFound: state.kirocrewFound, paired: grants.has(bearer) });
    if (method === 'POST' && p === '/v1/pair/start') {
      const pairId = nid('pair');
      pairs.set(pairId, { pairId, code: '4821', status: 'pending', token: null });
      return J(200, { pairId, code: '4821', expiresInSecs: 120 });
    }
    const m = /^\/v1\/pair\/([^/]+)$/.exec(p);
    if (method === 'GET' && m) {
      const pair = pairs.get(decodeURIComponent(m[1]!));
      if (!pair) return J(404, { error: { code: 'not-found', message: 'No such pairing request.' } });
      if (pair.status === 'approved' && pair.token) {
        const out = { status: 'approved', token: pair.token };
        pairs.delete(pair.pairId); // consumed: the key is handed out once
        return J(200, out);
      }
      return J(200, { status: pair.status });
    }
    return null;
  }

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.pathname}${url.search}`);
    if (!state.helperUp) throw new TypeError('Failed to fetch');
    if (state.hang) await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    if (state.down && url.pathname !== '/v1/status' && url.pathname !== '/v1/hello') throw new TypeError('Failed to fetch');
    const auth = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
    const opened = open(method, url.pathname, auth);
    if (opened) return new Response(JSON.stringify(opened.body), { status: opened.status, headers: { 'content-type': 'application/json' } });
    if (method === 'POST' && url.pathname === '/v1/revoke' && grants.has(auth)) {
      grants.delete(auth);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const res = grants.has(auth) ? route(method, url, init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}) : J(401, { error: { code: 'unauthorized', message: 'Missing or wrong pairing token.' } });
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  return {
    token,
    fetch: fakeFetch,
    calls,
    state,
    grants,
    pairs,
    lastPair: () => [...pairs.values()].at(-1) ?? null,
    approve: (id) => {
      const p = pending(id);
      if (p && p.status === 'pending') {
        p.status = 'approved';
        p.token = `grant-${nid('k')}`;
        grants.add(p.token);
      }
      return p;
    },
    deny: (id) => {
      const p = pending(id);
      if (p && p.status === 'pending') p.status = 'denied';
      return p;
    },
    expire: (id) => {
      const p = pending(id);
      if (p && p.status === 'pending') p.status = 'expired';
      return p;
    },
    failNext: (status, code, message = 'Simulated failure.') => void (failure = { status, code, message }),
    addFolder: (name) => {
      const id = nid('f');
      state.folders.push({ id, name, parentId: null, sessionCount: 0 });
      bump();
      return id;
    },
    addSession: (s) => {
      state.sessions.push({ title: `Session ${s.id}`, folderId: null, agent: 'default', model: null, status: 'idle', activity: null, lastActivityAt: null, preview: null, ...s });
      bump();
    },
    addSubagent: (a) => {
      state.subagents.push({ parentSessionId: null, label: `Subagent ${a.id}`, agent: null, status: 'running', startedAt: null, ...a });
      bump();
    },
    setStatus: (id, status, activity = null) => {
      const s = state.sessions.find((x) => x.id === id);
      if (s) Object.assign(s, { status, activity });
      bump();
    },
    say,
    approval: (id, a) => {
      approvals.set(id, a);
      bump();
    },
    transcript: (id) => lines.get(id) ?? [],
  };
}
