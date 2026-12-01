import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createPointerMachine, createSurfaceFixtureDomain, createSurfaceViewState, type SurfaceOptions } from './index';
import { createRtsTestDomain } from './testing/rtsDomain';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const OPTS: SurfaceOptions = {};
// grid: w1 (20,20) w2 (60,20) f1 (100,20) f2 (140,20) f3 (180,20) h1 (220,20)
const AT = { w1: 20, w2: 60, f1: 100, f2: 140, f3: 180, h1: 220 };
const setup = (o: { options?: SurfaceOptions; sel?: string[] } = {}) => {
  const core = mk(createRtsTestDomain({ options: o.options ?? OPTS }));
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: o.sel ?? [] });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { core, vs, vp: screen.getByTestId('viewport') };
};
const click = (vp: HTMLElement, id: keyof typeof AT, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}) => {
  fireEvent.pointerDown(vp, { clientX: AT[id], clientY: 20, button: 0, ...mods });
  fireEvent.pointerUp(vp, { clientX: AT[id], clientY: 20, button: 0, ...mods });
};
const lastCmd = (core: Core, cap: string) => Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === cap).at(-1);

describe('pointer machine: double-click and Ctrl-click (G-RTS-57)', () => {
  const m = (t?: number) => {
    const machine = createPointerMachine({ hitTest: () => 'a', entitiesInRect: () => [], mode: () => 'select' });
    return {
      click: (at: number, extra: { ctrl?: boolean; shift?: boolean } = {}) => {
        const i = { point: { x: 1, y: 1 }, shift: !!extra.shift, ...(extra.ctrl ? { ctrl: true } : {}), ...(t !== undefined ? { t: at } : {}) };
        machine.down(i);
        return machine.up(i);
      },
    };
  };
  it('two clicks on one entity within the window select its kind; a slow second click is just a click', () => {
    const k = m(0);
    expect(k.click(0)).toEqual([{ type: 'select', ids: ['a'] }]);
    expect(k.click(300)).toEqual([{ type: 'selectType', id: 'a', add: false }]);
    expect(k.click(400)).toEqual([{ type: 'select', ids: ['a'] }]); // the double consumed the first click
    expect(k.click(900)).toEqual([{ type: 'select', ids: ['a'] }]);
  });
  it('without a clock a double-click is never recognised (existing surfaces)', () => {
    const k = m();
    k.click(0);
    expect(k.click(10)).toEqual([{ type: 'select', ids: ['a'] }]);
  });
  it('Ctrl-click selects the kind at once, Ctrl+Shift adds it', () => {
    const k = m(0);
    expect(k.click(0, { ctrl: true })).toEqual([{ type: 'selectType', id: 'a', add: false }]);
    expect(k.click(0, { ctrl: true, shift: true })).toEqual([{ type: 'selectType', id: 'a', add: true }]);
  });
});

describe('gestures in the surface (G-RTS-57)', () => {
  it('double-click selects every unit of that kind on screen, not other kinds', () => {
    const { vs, vp } = setup();
    click(vp, 'f1');
    vi.setSystemTime(Date.now() + 200);
    click(vp, 'f1');
    expect(vs.get().selection).toEqual(['f1', 'f2', 'f3']);
  });
  it('a slow second click only selects that unit', () => {
    const { vs, vp } = setup();
    click(vp, 'f1');
    vi.setSystemTime(Date.now() + 2000);
    click(vp, 'f1');
    expect(vs.get().selection).toEqual(['f1']);
  });
  it('Ctrl-click selects the kind; Ctrl+Shift-click adds it to what is selected', () => {
    const { vs, vp } = setup({ sel: ['w1'] });
    click(vp, 'f2', { ctrlKey: true });
    expect(vs.get().selection).toEqual(['f1', 'f2', 'f3']);
    act(() => vs.set({ selection: ['w1'] }));
    click(vp, 'f2', { ctrlKey: true, shiftKey: true });
    expect(vs.get().selection).toEqual(['w1', 'f1', 'f2', 'f3']);
  });
  it('select-kind skips what the domain says the player cannot see', () => {
    const { vs, vp } = setup({ options: { visibleTo: (e) => e.id !== 'f3' } });
    click(vp, 'f1', { ctrlKey: true });
    expect(vs.get().selection).toEqual(['f1', 'f2']);
  });
  it('a domain with no RTS options keeps single-click behaviour: a double-click does not select the kind', () => {
    const core = mk(createSurfaceFixtureDomain());
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const vp = screen.getByTestId('viewport');
    for (let i = 0; i < 2; i++) {
      fireEvent.pointerDown(vp, { clientX: 40, clientY: 40, button: 0 });
      fireEvent.pointerUp(vp, { clientX: 40, clientY: 40, button: 0 });
    }
    expect(vs.get().selection).toEqual(['u1']);
  });
  it('Shift+right-click queues the order; a plain right-click does not', () => {
    const { core, vp } = setup({ sel: ['f1'] });
    fireEvent.contextMenu(vp, { clientX: 300, clientY: 100 });
    expect(lastCmd(core, 'move')!.payload!.args).toEqual({});
    fireEvent.contextMenu(vp, { clientX: 300, clientY: 100, shiftKey: true });
    expect(lastCmd(core, 'move')!.payload!.args).toEqual({ queue: true });
  });
  it('Shift on the target click queues and keeps the command armed; a plain click sends and disarms', () => {
    const { core, vs, vp } = setup({ sel: ['f1'] });
    fireEvent.click(screen.getByTestId('cc-move'));
    fireEvent.pointerDown(vp, { clientX: 300, clientY: 100, button: 0, shiftKey: true });
    fireEvent.pointerUp(vp, { clientX: 300, clientY: 100, button: 0, shiftKey: true });
    expect(lastCmd(core, 'move')!.payload!.args).toEqual({ queue: true });
    expect(vs.get().armed?.capability).toBe('move');
    fireEvent.pointerDown(vp, { clientX: 340, clientY: 100, button: 0 });
    fireEvent.pointerUp(vp, { clientX: 340, clientY: 100, button: 0 });
    expect(vs.get().armed).toBeNull();
    expect(Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'move')).toHaveLength(2);
  });
  it('a mixed selection: right-click sends the order to the units that can take it instead of refusing the whole group', () => {
    const { core, vp } = setup({ sel: ['f1', 'h1'] });
    fireEvent.contextMenu(vp, { clientX: 300, clientY: 100 });
    expect(lastCmd(core, 'move')!.payload!.entityIds).toEqual(['f1']);
    expect(screen.getByTestId('result').getAttribute('data-ok')).toBe('true');
  });
  it('Tab on the map cycles the subgroup of a mixed selection; with one kind selected Tab keeps its normal job', () => {
    const { vs, vp } = setup({ sel: ['w1', 'f1', 'f2'] });
    vp.focus();
    fireEvent.keyDown(vp, { key: 'Tab' });
    expect(vs.get().subgroup).toBe('worker');
    fireEvent.keyDown(vp, { key: 'Tab' });
    expect(vs.get().subgroup).toBe('footman');
    fireEvent.keyDown(vp, { key: 'Tab', shiftKey: true });
    expect(vs.get().subgroup).toBe('worker');
    act(() => vs.set({ selection: ['f1', 'f2'] }));
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    vp.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
  it('Shift+N adds the selection to group N; Ctrl+N replaces it; N recalls it', () => {
    const { vs } = setup({ sel: ['w1'] });
    const root = screen.getByTestId('surface');
    fireEvent.keyDown(root, { key: '1', code: 'Digit1', ctrlKey: true });
    act(() => vs.set({ selection: ['f1'] }));
    fireEvent.keyDown(root, { key: '!', code: 'Digit1', shiftKey: true });
    expect(vs.group(1)).toEqual(['w1', 'f1']);
    act(() => vs.set({ selection: [] }));
    fireEvent.keyDown(root, { key: '1', code: 'Digit1' });
    expect(vs.get().selection).toEqual(['w1', 'f1']);
  });
  it('selection order is kept as the player built it (click, then Shift-click)', () => {
    const { vs, vp } = setup();
    click(vp, 'w2');
    click(vp, 'f3', { shiftKey: true });
    click(vp, 'w1', { shiftKey: true });
    expect(vs.get().selection).toEqual(['w2', 'f3', 'w1']);
  });
});
