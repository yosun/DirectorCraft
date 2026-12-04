import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { FORBIDDEN_WORDS } from '../reasons';
import { registerCrew } from '../register';
import { isLiveMode, liveOf } from '../model';
import { BridgeError, createBridgeClient, DEFAULT_BRIDGE_URL, resetPolicyFlag } from './client';
import { syncOnce } from './poll';
import { SnapshotSchema, SyncPayloadSchema, TranscriptSchema } from './protocol';
import { appendLines, connect, MAX_LINES, openTerminal, resetLive, terminalData, terminalKey } from './store';
import { createFakeBridge, type FakeBridge } from './testkit';
import type { Line } from './protocol';
import { diffSnapshot, entityId, UNFILED } from './sync';

const mk = (store: ReturnType<typeof createMemoryStore> = createMemoryStore()): Core => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store, session: { actor: 'operator', grants: ['*'] } });
const cmd = (c: Core, capability: string, extra: Record<string, unknown> = {}) => c.dispatch({ commandId: c.newCommandId(), domain: 'crew', capability, entityIds: [], args: {}, ...extra } as never);
const sync = async (c: Core) => {
  const out = await syncOnce({ view: () => c.view(), commit: (x) => c.engine('crew')!.commit(x), now: () => 1_000 });
  await c.settled();
  return out;
};

let bridge: FakeBridge;
beforeEach(async () => {
  resetLive();
  resetPolicyFlag();
  bridge = createFakeBridge();
  bridge.addFolder('Work');
  bridge.addSession({ id: 'a', title: 'Fix login', folderId: 'f-1', status: 'running', activity: 'Running execute_bash' });
  bridge.addSession({ id: 'b', title: 'Write docs' });
  bridge.addSubagent({ id: 'x', parentSessionId: 'a', label: 'Researcher' });
});
const liveCore = async (): Promise<Core> => {
  const c = mk();
  await connect({ token: bridge.token, fetch: bridge.fetch });
  expect(cmd(c, 'set-crew-mode', { args: { mode: 'live' } }).ok).toBe(true);
  return c;
};

describe('protocol', () => {
  it('parses the bridge shapes and rejects wrong ones', () => {
    const snap = { seq: 1, at: 'x', folders: [], sessions: [], subagents: [], agents: [] };
    expect(SnapshotSchema.safeParse(snap).success).toBe(true);
    expect(SnapshotSchema.safeParse({ ...snap, sessions: [{ id: 'a' }] }).success).toBe(false);
    expect(TranscriptSchema.safeParse({ cursor: '1', lines: [{ id: 'l', at: null, kind: 'tool', text: 't', tool: 'x', state: 'ok' }], pendingApproval: null }).success).toBe(true);
    expect(TranscriptSchema.safeParse({ cursor: '1', lines: [{ id: 'l', at: null, kind: 'weird', text: 't' }], pendingApproval: null }).success).toBe(false);
    expect(SyncPayloadSchema.safeParse({ bridgeSeq: 1, folders: [], sessions: [], subagents: [], removed: { folders: [], sessions: [], subagents: [] } }).success).toBe(true);
  });
});

describe('client (fake fetch)', () => {
  it('sends the bearer token, parses answers and names errors in plain words', async () => {
    const client = createBridgeClient({ baseUrl: DEFAULT_BRIDGE_URL, token: bridge.token, fetch: bridge.fetch });
    expect((await client.status()).verified).toBe(true);
    expect((await client.snapshot()).sessions).toHaveLength(2);
    await client.sendMessage('b', 'hello');
    expect(bridge.calls).toContain('POST /v1/sessions/b/messages');
    const wrong = createBridgeClient({ token: 'nope', fetch: bridge.fetch });
    await expect(wrong.status()).rejects.toMatchObject({ code: 'unauthorized' });
    bridge.failNext(502, 'gateway-unreachable', 'Connection refused.');
    const err = (await client.snapshot().catch((e: unknown) => e)) as BridgeError;
    expect(err.code).toBe('gateway');
    expect(err.message).toMatch(/Kiro Crew gateway did not answer/);
    expect(err.message).not.toMatch(FORBIDDEN_WORDS);
    bridge.state.down = true;
    await expect(client.snapshot()).rejects.toMatchObject({ code: 'unreachable' });
    await expect(client.sendMessage('zzz', 'x')).rejects.toBeInstanceOf(BridgeError);
  });
});

describe('connection status honesty', () => {
  it('is "not verified" until the bridge says verified', async () => {
    const { liveStatus, statusLabel } = await import('./store');
    expect(statusLabel(liveStatus())).toBe('Live Kiro: not verified');
    const unverified = createFakeBridge({ verified: false });
    await connect({ token: unverified.token, fetch: unverified.fetch });
    expect(statusLabel(liveStatus())).toBe('Live Kiro: not verified');
    expect(liveStatus().reason).not.toBe('');
    await connect({ token: bridge.token, fetch: bridge.fetch });
    expect(statusLabel(liveStatus())).toBe('Live Kiro Crew: connected (gateway 0.0-test)');
    await connect({ token: 'wrong', fetch: bridge.fetch });
    expect(liveStatus()).toMatchObject({ phase: 'failed', verified: false, code: 'unauthorized' });
  });
});

describe('sync: snapshots are observations applied once', () => {
  it('puts folders, sessions and subagents on the map as entities', async () => {
    const c = await liveCore();
    expect(await sync(c)).toBe('applied');
    expect(c.view().entity(entityId.folder('f-1'))?.label).toBe('Work');
    expect(c.view().entity(entityId.session('a'))).toMatchObject({ label: 'Fix login (running)', props: { status: 'running', activity: 'Running execute_bash', folderId: 'f-1' } });
    expect(c.view().entity(entityId.subagent('x'))?.props.parentSessionId).toBe('a');
    // The Local simulator's workers are put aside while Live is shown.
    expect(c.view().entities({ archetype: 'worker' })).toHaveLength(0);
    expect(liveOf(c.getState())?.agents).toEqual([{ name: 'default', description: 'The default agent' }]);
  });

  it('journals nothing when nothing a person can see changed, and a small change makes a small record', async () => {
    const c = await liveCore();
    await sync(c);
    const n = c.probe.journal().length;
    expect(await sync(c)).toBe('unchanged');
    expect(c.probe.journal()).toHaveLength(n);
    bridge.setStatus('b', 'waiting-approval', 'Waiting');
    expect(await sync(c)).toBe('applied');
    expect(c.view().entity(entityId.session('b'))?.label).toBe('Write docs (needs approval)');
    const last = c.probe.journal().filter((e) => e.kind === 'observation.applied').at(-1)!;
    expect(JSON.stringify((last as { observation: { payload: unknown } }).observation.payload).length).toBeLessThan(400);
  });

  it('removes what disappeared and applies each observation once (stale and duplicate seq are not projected)', async () => {
    const c = await liveCore();
    await sync(c);
    bridge.state.sessions = bridge.state.sessions.filter((s) => s.id !== 'b');
    await sync(c);
    expect(c.view().entity(entityId.session('b'))).toBeUndefined();
    const seq = liveOf(c.getState())!.seq;
    const payload = { bridgeSeq: 1, folders: [], sessions: [{ id: 'b', title: 'old', folderId: null, agent: null, model: null, status: 'idle', activity: null }], subagents: [], removed: { folders: [], sessions: [], subagents: [] } };
    const stale = c.ingest({ source: 'kiro-crew-bridge', eventId: 'e-old', seq: seq - 1, kind: 'crew.live-sync', payload });
    expect(stale.status).toBe('stale');
    expect(c.view().entity(entityId.session('b'))).toBeUndefined();
    const ok = c.ingest({ source: 'kiro-crew-bridge', eventId: 'e-new', seq: seq + 1, kind: 'crew.live-sync', payload });
    expect(ok.status).toBe('applied');
    expect(c.ingest({ source: 'kiro-crew-bridge', eventId: 'e-new', seq: seq + 2, kind: 'crew.live-sync', payload }).status).toBe('duplicate');
  });

  it('diffSnapshot sees nothing for an identical snapshot and ignores previews', async () => {
    const c = await liveCore();
    await sync(c);
    const snap = await createBridgeClient({ token: bridge.token, fetch: bridge.fetch }).snapshot();
    snap.sessions[0]!.preview = 'something new';
    expect(diffSnapshot(c.view(), liveOf(c.getState())!.agents, snap)).toBeNull();
  });
});

describe('Live commands (external, irreversible, explained)', () => {
  it('refuse with a reason when the mode is local or the bridge is not connected', async () => {
    const c = mk();
    const r = cmd(c, 'create-folder', { args: { name: 'X' } });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.rejection.reason).toBe('This works on your real Kiro Crew. Switch to "Kiro Crew (live)" at the top first.');
    cmd(c, 'set-crew-mode', { args: { mode: 'live' } });
    const r2 = cmd(c, 'create-folder', { args: { name: 'X' } });
    expect(!r2.ok && r2.rejection.reason).toMatch(/Not connected to your Kiro Crew/);
    expect(bridge.calls).toEqual([]);
  });

  it('create folder, create session into it, send to several sessions, move, rename, stop, archive', async () => {
    const c = await liveCore();
    await sync(c);
    expect(cmd(c, 'create-folder', { args: { name: ' Ideas ' } }).ok).toBe(true);
    await c.settled();
    await sync(c);
    const folder = c.view().entities({ archetype: 'crew-folder' }).find((f) => f.label === 'Ideas')!;
    expect(folder).toBeDefined();
    expect(cmd(c, 'create-folder', { args: { name: 'ideas' } }).ok).toBe(false); // duplicate name
    expect(cmd(c, 'create-session', { args: { title: 'Plan', folder: 'IDEAS', prompt: 'go' } }).ok).toBe(true);
    await c.settled();
    expect(bridge.state.sessions.find((s) => s.title === 'Plan')?.folderId).toBe(folder.props.remoteId);
    const nope = cmd(c, 'create-session', { args: { folder: 'Missing' } });
    expect(!nope.ok && nope.rejection.reason).toBe('There is no folder called "Missing". Create it first, or choose one from the list.');
    const agent = cmd(c, 'create-session', { args: { agent: 'ghost' } });
    expect(!agent.ok && agent.rejection.reason).toMatch(/no agent called "ghost". Available: default/);

    const ids = [entityId.session('a'), entityId.session('b')];
    expect(cmd(c, 'send-message', { entityIds: ids, args: { text: 'hello all' } }).ok).toBe(true);
    await c.settled();
    expect(bridge.transcript('a').at(-1)?.text).toBe('hello all');
    expect(bridge.transcript('b').at(-1)?.text).toBe('hello all');
    expect(cmd(c, 'send-message', { entityIds: ids, args: { text: '  ' } }).ok).toBe(false);
    expect(cmd(c, 'send-message', { entityIds: [entityId.folder('f-1')], args: { text: 'x' } }).ok).toBe(false);

    expect(cmd(c, 'move-session', { entityIds: ids, target: { type: 'crew-folder', id: folder.id } }).ok).toBe(true);
    await c.settled();
    expect(bridge.state.sessions.filter((s) => s.id === 'a' || s.id === 'b').map((s) => s.folderId)).toEqual([folder.props.remoteId, folder.props.remoteId]);
    expect(cmd(c, 'move-session', { entityIds: [ids[0]!], target: { type: 'crew-folder', id: UNFILED } }).ok).toBe(true);
    await c.settled();
    expect(bridge.state.sessions.find((s) => s.id === 'a')?.folderId).toBeNull();
    const none = cmd(c, 'move-session', { entityIds: ids, args: {} });
    expect(none.ok && none.outcome).toMatchObject({ state: 'failed', reason: 'Choose a folder, or "No folder" to take the session out of its folder.' });

    expect(cmd(c, 'rename-session', { entityIds: [ids[1]!], args: { title: 'Docs v2' } }).ok).toBe(true);
    await c.settled();
    expect(bridge.state.sessions.find((s) => s.id === 'b')?.title).toBe('Docs v2');

    await sync(c);
    expect(cmd(c, 'stop-session', { entityIds: [ids[0]!], args: {} }).ok).toBe(true);
    await c.settled();
    expect(bridge.state.sessions.find((s) => s.id === 'a')?.status).toBe('stopped');
    await sync(c);
    const idle = cmd(c, 'stop-session', { entityIds: [ids[0]!], args: {} });
    expect(!idle.ok && idle.rejection.reason).toMatch(/is stopped, so there is no turn to stop/);

    const noConfirm = cmd(c, 'archive-session', { entityIds: [ids[1]!], args: { confirm: false } });
    expect(noConfirm.ok).toBe(false);
    expect(cmd(c, 'archive-session', { entityIds: [ids[1]!], args: { confirm: true } }).ok).toBe(true);
    await c.settled();
    expect(bridge.state.sessions.find((s) => s.id === 'b')).toBeUndefined();
  });

  it('answers the pending approval, and refuses a stale approval id', async () => {
    const c = await liveCore();
    bridge.setStatus('b', 'waiting-approval');
    bridge.approval('b', { id: 'ap1', tool: 'execute_bash', summary: 'rm -rf build' });
    await sync(c);
    const { approvalOf } = await import('./store');
    expect(approvalOf('b')).toEqual({ id: 'ap1', tool: 'execute_bash', summary: 'rm -rf build' });
    const sid = entityId.session('b');
    const stale = cmd(c, 'approve-tool', { entityIds: [sid], args: { approvalId: 'old' } });
    expect(!stale.ok && stale.rejection.reason).toMatch(/no longer pending/);
    expect(cmd(c, 'approve-tool', { entityIds: [entityId.session('a')], args: { approvalId: 'ap1' } }).ok).toBe(false);
    expect(cmd(c, 'deny-tool', { entityIds: [sid], args: { approvalId: 'ap1' } }).ok).toBe(true);
    await c.settled();
    expect(bridge.transcript('b').at(-1)?.text).toBe('Denied.');
  });

  it('shows a bridge error as the job reason, in plain words', async () => {
    const c = await liveCore();
    await sync(c);
    bridge.failNext(502, 'gateway-unreachable');
    const r = cmd(c, 'send-message', { entityIds: [entityId.session('b')], args: { text: 'hi' } });
    expect(r.ok).toBe(true);
    await c.settled();
    const job = Object.values(c.getState().jobs).find((j) => j.operation === 'send-message')!;
    expect(job.state).toBe('failed');
    expect(job.reason).toMatch(/gateway did not answer/);
    expect(job.reason).not.toMatch(FORBIDDEN_WORDS);
    expect(job.source).toBe('Live Kiro Crew: connected (gateway 0.0-test)');
  });

  it('is not undoable', async () => {
    const c = await liveCore();
    const r = cmd(c, 'create-folder', { args: { name: 'Z' } });
    expect(r.ok).toBe(true);
    const u = c.undo(c.newCommandId('undo'), (r as { outcome: { commandId: string } }).outcome.commandId);
    expect(u.ok).toBe(false);
  });
});

describe('replay and reload make zero bridge calls', () => {
  it('restores the live map from the journal without touching the bridge', async () => {
    const store = createMemoryStore();
    const c = mk(store);
    await connect({ token: bridge.token, fetch: bridge.fetch });
    cmd(c, 'set-crew-mode', { args: { mode: 'live' } });
    await sync(c);
    cmd(c, 'send-message', { entityIds: [entityId.session('b')], args: { text: 'hi' } });
    await c.settled();
    const hash = c.replay();
    const before = bridge.calls.length;
    const again = mk(store);
    await again.settled();
    expect(again.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(c.replay()).toBe(hash);
    expect(isLiveMode(again.getState())).toBe(true);
    expect(again.view().entity(entityId.session('a'))?.label).toBe('Fix login (running)');
    expect(bridge.calls).toHaveLength(before);
  });
});

describe('mode switch', () => {
  it('puts the Local simulator back exactly as it was', async () => {
    const c = mk();
    cmd(c, 'add-worker');
    const workers = c.view().entities({ archetype: 'worker' }).map((e) => e.id);
    const objective = c.view().entities({ archetype: 'objective' }).map((e) => e.id);
    await connect({ token: bridge.token, fetch: bridge.fetch });
    cmd(c, 'set-crew-mode', { args: { mode: 'live' } });
    await sync(c);
    expect(cmd(c, 'set-crew-mode', { args: { mode: 'live' } }).ok).toBe(false);
    cmd(c, 'set-crew-mode', { args: { mode: 'local' } });
    expect(c.view().entities({ archetype: 'worker' }).map((e) => e.id).sort()).toEqual([...workers].sort());
    expect(c.view().entities({ archetype: 'objective' }).map((e) => e.id)).toEqual(objective);
    expect(c.view().entities({ archetype: 'crew-session' })).toHaveLength(0);
  });
});

describe('terminal buffer', () => {
  const L = (id: string, extra: Partial<Line> = {}): Line => ({ id, at: null, kind: 'assistant', text: `line ${id}`, ...extra });

  it('keeps at most 2,000 lines', () => {
    const key = openTerminal('sessions', 'a', 'Fix login');
    expect(key).toBe(terminalKey('sessions', 'a'));
    appendLines(key, Array.from({ length: MAX_LINES + 50 }, (_, i) => L(`l${i}`)), '2050');
    expect(terminalData(key)!.lines).toHaveLength(MAX_LINES);
    expect(terminalData(key)!.lines[0]!.id).toBe('l50');
  });

  it('merges a re-sent line by id: the tool line goes running -> ok in place, in the same position, with no duplicate', () => {
    const key = openTerminal('sessions', 'b', 'Docs');
    appendLines(key, [L('u1', { kind: 'user' }), L('t1', { kind: 'tool', tool: 'execute_bash', state: 'running', text: 'ls' }), L('a1')], '3');
    appendLines(key, [L('t1', { kind: 'tool', tool: 'execute_bash', state: 'ok', text: 'ls' }), L('t1:result', { kind: 'tool-result', text: 'file.txt' }), L('a2')], '5');
    appendLines(key, [L('t1', { kind: 'tool', tool: 'execute_bash', state: 'ok', text: 'ls' })], '5'); // sent again, unchanged
    const lines = terminalData(key)!.lines;
    expect(lines.map((l) => l.id)).toEqual(['u1', 't1', 'a1', 't1:result', 'a2']);
    expect(lines.find((l) => l.id === 't1')?.state).toBe('ok');
    expect(terminalData(key)!.cursor).toBe('5');
  });

  it('a sub-agent transcript replaces what is held (a finished "running" tool line goes), and an empty answer changes nothing', () => {
    const key = openTerminal('subagents', 'x', 'Researcher');
    appendLines(key, [L('x:task', { kind: 'status' }), L('x:tool', { kind: 'tool', tool: 'fs_read', state: 'running' }), L('x:result', { state: 'running', text: 'partial' })], 'h1', true);
    appendLines(key, [], 'h1', true);
    expect(terminalData(key)!.lines).toHaveLength(3);
    appendLines(key, [L('x:task', { kind: 'status' }), L('x:result', { text: 'final' }), L('x:status', { kind: 'status', text: 'Completed' })], 'h2', true);
    expect(terminalData(key)!.lines.map((l) => l.id)).toEqual(['x:task', 'x:result', 'x:status']);
    expect(terminalData(key)!.lines[1]!.text).toBe('final');
  });
});
