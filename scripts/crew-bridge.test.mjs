// Tests of scripts/crew-bridge.mjs. The Kiro Crew gateway here is a FAKE: an in-process node:http server on 127.0.0.1 that serves JSON shaped
// from the installed gateway source (see the file:line notes in scripts/crew-bridge.mjs). Nothing in this file talks to a real Kiro Crew,
// reads a credential file, or runs the real `kirocrew` command.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { resolve, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PORT, HELPER_NAME, SERVICE_LABEL, SYSTEMD_UNIT, TASK_NAME, KIROCREW_NOT_FOUND, approvePage, bridgeHome, browserOpener, discoverKirocrew, forgetCommand, grantsPath, installCommand, launchdPlist, openCommand, readGrants,
  runCli, DEFAULT_ORIGINS, failureText, schtasksCreateArgs, serviceArgs, statusCommand, systemdUnit, uninstallCommand, writeGrants,
  createBridge, decodeApprovalId, extractLinkToken, isId, mapAgents, mapFolders, mapRows, mapSession, mapSubagents, parseArgs, parseGatewayUrl,
  pendingApprovalOf, redact, sessionActivity, sessionStatus, subagentLines, subagentStatus, toIso, validate, MAX_BODY_BYTES,
} from './crew-bridge.mjs';

const TOKEN = 'pairing-token-0123456789';
const PORT = 1337; // the contract's default; the bridge is built with this port but never listens in these tests (handle() only), except where a test listens on port 0

// ------------------------------------------------------------------ the fake gateway
function fakeGateway() {
  const g = {
    requests: [],
    links: new Set(),
    sessions: new Set(),
    linkSeq: 0,
    sessionSeq: 0,
    rows: [],
    folders: [],
    agents: { agents: [], default_agent: '' },
    spawn: { agents: [] },
    spawnDetail: {},
    details: {},
    workers: {},
    stopAnswer: { ok: true },
    chatStatus: 200,
    failPaths: new Set(),
    version: '1.2.3',
    health: true,
    nextSlot: 'chat-new-1',
    port: 0,
    server: null,
    issueLink() { const l = `LINK${(++g.linkSeq).toString().padStart(12, '0')}.abcdefgh`; g.links.add(l); return l; },
    expireSessions() { g.sessions.clear(); },
    get posts() { return g.requests.filter((r) => r.method !== 'GET'); },
    count(path) { return g.requests.filter((r) => r.path === path).length; },
  };
  g.server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : undefined;
      const rec = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), cookie: req.headers.cookie ?? '', body, origin: req.headers.origin, host: req.headers.host };
      g.requests.push(rec);
      const send = (status, obj, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
      if (url.pathname === '/api/health') return g.health ? send(200, { status: 'ok' }) : send(503, { status: 'down' });
      // token flow (K/dashboard/token_auth.py:1075-1110, 1471): a ?token= link is exchanged for a mc_token_<port> cookie
      let setCookie;
      const qt = url.searchParams.get('token');
      if (qt) {
        if (!g.links.has(qt)) return send(401, { error: 'Unauthorized' });
        const s = `SESSION${(++g.sessionSeq).toString().padStart(12, '0')}xyz`;
        g.sessions.add(s);
        setCookie = { 'set-cookie': [`mc_token_${g.port}=${s}; HttpOnly; Path=/; SameSite=Lax`, 'mc_token=; Max-Age=0; Path=/'] };
      } else {
        const m = new RegExp(`mc_token_${g.port}=([^;]+)`).exec(req.headers.cookie ?? '');
        if (!m || !g.sessions.has(m[1])) return send(401, { error: 'Token required' });
      }
      const p = url.pathname;
      let m;
      if (g.failPaths.has(p)) return send(500, { error: 'boom' });
      if (req.method === 'GET' && p === '/api/version') return send(200, { version: g.version }, setCookie);
      if (req.method === 'GET' && p === '/api/chat/slots') return send(200, g.rows);
      if (req.method === 'GET' && p === '/api/chat/folders') return send(200, g.folders);
      if (req.method === 'GET' && p === '/api/agents') return send(200, g.agents);
      if (req.method === 'GET' && p === '/api/spawn') return send(200, g.spawn);
      if (req.method === 'GET' && (m = /^\/api\/spawn\/([^/]+)$/.exec(p))) return g.spawnDetail[m[1]] ? send(200, g.spawnDetail[m[1]]) : send(404, { error: 'not found' });
      if (req.method === 'GET' && (m = /^\/api\/chat\/slots\/([^/]+)\/close-preview$/.exec(p))) return send(200, { workers: g.workers[decodeURIComponent(m[1])] ?? 0 });
      if (req.method === 'GET' && (m = /^\/api\/chat\/slots\/([^/]+)$/.exec(p))) {
        const d = g.details[decodeURIComponent(m[1])];
        if (!d) return send(404, { error: 'not found', code: 'slot_not_found' });
        const limit = Number(url.searchParams.get('limit') ?? '200');
        return send(200, { key: d.key, title: d.title ?? '', running: d.running === true, messages: d.messages.slice(-limit), total: d.total ?? d.messages.length, has_more: false, next_before: 0, queue: [] });
      }
      if (req.method === 'POST' && p === '/api/chat/slots') return send(200, { ...baseRow(g.nextSlot), title: body?.title ?? '', agent: body?.agent ?? '', folder_id: body?.folder_id ?? '' });
      if (req.method === 'POST' && p === '/api/chat') return g.chatStatus === 200 ? send(200, { ok: true, slot: body?.slot, mid: 'mid-1' }) : send(g.chatStatus, { error: 'agent unavailable', code: 'x_failed' });
      if (req.method === 'POST' && (m = /^\/api\/chat\/slots\/([^/]+)\/stop$/.exec(p))) return g.rows.some((r) => r.key === decodeURIComponent(m[1])) ? send(200, g.stopAnswer) : send(404, { error: 'not found' });
      if (req.method === 'PATCH' && /^\/api\/chat\/slots\/[^/]+\/(folder|title)$/.test(p)) return send(200, { ok: true });
      if (req.method === 'POST' && /^\/api\/chat\/slots\/[^/]+\/approve$/.test(p)) return send(200, { ok: true });
      if (req.method === 'POST' && /^\/api\/approvals\/[^/]+\/(approve|reject_once|reject)$/.test(p)) return send(200, { ok: true });
      if (req.method === 'DELETE' && /^\/api\/chat\/slots\/[^/]+$/.test(p)) return send(200, { ok: true });
      if (req.method === 'POST' && p === '/api/chat/folders') return send(201, { id: 'fold-new', name: body?.name, parent_id: '', order: 9 });
      return send(404, { error: 'no such route' });
    });
  });
  return new Promise((done) => g.server.listen(0, '127.0.0.1', () => { g.port = g.server.address().port; done(g); }));
}

/** A session row as K/dashboard/slot_projection.py:537-726 builds it (only the fields the bridge reads, plus a few it must ignore). */
function baseRow(key, extra = {}) {
  return {
    key, title: `Title of ${key}`, agent: 'default', model: 'claude-x', served_model: '', running: false, admission_queued: false, compacting: false, stopping: false,
    pending_approval: false, pending_approval_info: null, last_activity_ts: '2026-12-03T12:00:00.123456+00:00', last_ts: '2026-12-03T11:59:00Z', last_message: '',
    needs_input: false, waiting_for_input: false, interrupted: false, unread_failed: false, folder_id: '', linked_session_key: '', history_key: `dashboard:${key}`,
    pin_rank: 0, links: [], messages: 3, subagents_running: false, subagents_queued: 0, ...extra,
  };
}
const folderRow = (id, name, parent = '') => ({ id, name, order: 1, parent_id: parent, history_count: 7, project_dir: '/Users/x/secret-project' });
const msg = (role, content, extra = {}) => ({ role, content, cls: `msg msg-${role[0]}`, ts: extra.ts ?? '2026-12-03T12:00:00Z', ...extra });

// ------------------------------------------------------------------ harness
const open = [];
afterEach(async () => { while (open.length) await open.pop()(); });

async function mk(opts = {}, setup = () => {}) {
  const g = await fakeGateway();
  open.push(() => new Promise((d) => { g.server.close(() => d()); g.server.closeAllConnections?.(); }));
  setup(g);
  const clock = { now: 1_800_000_000_000 };
  const runnerCalls = [];
  const runner = async (bin, args) => {
    runnerCalls.push({ bin, args });
    if (opts.runnerResult) return opts.runnerResult;
    return { stdout: `http://localhost:${g.port}?token=${g.issueLink()}\n`, stderr: '', code: 0 };
  };
  const logs = [];
  const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'dcb-home-'));
  open.push(async () => rmSync(home, { recursive: true, force: true }));
  const opened = [];
  const announced = [];
  const bridge = createBridge({ gatewayUrl: `http://127.0.0.1:${g.port}`, token: TOKEN, port: PORT, runner, now: () => clock.now, log: (l) => logs.push(l), home, opener: async (u) => { opened.push(u); return true; }, announce: (l) => announced.push(l), discover: () => ({ bin: 'kirocrew', source: 'path' }), ...opts.bridge });
  const call = (method, path, body, h = {}) => bridge.handle({ method, url: path, headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}`, ...h }, body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
  const json = async (method, path, body, h) => { const r = await call(method, path, body, h); return { status: r.status, body: r.body && r.headers['content-type']?.startsWith('application/json') ? JSON.parse(r.body) : r.body, headers: r.headers, raw: String(r.body ?? '') }; };
  const tick = (ms) => { clock.now += ms; };
  return { g, bridge, call, json, logs, runnerCalls, clock, tick, home, opened, announced };
}

// ------------------------------------------------------------------ pure mapping
describe('session status and activity', () => {
  const row = (extra) => baseRow('s1', extra);
  it('maps a gateway row to idle, running, waiting-approval, error and stopped, in that order of precedence', () => {
    expect(sessionStatus(row())).toBe('idle');
    expect(sessionStatus(row({ running: true }))).toBe('running');
    expect(sessionStatus(row({ running: true, pending_approval: true }))).toBe('waiting-approval');
    expect(sessionStatus(row({ unread_failed: true }))).toBe('error');
    expect(sessionStatus(row({ interrupted: true }))).toBe('stopped');
    expect(sessionStatus(row({ running: true, unread_failed: true, interrupted: true }))).toBe('running');
    expect(sessionStatus(row({ unread_failed: true, interrupted: true }))).toBe('error');
  });

  it('derives a short activity phrase from real gateway fields and the newest tool call', () => {
    expect(sessionActivity(row(), undefined)).toBeNull();
    expect(sessionActivity(row({ running: true }), undefined)).toBe('Working');
    expect(sessionActivity(row({ running: true, stopping: true }), undefined)).toBe('Stopping');
    expect(sessionActivity(row({ running: true, compacting: true }), undefined)).toBe('Compacting its context');
    expect(sessionActivity(row({ running: true, admission_queued: true }), undefined)).toBe('Waiting in line to start');
    expect(sessionActivity(row({ needs_input: true }), undefined)).toBe('Waiting for your answer in Kiro Crew');
    const running = [msg('tool', 'Tool: execute_bash', { meta: { tool_call_id: 'a' } })];
    expect(sessionActivity(row({ running: true }), running)).toBe('Running execute_bash');
    const returned = [msg('tool', 'Tool: execute_bash', { meta: { tool_call_id: 'a', output: 'ok' } })];
    expect(sessionActivity(row({ running: true }), returned)).toBe('Working');
    const info = { origin: 'native', tool: 'execute_bash', tool_input: 'rm x', request_id: 'r1', request_mid: 'm1' };
    expect(sessionActivity(row({ pending_approval: true, pending_approval_info: info }), undefined)).toBe('Waiting for approval: execute_bash');
  });

  it('mapSession keeps the contract fields only, redacts and clips the preview, and falls back to served_model', () => {
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const s = mapSession(baseRow('s1', { model: '', served_model: 'm-served', folder_id: 'f1', agent: '', last_message: `${key} ${'x'.repeat(400)}` }), undefined);
    expect(Object.keys(s).sort()).toEqual(['activity', 'agent', 'folderId', 'id', 'lastActivityAt', 'model', 'preview', 'status', 'title']);
    expect(s).toMatchObject({ id: 's1', folderId: 'f1', agent: null, model: 'm-served', lastActivityAt: '2026-12-03T12:00:00.123Z' });
    expect(s.preview.length).toBeLessThanOrEqual(280);
    expect(s.preview).not.toContain(key);
    expect(mapSession(baseRow('s2', { last_message: '   ' }), undefined).preview).toBeNull();
  });

  it('toIso reads epoch seconds, epoch milliseconds and date strings, and refuses nonsense', () => {
    expect(toIso(1_700_000_000)).toBe('2023-11-14T22:13:20.000Z');
    expect(toIso(1_700_000_000_000)).toBe('2023-11-14T22:13:20.000Z');
    expect(toIso('2026-12-03T12:00:00Z')).toBe('2026-12-03T12:00:00.000Z');
    expect(toIso('not a date')).toBeNull();
    expect(toIso(undefined)).toBeNull();
  });
});

describe('folders, agents, sub-agents', () => {
  it('maps folders with a live session count and no extra gateway fields', () => {
    const sessions = [{ folderId: 'f1' }, { folderId: 'f1' }, { folderId: 'f2' }, { folderId: null }];
    const out = mapFolders([folderRow('f1', 'Work'), folderRow('f2', 'Sub', 'f1'), { name: 'no id' }, folderRow('f3', 'Empty')], sessions);
    expect(out).toEqual([
      { id: 'f1', name: 'Work', parentId: null, sessionCount: 2 },
      { id: 'f2', name: 'Sub', parentId: 'f1', sessionCount: 1 },
      { id: 'f3', name: 'Empty', parentId: null, sessionCount: 0 },
    ]);
  });

  it('maps agents to name and description only', () => {
    expect(mapAgents({ agents: [{ name: 'a', description: ' Does things ', model: 'x', kiro_agent: 'k' }, { name: 'a' }, { name: 'b', description: '' }, { nope: 1 }], default_agent: 'a' }))
      .toEqual([{ name: 'a', description: 'Does things' }, { name: 'b', description: null }]);
    expect(mapAgents(null)).toEqual([]);
  });

  it('maps sub-agent status from done, stopped, outcome and queued', () => {
    expect(subagentStatus({ done: false })).toBe('running');
    expect(subagentStatus({ done: false, queued: true, status: 'queued' })).toBe('queued');
    expect(subagentStatus({ done: true, outcome: 'completed' })).toBe('completed');
    expect(subagentStatus({ done: true, stopped: true, outcome: 'stopped' })).toBe('cancelled');
    expect(subagentStatus({ done: true, outcome: 'failed' })).toBe('failed');
    expect(subagentStatus({ done: true, outcome: 'interrupted' })).toBe('failed');
  });

  it('matches a sub-agent to its parent session by the gateway session-key rules and orders running first', () => {
    const rows = [baseRow('chat-1'), baseRow('slack_1', { linked_session_key: 'slack:123.4' })];
    const raw = {
      agents: [
        { id: 'a-old', task: 'old done', done: true, outcome: 'completed', parent: 'dashboard:chat-1', started: 1_700_000_000 },
        { id: 'a-run', task: 'running one', done: false, parent: 'slack:123.4', agent: 'worker', started: 1_700_000_100, turns: 2, last_tool: 'x' },
        { id: 'a-orphan', task: 'who knows', done: false, parent: 'dashboard:gone', started: 1_700_000_050 },
      ],
      queued: [{ id: 'a-q', task: 'waits', done: false, status: 'queued', queued: true, parent: 'chat-1', started: 1_700_000_200 }],
    };
    const out = mapSubagents(raw, rows);
    expect(out.map((s) => s.id)).toEqual(['a-q', 'a-run', 'a-orphan', 'a-old']);
    expect(out.find((s) => s.id === 'a-run')).toEqual({ id: 'a-run', parentSessionId: 'slack_1', label: 'running one', agent: 'worker', status: 'running', startedAt: '2023-11-14T22:15:00.000Z' });
    expect(out.find((s) => s.id === 'a-old').parentSessionId).toBe('chat-1');
    expect(out.find((s) => s.id === 'a-orphan').parentSessionId).toBeNull();
    expect(out.find((s) => s.id === 'a-q').status).toBe('queued');
  });
});

describe('transcript lines', () => {
  it('maps the gateway roles to contract kinds and skips rows with no line', () => {
    const rows = [
      msg('user', 'hello', { meta: { mid: 'u1' } }),
      msg('assistant', 'hi there', { meta: { mid: 'a1' } }),
      msg('tool', 'Tool: execute_bash', { meta: { mid: 't1', tool_call_id: 'c1', purpose: 'list files', input: 'ls -la', output: 'file.txt' } }),
      msg('tool', 'Tool: read_file', { meta: { mid: 't2', tool_call_id: 'c2', input: 'x' } }),
      msg('tool', 'Approved: execute_bash', { meta: { mid: 't3', tool_call_id: 'c1' } }),
      msg('tool', 'Refused: write_file \u2014 not allowed', { meta: { mid: 't4' } }),
      msg('permission', 'execute_bash', { meta: { mid: 'p1', resolved: 'approved' } }),
      msg('permission', 'write_file', { meta: { mid: 'p2' } }),
      msg('subagent', 'spawned x', { meta: { mid: 'sa1' } }),
      msg('error', 'boom', { meta: { mid: 'e1' } }),
      msg('system', 'note', { meta: { mid: 'sy1' } }),
      msg('chunk', 'partial'), msg('streaming', 'partial text'), msg('done', ''), msg('queued', 'q'),
    ];
    const lines = mapRows(rows, rows.length, true).map((x) => x.line);
    expect(lines.map((l) => [l.id, l.kind, l.state])).toEqual([
      ['u1', 'user', undefined], ['a1', 'assistant', undefined],
      ['t1', 'tool', 'ok'], ['t1:result', 'tool-result', 'ok'],
      ['t2', 'tool', 'running'],
      ['t3', 'approval', undefined], ['t4', 'tool', 'failed'],
      ['p1', 'approval', undefined], ['p2', 'approval', undefined],
      ['sa1', 'subagent', undefined], ['e1', 'error', undefined], ['sy1', 'status', undefined],
    ]);
    expect(lines[2]).toMatchObject({ tool: 'execute_bash', text: 'execute_bash \u2014 list files' });
    expect(lines[3].text).toBe('file.txt');
    expect(lines.find((l) => l.id === 'p1').text).toBe('Approval approved: execute_bash');
    expect(lines.find((l) => l.id === 'p2').text).toBe('Waiting for approval: write_file');
    expect(JSON.stringify(lines)).not.toContain('ls -la'); // the call input stays on the gateway
  });

  it('a tool call with no result in an idle session has no state, and a row with no mid gets a stable id', () => {
    const rows = [msg('tool', 'Tool: x', { meta: { tool_call_id: 'c' } }), msg('user', 'same', { ts: 't1' })];
    const a = mapRows(rows, 2, false).map((x) => x.line);
    const b = mapRows(rows, 2, false).map((x) => x.line);
    expect(a[0].state).toBeUndefined();
    expect(a.map((l) => l.id)).toEqual(b.map((l) => l.id));
    expect(a[1].id).toMatch(/^t1\|user\|[0-9a-f]{8}$/);
  });

  it('clips line text to 4,000 characters with an ellipsis and redacts secrets', () => {
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const [l] = mapRows([msg('assistant', `${key} ${'y'.repeat(5000)}`)], 1, false).map((x) => x.line);
    expect(l.text.length).toBe(4000);
    expect(l.text.endsWith('\u2026')).toBe(true);
    expect(l.text).not.toContain(key);
  });

  it('builds a sub-agent transcript from a running and a finished run, with stable ids', () => {
    const run = subagentLines('a1', { id: 'a1', task: 'Do it', done: false, started: 1_700_000_000, turns: 3, last_tool: 'execute_bash', result: 'partial output', thinking: 'hmm' });
    expect(run.map((l) => [l.id, l.kind, l.state])).toEqual([['a1:task', 'status', undefined], ['a1:tool', 'tool', 'running'], ['a1:thinking', 'status', undefined], ['a1:result', 'assistant', 'running']]);
    const done = subagentLines('a1', { id: 'a1', task: 'Do it', done: true, outcome: 'completed', result: 'final', error: '' });
    expect(done.map((l) => l.id)).toEqual(['a1:task', 'a1:result', 'a1:status']);
    expect(done[2]).toMatchObject({ kind: 'status', text: 'Completed' });
    expect(subagentLines('a1', { done: true, outcome: 'failed', error: 'crashed' }).at(-1)).toMatchObject({ kind: 'error', text: 'Failed: crashed' });
    expect(subagentLines('a1', { done: true, stopped: true, outcome: 'stopped' }).at(-1).text).toBe('Stopped');
    expect(subagentLines('a1', { done: false, queued: true, status: 'queued' }).at(-1).text).toMatch(/queue/);
  });
});

describe('approval ids', () => {
  it('encodes the request so the decide call needs no lookup, and decodes only well-formed ids', () => {
    const n = pendingApprovalOf(baseRow('s', { pending_approval: true, pending_approval_info: { origin: 'native', tool: 'execute_bash', tool_input: 'rm -rf build', request_id: 'req-1', request_mid: 'mid-9' } }));
    expect(n).toMatchObject({ tool: 'execute_bash', summary: 'rm -rf build' });
    expect(decodeApprovalId(n.id)).toEqual({ origin: 'native', requestId: 'req-1', token: 'mid-9' });
    const c = pendingApprovalOf(baseRow('s', { pending_approval: true, pending_approval_info: { origin: 'coordinator', tool: 'spawn', tool_input: 'task', request_id: 'spawn:1', request_instance: 'inst-3' } }));
    expect(decodeApprovalId(c.id)).toEqual({ origin: 'coordinator', requestId: 'spawn:1', token: 'inst-3' });
    expect(pendingApprovalOf(baseRow('s', { pending_approval: true, pending_approval_info: { origin: 'native', tool: 't', request_id: 'r' } }))).toBeNull(); // no request_mid: cannot be decided safely
    expect(pendingApprovalOf(baseRow('s'))).toBeNull();
    for (const junk of ['', 'not base64 json', Buffer.from('["native","a"]').toString('base64url'), Buffer.from('["other","a","b"]').toString('base64url'), Buffer.from('{}').toString('base64url')]) expect(decodeApprovalId(junk), junk).toBeNull();
  });
});

describe('redact', () => {
  it('removes keys, tokens, bearer headers, JWTs, private keys, URL tokens and exact secrets, and leaves ordinary code alone', () => {
    const secrets = ['AKIA' + 'IOSFODNN7EXAMPLE', 'ghp_' + 'a'.repeat(30), 'sk-' + 'b'.repeat(30), 'xoxb-' + '1234567890-abcdefghij', 'eyJ' + 'hbGciOiJIUzI1NiJ9' + '.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0' + '.' + 'abcdefghijklmnop'];
    const text = `${secrets.join(' ')} Authorization: Bearer abcdefghijklmnopqrstuv1234 https://x.test/?token=abc123def456ghi789&ok=1 password=hunter2hunter2hunter2 mc_token_5476=SESSIONVALUE123 -----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY----- exact-secret-value-1`;
    const out = redact(text, ['exact-secret-value-1']);
    for (const s of [...secrets, 'abcdefghijklmnopqrstuv1234', 'abc123def456ghi789', 'hunter2hunter2hunter2', 'SESSIONVALUE123', 'MIIabc', 'exact-secret-value-1']) expect(out, s).not.toContain(s);
    expect(out).toContain('ok=1');
    const code = 'const token = request.cookies.get("x"); password = getpass(); if (secret) return';
    expect(redact(code)).toBe(code);
  });
});

describe('validation and helpers', () => {
  it('isId accepts 1 to 200 printable characters only', () => {
    expect(isId('chat-1-123')).toBe(true);
    expect(isId('slack:1.2')).toBe(true);
    for (const bad of ['', 'a'.repeat(201), 'a\nb', 'a\u0000b', 5, null, undefined]) expect(isId(bad)).toBe(false);
  });

  it('validators give plain-words errors and normalise optional fields', () => {
    expect(validate.createSession({})).toEqual({ ok: true, value: {} });
    expect(validate.createSession({ title: ' T ', folderId: 'f1', agent: 'a', prompt: 'go' })).toEqual({ ok: true, value: { title: 'T', folderId: 'f1', agent: 'a', prompt: 'go' } });
    expect(validate.createSession({ title: '', folderId: null, agent: '', prompt: '' })).toEqual({ ok: true, value: {} });
    expect(validate.createSession({ title: 'x'.repeat(201) }).error).toMatch(/title/);
    expect(validate.createSession({ folderId: 'a\nb' }).error).toMatch(/folderId/);
    expect(validate.createSession({ prompt: 'x'.repeat(20_001) }).error).toMatch(/prompt/);
    expect(validate.createSession([]).error).toMatch(/JSON object/);
    expect(validate.message({ text: 'hi\nthere' }).ok).toBe(true);
    for (const b of [{}, { text: '' }, { text: '   ' }, { text: 5 }, { text: 'a\u0000b' }, { text: 'x'.repeat(20_001) }]) expect(validate.message(b).ok, JSON.stringify(b).slice(0, 40)).toBe(false);
    expect(validate.folder({ folderId: null }).value).toEqual({ folderId: null });
    expect(validate.folder({}).error).toMatch(/folderId is required/);
    expect(validate.approval({ approvalId: 'x', decision: 'maybe' }).error).toMatch(/approve/);
    expect(validate.archive({}).error).toMatch(/confirm/);
    expect(validate.archive({ confirm: 'yes' }).ok).toBe(false);
    expect(validate.folderCreate({ name: 'n'.repeat(121) }).ok).toBe(false);
    expect(validate.folderCreate({ name: ' Work ' }).value).toEqual({ name: 'Work' });
  });

  it('extractLinkToken reads the printed link, a bare token and rejects the rest', () => {
    const jwt = 'aaaaaaaaaaaa.bbbbbbbbbbbb.cccccccccccc';
    expect(extractLinkToken(`http://localhost:5476?token=${jwt}\n\nhttps://x.example/?token=other_token_value\n`)).toBe(jwt);
    expect(extractLinkToken(`  ${jwt}\n`)).toBe(jwt);
    expect(extractLinkToken('')).toBeNull();
    expect(extractLinkToken('Gateway not running')).toBeNull();
  });

  it('parseGatewayUrl accepts only an origin on this computer', () => {
    expect(parseGatewayUrl('http://127.0.0.1:5476')).toBe('http://127.0.0.1:5476');
    expect(parseGatewayUrl('http://localhost:9000/')).toBe('http://localhost:9000');
    for (const bad of ['http://example.com:5476', 'http://10.0.0.5:5476', 'ftp://127.0.0.1', 'http://u:p@127.0.0.1:1', 'http://127.0.0.1:5476/api', 'http://127.0.0.1:5476/?x=1', 'nope']) expect(() => parseGatewayUrl(bad), bad).toThrow();
  });
});

describe('startup arguments', () => {
  it('parses the flags and refuses hostile or unknown ones', () => {
    expect(parseArgs([])).toMatchObject({ command: 'run', port: 1337, noOpen: false, kirocrewBin: null, gatewayUrl: 'http://127.0.0.1:5476', origins: [], readOnly: false, serveDir: null, tokenStdin: false });
    expect(parseArgs(['--port', '9000', '--origin', 'https://a.example', '--origin', 'http://localhost:3000', '--read-only', '--serve', 'apps/host/dist', '--token-stdin', '--gateway-url', 'http://localhost:5555']))
      .toMatchObject({ port: 9000, origins: ['https://a.example', 'http://localhost:3000'], readOnly: true, serveDir: 'apps/host/dist', tokenStdin: true, gatewayUrl: 'http://localhost:5555' });
    expect(() => parseArgs(['--port', '0'])).toThrow(/port/);
    expect(() => parseArgs(['--port', '99999'])).toThrow(/port/);
    expect(() => parseArgs(['--port'])).toThrow(/needs a value/);
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/);
    expect(() => createBridge({ origins: ['*'] })).toThrow(/origin/i);
    expect(() => createBridge({ origins: ['http://x/y'] })).toThrow(/origin/i);
    expect(() => createBridge({ gatewayUrl: 'http://evil.example:5476' })).toThrow(/this computer/);
    expect(() => createBridge({ kirocrewBin: '--version' })).toThrow(/kirocrew-bin/);
  });

  it('defaults to the deployed site (apex and www) and the two local dev origins', () => {
    const b = createBridge({});
    expect(b.origins).toEqual(['https://directorcraft.tech', 'https://www.directorcraft.tech', 'http://localhost:5173', 'http://127.0.0.1:5173']);
    expect(b.readyLinks()).toEqual(b.origins.map((o) => `${o}/?domain=crew#kc-bridge=${b.token}`));
    expect(b.token).toMatch(/^[A-Za-z0-9_-]{32}$/); // 24 random bytes, base64url
  });
});

// ------------------------------------------------------------------ the bridge in front of the fake gateway
describe('authentication, origin, host and limits', () => {
  it('refuses a missing or wrong pairing token and never touches the gateway', async () => {
    const { call, g } = await mk();
    expect((await call('GET', '/v1/status', undefined, { authorization: '' })).status).toBe(401);
    expect((await call('GET', '/v1/snapshot', undefined, { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await call('GET', '/v1/snapshot', undefined, { authorization: TOKEN })).status).toBe(401);
    const r = await call('GET', '/v1/snapshot', undefined, { authorization: '' });
    expect(JSON.parse(r.body)).toEqual({ error: { code: 'unauthorized', message: expect.stringMatching(/pairing token/) } });
    expect(g.requests).toHaveLength(0);
  });

  it('a wrong Origin is refused with no CORS grant; allowed origins are echoed; preflight answers Private Network Access', async () => {
    const { call, g } = await mk();
    const evil = await call('GET', '/v1/snapshot', undefined, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(JSON.parse(evil.body).error.code).toBe('forbidden-origin');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    expect((await call('GET', '/v1/snapshot', undefined, { origin: 'http://localhost:5173.evil.example' })).status).toBe(403);
    expect(g.requests).toHaveLength(0);
    const good = await call('GET', '/v1/status', undefined, { origin: 'http://127.0.0.1:5173' });
    expect(good.status).toBe(200);
    expect(good.headers['access-control-allow-origin']).toBe('http://127.0.0.1:5173');
    const pre = await call('OPTIONS', '/v1/sessions', undefined, { origin: 'http://localhost:5173', authorization: '', 'access-control-request-private-network': 'true' });
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-private-network']).toBe('true');
    expect(pre.headers['access-control-allow-headers']).toMatch(/authorization/);
    expect((await call('OPTIONS', '/v1/sessions', undefined, { origin: 'https://evil.example', authorization: '' })).status).toBe(403);
  });

  it('the deployed site is allowed by default; --origin replaces the defaults; a stranger site is never allowed', async () => {
    expect((await (await mk()).call('GET', '/v1/status', undefined, { origin: 'https://directorcraft.tech' })).status).toBe(200);
    expect((await (await mk()).call('GET', '/v1/status', undefined, { origin: 'https://directorcraft.tech.evil.example' })).status).toBe(403);
    const only = await mk({ bridge: { origins: ['https://app.example'] } });
    expect((await only.call('GET', '/v1/status', undefined, { origin: 'https://app.example' })).status).toBe(200);
    expect((await only.call('GET', '/v1/status', undefined, { origin: 'https://directorcraft.tech' })).status).toBe(403);
  });

  it('refuses a Host that is not this loopback address and port (DNS rebinding)', async () => {
    const { call } = await mk();
    expect((await call('GET', '/v1/status', undefined, { host: `evil.example:${PORT}` })).status).toBe(403);
    expect((await call('GET', '/v1/status', undefined, { host: '127.0.0.1:9999' })).status).toBe(403);
    expect((await call('GET', '/v1/status', undefined, { host: `localhost:${PORT}` })).status).toBe(200);
  });

  it('rate limits requests and repeated wrong tokens', async () => {
    const a = await mk({ bridge: { rateMax: 3, rateWindowMs: 1000 } });
    for (let i = 0; i < 3; i++) expect((await a.call('GET', '/v1/status')).status).toBe(200);
    expect((await a.call('GET', '/v1/status')).status).toBe(429);
    a.tick(1500);
    expect((await a.call('GET', '/v1/status')).status).toBe(200);
    const b = await mk({ bridge: { maxAuthFailures: 3 } });
    for (let i = 0; i < 3; i++) expect((await b.call('GET', '/v1/status', undefined, { authorization: 'Bearer x' })).status).toBe(401);
    expect((await b.call('GET', '/v1/status')).status).toBe(429);
  });

  it('refuses a body above the limit, bad JSON, and unknown routes in plain words', async () => {
    const { json, g } = await mk();
    const big = await json('POST', '/v1/sessions/s1/messages', 'x'.repeat(MAX_BODY_BYTES + 1));
    expect(big.status).toBe(413);
    const badJson = await json('POST', '/v1/sessions', '{nope');
    expect(badJson).toMatchObject({ status: 400, body: { error: { code: 'bad-request', message: 'The request body is not valid JSON.' } } });
    expect((await json('GET', '/v1/nothing')).status).toBe(404);
    expect((await json('GET', '/elsewhere')).body.error.code).toBe('not-found'); // no --serve
    expect((await json('GET', '/v1/sessions/a%00b/transcript')).status).toBe(400);
    expect(g.posts).toHaveLength(0);
  });
});

describe('signing in to the gateway', () => {
  it('runs `kirocrew token --ttl 12h` with an argument array, exchanges the link for a session cookie, and sends only that cookie afterwards', async () => {
    const { json, g, runnerCalls } = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    expect((await json('GET', '/v1/snapshot')).status).toBe(200);
    expect(runnerCalls).toEqual([{ bin: 'kirocrew', args: ['token', '--ttl', '12h', '--port', String(g.port)] }]);
    const exchange = g.requests[0];
    expect(exchange).toMatchObject({ path: '/api/version', cookie: '' });
    expect(exchange.query.token).toMatch(/^LINK/);
    const later = g.requests.slice(1);
    expect(later.length).toBeGreaterThan(0);
    for (const r of later) { expect(r.cookie).toMatch(new RegExp(`^mc_token_${g.port}=SESSION`)); expect(r.query.token).toBeUndefined(); expect(r.origin).toBeUndefined(); }
    await json('GET', '/v1/snapshot');
    expect(runnerCalls).toHaveLength(1); // one sign-in is reused
  });

  it('re-mints once when the gateway answers 401, then retries the request', async () => {
    const { json, g, runnerCalls, tick } = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    await json('GET', '/v1/snapshot');
    g.expireSessions();
    tick(20_000);
    const r = await json('GET', '/v1/snapshot');
    expect(r.status).toBe(200);
    expect(runnerCalls).toHaveLength(2);
    expect(g.count('/api/version')).toBe(2);
  });

  it('answers gateway-refused when the fresh sign-in is refused too, without looping', async () => {
    const { json, g, runnerCalls, tick } = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    await json('GET', '/v1/snapshot');
    g.expireSessions();
    g.issueLink = () => 'LINKNEVERVALID00000000'; // minted links the gateway does not know
    tick(20_000);
    const r = await json('GET', '/v1/snapshot');
    expect(r).toMatchObject({ status: 502, body: { error: { code: 'gateway-refused' } } });
    expect(runnerCalls).toHaveLength(2);
    const again = await json('GET', '/v1/snapshot'); // inside the 5 s backoff: no new CLI run
    expect(again.body.error.code).toBe('gateway-refused');
    expect(runnerCalls).toHaveLength(2);
  });

  it('a 401 right after a fresh sign-in is a refusal, not another re-mint', async () => {
    const { json, g, runnerCalls, tick } = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    await json('GET', '/v1/snapshot');
    g.expireSessions();
    tick(1100); // the snapshot cache has expired, but the sign-in is under 10 s old
    const r = await json('GET', '/v1/snapshot');
    expect(r.body.error.code).toBe('gateway-refused');
    expect(runnerCalls).toHaveLength(1);
  });

  it('explains a missing or refused `kirocrew token` command and never forwards its raw output', async () => {
    const missing = await mk({ runnerResult: { stdout: '', stderr: 'not-found', code: 127 } });
    const a = await missing.json('GET', '/v1/snapshot');
    expect(a.body.error).toMatchObject({ code: 'gateway-refused', message: expect.stringMatching(/was not found.*--token-stdin/) });
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const refusedSandbox = await mk({ runnerResult: { stdout: '', stderr: `could not verify this process as the local owner ${key}`, code: 1 } });
    const b = await refusedSandbox.json('GET', '/v1/snapshot');
    expect(b.body.error.code).toBe('gateway-refused');
    expect(b.body.error.message).toMatch(/own terminal/);
    expect(b.raw).not.toContain(key);
    const noLink = await mk({ runnerResult: { stdout: 'hello\n', stderr: '', code: 0 } });
    expect((await noLink.json('GET', '/v1/snapshot')).body.error.message).toMatch(/no sign-in link/);
  });

  it('--token-stdin uses the given link once and cannot re-mint', async () => {
    const t = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    const link = t.g.issueLink();
    const b = createBridge({ gatewayUrl: `http://127.0.0.1:${t.g.port}`, token: TOKEN, port: PORT, linkToken: link, runner: async () => { throw new Error('the CLI must not run'); }, log: () => {}, now: () => t.clock.now });
    const call = (path) => b.handle({ method: 'GET', url: path, headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` }, body: '' });
    expect((await call('/v1/snapshot')).status).toBe(200);
    t.g.expireSessions();
    t.clock.now += 20_000;
    const r = await call('/v1/snapshot');
    expect(r.status).toBe(502);
    expect(JSON.parse(r.body).error).toMatchObject({ code: 'gateway-refused', message: expect.stringMatching(/--token-stdin/) });
  });

  it('answers gateway-unreachable when nothing listens, and gateway-error with the gateway text for other failures', async () => {
    const down = await mk({}, () => {});
    await new Promise((d) => down.g.server.close(d));
    const r = await down.json('GET', '/v1/snapshot');
    expect(r).toMatchObject({ status: 502, body: { error: { code: 'gateway-unreachable', message: expect.stringMatching(/Could not reach the Kiro Crew gateway/) } } });
    const t = await mk({}, (g) => { g.rows = [baseRow('s1')]; g.chatStatus = 500; });
    const s = await t.json('POST', '/v1/sessions/s1/messages', { text: 'hi' });
    expect(s).toMatchObject({ status: 502, body: { error: { code: 'gateway-error', message: expect.stringMatching(/answered 500: agent unavailable \(x_failed\)/) } } });
  });
});

describe('GET /v1/status', () => {
  it('reports reachable, version and verified only after an authenticated read', async () => {
    const t = await mk();
    const s = await t.json('GET', '/v1/status');
    expect(s.body).toEqual({ bridge: { version: '1' }, gateway: { url: `http://127.0.0.1:${t.g.port}`, reachable: true, version: '1.2.3' }, verified: true, readOnly: false });
  });

  it('is unverified while the sign-in fails, and reachable is independent of it', async () => {
    const t = await mk({ runnerResult: { stdout: '', stderr: 'nope', code: 1 } });
    const s = await t.json('GET', '/v1/status');
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ gateway: { reachable: true, version: null }, verified: false });
    expect(t.logs.join('\n')).toMatch(/Gateway sign-in problem/);
  });

  it('is not reachable when the gateway is down', async () => {
    const t = await mk();
    await new Promise((d) => t.g.server.close(d));
    expect((await t.json('GET', '/v1/status')).body).toMatchObject({ gateway: { reachable: false, version: null }, verified: false });
  });

  it('keeps verified for the life of the process and shows readOnly', async () => {
    const t = await mk({ bridge: { readOnly: true } });
    await t.json('GET', '/v1/status');
    await new Promise((d) => t.g.server.close(d));
    t.tick(5000);
    expect((await t.json('GET', '/v1/status')).body).toMatchObject({ gateway: { reachable: false }, verified: true, readOnly: true });
  });
});

describe('GET /v1/snapshot', () => {
  const setup = (g) => {
    g.folders = [folderRow('f1', 'Work')];
    g.rows = [
      baseRow('chat-1', { title: 'Plan the week', folder_id: 'f1', last_message: 'Done with step 1' }),
      baseRow('chat-2', { running: true }),
      baseRow('chat-3', { running: true, pending_approval: true, pending_approval_info: { origin: 'native', tool: 'execute_bash', tool_input: 'rm x', request_id: 'r1', request_mid: 'm1' } }),
    ];
    g.details['chat-2'] = { key: 'chat-2', running: true, messages: [msg('user', 'go'), msg('tool', 'Tool: git status', { meta: { tool_call_id: 'c' } })] };
    g.agents = { agents: [{ name: 'default', description: 'The default agent' }], default_agent: 'default' };
    g.spawn = { agents: [{ id: 'sub1', task: 'Dig', done: false, parent: 'dashboard:chat-2', started: 1_700_000_000, agent: 'worker' }] };
  };

  it('returns folders, sessions, sub-agents and agents in the contract shape', async () => {
    const t = await mk({}, setup);
    const r = await t.json('GET', '/v1/snapshot');
    expect(r.status).toBe(200);
    expect(r.body.seq).toBe(1);
    expect(r.body.at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(r.body.folders).toEqual([{ id: 'f1', name: 'Work', parentId: null, sessionCount: 1 }]);
    expect(r.body.sessions.map((s) => [s.id, s.status, s.activity])).toEqual([
      ['chat-1', 'idle', null], ['chat-2', 'running', 'Running git status'], ['chat-3', 'waiting-approval', 'Waiting for approval: execute_bash'],
    ]);
    expect(r.body.sessions[0]).toMatchObject({ title: 'Plan the week', folderId: 'f1', preview: 'Done with step 1' });
    expect(r.body.subagents).toEqual([{ id: 'sub1', parentSessionId: 'chat-2', label: 'Dig', agent: 'worker', status: 'running', startedAt: '2023-11-14T22:13:20.000Z' }]);
    expect(r.body.agents).toEqual([{ name: 'default', description: 'The default agent' }]);
    expect(r.raw).not.toContain('secret-project'); // gateway fields outside the contract never reach the browser
    expect(t.g.requests.find((q) => q.path === '/api/chat/slots').query).toEqual({ crew: 'all' });
  });

  it('many browser polls make one gateway read per second, and seq rises only when the content changed', async () => {
    const t = await mk({}, setup);
    const first = (await t.json('GET', '/v1/snapshot')).body;
    const reads = () => t.g.count('/api/chat/slots');
    for (let i = 0; i < 10; i++) await t.json('GET', '/v1/snapshot');
    expect(reads()).toBe(1);
    expect(t.g.count('/api/chat/folders')).toBe(1);
    t.tick(1100);
    const same = (await t.json('GET', '/v1/snapshot')).body;
    expect(reads()).toBe(2);
    expect(same.seq).toBe(first.seq); // unchanged content: same seq
    t.g.rows[0].title = 'Renamed';
    t.tick(1100);
    expect((await t.json('GET', '/v1/snapshot')).body.seq).toBe(first.seq + 1);
  });

  it('concurrent polls share one gateway read', async () => {
    const t = await mk({}, setup);
    await Promise.all(Array.from({ length: 8 }, () => t.json('GET', '/v1/snapshot')));
    expect(t.g.count('/api/chat/slots')).toBe(1);
  });

  it('a write drops the cache so the next read sees it, without bumping seq for an unchanged result', async () => {
    const t = await mk({}, setup);
    const a = (await t.json('GET', '/v1/snapshot')).body;
    await t.json('POST', '/v1/sessions/chat-1/title', { title: 'New' });
    const b = (await t.json('GET', '/v1/snapshot')).body;
    expect(t.g.count('/api/chat/slots')).toBe(2);
    expect(b.seq).toBe(a.seq);
  });

  it('still answers when sub-agents or agents cannot be read, and fails when sessions cannot', async () => {
    const t = await mk({}, (g) => { setup(g); g.failPaths.add('/api/spawn'); g.failPaths.add('/api/agents'); });
    const r = await t.json('GET', '/v1/snapshot');
    expect(r.status).toBe(200);
    expect(r.body.subagents).toEqual([]);
    expect(r.body.agents).toEqual([]);
    expect(r.body.sessions).toHaveLength(3);
    expect(t.logs.join('\n')).toMatch(/Sub-agents are not shown/);
    const broken = await mk({}, (g) => { g.rows = { not: 'an array' }; });
    expect((await broken.json('GET', '/v1/snapshot')).body.error.code).toBe('gateway-error');
  });
});

describe('transcripts', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `m${i}`, { ts: `2026-12-03T12:00:${String(i % 60).padStart(2, '0')}Z`, meta: { mid: `mid-${i}` } }));
  const setup = (g) => {
    g.rows = [baseRow('s1', { running: true })];
    g.details.s1 = { key: 's1', running: true, messages: rows(300), total: 300 };
  };

  it('returns the last 200 lines without a cursor, then only new lines after it', async () => {
    const t = await mk({}, setup);
    const first = (await t.json('GET', '/v1/sessions/s1/transcript')).body;
    expect(first.lines).toHaveLength(200);
    expect(first.lines[0].id).toBe('mid-100');
    expect(first.lines.at(-1)).toMatchObject({ id: 'mid-299', kind: 'assistant', text: 'm299' });
    expect(first.pendingApproval).toBeNull();
    t.g.details.s1.messages.push(msg('user', 'new', { meta: { mid: 'mid-300' } }), msg('assistant', 'newer', { meta: { mid: 'mid-301' } }));
    t.g.details.s1.total = 302;
    t.tick(1100);
    const next = (await t.json('GET', `/v1/sessions/s1/transcript?after=${encodeURIComponent(first.cursor)}`)).body;
    expect(next.lines.map((l) => l.id)).toEqual(['mid-300', 'mid-301']);
    t.tick(1100);
    const none = (await t.json('GET', `/v1/sessions/s1/transcript?after=${encodeURIComponent(next.cursor)}`)).body;
    expect(none.lines).toEqual([]);
    expect(none.cursor).toBe(next.cursor);
  });

  it('keeps a cursor working when the line it names has left the window, by row position', async () => {
    const t = await mk({}, setup);
    const first = (await t.json('GET', '/v1/sessions/s1/transcript')).body;
    t.g.details.s1.messages = [...rows(300).slice(1), msg('assistant', 'fresh', { meta: { mid: 'mid-300' } })];
    t.g.details.s1.messages[0].meta.mid = 'renamed'; // no row carries the old last id any more
    t.g.details.s1.messages.splice(298, 1);
    t.g.details.s1.total = 301;
    t.tick(1100);
    const next = (await t.json('GET', `/v1/sessions/s1/transcript?after=${encodeURIComponent(first.cursor)}`)).body;
    expect(next.lines.at(-1).id).toBe('mid-300');
    expect(next.lines.length).toBeLessThan(5);
  });

  it('sends a tool call that was still running at the edge again, so its result arrives', async () => {
    const t = await mk({}, (g) => {
      g.rows = [baseRow('s1', { running: true })];
      g.details.s1 = { key: 's1', running: true, messages: [msg('user', 'go', { meta: { mid: 'u' } }), msg('tool', 'Tool: build', { meta: { mid: 'tool1', tool_call_id: 'c' } })], total: 2 };
    });
    const first = (await t.json('GET', '/v1/sessions/s1/transcript')).body;
    expect(first.lines.map((l) => [l.id, l.state])).toEqual([['u', undefined], ['tool1', 'running']]);
    t.g.details.s1.messages[1].meta.output = 'built';
    t.tick(1100);
    const next = (await t.json('GET', `/v1/sessions/s1/transcript?after=${encodeURIComponent(first.cursor)}`)).body;
    expect(next.lines.map((l) => [l.id, l.state])).toEqual([['tool1', 'ok'], ['tool1:result', 'ok']]);
  });

  it('rejects a cursor it did not give out', async () => {
    const t = await mk({}, setup);
    const r = await t.json('GET', '/v1/sessions/s1/transcript?after=garbage');
    expect(r).toMatchObject({ status: 400, body: { error: { code: 'bad-request', message: expect.stringMatching(/cursor/) } } });
  });

  it('includes the pending approval of the session, with an id the approval endpoint understands', async () => {
    const t = await mk({}, (g) => {
      g.rows = [baseRow('s1', { running: true, pending_approval: true, pending_approval_info: { origin: 'native', tool: 'write_file', tool_input: 'path=/x', request_id: 'req-7', request_mid: 'mid-7' } })];
      g.details.s1 = { key: 's1', running: true, messages: [msg('permission', 'write_file', { meta: { mid: 'mid-7' } })], total: 1 };
    });
    const r = (await t.json('GET', '/v1/sessions/s1/transcript')).body;
    expect(r.pendingApproval).toMatchObject({ tool: 'write_file', summary: 'path=/x' });
    expect(r.lines[0]).toMatchObject({ kind: 'approval', text: 'Waiting for approval: write_file' });
    await t.json('POST', '/v1/sessions/s1/approval', { approvalId: r.pendingApproval.id, decision: 'approve' });
    const post = t.g.posts.at(-1);
    expect(post).toMatchObject({ method: 'POST', path: '/api/chat/slots/s1/approve', body: { action: 'approved', origin: 'native', request_id: 'req-7', request_mid: 'mid-7' } });
    expect(post.body.response_id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('reads one transcript per second per session however often it is polled', async () => {
    const t = await mk({}, setup);
    for (let i = 0; i < 6; i++) await t.json('GET', '/v1/sessions/s1/transcript');
    expect(t.g.requests.filter((q) => q.path === '/api/chat/slots/s1' && q.query.limit === '200')).toHaveLength(1);
  });

  it('answers 404 for a session Kiro Crew does not have, and returns a sub-agent transcript with no pending approval', async () => {
    const t = await mk({}, (g) => {
      g.rows = [];
      g.spawnDetail.sub1 = { id: 'sub1', task: 'Dig', done: false, started: 1_700_000_000, turns: 1, last_tool: 'grep', result: 'found 3' };
    });
    const gone = await t.json('GET', '/v1/sessions/nope/transcript');
    expect(gone).toMatchObject({ status: 404, body: { error: { code: 'not-found' } } });
    const sub = (await t.json('GET', '/v1/subagents/sub1/transcript')).body;
    expect(sub.pendingApproval).toBeNull();
    expect(sub.lines.map((l) => l.id)).toEqual(['sub1:task', 'sub1:tool', 'sub1:result']);
    const unchanged = (await t.json('GET', `/v1/subagents/sub1/transcript?after=${sub.cursor}`)).body;
    expect(unchanged).toEqual({ cursor: sub.cursor, lines: [], pendingApproval: null });
    expect((await t.json('GET', '/v1/subagents/missing/transcript')).status).toBe(404);
  });
});

describe('commands', () => {
  const setup = (g) => { g.rows = [baseRow('s1'), baseRow('s2', { running: true })]; g.folders = [folderRow('f1', 'Work')]; };

  it('creates a session with the dashboard\'s own request body and no new project folder on disk', async () => {
    const t = await mk({}, setup);
    const r = await t.json('POST', '/v1/sessions', { title: 'Hello', folderId: 'f1', agent: 'default' });
    expect(r).toMatchObject({ status: 201, body: { id: 'chat-new-1' } });
    expect(t.g.posts).toHaveLength(1);
    expect(t.g.posts[0]).toMatchObject({ method: 'POST', path: '/api/chat/slots', body: { no_session_folder: true, title: 'Hello', folder_id: 'f1', agent: 'default' } });
    expect((await t.json('POST', '/v1/sessions', {})).status).toBe(201);
    expect(t.g.posts.at(-1).body).toEqual({ no_session_folder: true });
  });

  it('with a prompt, sends the first message after creating the session', async () => {
    const t = await mk({}, (g) => { setup(g); g.nextSlot = 's1'; });
    const r = await t.json('POST', '/v1/sessions', { prompt: 'Start here' });
    expect(r.status).toBe(201);
    expect(t.g.posts.map((p) => p.path)).toEqual(['/api/chat/slots', '/api/chat']);
    expect(t.g.posts[1]).toMatchObject({ query: { ws: '1' }, body: { slot: 's1', message: 'Start here' } });
  });

  it('says so when the session was created but its first message was refused, and names the id', async () => {
    const t = await mk({}, (g) => { setup(g); g.nextSlot = 's1'; g.chatStatus = 500; });
    const r = await t.json('POST', '/v1/sessions', { prompt: 'Start here' });
    expect(r.status).toBe(502);
    expect(r.body.error).toMatchObject({ code: 'gateway-error', id: 's1', message: expect.stringMatching(/The session was created, but its first message was not accepted/) });
  });

  it('sends a message as ?ws=1 with a send id, only to a session the gateway lists', async () => {
    const t = await mk({}, setup);
    const r = await t.json('POST', '/v1/sessions/s1/messages', { text: 'do the thing\nplease' });
    expect(r).toMatchObject({ status: 202, body: { accepted: true } });
    expect(t.g.posts[0]).toMatchObject({ path: '/api/chat', query: { ws: '1' }, body: { slot: 's1', message: 'do the thing\nplease' } });
    expect(t.g.posts[0].body.meta.sendId).toMatch(/^crewcraft-[0-9a-f]{16}$/);
    const unknown = await t.json('POST', '/v1/sessions/ghost/messages', { text: 'hi' });
    expect(unknown).toMatchObject({ status: 404, body: { error: { code: 'not-found' } } });
    expect(t.g.posts.filter((p) => p.path === '/api/chat')).toHaveLength(1); // the gateway would have created "ghost"; the bridge never asked
  });

  it('stops a turn and reports whether one was stopped', async () => {
    const t = await mk({}, setup);
    expect((await t.json('POST', '/v1/sessions/s2/stop', {})).body).toEqual({ stopped: true });
    expect(t.g.posts[0]).toMatchObject({ path: '/api/chat/slots/s2/stop' });
    for (const [answer, stopped] of [[{ ok: true, info: 'no active turn' }, false], [{ ok: true, info: 'compacting', compacting: true }, false], [{ ok: true, info: 'stopping linked turn' }, true], [{ ok: true, info: 'x', already_stopping: true }, true]]) {
      t.g.stopAnswer = answer;
      expect((await t.json('POST', '/v1/sessions/s1/stop', '')).body, JSON.stringify(answer)).toEqual({ stopped });
    }
    expect((await t.json('POST', '/v1/sessions/ghost/stop', {})).status).toBe(404);
  });

  it('files a session into a folder, takes it out with null, and renames it', async () => {
    const t = await mk({}, setup);
    expect((await t.json('POST', '/v1/sessions/s1/folder', { folderId: 'f1' })).body).toEqual({ ok: true });
    expect(t.g.posts[0]).toMatchObject({ method: 'PATCH', path: '/api/chat/slots/s1/folder', body: { folder_id: 'f1' } });
    await t.json('POST', '/v1/sessions/s1/folder', { folderId: null });
    expect(t.g.posts[1].body).toEqual({ folder_id: '' });
    expect((await t.json('POST', '/v1/sessions/s1/title', { title: ' Better name ' })).body).toEqual({ ok: true });
    expect(t.g.posts[2]).toMatchObject({ method: 'PATCH', path: '/api/chat/slots/s1/title', body: { title: 'Better name' } });
    expect((await t.json('POST', '/v1/sessions/s1/title', { title: '' })).status).toBe(400);
  });

  it('denies a tool approval with a one-shot rejection, and decides a coordinator approval on its own route', async () => {
    const t = await mk({}, setup);
    const native = pendingApprovalOf(baseRow('s1', { pending_approval: true, pending_approval_info: { origin: 'native', tool: 'x', request_id: 'r', request_mid: 'm' } }));
    expect((await t.json('POST', '/v1/sessions/s1/approval', { approvalId: native.id, decision: 'deny' })).body).toEqual({ ok: true });
    expect(t.g.posts[0].body).toMatchObject({ action: 'rejected_once', origin: 'native', request_id: 'r', request_mid: 'm' });
    const coord = pendingApprovalOf(baseRow('s1', { pending_approval: true, pending_approval_info: { origin: 'coordinator', tool: 'spawn', request_id: 'spawn:7', request_instance: 'inst' } }));
    await t.json('POST', '/v1/sessions/s1/approval', { approvalId: coord.id, decision: 'approve' });
    expect(t.g.posts[1]).toMatchObject({ path: '/api/approvals/spawn%3A7/approve', query: { origin: 'coordinator', slot: 's1', instance: 'inst' } });
    expect(t.g.posts[1].body.response_id).toMatch(/^[0-9a-f]{24}$/);
    const junk = await t.json('POST', '/v1/sessions/s1/approval', { approvalId: 'not-ours', decision: 'approve' });
    expect(junk).toMatchObject({ status: 400, body: { error: { code: 'bad-request', message: expect.stringMatching(/approvalId/) } } });
    expect(t.g.posts).toHaveLength(2);
  });

  it('archives only after confirm, and refuses when that would also close sessions the conductor manages', async () => {
    const t = await mk({}, (g) => { setup(g); g.workers.s2 = 3; });
    expect((await t.json('POST', '/v1/sessions/s1/archive', {})).status).toBe(400);
    expect(t.g.posts).toHaveLength(0);
    expect((await t.json('POST', '/v1/sessions/s1/archive', { confirm: true })).body).toEqual({ ok: true });
    expect(t.g.requests.filter((q) => q.path.includes('/s1')).map((q) => `${q.method} ${q.path}`)).toEqual(['GET /api/chat/slots/s1/close-preview', 'DELETE /api/chat/slots/s1']);
    const blocked = await t.json('POST', '/v1/sessions/s2/archive', { confirm: true });
    expect(blocked).toMatchObject({ status: 400, body: { error: { code: 'bad-request', message: expect.stringMatching(/also close 3 other sessions/) } } });
    expect(t.g.requests.some((q) => q.method === 'DELETE' && q.path.endsWith('/s2'))).toBe(false);
  });

  it('creates a folder', async () => {
    const t = await mk({}, setup);
    const r = await t.json('POST', '/v1/folders', { name: ' Ideas ' });
    expect(r).toMatchObject({ status: 201, body: { id: 'fold-new' } });
    expect(t.g.posts[0]).toMatchObject({ path: '/api/chat/folders', body: { name: 'Ideas' } });
    expect((await t.json('POST', '/v1/folders', { name: '' })).status).toBe(400);
  });

  it('percent-encodes a session id with slashes and colons on its way to the gateway', async () => {
    const t = await mk({}, (g) => { g.rows = [baseRow('a/b:c')]; });
    await t.json('POST', '/v1/sessions/a%2Fb%3Ac/stop', {});
    expect(t.g.posts[0].path).toBe('/api/chat/slots/a%2Fb%3Ac/stop');
  });

  it('--read-only refuses every write before validation and calls the gateway for none of them', async () => {
    const t = await mk({ bridge: { readOnly: true } }, setup);
    const writes = [['/v1/sessions', {}], ['/v1/folders', { name: 'x' }], ['/v1/sessions/s1/messages', { text: 'x' }], ['/v1/sessions/s1/stop', {}], ['/v1/sessions/s1/folder', { folderId: null }],
      ['/v1/sessions/s1/title', { title: 'x' }], ['/v1/sessions/s1/approval', { approvalId: 'x', decision: 'approve' }], ['/v1/sessions/s1/archive', { confirm: true }], ['/v1/sessions/s1/messages', 'not json']];
    for (const [path, body] of writes) expect(await t.json('POST', path, body), path).toMatchObject({ status: 403, body: { error: { code: 'read-only' } } });
    expect(t.g.posts).toHaveLength(0);
    expect((await t.json('GET', '/v1/snapshot')).status).toBe(200); // reads still work
  });
});

describe('secrets never reach a response or a log', () => {
  it('the gateway link, session cookie, pairing token and credentials in gateway text stay out of every response and log line', async () => {
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const t = await mk({}, (g) => {
      g.rows = [baseRow('s1', { title: `title ${key}`, last_message: `key ${key}`, running: true })];
      g.details.s1 = { key: 's1', running: true, messages: [msg('assistant', `here: ${key}`, { meta: { mid: 'a' } }), msg('tool', `Tool: curl https://x.test/?token=abcdefghij123456`, { meta: { mid: 't', output: `aws_secret_access_key=${'wJalrXUtnFEMI' + 'K7MDENGbPxRfiCYEXAMPLEKEY'}` } })], total: 2 };
      g.chatStatus = 500;
    });
    const outputs = [];
    for (const [m, p, b] of [['GET', '/v1/status'], ['GET', '/v1/snapshot'], ['GET', '/v1/sessions/s1/transcript'], ['POST', '/v1/sessions/s1/messages', { text: 'x' }], ['GET', '/v1/subagents/nope/transcript']]) outputs.push((await t.json(m, p, b)).raw);
    const everything = [...outputs, ...t.logs].join('\n');
    const link = [...t.g.links][0];
    const session = [...t.g.sessions][0];
    for (const s of [link, session, key, 'abcdefghij123456', 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY', TOKEN]) expect(everything, s).not.toContain(s);
    for (const line of t.logs.filter((l) => /^\d{4}-/.test(l) && / (GET|POST) /.test(l))) expect(line).toMatch(/^\S+ [A-Z]+ \/\S* \d{3} \d+ms$/);
    expect(t.logs.join('\n')).toContain('/v1/sessions/:id/transcript');
  });
});

describe('--serve', () => {
  const root = resolve(import.meta.dirname, '../.tmp');
  let dir;
  const made = [];
  const site = () => {
    mkdirSync(root, { recursive: true });
    dir = mkdtempSync(join(root, 'crew-bridge-'));
    made.push(dir);
    mkdirSync(join(dir, 'app', 'assets'), { recursive: true });
    mkdirSync(join(dir, 'outside'), { recursive: true });
    writeFileSync(join(dir, 'app', 'index.html'), '<!doctype html><title>app</title>');
    writeFileSync(join(dir, 'app', 'assets', 'main.js'), 'console.log(1)');
    writeFileSync(join(dir, 'app', 'assets', 'style.css'), 'a{}');
    writeFileSync(join(dir, 'app', 'assets', 'logo.svg'), '<svg/>');
    writeFileSync(join(dir, 'app', 'assets', 'model.glb'), Buffer.from([1, 2, 3]));
    writeFileSync(join(dir, 'app', 'assets', 'data.bin'), Buffer.from([9]));
    writeFileSync(join(dir, 'app', '.env'), 'SECRET=1');
    writeFileSync(join(dir, 'outside', 'secret.txt'), 'top secret');
    symlinkSync(join(dir, 'outside'), join(dir, 'app', 'escape'));
    return join(dir, 'app');
  };
  afterEach(() => { while (made.length) rmSync(made.pop(), { recursive: true, force: true }); });

  const serve = async () => {
    const t = await mk({ bridge: { serveDir: site() } });
    const get = (path, h = {}, method = 'GET') => t.bridge.handle({ method, url: path, headers: { host: `127.0.0.1:${PORT}`, ...h }, body: '' });
    return { ...t, get };
  };

  it('serves files with the right content type and no pairing token', async () => {
    const t = await serve();
    const types = { '/': 'text/html; charset=utf-8', '/index.html': 'text/html; charset=utf-8', '/assets/main.js': 'text/javascript; charset=utf-8', '/assets/style.css': 'text/css; charset=utf-8', '/assets/logo.svg': 'image/svg+xml', '/assets/model.glb': 'model/gltf-binary', '/assets/data.bin': 'application/octet-stream' };
    for (const [path, type] of Object.entries(types)) { const r = await t.get(path); expect(r.status, path).toBe(200); expect(r.headers['content-type'], path).toBe(type); expect(r.headers['x-content-type-options']).toBe('nosniff'); }
    expect((await t.get('/assets/main.js')).body.toString()).toBe('console.log(1)');
    expect((await t.get('/')).headers['cache-control']).toBe('no-cache');
    const head = await t.get('/assets/main.js', {}, 'HEAD');
    expect(head).toMatchObject({ status: 200 });
    expect(head.body.length).toBe(0);
    expect(head.headers['content-length']).toBe('14');
  });

  it('falls back to index.html for page addresses and 404s a missing asset', async () => {
    const t = await serve();
    const page = await t.get('/some/deep/route', { accept: 'text/html,application/xhtml+xml' });
    expect(page.status).toBe(200);
    expect(page.body.toString()).toContain('<title>app</title>');
    expect((await t.get('/assets/missing.js', { accept: 'text/html' })).status).toBe(404);
    expect((await t.get('/some/route', { accept: 'application/json' })).status).toBe(404);
  });

  it('refuses directory traversal, encoded traversal, dotfiles, backslashes and a symlink out of the folder', async () => {
    const t = await serve();
    for (const path of ['/../outside/secret.txt', '/assets/../../outside/secret.txt', '/%2e%2e/outside/secret.txt', '/..%2foutside%2fsecret.txt', '/assets/%2e%2e/%2e%2e/outside/secret.txt', '/.env', '/%2eenv', '/assets/..\\..\\outside\\secret.txt', '/escape/secret.txt', '/a%00b']) {
      const r = await t.get(path, { accept: 'text/html' });
      expect([400, 404], path).toContain(r.status);
      expect(String(r.body), path).not.toContain('top secret');
      expect(String(r.body), path).not.toContain('SECRET=1');
    }
  });

  it('serves only GET and HEAD, keeps /v1 behind the token, and allows the bridge\'s own origin for the app it serves', async () => {
    const t = await serve();
    expect((await t.get('/', {}, 'POST')).status).toBe(405);
    expect((await t.call('GET', '/v1/snapshot', undefined, { authorization: '' })).status).toBe(401);
    const own = await t.call('GET', '/v1/status', undefined, { origin: `http://127.0.0.1:${PORT}` });
    expect(own.status).toBe(200);
    expect(own.headers['access-control-allow-origin']).toBe(`http://127.0.0.1:${PORT}`);
    expect((await t.call('GET', '/v1/status', undefined, { origin: 'http://127.0.0.1:1234' })).status).toBe(403);
    expect(t.bridge.readyLinks()).toEqual([`http://127.0.0.1:${PORT}/?domain=crew#kc-bridge=${TOKEN}`]);
    expect((await t.get('/', { host: `evil.example:${PORT}` })).status).toBe(403);
  });
});

describe('real server wrapper', () => {
  it('binds 127.0.0.1 only, serves the API with the token, refuses without it, and a taken port fails instead of moving', async () => {
    const t = await mk({ bridge: { port: 0 } }, (g) => { g.rows = [baseRow('s1')]; });
    const bridge = createBridge({ gatewayUrl: `http://127.0.0.1:${t.g.port}`, token: TOKEN, port: 0, runner: async () => ({ stdout: `http://localhost:${t.g.port}?token=${t.g.issueLink()}`, stderr: '', code: 0 }), log: () => {} });
    const addr = await bridge.listen(0);
    try {
      expect(addr.address).toBe('127.0.0.1');
      const base = `http://127.0.0.1:${addr.port}`;
      const ok = await fetch(`${base}/v1/snapshot`, { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(ok.status).toBe(200);
      expect((await ok.json()).sessions.map((s) => s.id)).toEqual(['s1']);
      expect((await fetch(`${base}/v1/snapshot`)).status).toBe(401);
      const created = await fetch(`${base}/v1/folders`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin: 'http://localhost:5173' }, body: JSON.stringify({ name: 'F' }) });
      expect(created.status).toBe(201);
      expect(created.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      const big = await fetch(`${base}/v1/sessions`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: 'x'.repeat(MAX_BODY_BYTES + 10) }).catch(() => null);
      if (big) expect(big.status).toBe(413);
      const second = createBridge({ gatewayUrl: `http://127.0.0.1:${t.g.port}`, token: TOKEN, port: addr.port, log: () => {} });
      await expect(second.listen(addr.port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally { await bridge.close(); }
  });
});

// ================================================================== v2: pairing, persistent grants, background install (.crew/crew-live-contract-v2.md)
const SITE = 'https://directorcraft.tech';
const flush = () => new Promise((r) => setImmediate(r));
const sha = (x) => createHash('sha256').update(x).digest('hex');
const noAuth = { authorization: '' };
const form = { origin: `http://127.0.0.1:${PORT}`, 'content-type': 'application/x-www-form-urlencoded' };

/** Start a pairing from `origin` and return what the site and the approval window each see. */
async function startPair(t, origin = SITE) {
  const r = await t.json('POST', '/v1/pair/start', '{}', { origin, ...noAuth });
  await flush();
  const url = t.opened.at(-1) ? new URL(t.opened.at(-1)) : null;
  return { r, id: r.body?.pairId, code: r.body?.code, nonce: url?.searchParams.get('n'), url };
}
const answer = (t, p, decision, h = {}) => t.call('POST', '/approve', new URLSearchParams({ pair: p.id, n: p.nonce, decision }).toString(), { ...form, ...h });
const pollPair = (t, p, origin = SITE) => t.json('GET', `/v1/pair/${p.id}`, undefined, { origin, ...noAuth });

describe('port, origins and the 8789 literal', () => {
  it('defaults to port 1337 and the three contract origins, and the old port number appears nowhere in the script', () => {
    expect(DEFAULT_PORT).toBe(1337);
    expect(parseArgs([]).port).toBe(1337);
    expect(createBridge({}).origins).toEqual([SITE, 'https://www.directorcraft.tech', 'http://localhost:5173', 'http://127.0.0.1:5173']);
    expect(readFileSync(new URL('./crew-bridge.mjs', import.meta.url), 'utf8')).not.toContain(['87', '89'].join(''));
  });
});

describe('GET /v1/hello', () => {
  it('answers without a token to an allowed Origin, with the contract shape, and never signs in to the gateway', async () => {
    const t = await mk();
    const r = await t.json('GET', '/v1/hello', undefined, { origin: SITE, ...noAuth });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ name: HELPER_NAME, version: expect.any(String), port: PORT, gatewayReachable: true, kirocrewFound: true, paired: false });
    expect(r.headers['access-control-allow-origin']).toBe(SITE);
    expect(t.runnerCalls).toHaveLength(0); // hello is polled every few seconds: it must not start `kirocrew token`
    expect((await t.json('GET', '/v1/hello', undefined, noAuth)).status).toBe(200); // no Origin (the installer, curl)
  });

  it('refuses an Origin that is not on the list, answers the Private Network preflight, and reports gateway and kirocrew state', async () => {
    const t = await mk({ bridge: { discover: () => null } }, (g) => { g.health = false; });
    expect((await t.json('GET', '/v1/hello', undefined, { origin: 'https://evil.example', ...noAuth })).body.error.code).toBe('forbidden-origin');
    const pre = await t.call('OPTIONS', '/v1/hello', undefined, { origin: SITE, 'access-control-request-private-network': 'true', ...noAuth });
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-private-network']).toBe('true');
    const r = await t.json('GET', '/v1/hello', undefined, { origin: SITE, ...noAuth });
    expect(r.body).toMatchObject({ gatewayReachable: false, kirocrewFound: false });
  });
});

describe('pairing', () => {
  it('happy path: start, approve page, Allow, the site collects the token exactly once, and the token then works for that site', async () => {
    const t = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    const p = await startPair(t);
    expect(p.r.status).toBe(200);
    expect(p.r.body).toEqual({ pairId: expect.any(String), code: expect.stringMatching(/^\d{4}$/), expiresInSecs: 120 });
    expect(t.opened).toHaveLength(1);
    expect(p.url.origin + p.url.pathname).toBe(`http://127.0.0.1:${PORT}/approve`);
    expect(p.url.searchParams.get('pair')).toBe(p.id);
    expect((await pollPair(t, p)).body).toEqual({ status: 'pending' });

    const pageRes = await t.call('GET', `/approve?pair=${p.id}&n=${p.nonce}`, undefined, noAuth);
    const html = String(pageRes.body);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers['content-type']).toMatch(/text\/html/);
    expect(pageRes.headers['content-security-policy']).toContain("default-src 'none'");
    expect(pageRes.headers['x-frame-options']).toBe('DENY');
    expect(html).toContain(`wants to connect to your Kiro Crew on this computer`);
    expect(html).toContain('list your sessions and folders, read their activity, and send messages, move, stop, approve tools and archive on your behalf');
    expect(html).toContain(SITE);
    expect(html).toContain(p.code);
    expect(html).toMatch(/value="allow"[^>]*>Allow</);
    expect(html).toMatch(/value="deny"[^>]*>Deny</);
    expect(html).not.toMatch(/<script|src=|href=/); // no scripts, no external assets

    const allowed = await answer(t, p, 'allow');
    expect(allowed.status).toBe(200);
    expect(String(allowed.body)).toContain('Allowed');
    const got = await pollPair(t, p);
    expect(got.body).toEqual({ status: 'approved', token: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/) });
    expect((await pollPair(t, p)).body).toEqual({ status: 'expired' }); // consumed: the token is not given twice

    const token = got.body.token;
    const snap = await t.json('GET', '/v1/snapshot', undefined, { origin: SITE, authorization: `Bearer ${token}` });
    expect(snap.status).toBe(200);
    expect(snap.body.sessions.map((s) => s.id)).toEqual(['s1']);
    const hello = await t.json('GET', '/v1/hello', undefined, { origin: SITE, authorization: `Bearer ${token}` });
    expect(hello.body.paired).toBe(true);
  });

  it('refuses to start from a wrong Origin or from no Origin, and hands the token only to the Origin that asked', async () => {
    const t = await mk({ bridge: { origins: [SITE, 'http://localhost:5173'] } }, (g) => { g.rows = [baseRow('s1')]; });
    expect((await t.json('POST', '/v1/pair/start', '{}', { origin: 'https://evil.example', ...noAuth })).body.error.code).toBe('forbidden-origin');
    expect((await t.json('POST', '/v1/pair/start', '{}', noAuth)).status).toBe(403);
    expect(t.opened).toHaveLength(0);
    const p = await startPair(t);
    await answer(t, p, 'allow');
    const other = await pollPair(t, p, 'http://localhost:5173'); // another allowed site cannot see this pairing
    expect(other.status).toBe(404);
    expect(JSON.stringify(other.body)).not.toMatch(/token/);
    expect((await t.json('GET', `/v1/pair/${p.id}`, undefined, noAuth)).status).toBe(403);
    const mine = await pollPair(t, p);
    expect(mine.body.token).toBeTruthy();
    // a token belongs to one site: used from another Origin, or none, it is just a wrong token
    expect((await t.json('GET', '/v1/snapshot', undefined, { origin: 'http://localhost:5173', authorization: `Bearer ${mine.body.token}` })).status).toBe(401);
    expect((await t.json('GET', '/v1/snapshot', undefined, { authorization: `Bearer ${mine.body.token}` })).status).toBe(401);
  });

  it('expires after 120 seconds: the site sees expired, the window refuses, and Allow does nothing', async () => {
    const t = await mk();
    const p = await startPair(t);
    t.tick(119_000);
    expect((await pollPair(t, p)).body.status).toBe('pending');
    t.tick(2_000);
    expect((await pollPair(t, p)).body).toEqual({ status: 'expired' });
    expect((await t.call('GET', `/approve?pair=${p.id}&n=${p.nonce}`, undefined, noAuth)).status).toBe(404);
    expect((await answer(t, p, 'allow')).status).toBe(404);
    expect(readGrants(t.home)).toEqual([]);
  });

  it('Deny: the site sees denied, nothing is stored, and the pairing cannot be flipped to Allow afterwards', async () => {
    const t = await mk();
    const p = await startPair(t);
    expect(String((await answer(t, p, 'deny')).body)).toContain('Denied');
    expect((await pollPair(t, p)).body).toEqual({ status: 'denied' });
    expect((await answer(t, p, 'allow')).status).toBe(404);
    expect((await pollPair(t, p)).body).toEqual({ status: 'denied' });
    expect(readGrants(t.home)).toEqual([]);
  });

  it('CSRF: the approval answer needs the bridge\'s own Origin, a form post and the one-time nonce', async () => {
    const t = await mk();
    const p = await startPair(t);
    const body = new URLSearchParams({ pair: p.id, n: p.nonce, decision: 'allow' }).toString();
    const attempts = [
      ['no Origin', { origin: undefined }],
      ['the site\'s Origin', { origin: SITE }],
      ['a stranger\'s Origin', { origin: 'https://evil.example' }],
      ['a look-alike Origin', { origin: `http://127.0.0.1:${PORT}.evil.example` }],
      ['Sec-Fetch-Site cross-site', { 'sec-fetch-site': 'cross-site' }],
      ['a JSON content type', { 'content-type': 'application/json' }],
      ['text/plain', { 'content-type': 'text/plain' }],
    ];
    for (const [label, h] of attempts) {
      const r = await t.call('POST', '/approve', body, { ...form, ...h });
      expect(r.status, label).toBe(403);
    }
    expect((await answer(t, { id: p.id, nonce: 'wrong-nonce-0000000000' }, 'allow')).status).toBe(404); // wrong nonce looks like no such request
    expect((await t.call('POST', '/approve', new URLSearchParams({ pair: p.id, n: p.nonce, decision: 'maybe' }).toString(), form)).status).toBe(403);
    expect((await t.call('GET', `/approve?pair=${p.id}&n=wrong-nonce-0000000000`, undefined, noAuth)).status).toBe(404);
    expect((await pollPair(t, p)).body.status).toBe('pending'); // none of that decided anything
    expect(readGrants(t.home)).toEqual([]);
    const ok = await answer(t, p, 'allow', { origin: `http://localhost:${PORT}`, 'sec-fetch-site': 'same-origin' });
    expect(ok.status).toBe(200);
    expect((await pollPair(t, p)).body.status).toBe('approved');
    expect((await t.call('POST', '/approve', 'x'.repeat(5000), form)).status).toBe(413);
  });

  it('keeps at most 3 pending requests: a 4th start replaces the oldest, and starts are rate limited', async () => {
    const t = await mk();
    const a = await startPair(t); t.tick(10);
    const b = await startPair(t); t.tick(10);
    const c = await startPair(t); t.tick(10);
    const d = await startPair(t);
    expect((await pollPair(t, a)).body.status).toBe('expired');
    expect((await answer(t, a, 'allow')).status).toBe(404);
    for (const x of [b, c, d]) expect((await pollPair(t, x)).body.status).toBe('pending');
    for (let i = 0; i < 6; i++) await t.json('POST', '/v1/pair/start', '{}', { origin: SITE, ...noAuth });
    expect((await t.json('POST', '/v1/pair/start', '{}', { origin: SITE, ...noAuth })).status).toBe(429);
  });

  it('opens the approval page through the injected opener, or prints the address with --no-open or when the opener fails', async () => {
    const quiet = await mk({ bridge: { noOpen: true } });
    const p = await startPair(quiet);
    expect(quiet.opened).toHaveLength(0);
    expect(quiet.announced.join('\n')).toContain(`/approve?pair=${p.id}`);
    expect(quiet.announced.join('\n')).toContain(p.code);
    const failing = await mk({ bridge: { opener: async () => { throw new Error('no browser'); } } });
    const f = await failing.json('POST', '/v1/pair/start', '{}', { origin: SITE, ...noAuth });
    await flush(); await flush();
    expect(failing.announced.join('\n')).toContain(`/approve?pair=${f.body.pairId}`);
    expect(failing.logs.join('\n')).not.toContain('n='); // the nonce is announced to the person, never written to the log
  });

  it('says so on the page when the helper is read-only, and a read-only helper can still pair and revoke', async () => {
    const t = await mk({ bridge: { readOnly: true } });
    const p = await startPair(t);
    const html = String((await t.call('GET', `/approve?pair=${p.id}&n=${p.nonce}`, undefined, noAuth)).body);
    expect(html).toContain('read-only');
    expect(html).not.toContain('and send messages');
    expect(approvePage({ origin: SITE, code: '1234', id: 'x', nonce: 'y' }).body).toContain('send messages');
  });

  it('escapes the Origin in the page', () => {
    expect(approvePage({ origin: 'https://a"><script>x</script>', code: '0000', id: 'i', nonce: 'n' }).body).not.toContain('<script>x');
  });
});

describe('persistent grants and revoke', () => {
  it('stores only the SHA-256 of the token, in a 0600 file inside a 0700 directory, and survives a restart', async () => {
    const t = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    const p = await startPair(t);
    await answer(t, p, 'allow');
    const { token } = (await pollPair(t, p)).body;
    const file = grantsPath(t.home);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain(token);
    expect(JSON.parse(text).grants).toEqual([{ origin: SITE, tokenHash: sha(token), createdAt: expect.any(String) }]);
    if (process.platform !== 'win32') { expect(statSync(file).mode & 0o777).toBe(0o600); }
    // a restart is a new bridge object over the same folder
    const again = createBridge({ gatewayUrl: `http://127.0.0.1:${t.g.port}`, token: 'another-dev-token-0123456789', port: PORT, home: t.home, log: () => {}, runner: async () => ({ stdout: `http://localhost:${t.g.port}?token=${t.g.issueLink()}`, stderr: '', code: 0 }) });
    const r = await again.handle({ method: 'GET', url: '/v1/snapshot', headers: { host: `127.0.0.1:${PORT}`, origin: SITE, authorization: `Bearer ${token}` }, body: '' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).sessions).toHaveLength(1);
  });

  it('creates the directory 0700 when it does not exist yet', () => {
    const base = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'dcb-perm-'));
    try {
      const dir = join(base, 'fresh', '.directorcraft');
      writeGrants(dir, [{ origin: SITE, tokenHash: sha('x'), createdAt: null }]);
      if (process.platform !== 'win32') { expect(statSync(dir).mode & 0o777).toBe(0o700); expect(statSync(grantsPath(dir)).mode & 0o777).toBe(0o600); }
      expect(readGrants(dir)).toHaveLength(1);
      writeFileSync(grantsPath(dir), 'not json');
      expect(readGrants(dir)).toEqual([]); // an unreadable file is no grants, never a crash
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  it('honours DIRECTORCRAFT_HOME and otherwise uses ~/.directorcraft', () => {
    expect(bridgeHome({ DIRECTORCRAFT_HOME: '/x/y' }, '/home/u')).toBe('/x/y');
    expect(bridgeHome({}, '/home/u')).toBe(join('/home/u', '.directorcraft'));
  });

  it('POST /v1/revoke removes the caller\'s own grant (also with --read-only); the token stops working; other grants stay', async () => {
    const t = await mk({ bridge: { readOnly: true } }, (g) => { g.rows = [baseRow('s1')]; });
    const p1 = await startPair(t); await answer(t, p1, 'allow');
    const t1 = (await pollPair(t, p1)).body.token;
    t.tick(1000);
    const p2 = await startPair(t); await answer(t, p2, 'allow');
    const t2 = (await pollPair(t, p2)).body.token;
    const auth = (tok) => ({ origin: SITE, authorization: `Bearer ${tok}` });
    expect((await t.json('POST', '/v1/revoke', '{}', auth(t1))).body).toEqual({ revoked: true });
    expect((await t.json('GET', '/v1/snapshot', undefined, auth(t1))).status).toBe(401);
    expect((await t.json('GET', '/v1/snapshot', undefined, auth(t2))).status).toBe(200);
    expect((await t.json('POST', '/v1/revoke', '{}', auth(t1))).status).toBe(401); // already gone
    expect(readGrants(t.home).map((g) => g.tokenHash)).toEqual([sha(t2)]);
    expect((await t.json('POST', '/v1/revoke', '{}', { origin: SITE, authorization: `Bearer ${TOKEN}` })).body).toEqual({ revoked: false }); // the dev token is not a grant
  });

  it('`forget` empties the file and a running bridge stops accepting the old token at once', async () => {
    const t = await mk({}, (g) => { g.rows = [baseRow('s1')]; });
    const p = await startPair(t); await answer(t, p, 'allow');
    const { token } = (await pollPair(t, p)).body;
    const out = [];
    expect(await forgetCommand({}, { env: { DIRECTORCRAFT_HOME: t.home }, home: '/nope', platform: process.platform, out: (l) => out.push(l) })).toBe(0);
    expect(out.join('\n')).toContain('Forgot 1 approved site');
    expect((await t.json('GET', '/v1/snapshot', undefined, { origin: SITE, authorization: `Bearer ${token}` })).status).toBe(401);
    out.length = 0;
    await forgetCommand({}, { env: { DIRECTORCRAFT_HOME: t.home }, home: '/nope', platform: process.platform, out: (l) => out.push(l) });
    expect(out.join('\n')).toContain('nothing to forget');
  });

  it('works over a real socket: start, approve with a real form post, collect the token, call the API', async () => {
    const t = await mk({ bridge: { noOpen: true } }, (g) => { g.rows = [baseRow('s1')]; });
    const bridge = createBridge({ gatewayUrl: `http://127.0.0.1:${t.g.port}`, token: TOKEN, port: 0, home: t.home, noOpen: true, announce: (l) => t.announced.push(l), log: () => {}, discover: () => ({ bin: 'kirocrew' }), runner: async () => ({ stdout: `http://localhost:${t.g.port}?token=${t.g.issueLink()}`, stderr: '', code: 0 }) });
    const addr = await bridge.listen(0);
    try {
      const base = `http://127.0.0.1:${addr.port}`;
      const start = await (await fetch(`${base}/v1/pair/start`, { method: 'POST', headers: { origin: SITE, 'content-type': 'application/json' }, body: '{}' })).json();
      const m = /(http:\/\/127\.0\.0\.1:\d+\/approve\?pair=[\w-]+&n=([\w-]+))/.exec(t.announced.at(-1));
      expect(m).toBeTruthy();
      expect((await fetch(m[1])).status).toBe(200);
      const post = await fetch(`${base}/approve`, { method: 'POST', headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ pair: start.pairId, n: m[2], decision: 'allow' }) });
      expect(post.status).toBe(200);
      const got = await (await fetch(`${base}/v1/pair/${start.pairId}`, { headers: { origin: SITE } })).json();
      expect(got.token).toBeTruthy();
      const snap = await fetch(`${base}/v1/snapshot`, { headers: { origin: SITE, authorization: `Bearer ${got.token}` } });
      expect(snap.status).toBe(200);
    } finally { await bridge.close(); }
  });
});

describe('finding the kirocrew command', () => {
  const home = '/home/u';
  const has = (...ps) => (p) => ps.includes(p);
  it('looks on PATH first, then ~/.kiro/crew/kirocrew-bin, then the macOS app, then ~/.local/bin', () => {
    const all = ['/opt/bin/kirocrew', `${home}/.kiro/crew/kirocrew-bin/kirocrew`, '/Applications/KiroCrew.app/Contents/Resources/backend-dist/kirocrew-backend-arm64/bin/kirocrew', `${home}/.local/bin/kirocrew`];
    const list = () => ['kirocrew-backend-arm64'];
    const base = { env: { PATH: '/usr/bin:/opt/bin' }, platform: 'darwin', home, list };
    expect(discoverKirocrew({ ...base, exists: has(...all) })).toEqual({ bin: '/opt/bin/kirocrew', source: 'path' });
    expect(discoverKirocrew({ ...base, exists: has(...all.slice(1)) })).toEqual({ bin: all[1], source: 'kiro-home' });
    expect(discoverKirocrew({ ...base, exists: has(...all.slice(2)) })).toEqual({ bin: all[2], source: 'app' });
    expect(discoverKirocrew({ ...base, exists: has(all[3]) })).toEqual({ bin: all[3], source: 'local-bin' });
    expect(discoverKirocrew({ ...base, exists: () => false })).toBeNull();
  });

  it('does not look inside the macOS app on Linux, and tries .exe and .cmd names on Windows', () => {
    const app = '/Applications/KiroCrew.app/Contents/Resources/backend-dist/x/bin/kirocrew';
    expect(discoverKirocrew({ env: { PATH: '' }, platform: 'linux', home, list: () => ['x'], exists: has(app) })).toBeNull();
    const w = discoverKirocrew({ env: { PATH: 'C:\\tools;C:\\bin' }, platform: 'win32', home: 'C:\\Users\\u', list: () => [], exists: (p) => p.endsWith('kirocrew.cmd') && p.startsWith('C:\\bin') });
    expect(w.source).toBe('path');
    expect(w.bin).toMatch(/kirocrew\.cmd$/);
  });

  it('the bridge signs in with the discovered command, and says in plain words when there is none', async () => {
    const found = await mk({ bridge: { discover: () => ({ bin: '/Applications/KiroCrew.app/x/kirocrew', source: 'app' }) } }, (g) => { g.rows = [baseRow('s1')]; });
    expect((await found.json('GET', '/v1/snapshot')).status).toBe(200);
    expect(found.runnerCalls[0].bin).toBe('/Applications/KiroCrew.app/x/kirocrew');
    const none = await mk({ bridge: { discover: () => null } });
    const r = await none.json('GET', '/v1/snapshot');
    expect(r.status).toBe(502);
    expect(r.body.error.message).toBe(KIROCREW_NOT_FOUND);
    expect(none.runnerCalls).toHaveLength(0);
    const explicit = await mk({ bridge: { kirocrewBin: '/my/kirocrew', discover: () => { throw new Error('must not be asked'); } } }, (g) => { g.rows = [baseRow('s1')]; });
    expect((await explicit.json('GET', '/v1/snapshot')).status).toBe(200);
    expect(explicit.runnerCalls[0].bin).toBe('/my/kirocrew');
  });
});

describe('opening a browser', () => {
  it('builds the platform command as an argument array and refuses an address with unexpected characters', () => {
    const u = `http://127.0.0.1:${PORT}/approve?pair=abc_DEF-123&n=xyz_789-0`;
    expect(openCommand(u, 'darwin')).toEqual({ bin: 'open', args: [u] });
    expect(openCommand(u, 'linux')).toEqual({ bin: 'xdg-open', args: [u] });
    const w = openCommand(u, 'win32');
    expect(w.bin).toBe('cmd');
    expect(w.args).toEqual(['/d', '/s', '/c', `start "" "${u}"`]); // quoted, so the & is not a command separator
    for (const bad of ['http://127.0.0.1:1337/a b', 'http://127.0.0.1:1337/a;rm -rf', 'http://127.0.0.1:1337/`x`', 'file:///etc/passwd', 'javascript:alert(1)', 'http://127.0.0.1:1337/$(x)', 'http://x/"&calc']) expect(() => openCommand(bad, 'linux'), bad).toThrow();
  });

  it('runs it with execFile (no shell) and reports whether it started', async () => {
    const calls = [];
    const ok = browserOpener({ platform: 'darwin', run: (bin, args, opts, cb) => { calls.push({ bin, args, shell: opts.shell }); cb(null); } });
    expect(await ok(SITE + '/?domain=crew')).toBe(true);
    expect(calls).toEqual([{ bin: 'open', args: [SITE + '/?domain=crew'], shell: false }]);
    expect(await browserOpener({ platform: 'linux', run: (b, a, o, cb) => cb(new Error('no xdg-open')) })(SITE + '/')).toBe(false);
    expect(await ok('http://x/; rm')).toBe(false);
  });
});

// ------------------------------------------------------------------ the background service
const J = (...p) => p.join('/');
function fakeDeps(over = {}) {
  const r = { calls: [], files: new Map(), dirs: [], copies: [], removed: [], out: [], err: [], opened: [], detached: [], fetched: [] };
  const hello = { name: HELPER_NAME, version: '2.0.0', port: 1337, gatewayReachable: true, kirocrewFound: true, paired: false };
  const d = {
    platform: 'darwin', env: { PATH: '/usr/local/bin:/usr/bin' }, home: '/Users/test', uid: 501, nodeVersion: '20.11.0', execPath: '/usr/local/bin/node', scriptPath: '/tmp/dl/crew-bridge.mjs',
    exec: async (bin, args) => { r.calls.push([bin, ...args]); return over.exec?.(bin, args) ?? { code: 0, stdout: '', stderr: '' }; },
    spawnDetached: (bin, args) => r.detached.push([bin, ...args]),
    fs: { mkdirp: (p) => r.dirs.push(p), write: (f, t, m) => r.files.set(f, { text: t, mode: m }), copy: (a, b, m) => { r.copies.push([a, b, m]); }, remove: (p) => { r.removed.push(p); r.files.delete(p); }, exists: (p) => r.files.has(p) },
    fetch: async (u) => { r.fetched.push(String(u)); return over.fetch ? over.fetch(u) : { ok: true, json: async () => hello }; },
    sleep: async () => {}, opener: async (u) => { r.opened.push(u); return over.openOk ?? true; },
    out: (l) => r.out.push(l), err: (l) => r.err.push(l),
    ...over.deps,
  };
  return { d, r, hello };
}
const baseOpts = (extra = []) => parseArgs(['install', ...extra]);

describe('service files', () => {
  const args = serviceArgs(parseArgs(['install']));
  it('serviceArgs: the run command and the port, plus only the flags that differ from the defaults', () => {
    expect(args).toEqual(['run', '--service', '--port', '1337']);
    expect(serviceArgs(parseArgs(['install', '--port', '2000', '--origin', 'https://a.example', '--read-only', '--gateway-url', 'http://localhost:5555', '--kirocrew-bin', '/k/kirocrew'])))
      .toEqual(['run', '--service', '--port', '2000', '--gateway-url', 'http://localhost:5555', '--origin', 'https://a.example', '--read-only', '--kirocrew-bin', '/k/kirocrew']);
  });

  it('launchd plist: the right label, program arguments, RunAtLoad, KeepAlive and logs under ~/.directorcraft; values are XML-escaped', () => {
    const x = launchdPlist({ execPath: '/usr/local/bin/node', script: '/Users/a&b/.directorcraft/crew-bridge.mjs', args, logOut: '/Users/a&b/.directorcraft/bridge.log', logErr: '/Users/a&b/.directorcraft/bridge.err.log', env: { PATH: '/usr/bin:/<x>' } });
    expect(x).toContain(`<key>Label</key>\n  <string>${SERVICE_LABEL}</string>`);
    expect(SERVICE_LABEL).toBe('tech.directorcraft.crew-bridge');
    expect(x).toMatch(/<key>ProgramArguments<\/key>\s*<array>\s*<string>\/usr\/local\/bin\/node<\/string>\s*<string>\/Users\/a&amp;b\/\.directorcraft\/crew-bridge\.mjs<\/string>\s*<string>run<\/string>\s*<string>--service<\/string>\s*<string>--port<\/string>\s*<string>1337<\/string>\s*<\/array>/);
    expect(x).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(x).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(x).toContain('<key>StandardOutPath</key>');
    expect(x).toContain('/bridge.err.log</string>');
    expect(x).toContain('/usr/bin:/&lt;x&gt;');
    expect(x).not.toContain('--no-open'); // the service must be able to open the approval window
  });

  it('systemd unit: ExecStart with quoted arguments, Restart=always, logs, WantedBy=default.target; % and $ are escaped', () => {
    const u = systemdUnit({ execPath: '/usr/bin/node', script: '/home/a b/.directorcraft/crew-bridge.mjs', args, logOut: '/home/a b/.directorcraft/bridge.log', logErr: '/home/a b/.directorcraft/bridge.err.log', env: { PATH: '/usr/bin:/x%y/$z' } });
    expect(u).toContain('ExecStart="/usr/bin/node" "/home/a b/.directorcraft/crew-bridge.mjs" "run" "--service" "--port" "1337"');
    expect(u).toContain('Restart=always');
    expect(u).toContain('WantedBy=default.target');
    expect(u).toContain('StandardOutput=append:/home/a b/.directorcraft/bridge.log');
    expect(u).toContain('Environment="PATH=/usr/bin:/x%%y/$$z"');
    expect(SYSTEMD_UNIT).toBe('directorcraft-crew-bridge.service');
  });

  it('schtasks: a per-user logon task with the whole command line quoted, and no admin options', () => {
    const a = schtasksCreateArgs({ execPath: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Users\\a\\.directorcraft\\crew-bridge.mjs', args });
    expect(a).toEqual(['/Create', '/TN', TASK_NAME, '/TR', '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\a\\.directorcraft\\crew-bridge.mjs run --service --port 1337', '/SC', 'ONLOGON', '/F']);
    expect(a).not.toContain('/RL');
    expect(a).not.toContain('/RU');
  });
});

describe('install, uninstall and status (all with fakes: nothing here touches launchd, systemd, Task Scheduler or a browser)', () => {
  it('macOS: copies the script, writes the plist, bootstraps it, waits for hello, prints the ready message and opens the site', async () => {
    const { d, r } = fakeDeps();
    expect(await installCommand(baseOpts(), d)).toBe(0);
    const dir = '/Users/test/.directorcraft';
    expect(r.copies).toEqual([['/tmp/dl/crew-bridge.mjs', `${dir}/crew-bridge.mjs`, 0o755]]);
    const plistPath = `/Users/test/Library/LaunchAgents/${SERVICE_LABEL}.plist`;
    expect(r.files.get(plistPath).text).toContain(`<string>${dir}/crew-bridge.mjs</string>`);
    expect(r.calls).toEqual([
      ['launchctl', 'bootout', `gui/501/${SERVICE_LABEL}`],
      ['launchctl', 'bootstrap', 'gui/501', plistPath],
      ['launchctl', 'kickstart', '-k', `gui/501/${SERVICE_LABEL}`],
    ]);
    expect(r.fetched[0]).toBe('http://127.0.0.1:1337/v1/hello');
    expect(r.out).toContain('Ready. Open https://directorcraft.tech and pick Kiro Crew (live).');
    expect(r.opened).toEqual(['https://directorcraft.tech/?domain=crew']);
    expect(r.err).toEqual([]);
  });

  it('is idempotent: a second run rewrites the files, restarts the service and says it was updated; --no-open opens nothing', async () => {
    const { d, r } = fakeDeps();
    await installCommand(baseOpts(), d);
    r.out.length = 0; r.opened.length = 0; r.calls.length = 0;
    expect(await installCommand(baseOpts(['--no-open']), d)).toBe(0);
    expect(r.out[0]).toMatch(/updated and restarted/);
    expect(r.opened).toEqual([]);
    expect(r.calls.map((c) => c[1])).toEqual(['bootout', 'bootstrap', 'kickstart']);
  });

  it('does not copy the script onto itself when it is already at ~/.directorcraft (the curl one-liner), and passes DIRECTORCRAFT_HOME to the service', async () => {
    const { d, r } = fakeDeps({ deps: { scriptPath: '/Users/test/.directorcraft/crew-bridge.mjs' } });
    await installCommand(baseOpts(), d);
    expect(r.copies).toEqual([]);
    const h = fakeDeps({ deps: { env: { PATH: '/bin', DIRECTORCRAFT_HOME: '/data/dc' } } });
    await installCommand(baseOpts(), h.d);
    expect(h.r.copies[0][1]).toBe('/data/dc/crew-bridge.mjs');
    expect([...h.r.files.values()][0].text).toContain('<key>DIRECTORCRAFT_HOME</key>');
  });

  it('refuses to run as root, on an old Node, and with flags that only make sense for a foreground run', async () => {
    const root = fakeDeps({ deps: { uid: 0 } });
    expect(await installCommand(baseOpts(), root.d)).toBe(1);
    expect(root.r.err.join(' ')).toMatch(/not run install as root or with sudo/);
    expect(root.r.calls).toEqual([]); expect(root.r.files.size).toBe(0); expect(root.r.copies).toEqual([]);
    const old = fakeDeps({ deps: { nodeVersion: '16.20.2' } });
    expect(await installCommand(baseOpts(), old.d)).toBe(1);
    expect(old.r.err.join(' ')).toContain('needs Node.js 18 or newer, and this computer has 16.20.2');
    expect(old.r.calls).toEqual([]);
    const serve = fakeDeps();
    expect(await installCommand(baseOpts(['--serve', 'dist']), serve.d)).toBe(2);
    expect(serve.r.calls).toEqual([]);
    const badOrigin = fakeDeps();
    expect(await installCommand(baseOpts(['--origin', '*']), badOrigin.d)).toBe(2);
    expect(badOrigin.r.files.size).toBe(0);
    const win = fakeDeps({ deps: { platform: 'win32', uid: 0, home: 'C:\\Users\\t', env: {}, execPath: 'C:\\node.exe' } }); // Windows has no uid: the root rule does not apply
    expect(await installCommand(baseOpts(), win.d)).toBe(0);
  });

  it('falls back to the old launchctl load when bootstrap is refused, and reports a failure in plain words with the log path', async () => {
    const legacy = fakeDeps({ exec: async (b, a) => (a[0] === 'bootstrap' ? { code: 5, stdout: '', stderr: 'Bootstrap failed: 5' } : { code: 0, stdout: '', stderr: '' }) });
    expect(await installCommand(baseOpts(), legacy.d)).toBe(0);
    expect(legacy.r.calls.map((c) => c[1])).toEqual(['bootout', 'bootstrap', 'unload', 'load', 'kickstart']);
    const broken = fakeDeps({ exec: async () => ({ code: 5, stdout: '', stderr: 'Load failed: 5' }) });
    expect(await installCommand(baseOpts(), broken.d)).toBe(1);
    expect(broken.r.err.join(' ')).toContain('bridge.err.log');
  });

  it('Linux: writes the unit under ~/.config/systemd/user (or XDG_CONFIG_HOME) and runs daemon-reload, enable and restart with --user', async () => {
    const { d, r } = fakeDeps({ deps: { platform: 'linux', home: '/home/u' } });
    expect(await installCommand(baseOpts(), d)).toBe(0);
    expect([...r.files.keys()]).toEqual([`/home/u/.config/systemd/user/${SYSTEMD_UNIT}`]);
    expect(r.calls).toEqual([['systemctl', '--user', 'daemon-reload'], ['systemctl', '--user', 'enable', SYSTEMD_UNIT], ['systemctl', '--user', 'restart', SYSTEMD_UNIT]]);
    const xdg = fakeDeps({ deps: { platform: 'linux', home: '/home/u', env: { XDG_CONFIG_HOME: '/cfg' } } });
    await installCommand(baseOpts(), xdg.d);
    expect([...xdg.r.files.keys()]).toEqual([`/cfg/systemd/user/${SYSTEMD_UNIT}`]);
    const nosd = fakeDeps({ deps: { platform: 'linux' }, exec: async () => ({ code: 127, stdout: '', stderr: 'not-found' }) });
    expect(await installCommand(baseOpts(), nosd.d)).toBe(1);
    expect(nosd.r.err.join(' ')).toContain('in a terminal');
  });

  it('Windows: creates a Task Scheduler entry and runs it; when schtasks is refused, falls back to a Startup-folder entry and starts the helper', async () => {
    const w = { platform: 'win32', home: 'C:\\Users\\t', env: { APPDATA: 'C:\\Users\\t\\AppData\\Roaming' }, uid: null, execPath: 'C:\\Program Files\\nodejs\\node.exe', scriptPath: 'C:\\dl\\crew-bridge.mjs' };
    const ok = fakeDeps({ deps: w });
    expect(await installCommand(baseOpts(), ok.d)).toBe(0);
    expect(ok.r.calls.map((c) => c[1])).toEqual(['/Create', '/Run']);
    expect(ok.r.calls[0][0]).toBe('schtasks');
    const denied = fakeDeps({ deps: w, exec: async (b, a) => (a[0] === '/Create' ? { code: 1, stdout: '', stderr: 'ERROR: Access is denied.' } : { code: 0, stdout: '', stderr: '' }) });
    expect(await installCommand(baseOpts(), denied.d)).toBe(0);
    const startup = [...denied.r.files.entries()].find(([k]) => /Startup/.test(k));
    expect(startup[1].text).toContain('crew-bridge.mjs');
    expect(denied.r.detached).toHaveLength(1);
    expect(denied.r.out.join(' ')).toContain('Startup folder');
  });

  it('reports when the helper never answers, when something else holds the port, and notes a missing Kiro Crew without failing', async () => {
    const silent = fakeDeps({ fetch: async () => { throw new Error('ECONNREFUSED'); } });
    expect(await installCommand(baseOpts(), silent.d)).toBe(1);
    expect(silent.r.err.join(' ')).toMatch(/did not answer within 20 seconds/);
    expect(silent.r.opened).toEqual([]);
    const other = fakeDeps({ fetch: async () => ({ ok: true, json: async () => ({ name: 'something-else' }) }) });
    expect(await installCommand(baseOpts(), other.d)).toBe(1);
    expect(other.r.err.join(' ')).toContain('Something else is already answering on 127.0.0.1:1337');
    const nok = fakeDeps({ fetch: async () => ({ ok: true, json: async () => ({ name: HELPER_NAME, version: '2.0.0', port: 1337, gatewayReachable: false, kirocrewFound: false, paired: false }) }) });
    expect(await installCommand(baseOpts(), nok.d)).toBe(0);
    expect(nok.r.out.join('\n')).toContain('Could not find Kiro Crew on this computer');
  });

  it('uninstall removes the service and the copied script; --purge also removes the approved-sites file', async () => {
    const { d, r } = fakeDeps();
    expect(await uninstallCommand(parseArgs(['uninstall']), d)).toBe(0);
    expect(r.calls).toEqual([['launchctl', 'bootout', `gui/501/${SERVICE_LABEL}`]]);
    expect(r.removed).toEqual([`/Users/test/Library/LaunchAgents/${SERVICE_LABEL}.plist`, '/Users/test/.directorcraft/crew-bridge.mjs']);
    expect(r.out.join(' ')).toContain('add --purge');
    const p = fakeDeps();
    await uninstallCommand(parseArgs(['uninstall', '--purge']), p.d);
    expect(p.r.removed).toContain('/Users/test/.directorcraft/bridge.json');
    const lin = fakeDeps({ deps: { platform: 'linux', home: '/home/u' } });
    await uninstallCommand(parseArgs(['uninstall']), lin.d);
    expect(lin.r.calls.map((c) => c.slice(0, 3).join(' '))).toEqual(['systemctl --user disable', 'systemctl --user daemon-reload']);
    expect(await uninstallCommand(parseArgs(['uninstall']), fakeDeps({ deps: { uid: 0 } }).d)).toBe(1);
  });

  it('status prints the service state, the helper\'s answer and the approved sites', async () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'dcb-status-'));
    try {
      writeGrants(dir, [{ origin: SITE, tokenHash: sha('a'), createdAt: null }, { origin: SITE, tokenHash: sha('b'), createdAt: null }]);
      const up = fakeDeps({ deps: { env: { DIRECTORCRAFT_HOME: dir } } });
      expect(await statusCommand(parseArgs(['status']), up.d)).toBe(0);
      expect(up.r.out).toEqual([
        'Background service: installed',
        'Helper: running on http://127.0.0.1:1337 (version 2.0.0). Kiro Crew gateway reachable: yes. Kiro Crew command found: yes.',
        `Approved sites: 2 (${SITE})`,
      ]);
      const down = fakeDeps({ deps: { env: { DIRECTORCRAFT_HOME: dir } }, fetch: async () => { throw new Error('refused'); }, exec: async () => ({ code: 113, stdout: '', stderr: '' }) });
      await statusCommand(parseArgs(['status', '--port', '2000']), down.d);
      expect(down.r.out[0]).toBe('Background service: not installed');
      expect(down.r.out[1]).toBe('Helper: not answering on http://127.0.0.1:2000.');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('parses the subcommands and refuses a stray word or --purge without uninstall; runCli never starts the foreground helper', async () => {
    expect(parseArgs(['install']).command).toBe('install');
    expect(parseArgs(['uninstall', '--purge'])).toMatchObject({ command: 'uninstall', purge: true });
    expect(parseArgs(['--no-open', 'run']).command).toBe('run');
    expect(() => parseArgs(['frobnicate'])).toThrow(/Unknown option/);
    expect(() => parseArgs(['install', 'status'])).toThrow(/Unknown option/);
    expect(() => parseArgs(['--purge'])).toThrow(/only goes with uninstall/);
    const { d, r } = fakeDeps();
    expect(await runCli(['run'], d)).toBe(2);
    expect(await runCli(['--port', 'x'], d)).toBe(2);
    expect(r.calls).toEqual([]);
  });
});

describe('audit fixes (CrewCraft Live audit 2026-12-03)', () => {
  it('the site is allowed on www as well as the apex (the same app is served on both)', () => {
    expect(DEFAULT_ORIGINS).toContain('https://directorcraft.tech');
    expect(DEFAULT_ORIGINS).toContain('https://www.directorcraft.tech');
  });

  it('failureText skips the gateway CLI warnings and keeps the line that says why it failed', () => {
    const stderr = [
      'Cannot restrict the data home /Users/x/.kiro/crew to owner-only; it may be readable by other users (Operation not permitted).',
      '17:32:16 WARNING kiro_crew.config.loader: 16 stored config value(s) still hold a superseded default',
      'Gateway refused the token request (HTTP 403): The gateway could not verify this process as the local owner.',
      '   code member_owner_token_refused: Run this inside the gateway\'s own host.',
    ].join('\n');
    const t = failureText(stderr);
    expect(t).toContain('HTTP 403');
    expect(t).toContain('member_owner_token_refused');
    expect(t).not.toContain('Cannot restrict');
    expect(t).not.toContain('WARNING');
    expect(failureText('')).toBe('');
  });

  it('parseArgs accepts --service and install passes it to the background service', () => {
    expect(parseArgs(['run', '--service']).service).toBe(true);
    expect(parseArgs(['run']).service).toBe(false);
  });

  it('writeGrants makes a folder that already existed private (0700)', () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'dc-grants-'));
    chmodSync(dir, 0o755); // as `mkdir -p ~/.directorcraft` leaves it
    writeGrants(dir, []);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    rmSync(dir, { recursive: true, force: true });
  });
});
