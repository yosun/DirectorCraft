import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfacePanel, type SurfaceOptions } from './index';
import { createRtsTestDomain } from './testing/rtsDomain';

afterEach(cleanup);
const withHudTop = (r: DomainRegistration): DomainRegistration => ({
  ...r,
  resources: [...(r.resources ?? []), surfacePanel({ id: 'res', title: 'Resources', slot: 'hud-top', component: () => <span data-testid="res-body">Gold 10</span> })],
});
const mountRts = (options?: SurfaceOptions, sel: string[] = []) => {
  const core = createCore({ registrations: [withHudTop(createRtsTestDomain({ options: options ?? {} }))], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: sel });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { vs, root: screen.getByTestId('surface') };
};

describe('Real-time layout (D3, G-RTS-146)', () => {
  it('is on for a domain that registers surface options, off for one that does not, and `layout: stacked` opts out', () => {
    const a = mountRts();
    expect(a.root.getAttribute('data-layout')).toBe('realtime');
    cleanup();
    expect(mountRts({ layout: 'stacked' }).root.getAttribute('data-layout')).toBeNull();
    cleanup();
    const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(screen.getByTestId('surface').getAttribute('data-layout')).toBeNull();
    // no drawer, no message layer, no panel toggles: the older DOM, unchanged
    expect(screen.queryByTestId('messages')).toBeNull();
    expect(screen.queryByTestId('drawer-toggle-queue')).toBeNull();
    expect(document.querySelector('[data-open]')).toBeNull();
    expect(document.querySelector('.dc-drawer-item')).toBeNull();
  });

  it('puts the resources in the top bar, the messages over the map, and the typed box, queue, units and details in a drawer that starts closed', () => {
    const { root } = mountRts({}, ['f1']);
    const bar = screen.getByTestId('toolbar');
    expect(within(bar).getByTestId('hud-top')).toBeTruthy();
    expect(within(bar).getByTestId('res-body')).toBeTruthy();
    expect(within(bar).getByTestId('help-toggle')).toBeTruthy();
    const msgs = screen.getByTestId('messages');
    expect(within(msgs).getByTestId('hint-bar')).toBeTruthy();
    expect(within(msgs).getByTestId('result')).toBeTruthy();
    expect(within(msgs).getByTestId('alerts')).toBeTruthy();
    expect(within(msgs).queryByTestId('help-toggle')).toBeNull();
    expect(screen.getAllByTestId('help-toggle')).toHaveLength(1);
    // the band under the map holds minimap, selection and commands; the inspector moved to the drawer
    const hud = screen.getByTestId('hud');
    expect(within(hud).getByTestId('minimap')).toBeTruthy();
    expect(within(hud).getByTestId('portrait')).toBeTruthy();
    expect(within(hud).getByTestId('command-card')).toBeTruthy();
    expect(within(hud).queryByTestId('inspector')).toBeNull();
    const side = root.querySelector('aside')!;
    expect(within(side).getByTestId('inspector')).toBeTruthy();
    // closed at first: the map has the window
    expect(side.getAttribute('data-open')).toBe('false');
    expect(root.querySelector('.dc-main')!.getAttribute('data-drawer')).toBe('false');
    for (const id of ['orders', 'queue', 'entities', 'details']) {
      expect(screen.getByTestId(`drawer-toggle-${id}`).getAttribute('aria-pressed')).toBe('false');
      expect(root.querySelector(`#dc-drawer-${id}`)!.getAttribute('data-open')).toBe('false');
    }
  });

  it('a toggle opens its panel, the drawer column appears, and a second press closes it again', () => {
    const { root, vs } = mountRts({}, ['f1']);
    const main = root.querySelector('.dc-main')!;
    fireEvent.click(screen.getByTestId('drawer-toggle-orders'));
    expect(screen.getByTestId('drawer-toggle-orders').getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('#dc-drawer-orders')!.getAttribute('data-open')).toBe('true');
    expect(root.querySelector('#dc-drawer-queue')!.getAttribute('data-open')).toBe('false');
    expect(main.getAttribute('data-drawer')).toBe('true');
    expect(root.querySelector('aside')!.getAttribute('data-open')).toBe('true');
    // the typed box is in the Orders panel and still reaches the same handler
    expect(within(root.querySelector('#dc-drawer-orders') as HTMLElement).getByRole('textbox')).toBeTruthy();
    fireEvent.click(screen.getByTestId('drawer-toggle-orders'));
    expect(main.getAttribute('data-drawer')).toBe('false');
    // Units also opens the list itself (one press, not two); Queue un-collapses
    act(() => vs.set({ queueCollapsed: true }));
    fireEvent.click(screen.getByTestId('drawer-toggle-entities'));
    expect(vs.get().entitiesOpen).toBe(true);
    expect(screen.getByTestId('entity-list')).toBeTruthy();
    fireEvent.click(screen.getByTestId('drawer-toggle-queue'));
    expect(vs.get().queueCollapsed).toBe(false);
    expect(main.getAttribute('data-drawer')).toBe('true');
  });

  it('the history note moves into the Orders panel (the bar keeps one row) and the selection band is reachable by keyboard', () => {
    mountRts({}, ['f1']);
    const note = screen.queryByTestId('history-off');
    expect(note).not.toBeNull();
    expect(screen.getByTestId('toolbar').contains(note)).toBe(false);
    expect(screen.getByTestId('drawer-toggle-orders').getAttribute('aria-controls')).toBe('dc-drawer-orders');
    const portrait = screen.getByTestId('portrait');
    expect(portrait.getAttribute('tabindex')).toBe('0');
    expect(portrait.getAttribute('aria-label')).toBe('Selection');
  });

  it('stacked keeps the older DOM: strips above the map, inspector in the HUD, no drawer', () => {
    const { root } = mountRts({ layout: 'stacked' }, ['f1']);
    expect(within(screen.getByTestId('hud')).getByTestId('inspector')).toBeTruthy();
    expect(root.querySelector('.dc-strips')!.contains(screen.getByTestId('hud-top'))).toBe(true);
    expect(screen.queryByTestId('drawer-toggle-orders')).toBeNull();
    expect(screen.getByTestId('portrait').getAttribute('tabindex')).toBeNull();
  });
});

describe('RTS layout CSS stays out of every other domain (pixel-neutral guard)', () => {
  const css = readFileSync(join(__dirname, 'realtime.css'), 'utf8');
  const block = css.slice(css.lastIndexOf('/*', css.indexOf('Real-time layout (D3')));
  it('every selector after the layout banner is scoped to data-layout=realtime (or is the toggle group, which only the layout renders)', () => {
    const stripped = block.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...stripped.matchAll(/(?:^|[}{])\s*([^{}@]+?)\s*\{/g)].map((m) => m[1]!).flatMap((g) => g.split(/,(?![^(]*\))/).map((x) => x.trim())).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(30);
    const loose = selectors.filter((x) => !x.startsWith(".dc-surface[data-layout='realtime']") && x !== '.dc-drawer-toggles');
    expect(loose).toEqual([]);
  });
  it('the bottom band is capped at a quarter of the window and the phone layout is left stacked', () => {
    expect(block).toMatch(/max-height: 26vh/);
    expect(block).toMatch(/@media \(min-width: 761px\)[\s\S]*\.dc-hud \{/);
  });
  it('the resource strip keeps its content width and takes a second row instead of cutting its text (G-RTS-160)', () => {
    const rule = block.match(/\.dc-hudtop \{[^}]*\}/)![0];
    expect(rule).toMatch(/min-width: min-content/);
  });
  it('the selection wireframes are short buttons beside the domain summary, not squares that fill the band (G-RTS-161)', () => {
    expect(block).toMatch(/\.dc-selgrid-btn \{\s*aspect-ratio: auto;\s*height: 24px;/);
    expect(block).toMatch(/\.dc-portrait > \[data-slot='selection'\] \{\s*flex: 1 1 150px;/);
  });
});
