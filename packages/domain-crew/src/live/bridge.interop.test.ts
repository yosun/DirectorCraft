/**
 * The two halves together: this app's client, store, poller and commands against the REAL `scripts/crew-bridge.mjs` request handler.
 * The Kiro Crew gateway behind the bridge is a FAKE `fetch` shaped like the one in scripts/crew-bridge.test.mjs, so this proves the browser
 * side and the bridge agree on the contract. It proves nothing about a real gateway.
 *
 * The bridge is loaded by absolute file URL at run time, not by a relative import: a package must not import a path outside itself
 * (scripts/check-imports.mjs), and this test is the one place that deliberately reaches a script, to cross-check the contract.
 */
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerCrew } from '../register';
import { createBridgeClient } from './client';
import { syncOnce } from './poll';
import { appendLines, connect, openTerminal, resetLive, terminalData } from './store';
import { entityId } from './sync';

const BRIDGE_URL = new URL('../../../../scripts/crew-bridge.mjs', import.meta.url).href;
const TOKEN = 'pairing-token-0123456789';
const COOKIE = 'mc_token_5476=SESSION000000000000xyz';

const row = (key: string, extra: Record<string, unknown> = {}) => ({
  key, title: `Title of ${key}`, agent: 'default', model: 'claude-x', served_model: '', running: false, admission_queued: false, compacting: false, stopping: false,
  pending_approval: false, pending_approval_info: null, last_activity_ts: '2026-12-03T12:00:00.123456+00:00', last_ts: '2026-12-03T11:59:00Z', last_message: 'hello', needs_input: false,
  waiting_for_input: false, interrupted: false, unread_failed: false, folder_id: '', linked_session_key: '', history_key: `dashboard:${key}`, pin_rank: 0, links: [], messages: 3, subagents_running: false, subagents_queued: 0, ...extra,
});
const msg = (role: string, content: string, meta: Record<string, unknown> = {}) => ({ role, content, cls: `msg msg-${role[0]}`, ts: '2026-12-03T12:00:00Z', meta });

/** A fake Kiro Crew gateway as a `fetch`: the sign-in link is exchanged for a cookie, then the list, folder, agent and slot routes answer. */
function fakeGateway() {
  const g = {
    posts: [] as { method: string; path: string; body: unknown }[],
    rows: [row('s1', { title: 'Fix login', running: true, folder_id: 'f1' }), row('s2', { title: 'Docs', running: true, pending_approval: true, pending_approval_info: { origin: 'native', tool: 'execute_bash', tool_input: 'rm -rf build', request_id: 'r1', request_mid: 'm1' } })],
    detail: { s1: [msg('user', 'Please fix the login bug.', { mid: 'u1' }), msg('tool', 'Tool: execute_bash', { tool_call_id: 'c1', mid: 't1' })] } as Record<string, ReturnType<typeof msg>[]>,
    spawn: { x1: { task: 'Look at the logs', done: false, last_tool: 'fs_read', result: 'partial', started: 1_700_000_000 } } as Record<string, Record<string, unknown>>,
    fetch: null as unknown as typeof fetch,
  };
  g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    const p = url.pathname;
    if (p === '/api/health') return send(200, { status: 'ok' });
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    let setCookie: Record<string, string> = {};
    if (url.searchParams.get('token')) setCookie = { 'set-cookie': `${COOKIE.split('=')[0]}=SESSION000000000000xyz; HttpOnly; Path=/` };
    else if (!cookie.includes('SESSION000000000000xyz')) return send(401, { error: 'Token required' });
    if (method !== 'GET') g.posts.push({ method, path: p, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    let m: RegExpExecArray | null;
    if (method === 'GET' && p === '/api/version') return send(200, { version: '1.2.3' }, setCookie);
    if (method === 'GET' && p === '/api/chat/slots') return send(200, g.rows);
    if (method === 'GET' && p === '/api/chat/folders') return send(200, [{ id: 'f1', name: 'Work', order: 1, parent_id: '', history_count: 3, project_dir: '/Users/x/private' }]);
    if (method === 'GET' && p === '/api/agents') return send(200, { agents: [{ name: 'default', description: 'The default agent' }], default_agent: 'default' });
    if (method === 'GET' && p === '/api/spawn') return send(200, { agents: Object.keys(g.spawn).map((id) => ({ id, parent_session: 's1', label: 'Researcher', done: g.spawn[id]!.done === true, started: 1_700_000_000 })) });
    if (method === 'GET' && (m = /^\/api\/spawn\/([^/]+)$/.exec(p))) return g.spawn[m[1]!] ? send(200, g.spawn[m[1]!]) : send(404, { error: 'not found' });
    if (method === 'GET' && (m = /^\/api\/chat\/slots\/([^/]+)$/.exec(p))) {
      const messages = g.detail[m[1]!] ?? [];
      return send(200, { key: m[1], title: m[1], running: true, messages, total: messages.length, has_more: false, next_before: 0, queue: [] });
    }
    if (method === 'POST' && p === '/api/chat') return send(200, { ok: true });
    if (method === 'PATCH' && /^\/api\/chat\/slots\/[^/]+\/(folder|title)$/.test(p)) return send(200, { ok: true });
    if (method === 'POST' && /^\/api\/chat\/slots\/[^/]+\/approve$/.test(p)) return send(200, { ok: true });
    return send(404, { error: 'no such route' });
  }) as typeof fetch;
  return g;
}

let g: ReturnType<typeof fakeGateway>;
let browserFetch: typeof fetch;
let clock = 1_800_000_000_000;

beforeEach(async () => {
  resetLive();
  g = fakeGateway();
  clock = 1_800_000_000_000;
  const { createBridge } = (await import(/* @vite-ignore */ BRIDGE_URL)) as { createBridge: (o: Record<string, unknown>) => { handle: (r: Record<string, unknown>) => Promise<{ status: number; headers: Record<string, string>; body?: string }> } };
  const bridge = createBridge({
    gatewayUrl: 'http://127.0.0.1:5476', token: TOKEN, port: 1337, fetch: g.fetch, now: () => clock, log: () => {},
    runner: async () => ({ stdout: 'http://localhost:5476?token=LINK000000000001.abcdefgh\n', stderr: '', code: 0 }),
  });
  // The browser's fetch, answered by the bridge's own handler.
  browserFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const h = new Headers(init?.headers);
    const r = await bridge.handle({ method: init?.method ?? 'GET', url: u.pathname + u.search, headers: { host: '127.0.0.1:1337', authorization: h.get('authorization') ?? '', 'content-type': h.get('content-type') ?? '' }, body: init?.body ? String(init.body) : '' });
    return new Response(r.body ?? null, { status: r.status, headers: r.headers });
  }) as typeof fetch;
});

const mk = (): Core => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore(), session: { actor: 'operator', grants: ['*'] } });
const tick = () => void (clock += 2000);

describe('this app and the real bridge agree on the contract', () => {
  it('connects, is verified only because the bridge said so, and shows the sessions, folders and subagent', async () => {
    const status = await connect({ token: TOKEN, fetch: browserFetch });
    expect(status).toMatchObject({ phase: 'connected', verified: true, gatewayVersion: '1.2.3', readOnly: false });
    const c = mk();
    c.dispatch({ commandId: c.newCommandId(), domain: 'crew', capability: 'set-crew-mode', entityIds: [], args: { mode: 'live' } } as never);
    expect(await syncOnce({ view: () => c.view(), commit: (x) => c.engine('crew')!.commit(x), now: () => clock })).toBe('applied');
    await c.settled();
    expect(c.view().entity(entityId.folder('f1'))?.label).toBe('Work');
    expect(c.view().entity(entityId.session('s1'))?.props).toMatchObject({ title: 'Fix login', status: 'running', folderId: 'f1' });
    expect(c.view().entity(entityId.session('s2'))?.props.status).toBe('waiting-approval');
    expect(c.view().entities({ archetype: 'crew-subagent' })).toHaveLength(1);
  });

  it('rejects a wrong pairing token in plain words', async () => {
    const s = await connect({ token: 'not-the-token', fetch: browserFetch });
    expect(s).toMatchObject({ phase: 'failed', verified: false, code: 'unauthorized' });
  });

  it('merges a tool line the bridge sends again by id, and a sub-agent transcript that is sent whole', async () => {
    await connect({ token: TOKEN, fetch: browserFetch });
    const client = createBridgeClient({ token: TOKEN, fetch: browserFetch });
    const key = openTerminal('sessions', 's1', 'Fix login');
    const first = await client.transcript('sessions', 's1');
    appendLines(key, first.lines, first.cursor);
    expect(first.lines.map((l) => [l.kind, l.state])).toEqual([['user', undefined], ['tool', 'running']]);
    // The tool returns and a reply lands: the bridge sends the tool line again (same id, now ok) after the cursor.
    g.detail.s1!.splice(1, 1, msg('tool', 'Tool: execute_bash', { tool_call_id: 'c1', mid: 't1', output: 'done' }), msg('assistant', 'Fixed it.', { mid: 'a1' }));
    tick();
    const next = await client.transcript('sessions', 's1', terminalData(key)!.cursor);
    appendLines(key, next.lines, next.cursor);
    const lines = terminalData(key)!.lines;
    expect(lines.filter((l) => l.id === 't1')).toHaveLength(1);
    expect(lines.find((l) => l.id === 't1')?.state).toBe('ok');
    expect(lines.map((l) => l.kind)).toEqual(['user', 'tool', 'tool-result', 'assistant']);
    expect(new Set(lines.map((l) => l.id)).size).toBe(lines.length);

    const subKey = openTerminal('subagents', 'x1', 'Researcher');
    const a = await client.transcript('subagents', 'x1');
    appendLines(subKey, a.lines, a.cursor, true);
    expect(terminalData(subKey)!.lines.some((l) => l.state === 'running')).toBe(true);
    g.spawn.x1 = { task: 'Look at the logs', done: true, outcome: 'completed', result: 'All clear.', started: 1_700_000_000 };
    tick();
    const b = await client.transcript('subagents', 'x1', terminalData(subKey)!.cursor);
    appendLines(subKey, b.lines, b.cursor, true);
    const sub = terminalData(subKey)!.lines;
    expect(sub.some((l) => l.state === 'running')).toBe(false);
    expect(sub.at(-1)?.text).toBe('Completed');
    expect(new Set(sub.map((l) => l.id)).size).toBe(sub.length);
  });

  it('carries commands through: a message, a move, and the pending approval id the bridge made', async () => {
    await connect({ token: TOKEN, fetch: browserFetch });
    const c = mk();
    const run = (capability: string, extra: Record<string, unknown>) => c.dispatch({ commandId: c.newCommandId(), domain: 'crew', capability, entityIds: [], args: {}, ...extra } as never);
    run('set-crew-mode', { args: { mode: 'live' } });
    await syncOnce({ view: () => c.view(), commit: (x) => c.engine('crew')!.commit(x), now: () => clock });
    const { approvalOf } = await import('./store');
    const ap = approvalOf('s2')!;
    expect(ap).toMatchObject({ tool: 'execute_bash', summary: 'rm -rf build' });
    expect(run('send-message', { entityIds: [entityId.session('s1')], args: { text: 'hello there' } }).ok).toBe(true);
    expect(run('move-session', { entityIds: [entityId.session('s1')], target: { type: 'crew-folder', id: 'crew-unfiled' } }).ok).toBe(true);
    expect(run('approve-tool', { entityIds: [entityId.session('s2')], args: { approvalId: ap.id } }).ok).toBe(true);
    await c.settled();
    expect(Object.values(c.getState().jobs).filter((j) => j.operation !== 'sync').map((j) => j.state)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    const sent = (path: string) => g.posts.find((x) => x.path === path);
    expect(g.posts.map((x) => `${x.method} ${x.path}`).sort()).toEqual(['PATCH /api/chat/slots/s1/folder', 'POST /api/chat', 'POST /api/chat/slots/s2/approve']);
    expect(sent('/api/chat')!.body).toMatchObject({ slot: 's1', message: 'hello there' });
    expect(sent('/api/chat/slots/s2/approve')!.body).toMatchObject({ action: 'approved', origin: 'native', request_id: 'r1', request_mid: 'm1' });
    expect(sent('/api/chat/slots/s1/folder')!.body).toEqual({ folder_id: '' });
  });
});
