// @vitest-environment jsdom
/**
 * axe on the parts R3 mounts: the setup dialog, the game menu, the result screen, the HUD with a selected worker and the build page, for
 * both rulesets in both themes (jsdom: names, roles and structure; colour contrast has its own tests in `panels` and `surface`).
 * axe-core comes with `@axe-core/playwright` in the pnpm store; without it this file is skipped, never failed (as in surface/axeRts.test.tsx).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type DomainRegistration } from '@directorcraft/core';
import { DirectorSurface, createSurfaceViewState, type ThemeId } from '@directorcraft/surface';
import { registerRtsFantasy, registerRtsScifi, rtsHandleOf } from '@directorcraft/domain-rts';

vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanup);

const AXE = join(__dirname, '../../../node_modules/.pnpm/axe-core@4.14.1/node_modules/axe-core/axe.min.js');
const has = existsSync(AXE);

interface Axe {
  run(ctx: Element, opts: unknown): Promise<{ violations: { id: string; impact?: string | null; nodes: { html: string }[] }[] }>;
}
const axe = (): Axe => {
  if (!(window as unknown as { axe?: Axe }).axe) window.eval(readFileSync(AXE, 'utf8'));
  return (window as unknown as { axe: Axe }).axe;
};
const rules = { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'landmark-one-main': { enabled: false }, 'page-has-heading-one': { enabled: false } } };
const serious = async (): Promise<string[]> => {
  const r = await axe().run(document.body, rules);
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 100)).join(' | ')}`);
};

describe.skipIf(!has).each([
  ['rts-fantasy', registerRtsFantasy],
  ['rts-scifi', registerRtsScifi],
] as const)('axe on %s', (domain, register) => {
  const mount = (theme: ThemeId) => {
    const reg: DomainRegistration = register();
    const rt = rtsHandleOf(reg)!.runtime;
    const core = createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
    rt.attach(core);
    const vs = createSurfaceViewState(domain);
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme={theme} viewState={vs} tick={() => rt.tick()} />);
    return { core, rt, vs };
  };

  for (const theme of ['neutral', 'skeleton-crew'] as const) {
    it(`${theme}: setup dialog, then the HUD with a worker selected, the build page, the game menu and the result screen`, async () => {
      const { core, rt, vs } = mount(theme);
      expect(await serious()).toEqual([]); // the setup dialog
      fireEvent.click(within(screen.getByRole('dialog', { name: 'New skirmish' })).getByRole('button', { name: 'Start skirmish' }));
      act(() => void rt.stepTicks(45));
      const worker = Object.values(core.getState().entities).find((e) => e.props.kind === 'unit' && e.props.owner === 0)!;
      act(() => vs.set({ selection: [worker.id] }));
      fireEvent.focus(screen.getByTestId('cc-move'));
      expect(await serious()).toEqual([]);
      fireEvent.click(screen.getByTestId('cc-page:build'));
      expect(await serious()).toEqual([]);
      fireEvent.keyDown(screen.getByTestId('viewport'), { key: 'Escape' });
      fireEvent.keyDown(screen.getByTestId('viewport'), { key: 'Escape' });
      const menu = screen.queryByRole('dialog', { name: 'Game menu' });
      if (menu) expect(await serious()).toEqual([]);
      // resign: the result screen
      core.dispatch({ commandId: 'rs', domain, capability: 'resign', entityIds: [], args: {}, tick: rt.tick() });
      act(() => void rt.stepTicks(5));
      expect(rt.status().kind).toBe('ended');
      expect(await serious()).toEqual([]);
    });
  }
});
