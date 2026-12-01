import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, type SurfaceApi } from './index';
import { createRtsTestDomain } from './testing/rtsDomain';
import { planUndo } from './history';
import { queueRows } from './logic';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const sync = (core: Core, tick: number) => core.engine('rts-t')!.commit({ tick, hash: `h${tick}` });

describe('G-RTS-51 quiet system dispatch', () => {
  it('engine syncs and system-origin api.dispatch never touch the result line, redo stack or Queue', () => {
    const apiRef: { current: SurfaceApi | null } = { current: null };
    const core = mk(createRtsTestDomain({ apiRef }));
    const vs = createSurfaceViewState('rts-t');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    // a player order first: it is the result line the player is reading
    act(() => void apiRef.current!.dispatch({ capability: 'stop', entityIds: ['w1'] }, 'viewport'));
    const line = screen.getByTestId('result').textContent;
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
    act(() => vs.set({ redo: [{ commandId: 'x', label: 'Move', command: { domain: 'rts-t', capability: 'stop', entityIds: ['w1'] } }] }));

    act(() => {
      for (let t = 1; t <= 20; t++) sync(core, t);
      apiRef.current!.dispatch({ capability: 'stop', entityIds: ['w1'] }, 'system');
      apiRef.current!.dispatch({ capability: 'move', entityIds: [] }, { origin: 'system' }); // rejected: no target, still quiet
    });
    expect(screen.getByTestId('result').textContent).toBe(line);
    expect(vs.get().redo).toHaveLength(1);
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
    expect(screen.getByTestId('queue').getAttribute('data-count')).toBe('1');
    expect(queueRows(core, { skipSystem: true })).toHaveLength(1);
    expect(queueRows(core)).toHaveLength(23); // the ledger still holds every system row
    // Undo never lands on a system row: nothing undoable here (orders are final), and it says so about the player's command
    expect(planUndo(core, { skipSystem: true })).toMatchObject({ kind: 'blocked', label: 'Stop' });
    // the ledger marks them, so the rule is core's, not the surface's
    expect(Object.values(core.getState().ledger.commands).filter((r) => r.origin === 'system')).toHaveLength(22);
  });

  it('an explicit quiet option works for any origin; a failing quiet dispatch still returns its rejection', () => {
    const apiRef: { current: SurfaceApi | null } = { current: null };
    const core = mk(createRtsTestDomain({ apiRef }));
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('rts-t')} />);
    let res: ReturnType<SurfaceApi['dispatch']> | undefined;
    act(() => void (res = apiRef.current!.dispatch({ capability: 'move', entityIds: [] }, { origin: 'sdk', quiet: true })));
    expect(res!.ok).toBe(false);
    expect(screen.getByTestId('result').getAttribute('data-ok')).toBe('');
  });

  it('exposes core.engine(domain) to panels and drivers, and undefined for a domain without an engine', () => {
    const apiRef: { current: SurfaceApi | null } = { current: null };
    const core = mk(createRtsTestDomain({ apiRef }));
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('rts-t')} />);
    expect(apiRef.current!.engine).toBe(core.engine('rts-t'));
    expect(apiRef.current!.engine!.commit({ tick: 1, hash: 'a' }).ok).toBe(true);
    expect(apiRef.current!.engineHealth()?.syncs).toBe(1);
  });

  it('a domain without an engine keeps today\'s behaviour for origin system (AWS folds its simulator steps)', () => {
    const core = mk(createSurfaceFixtureDomain());
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => void core.dispatch({ commandId: 's1', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 }, origin: 'system' }));
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
  });

  it('shows a plain banner when the engine disagrees with its record (D2-3), without changing the result line', () => {
    const core = mk(createRtsTestDomain());
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('rts-t')} />);
    expect(screen.queryByTestId('engine-banner')).toBeNull();
    act(() => void sync(core, 5));
    act(() => void core.engine('rts-t')!.verify(5, 'other'));
    expect(screen.getByTestId('engine-banner').textContent).toContain('disagree');
  });

  it('stamps the host tick on every player command and only when the host gives one (D2-7)', () => {
    const apiRef: { current: SurfaceApi | null } = { current: null };
    const core = mk(createRtsTestDomain({ apiRef }));
    const { rerender } = render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('rts-t')} tick={() => 42} />);
    act(() => void apiRef.current!.dispatch({ capability: 'stop', entityIds: ['w1'] }, 'viewport'));
    const rec = Object.values(core.getState().ledger.commands).find((r) => r.payload?.capability === 'stop')!;
    expect(rec.payload!.tick).toBe(42);
    rerender(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('rts-t')} />);
    act(() => void apiRef.current!.dispatch({ capability: 'stop', entityIds: ['w2'] }, 'viewport'));
    const second = Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'stop').at(-1)!;
    expect(second.payload!.tick).toBeUndefined();
    fireEvent.click(screen.getByTestId('help-toggle'));
  });
});
