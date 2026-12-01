import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceViewState, type SurfaceOptions } from './index';
import type { RtsTState } from './testing/rtsDomain';
import { createRtsTestDomain } from './testing/rtsDomain';

afterEach(cleanup);
const PAGES: SurfaceOptions = { commandCard: { pages: [{ id: 'build', label: 'Build', hotkey: 'B', slot: { row: 1, col: 0 } }], ticksPerSecond: 20 } };
const setup = (sel: string[]) => {
  const core = createCore({ registrations: [createRtsTestDomain({ options: PAGES })], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: sel });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { vs, core };
};
const cell = (id: string) => screen.getByTestId(`cc-${id}`);

describe('command card pages follow the selection (G-RTS-151)', () => {
  it('a page opened for workers is left for the root when the selection becomes footmen', () => {
    const { vs } = setup(['w1']);
    fireEvent.click(cell('page:build'));
    expect(vs.get().cardPage).toBe('build');
    act(() => vs.set({ selection: ['f1'] }));
    expect(vs.get().cardPage).toBeNull();
    expect(screen.getByTestId('cc').getAttribute('data-page')).toBe('');
    expect(cell('attack')).toBeTruthy();
    expect(screen.queryByTestId('cc-back')).toBeNull();
  });
  it('the page stays when the same kinds stay selected (one more worker)', () => {
    const { vs } = setup(['w1']);
    fireEvent.click(cell('page:build'));
    act(() => vs.set({ selection: ['w1', 'w2'] }));
    expect(vs.get().cardPage).toBe('build');
  });
});

describe('focus after a card page change (G-RTS-152)', () => {
  it('opening a page and Back both leave focus on the surface root, and a hotkey works', () => {
    const { vs } = setup(['w1']);
    const open = cell('page:build');
    open.focus();
    fireEvent.click(open);
    expect(document.activeElement).toBe(screen.getByTestId('surface'));
    const back = cell('back');
    back.focus();
    fireEvent.click(back);
    expect(vs.get().cardPage).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('surface'));
    fireEvent.keyDown(document.activeElement!, { key: 'b' });
    expect(vs.get().cardPage).toBe('build');
  });
});

describe('the card returns to its root page after an order or a cancel (F-12)', () => {
  const key = (k: string) => fireEvent.keyDown(screen.getByTestId('surface'), { key: k });
  const gold = (core: ReturnType<typeof setup>['core']) => core.view().domainState<RtsTState>('rts-t').gold;
  it('B then T trains and leaves the page, so the next B opens the page again instead of building (the s16 sequence)', () => {
    const { vs, core } = setup(['w1']);
    key('b');
    expect(vs.get().cardPage).toBe('build');
    key('t');
    expect(gold(core)).toBe(90);
    expect(vs.get().cardPage).toBeNull();
    key('b');
    expect(vs.get().placing).toBeNull();
    expect(vs.get().cardPage).toBe('build');
    key('t');
    expect(gold(core)).toBe(80);
    expect(vs.get().cardPage).toBeNull();
  });
  it('a click on a card button does the same', () => {
    const { vs, core } = setup(['w1']);
    fireEvent.click(cell('page:build'));
    fireEvent.click(cell('train-footman'));
    expect(gold(core)).toBe(90);
    expect(vs.get().cardPage).toBeNull();
  });
  it('a placed building leaves the page; Shift keeps placing and keeps the page; an invalid spot keeps both', () => {
    const { vs } = setup(['w1']);
    const vp = screen.getByTestId('viewport');
    const click = (x: number, y: number, shiftKey = false) => {
      fireEvent.pointerMove(vp, { clientX: x, clientY: y });
      fireEvent.pointerDown(vp, { clientX: x, clientY: y, button: 0, shiftKey });
      fireEvent.pointerUp(vp, { clientX: x, clientY: y, button: 0, shiftKey });
    };
    fireEvent.click(cell('page:build'));
    fireEvent.click(cell('build-barracks'));
    expect(vs.get().placing).not.toBeNull();
    click(-500, 37); // off the map: refused
    expect(vs.get().placing).not.toBeNull();
    expect(vs.get().cardPage).toBe('build');
    click(95, 37, true); // Shift: built, still placing
    expect(vs.get().placing).not.toBeNull();
    expect(vs.get().cardPage).toBe('build');
    click(195, 37); // built, done
    expect(vs.get().placing).toBeNull();
    expect(vs.get().cardPage).toBeNull();
  });
  it('Esc and the Cancel button leave the card on its root page', () => {
    const { vs } = setup(['w1']);
    fireEvent.click(cell('page:build'));
    fireEvent.click(cell('build-barracks'));
    key('Escape');
    expect(vs.get().placing).toBeNull();
    expect(vs.get().cardPage).toBeNull();
    fireEvent.click(cell('page:build'));
    fireEvent.click(cell('build-barracks'));
    fireEvent.click(screen.getByTestId('hint-cancel'));
    expect(vs.get().placing).toBeNull();
    expect(vs.get().cardPage).toBeNull();
  });
});
