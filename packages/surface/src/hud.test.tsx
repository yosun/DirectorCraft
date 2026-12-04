import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, clockOf, createSurfaceFixtureDomain, createSurfaceViewState, surfaceOverlay, surfacePanel, type SurfaceApi, type SurfaceOptions } from './index';
import { escapeTarget, type EscState } from './escape';
import { createAlertFeed } from './alerts';
import { cellWords } from './HudParts';
import { createRtsTestDomain, type RtsTestOptions } from './testing/rtsDomain';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const setup = (o: RtsTestOptions = {}, sel: string[] = [], reg?: (r: DomainRegistration) => DomainRegistration) => {
  const apiRef: { current: SurfaceApi | null } = { current: null };
  const core = mk((reg ?? ((r) => r))(createRtsTestDomain({ apiRef, ...o })));
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: sel });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { core, vs, apiRef, root: screen.getByTestId('surface') };
};
const withPanels = (...slots: ('hud-top' | 'selection' | 'minimap-extra' | 'controls')[]) => (r: DomainRegistration): DomainRegistration => ({
  ...r,
  resources: [...(r.resources ?? []), ...slots.map((slot) => surfacePanel({ id: `p-${slot}`, title: slot, slot, component: () => <span data-testid={`slot-${slot}`}>{slot}</span> }))],
});

describe('Esc routing (G-RTS-66)', () => {
  const base: EscState = { placing: false, armed: false, formOpen: false, helpOpen: false, keysOpen: false, confirming: false, cardPage: false, overlayOpen: false, selectionCount: 0, realtime: true, hasEscMenu: false };
  it('goes placement, then menus, then overlay, then selection, then the game menu', () => {
    const all: EscState = { ...base, placing: true, armed: true, helpOpen: true, formOpen: true, keysOpen: true, confirming: true, cardPage: true, overlayOpen: true, selectionCount: 2, hasEscMenu: true };
    const seq: string[] = [];
    let s = all;
    const off: Record<string, Partial<EscState>> = { placing: { placing: false }, armed: { armed: false }, keys: { keysOpen: false }, form: { formOpen: false }, help: { helpOpen: false }, confirm: { confirming: false }, page: { cardPage: false }, overlay: { overlayOpen: false }, selection: { selectionCount: 0 } };
    for (let i = 0; i < 12; i++) {
      const t = escapeTarget(s);
      seq.push(t);
      if (t === 'none' || t === 'open-menu') break;
      s = { ...s, ...off[t] };
    }
    expect(seq).toEqual(['placing', 'armed', 'keys', 'form', 'help', 'confirm', 'page', 'overlay', 'selection', 'open-menu']);
  });
  it('a plain surface stops at menus: no selection clearing, no game menu', () => {
    expect(escapeTarget({ ...base, realtime: false, selectionCount: 3, hasEscMenu: true })).toBe('none');
    expect(escapeTarget({ ...base, realtime: false, formOpen: true })).toBe('form');
  });
});

describe('overlay slot (G-RTS-66)', () => {
  const overlayReg = (r: DomainRegistration): DomainRegistration => ({
    ...r,
    resources: [
      ...(r.resources ?? []),
      surfaceOverlay({ id: 'menu', title: 'Game menu', pauseClock: true, component: ({ close }) => <button onClick={close} data-testid="menu-close">Back to game</button> }),
      surfaceOverlay({ id: 'result', title: 'Victory', component: () => <p data-testid="result-body">You won.</p> }),
    ],
  });
  it('opens over the viewport as a dialog, focus goes in, Esc closes it and focus returns', () => {
    const { apiRef, vs, root } = setup({}, [], overlayReg);
    const before = screen.getByTestId('viewport');
    before.focus();
    act(() => apiRef.current!.overlay.open('menu'));
    const dlg = screen.getByRole('dialog', { name: 'Game menu' });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByTestId('menu-close'));
    fireEvent.keyDown(screen.getByTestId('menu-close'), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Game menu' })).toBeNull();
    expect(vs.get().overlay).toBeNull();
    expect(document.activeElement).toBe(before);
    expect(root).toBeTruthy();
  });
  it('an overlay that pauses holds the clock for the driver, and the player pause is separate', () => {
    const { apiRef, vs } = setup({}, [], overlayReg);
    expect(clockOf(vs.get())).toEqual({ paused: false, speed: 1 });
    act(() => apiRef.current!.overlay.open('menu'));
    expect(clockOf(vs.get()).paused).toBe(true);
    expect(apiRef.current!.clock.paused).toBe(true);
    act(() => apiRef.current!.overlay.close());
    expect(clockOf(vs.get()).paused).toBe(false);
    act(() => apiRef.current!.overlay.open('result')); // a result screen does not pause
    expect(clockOf(vs.get()).paused).toBe(false);
  });
  it('Tab stays inside the overlay', () => {
    const { apiRef } = setup({}, [], overlayReg);
    act(() => apiRef.current!.overlay.open('menu'));
    const btn = screen.getByTestId('menu-close');
    btn.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    btn.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true); // single stop: it wraps to itself
  });
  it('Esc with nothing else to do opens the game menu when the domain names one; a second Esc closes it', () => {
    const { vs, root } = setup({ options: { escOverlay: 'menu' } }, [], overlayReg);
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(vs.get().overlay).toBe('menu');
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(vs.get().overlay).toBeNull();
  });
  it('Esc clears the selection when nothing else is open, only after menus and overlays are closed', () => {
    const { vs, apiRef, root } = setup({}, ['w1', 'f1'], overlayReg);
    act(() => apiRef.current!.overlay.open('result'));
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(vs.get().overlay).toBeNull();
    expect(vs.get().selection).toEqual(['w1', 'f1']);
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(vs.get().selection).toEqual([]);
  });
  it('armed or placing goes first: Esc cancels the command and keeps the selection', () => {
    const { vs, root } = setup({}, ['f1']);
    fireEvent.click(screen.getByTestId('cc-attack'));
    expect(vs.get().armed).not.toBeNull();
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(vs.get().armed).toBeNull();
    expect(vs.get().selection).toEqual(['f1']);
  });
});

describe('pause and speed controls (G-RTS-50 surface part)', () => {
  it('shows Pause and speed buttons only when the domain asks, and writes the clock state', () => {
    const { vs } = setup({ options: { clock: { speeds: [1, 2, 4] } } });
    expect(screen.getByRole('group', { name: 'Game speed' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('clock-pause'));
    expect(clockOf(vs.get()).paused).toBe(true);
    expect(screen.getByTestId('clock-pause').textContent).toBe('Resume');
    fireEvent.click(screen.getByTestId('clock-speed-4'));
    expect(vs.get().speed).toBe(4);
    expect(screen.getByTestId('clock-speed-4').getAttribute('aria-pressed')).toBe('true');
  });
  it('the Pause key toggles it and appears in Help', () => {
    const { vs, root } = setup({ options: { clock: true } });
    fireEvent.keyDown(root, { key: 'Pause' });
    expect(vs.get().paused).toBe(true);
    act(() => vs.setHelp(true));
    expect(screen.getByTestId('help-keys').textContent).toContain('Pause or resume the game');
  });
  it('is absent for a domain without the option', () => {
    setup();
    expect(screen.queryByTestId('clock-controls')).toBeNull();
  });
});

describe('HUD slots (G-RTS-59)', () => {
  it('renders hud-top, selection, minimap-extra and controls panels in their places', () => {
    setup({}, ['w1'], withPanels('hud-top', 'selection', 'minimap-extra', 'controls'));
    expect(within(screen.getByTestId('hud-top')).getByTestId('slot-hud-top')).toBeTruthy();
    expect(within(screen.getByTestId('portrait')).getByTestId('slot-selection')).toBeTruthy();
    expect(within(screen.getByTestId('minimap')).getByTestId('slot-minimap-extra')).toBeTruthy();
    expect(within(screen.getByTestId('toolbar')).getByTestId('slot-controls')).toBeTruthy();
  });
  it('sizes the minimap from the options', () => {
    setup({ options: { hud: { minimap: { width: 240, aspect: 2 } } } });
    const c = screen.getByTestId('minimap').querySelector('canvas')!;
    expect([c.width, c.height]).toEqual([240, 120]);
    expect(screen.getByTestId('hud').style.getPropertyValue('--dc-minimap-w')).toBe('260px');
  });
  it('the legacy HUD keeps its 160x120 minimap and gets no inline sizing', () => {
    const core = mk(createSurfaceFixtureDomain());
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    const c = screen.getByTestId('minimap').querySelector('canvas')!;
    expect([c.width, c.height]).toEqual([160, 120]);
    expect(screen.getByTestId('hud').getAttribute('style')).toBeNull();
    expect(screen.queryByTestId('alerts')).toBeNull();
    expect(screen.queryByTestId('hud-top')).toBeNull();
  });
  it('selection grid: up to 24 wireframes, then the overflow count; click picks one, Shift-click removes one', () => {
    const { vs } = setup({ extra: 40, options: { hud: { selectionGrid: true } } }, []);
    const all = ['w1', 'w2', 'f1', 'f2', 'f3', ...Array.from({ length: 40 }, (_, i) => `x${i + 1}`)];
    act(() => vs.set({ selection: all }));
    const grid = screen.getByTestId('selection-grid');
    expect(grid.querySelectorAll('button')).toHaveLength(24);
    expect(screen.getByTestId('selection-more').textContent).toBe('+21 more');
    expect(grid.getAttribute('aria-label')).toBe('Selected: 45');
    fireEvent.click(screen.getByTestId('selection-cell-f2'), { shiftKey: true });
    expect(vs.get().selection).not.toContain('f2');
    fireEvent.click(screen.getByTestId('selection-cell-f1'));
    expect(vs.get().selection).toEqual(['f1']);
  });
  it('F-03: every selection button is named with the words it shows, and shows a word, not letters of an id', () => {
    const { vs } = setup({ extra: 40, options: { hud: { selectionGrid: true } } }, []);
    act(() => vs.set({ selection: ['w1', 'w2', 'f1', 'f2', 'f3', ...Array.from({ length: 19 }, (_, i) => `x${i + 1}`)] }));
    const buttons = [...screen.getByTestId('selection-grid').querySelectorAll('button')];
    expect(buttons).toHaveLength(24);
    for (const b of buttons) {
      const shown = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
      const name = b.getAttribute('aria-label') ?? '';
      expect(shown, 'the button shows text').not.toBe('');
      expect(name.startsWith(shown), `"${name}" starts with the shown "${shown}"`).toBe(true);
    }
  });
  it('F-03: the cell shows the kind first and the number after it; a label that does not start with the kind is shown whole', () => {
    expect(cellWords({ name: 'Serf 78', kind: 'Serf' })).toEqual({ main: 'Serf', rest: '78' });
    expect(cellWords({ name: 'Serf', kind: 'Serf' })).toEqual({ main: 'Serf', rest: '' });
    expect(cellWords({ name: 'Scout Alpha', kind: 'Serf' })).toEqual({ main: 'Scout Alpha', rest: '' });
    expect(cellWords({ name: 'Serf 78', kind: '' })).toEqual({ main: 'Serf 78', rest: '' });
  });
  it('a single selection keeps the portrait; the inspector list is capped on a big selection', () => {
    const { vs } = setup({ extra: 30, options: { hud: { selectionGrid: true } } }, ['w1']);
    expect(screen.queryByTestId('selection-grid')).toBeNull();
    act(() => vs.set({ selection: ['w1', 'w2', 'f1', 'f2', 'f3', ...Array.from({ length: 12 }, (_, i) => `x${i + 1}`)] }));
    expect(screen.getByTestId('inspector-multi').textContent).toContain('and 9 more');
  });
});

describe('alerts feed (G-RTS-60)', () => {
  it('"under attack" repeats fold into one row with a count, ping the minimap hook each time, and announce politely', () => {
    const { apiRef } = setup();
    const pings: number[] = [];
    apiRef.current!.alerts.onPing((a) => pings.push(a.count));
    act(() => {
      for (let i = 0; i < 5; i++) apiRef.current!.notify({ text: 'Your base is under attack', kind: 'attack', at: { x: i, y: 0 } });
      apiRef.current!.notify({ text: 'Barracks complete', kind: 'complete' });
    });
    const rows = screen.getAllByTestId('alert-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('under attack (×5)');
    expect(pings).toEqual([1, 2, 3, 4, 5]);
    expect(screen.getByTestId('alerts-list').getAttribute('aria-live')).toBe('polite');
    expect(screen.getByTestId('alerts-list').getAttribute('role')).toBe('log');
  });
  it('a repeat after the window is a new row; the feed is bounded', () => {
    let t = 0;
    const f = createAlertFeed(() => t);
    f.notify({ text: 'a' });
    t = 20000;
    f.notify({ text: 'a' });
    expect(f.list()).toHaveLength(2);
    for (let i = 0; i < 80; i++) f.notify({ text: `n${i}`, key: `k${i}` });
    expect(f.list()).toHaveLength(50);
  });
  it('Go centres the camera on the alert', () => {
    const { apiRef } = setup();
    act(() => void apiRef.current!.notify({ text: 'Under attack', kind: 'attack', at: { x: 42, y: 7 } }));
    fireEvent.click(screen.getByTestId('alert-go'));
    expect(screen.getByTestId('rts-stage').dataset.cam).toBe('42,7,1');
  });
  it('sound is silent before the player has used the page and when muted; the mute toggle persists in settings', () => {
    const sound = vi.fn();
    const { apiRef, vs } = setup({ options: { alerts: { sound } } });
    act(() => void apiRef.current!.notify({ text: 'x', sound: 'horn' }));
    expect(sound).not.toHaveBeenCalled(); // no user gesture yet
    apiRef.current!.alerts.markGesture();
    act(() => void apiRef.current!.notify({ text: 'y', sound: 'horn' }));
    expect(sound).toHaveBeenCalledWith('horn');
    fireEvent.click(screen.getByTestId('alerts-mute'));
    expect(vs.settings.get().muted).toBe(true);
    act(() => void apiRef.current!.notify({ text: 'z', sound: 'horn' }));
    expect(sound).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('alerts-mute').textContent).toBe('Sound off');
  });
});

describe('read-only probes for e2e (G-RTS-69)', () => {
  it('window.__dc reports the camera, clock, overlay, alerts, card and keys, and still has no way to drive', () => {
    const { apiRef } = setup({ options: { clock: true } }, ['w1']);
    act(() => void apiRef.current!.notify({ text: 'Under attack', kind: 'attack', at: { x: 3, y: 4 } }));
    const dc = (window as unknown as { __dc: Record<string, (...a: unknown[]) => unknown> }).__dc;
    expect(dc.surfaceCamera!()).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(dc.surfaceClock!()).toEqual({ paused: false, speed: 1 });
    expect(dc.surfaceOverlay!()).toBeNull();
    expect(dc.surfaceAlerts!()).toEqual([{ text: 'Under attack', kind: 'attack', count: 1, at: { x: 3, y: 4 } }]);
    const card = dc.surfaceCard!() as { cells: { id: string; hotkey: string | null; reason: string | null }[] };
    expect(card.cells.find((c) => c.id === 'move')).toMatchObject({ hotkey: 'M', reason: null });
    expect((dc.surfaceKeys!() as { id: string; chord: string }[]).find((k) => k.id === 'card:stop')!.chord).toBe('S');
    expect(Object.keys(dc).filter((n) => /dispatch|undo|ingest/i.test(n))).toEqual([]);
  });
});
