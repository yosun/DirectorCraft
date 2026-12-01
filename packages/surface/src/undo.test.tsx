import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState } from './index';
import { planUndo } from './history';

afterEach(cleanup);
const mk = (): Core => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
const move = (core: Core, id: string, unit: string, x: number) =>
  core.dispatch({ commandId: id, domain: 'fx', capability: 'move', entityIds: [unit], target: { type: 'point', x, y: 1 }, args: { duration: 4 } });
const note = () => screen.getByTestId('undo-note').textContent ?? '';
const key = (init: KeyboardEventInit) => fireEvent.keyDown(screen.getByTestId('surface'), init);

describe('planUndo (R-n state machine)', () => {
  it('nothing to undo on a fresh core', () => {
    expect(planUndo(mk())).toMatchObject({ kind: 'none', reason: 'Nothing to undo yet.' });
  });
  it('targets the last accepted undoable command, walks back after each undo, ignores rejected commands', () => {
    const core = mk();
    move(core, 'a', 'u1', 5);
    move(core, 'b', 'u2', 6);
    core.dispatch({ commandId: 'bad', domain: 'fx', capability: 'move', entityIds: [], target: { type: 'point', x: 1, y: 1 } }); // rejected
    expect(planUndo(core)).toMatchObject({ kind: 'undo', commandId: 'b' });
    core.undo('ub', 'b');
    expect(planUndo(core)).toMatchObject({ kind: 'undo', commandId: 'a' });
    core.undo('ua', 'a');
    expect(planUndo(core).kind).toBe('none');
  });
  it('an irreversible last command blocks undo and is never skipped', () => {
    const core = mk();
    move(core, 'a', 'u1', 5);
    core.dispatch({ commandId: 'h', domain: 'fx', capability: 'heavy', entityIds: ['u2'] }); // no undo
    expect(planUndo(core)).toMatchObject({ kind: 'blocked', label: 'Heavy lift', reason: 'Heavy lift is final: it cannot be undone.' });
    core.dispatch({ commandId: 's', domain: 'fx', capability: 'scale', args: { size: 3 }, entityIds: [] }); // submits a job
    expect(planUndo(core)).toMatchObject({ kind: 'blocked', label: 'Scale' });
    expect((planUndo(core) as { reason: string }).reason).toContain('outside the app');
  });
});

describe('Undo and Redo in the surface', () => {
  it('Ctrl+Z undoes, Ctrl+Shift+Z redoes with a fresh id, undo again restores the same authored hash', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const h0 = core.probe.hash();
    act(() => void move(core, 'a', 'u1', 5));
    const h1 = core.probe.hash();
    expect(h1).not.toBe(h0);
    expect((screen.getByTestId('undo-last') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('redo-last') as HTMLButtonElement).disabled).toBe(true);
    key({ key: 'z', ctrlKey: true });
    expect(core.probe.hash()).toBe(h0);
    expect(vs.get().redo).toHaveLength(1);
    expect(note()).toContain('Redo: Move');
    key({ key: 'Z', ctrlKey: true, shiftKey: true });
    expect(core.probe.hash()).toBe(h1);
    const moves = Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'move');
    expect(moves).toHaveLength(2);
    expect(new Set(moves.map((r) => r.commandId)).size).toBe(2); // fresh id
    expect(moves[1]!.canonical).toBe(moves[0]!.canonical); // same resolved payload
    key({ key: 'z', ctrlKey: true });
    expect(core.probe.hash()).toBe(h0);
  });

  it('Ctrl+Z on an irreversible last command does nothing and says why on screen', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => void move(core, 'a', 'u1', 5));
    act(() => void core.dispatch({ commandId: 'h', domain: 'fx', capability: 'heavy', entityIds: ['u2'] }));
    const before = core.probe.hash();
    expect((screen.getByTestId('undo-last') as HTMLButtonElement).disabled).toBe(true);
    expect(note()).toContain('Heavy lift is final');
    key({ key: 'z', ctrlKey: true });
    expect(core.probe.hash()).toBe(before);
    expect(screen.getByTestId('result-reason').textContent).toContain('Heavy lift is final');
    expect(screen.getByTestId('result').getAttribute('data-ok')).toBe('false');
    expect(Object.values(core.getState().ledger.commands).find((r) => r.commandId === 'a')?.undoneBy).toBeUndefined();
  });

  it('a new authored command clears the redo stack; a rejected one does not', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => void move(core, 'a', 'u1', 5));
    key({ key: 'z', ctrlKey: true });
    expect(vs.get().redo).toHaveLength(1);
    act(() => vs.set({ selection: ['u3'] }));
    fireEvent.click(screen.getByTestId('card-heavy')); // rejected: u3 is busy
    expect(vs.get().redo).toHaveLength(1);
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.click(screen.getByTestId('card-heavy')); // accepted
    expect(vs.get().redo).toHaveLength(0);
    expect((screen.getByTestId('redo-last') as HTMLButtonElement).disabled).toBe(true);
  });

  it('typing in an input keeps the browser text undo (Ctrl+Z is not hijacked)', () => {
    const core = mk();
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    act(() => void move(core, 'a', 'u1', 5));
    const before = core.probe.hash();
    fireEvent.keyDown(screen.getByTestId('shortcuts-input'), { key: 'z', ctrlKey: true });
    expect(core.probe.hash()).toBe(before);
  });
});
