import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceViewState, surfaceOverlay, type SurfaceApi } from './index';
import { createRtsTestDomain } from './testing/rtsDomain';

afterEach(cleanup);

// axe-core is in the pnpm store (it comes with @axe-core/playwright for e2e). Without it this file is skipped, never failed.
const AXE = join(__dirname, '../../../node_modules/.pnpm/axe-core@4.14.1/node_modules/axe-core/axe.min.js');
const has = existsSync(AXE);

interface Axe { run(ctx: Element, opts: unknown): Promise<{ violations: { id: string; impact?: string | null; nodes: { target: unknown[]; html: string }[] }[] }> }
const axe = (): Axe => {
  if (!(window as unknown as { axe?: Axe }).axe) window.eval(readFileSync(AXE, 'utf8'));
  return (window as unknown as { axe: Axe }).axe;
};

const reg = (r: DomainRegistration): DomainRegistration => ({
  ...r,
  resources: [...(r.resources ?? []), surfaceOverlay({ id: 'menu', title: 'Game menu', pauseClock: true, component: ({ close }) => <button onClick={close}>Back to game</button> })],
});

describe.skipIf(!has)('axe on the RTS surface parts (jsdom: names, roles and structure; colour contrast is checked by the token tests)', () => {
  const mount = (theme: 'neutral' | 'skeleton-crew', selection = ['w1', 'f1', 'f2', 'x1', 'x2'], extra = 6) => {
    const apiRef: { current: SurfaceApi | null } = { current: null };
    const core = createCore({
      registrations: [reg(createRtsTestDomain({ apiRef, extra, options: { clock: true, hud: { selectionGrid: true }, commandCard: { pages: [{ id: 'build', label: 'Build', hotkey: 'B', slot: { row: 1, col: 0 } }] }, escOverlay: 'menu' } }))],
      clock: createManualClock(1),
      ids: createCounterIds(),
      store: createMemoryStore(),
    });
    const vs = createSurfaceViewState('rts-t');
    vs.set({ selection, entitiesOpen: true });
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme={theme} viewState={vs} />);
    act(() => void apiRef.current!.notify({ text: 'Your base is under attack', kind: 'attack', at: { x: 1, y: 1 } }));
    return { vs, apiRef };
  };
  const rules = { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'landmark-one-main': { enabled: false }, 'page-has-heading-one': { enabled: false } } };
  const serious = async () => {
    const r = await axe().run(document.body, rules);
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 90)).join(' | ')}`);
  };

  for (const theme of ['neutral', 'skeleton-crew'] as const) {
    it(`${theme}: card, tooltip, selection grid, alerts, clock and virtual lists have no serious or critical issues`, async () => {
      mount(theme);
      fireEvent.focus(screen.getByTestId('cc-move'));
      expect(await serious()).toEqual([]);
    });
    it(`${theme}: F-03 a box selection of several units and of 24 units has no serious or critical issues (label-content-name-mismatch)`, async () => {
      mount(theme, ['w1', 'f1', 'f2'] );
      expect(await serious()).toEqual([]);
      cleanup();
      mount(theme, ['w1', 'w2', 'f1', 'f2', 'f3', ...Array.from({ length: 19 }, (_, i) => `x${i + 1}`)], 30);
      expect(screen.getByTestId('selection-grid').querySelectorAll('button')).toHaveLength(24);
      expect(await serious()).toEqual([]);
    });
    it(`${theme}: Keys panel, Help with key tables and the overlay have no serious or critical issues`, async () => {
      const { vs, apiRef } = mount(theme);
      fireEvent.click(screen.getByTestId('keys-open'));
      expect(await serious()).toEqual([]);
      fireEvent.click(screen.getByTestId('keys-close'));
      act(() => vs.setHelp(true));
      expect(await serious()).toEqual([]);
      act(() => vs.setHelp(false));
      act(() => apiRef.current!.overlay.open('menu'));
      expect(await serious()).toEqual([]);
    });
  }
});
