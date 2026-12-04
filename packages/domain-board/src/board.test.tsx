// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCore, createCounterIds, createMemoryStore, type Core, type JournalEvent } from '@directorcraft/core';
import { DirectorSurface } from '@directorcraft/surface';
import { afterEach, describe, expect, it } from 'vitest';
import { PAGE_GRANT, registerBoard, type BoardState } from './index';

afterEach(cleanup);

const mk = (onSubmit?: () => void): Core => {
  const reg = registerBoard();
  const registrations = onSubmit ? [{ ...reg, adapters: [{ id: 'pager', label: 'Local simulator', submit: () => (onSubmit(), { state: 'running' as const }) }] }] : [reg];
  return createCore({ registrations, clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
};
const board = (c: Core) => c.view().domainState<BoardState>('board');
const move = (id: string, entityIds: string[], to: string) => ({ commandId: id, domain: 'board', capability: 'move-ticket', entityIds, target: { type: 'column', id: to } });

describe('domain-board: a complete app on the untouched skeleton', () => {
  it('mounts in the real surface with its entities and the standard panels', () => {
    render(<DirectorSurface core={mk()} theme="neutral" />);
    expect(screen.getByTestId('ticket-i1').getAttribute('data-col')).toBe('open');
    for (const id of ['surface', 'hud', 'inspector', 'command-card', 'queue']) expect(screen.getByTestId(id)).toBeTruthy();
  });

  it('a move changes the board; an ineligible move is rejected with its reason and changes nothing; undo restores', () => {
    const c = mk();
    render(<DirectorSurface core={c} theme="neutral" />);
    act(() => void c.dispatch(move('c1', ['i1', 'i2'], 'done')));
    expect(screen.getByTestId('ticket-i1').getAttribute('data-col')).toBe('done');
    const before = JSON.stringify(board(c));
    const bad = c.dispatch(move('c2', ['i1'], 'open'));
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).toMatch(/DB latency is closed and cannot be reopened/);
    expect(JSON.stringify(board(c))).toBe(before);
    expect(c.undo('u1', 'c1').ok).toBe(true);
    expect(board(c).col).toMatchObject({ i1: 'open', i2: 'open', i3: 'doing' });
  });

  it('a job needs its grant, is confirmed only by an observation, and a duplicate observation is ignored', () => {
    let submits = 0;
    const c = mk(() => void submits++);
    c.setSession({ actor: 'viewer', grants: [] });
    expect(c.dispatch({ commandId: 'p0', domain: 'board', capability: 'page-oncall', entityIds: ['i1'] }).ok).toBe(false);
    expect(submits).toBe(0);
    c.setSession({ actor: 'operator', grants: [PAGE_GRANT] });
    expect(c.dispatch({ commandId: 'p1', domain: 'board', capability: 'page-oncall', entityIds: ['i1'] }).ok).toBe(true);
    expect(submits).toBe(1);
    const jobId = Object.keys(c.getState().jobs)[0]!;
    const obs = { source: 'pager', eventId: 'e1', seq: 1, kind: 'acked', payload: { id: 'i1' }, linkedJobId: jobId };
    expect(c.ingest(obs).status).toBe('applied');
    expect(c.ingest(obs).status).toBe('duplicate');
    expect(board(c).paged.i1).toBe(true);
    expect(submits).toBe(1);
  });

  it('replaying the journal submits no new job', () => {
    let submits = 0;
    const store = createMemoryStore();
    const first = createCore({ registrations: [{ ...registerBoard(), adapters: [{ id: 'pager', label: 'Local simulator', submit: () => (submits++, { state: 'running' as const }) }] }], clock: { now: () => 0 }, ids: createCounterIds(), store });
    first.dispatch({ commandId: 'p1', domain: 'board', capability: 'page-oncall', entityIds: ['i1'] });
    expect(submits).toBe(1);
    createCore({ registrations: [{ ...registerBoard(), adapters: [{ id: 'pager', label: 'Local simulator', submit: () => (submits++, { state: 'running' as const }) }] }], clock: { now: () => 0 }, ids: createCounterIds(), store });
    expect(submits).toBe(1);
  });
});

// ---- golden journal: what a visitor's browser would hold from this build. Written once (WRITE_GOLDEN=1), then it must keep replaying.
const GOLDEN = join(import.meta.dirname, 'fixtures/journal-v1.golden.json');
describe('domain-board: golden journal (R-o)', () => {
  it.skipIf(process.env.WRITE_GOLDEN !== '1')('writes the golden journal', () => {
    const store = createMemoryStore();
    const c = createCore({ registrations: [registerBoard()], clock: { now: () => 1 }, ids: createCounterIds(), store });
    c.setSession({ actor: 'operator', grants: ['*'] });
    expect(c.dispatch(move('g-move', ['i1', 'i2'], 'done')).ok).toBe(true);
    expect(c.dispatch(move('g-reject', ['i1'], 'open')).ok).toBe(false);
    expect(c.dispatch({ commandId: 'g-page', domain: 'board', capability: 'page-oncall', entityIds: ['i3'] }).ok).toBe(true);
    const jobId = Object.keys(c.getState().jobs)[0]!;
    expect(c.ingest({ source: 'pager', eventId: 'g-e1', seq: 1, kind: 'acked', payload: { id: 'i3' }, linkedJobId: jobId }).status).toBe('applied');
    writeFileSync(GOLDEN, JSON.stringify(store.load(), null, 1) + '\n');
  });

  it('replays to the recorded state with no job and no adapter call', () => {
    const events = JSON.parse(readFileSync(GOLDEN, 'utf8')) as JournalEvent[];
    let submits = 0;
    const reg = { ...registerBoard(), adapters: [{ id: 'pager', label: 'Local simulator', submit: () => (submits++, { state: 'running' as const }) }] };
    const c = createCore({ registrations: [reg], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore(events) });
    expect(board(c)).toEqual({ col: { i1: 'done', i2: 'done', i3: 'doing' }, paged: { i3: true } });
    expect(submits).toBe(0);
    expect(Object.values(c.getState().jobs).map((j) => j.state)).toEqual(['confirmed']);
  });
});
