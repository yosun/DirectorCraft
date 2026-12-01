import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, historyEnabled, type SurfaceOptions } from './index';
import { createRtsTestDomain } from './testing/rtsDomain';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });

describe('G-RTS-63 undo and redo opt-out', () => {
  it('a domain whose capabilities are all final hides Undo and Redo and says why', () => {
    const core = mk(createRtsTestDomain());
    expect(historyEnabled(core, 'rts-t')).toBe(false);
    const vs = createSurfaceViewState('rts-t');
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(screen.queryByTestId('undo-last')).toBeNull();
    expect(screen.queryByTestId('redo-last')).toBeNull();
    expect(screen.queryByTestId('undo-note')).toBeNull();
    expect(screen.getByTestId('history-off').textContent).toContain('final');
  });
  it('releases Ctrl+Z: the surface does not swallow it', () => {
    const core = mk(createRtsTestDomain());
    const vs = createSurfaceViewState('rts-t');
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    for (const target of [screen.getByTestId('surface'), document.body]) {
      const ev = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
      target.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(screen.queryByTestId('result')?.getAttribute('data-ok')).toBe('');
    expect(screen.queryByTestId('keys-open')).toBeTruthy();
  });
  it('Help leaves the Ctrl+Z sentence out and the key list does not claim it', () => {
    const core = mk(createRtsTestDomain());
    const vs = createSurfaceViewState('rts-t');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(screen.getByTestId('help-keyboard').textContent).not.toContain('Ctrl+Z');
    expect(screen.getByTestId('help-keyboard').textContent).toContain('no Undo');
    expect(screen.getByTestId('help-keys').textContent).not.toContain('Undo');
  });
  it('a card key can use Ctrl+Z when history is off (no clash with the fixed undo key)', () => {
    const reg = createRtsTestDomain();
    const core = mk({ ...reg, capabilities: (reg.capabilities ?? []).map((c) => (c.id === 'stop' ? { ...c, commandCard: { ...c.commandCard, hotkey: 'Ctrl+Z' } } : c)) });
    const vs = createSurfaceViewState('rts-t');
    vs.set({ selection: ['w1'] });
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'z', ctrlKey: true });
    expect(Object.values(core.getState().ledger.commands).some((r) => r.payload?.capability === 'stop')).toBe(true);
  });
  it('an explicit history option overrides in both directions', () => {
    const on = mk(createRtsTestDomain({ options: { history: { enabled: true } } as SurfaceOptions }));
    expect(historyEnabled(on, 'rts-t')).toBe(true);
    const off = mk(createSurfaceFixtureDomain());
    expect(historyEnabled(off, 'fx')).toBe(true);
    const fx = createSurfaceFixtureDomain();
    const forced = mk({ ...fx, resources: [...(fx.resources ?? []), { id: 'options:main', kind: 'surface-options', data: { history: { enabled: false } } }] });
    expect(historyEnabled(forced, 'fx')).toBe(false);
  });
  it('a domain that has undoable commands keeps Undo, Redo and Ctrl+Z exactly as before', () => {
    const core = mk(createSurfaceFixtureDomain());
    const vs = createSurfaceViewState('fx');
    vs.set({ selection: ['u1'] });
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(screen.getByTestId('undo-last')).toBeTruthy();
    expect(screen.queryByTestId('history-off')).toBeNull();
    core.dispatch({ commandId: 'm', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 2, y: 2 } });
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'z', ctrlKey: true });
    expect(Object.values(core.getState().ledger.commands).some((r) => r.undoneBy)).toBe(true);
  });
});
