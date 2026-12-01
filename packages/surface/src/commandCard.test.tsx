import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, type SurfaceOptions } from './index';
import { buildCard } from './cardModel';
import { createRtsTestDomain, type RtsTestOptions } from './testing/rtsDomain';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const PAGES: SurfaceOptions = { commandCard: { pages: [{ id: 'build', label: 'Build', hotkey: 'B', slot: { row: 1, col: 0 }, tooltip: 'Put up a building.' }], ticksPerSecond: 20 } };
const setup = (o: RtsTestOptions = {}, sel: string[] = ['w1']) => {
  const core = mk(createRtsTestDomain({ options: PAGES, ...o }));
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: sel });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { core, vs };
};
const cell = (id: string) => screen.getByTestId(`cc-${id}`);
const lastCmd = (core: Core, cap: string) => Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === cap).at(-1);

describe('G-RTS-52 command card grid', () => {
  it('places commands by slot, shows the hotkey badge and lists only what the selection can use', () => {
    setup();
    const grid = screen.getByRole('group', { name: 'Command card' });
    expect(grid.style.gridTemplateColumns).toContain('repeat(3');
    const at = (id: string) => [cell(id).parentElement!.style.gridRow, cell(id).parentElement!.style.gridColumn];
    expect(at('move')).toEqual(['1', '1']);
    expect(at('stop')).toEqual(['1', '3']);
    expect(at('burn')).toEqual(['2', '3']);
    expect(at('page:build')).toEqual(['2', '1']);
    expect(within(cell('move')).getByText('M')).toBeTruthy();
    expect(screen.queryByTestId('cc-attack')).toBeNull(); // footmen only, and none selected
    expect(screen.queryByTestId('card-move')).toBeNull(); // the plain list is not drawn for this domain
  });

  it('four columns when the domain asks for a 4x3 card', () => {
    setup({ options: { commandCard: { columns: 4, rows: 3 } } });
    expect(screen.getByRole('group', { name: 'Command card' }).style.gridTemplateColumns).toContain('repeat(4');
  });

  it('an empty selection says what to do instead of showing a dead grid', () => {
    setup({}, []);
    expect(screen.getByTestId('cc-empty').textContent).toContain('Click a unit');
  });

  it('opens the build page, shows cost, and goes back with the Back button and with Esc', () => {
    const { vs } = setup();
    fireEvent.click(cell('page:build'));
    expect(vs.get().cardPage).toBe('build');
    expect(within(cell('build-barracks')).getByText('50 ore')).toBeTruthy();
    expect(screen.queryByTestId('cc-move')).toBeNull();
    fireEvent.click(cell('back'));
    expect(vs.get().cardPage).toBeNull();
    fireEvent.click(cell('page:build'));
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'Escape' });
    expect(vs.get().cardPage).toBeNull();
  });

  it('tooltip opens on hover and on keyboard focus with cost, time, requirements and key; Esc closes it first', () => {
    const { vs } = setup();
    act(() => vs.set({ cardPage: 'build' }));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(cell('build-barracks'));
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toContain('A building that trains footmen.');
    expect(tip.textContent).toContain('Cost: 50 ore');
    expect(tip.textContent).toContain('Takes 15 s');
    expect(tip.textContent).toContain('Have: Town Hall');
    expect(cell('build-barracks').getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.keyDown(cell('build-barracks'), { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(vs.get().cardPage).toBe('build'); // the first Esc only closed the tooltip
    fireEvent.mouseEnter(cell('build-barracks').parentElement!);
    expect(screen.getByRole('tooltip')).toBeTruthy();
  });

  it('the tooltip sits above the whole card grid, not above its own cell, so it covers no cell (G-RTS-170)', () => {
    setup();
    const grid = screen.getByRole('group', { name: 'Command card' });
    const rect = (top: number, bottom: number, left = 500) => ({ top, bottom, left, right: left + 80, width: 80, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this === grid ? rect(600, 700) : rect(650, 676); // a cell on the second row, 50 px below the grid's top
    });
    fireEvent.mouseEnter(cell('move').parentElement!);
    const style = screen.getByRole('tooltip').style;
    expect(style.bottom).toBe(`${window.innerHeight - 600 + 4}px`); // the grid's top, not the cell's
    expect(style.left).toBe('500px');
    spy.mockRestore();
  });

  it('with no room above the grid the tooltip goes below it (G-RTS-170)', () => {
    setup();
    const grid = screen.getByRole('group', { name: 'Command card' });
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 10, right: 90, width: 80, height: bottom - top, x: 10, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this === grid ? rect(40, 140) : rect(40, 66);
    });
    fireEvent.mouseEnter(cell('move').parentElement!);
    const style = screen.getByRole('tooltip').style;
    expect(style.top).toBe('144px');
    expect(style.bottom).toBe('');
    spy.mockRestore();
  });

  it('a command that cannot run is aria-disabled with its reason on screen and in the tooltip, and a click does nothing', () => {
    const { core, vs } = setup({ gold: 10 });
    act(() => vs.set({ cardPage: 'build' }));
    const b = cell('build-barracks');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.getAttribute('data-eligible')).toBe('false');
    const before = core.probe.hash();
    fireEvent.click(b);
    expect(screen.getByTestId('cc-status').textContent).toContain('Not enough gold: you need 50.');
    expect(core.probe.hash()).toBe(before);
    expect(vs.get().placing).toBeNull();
    fireEvent.focus(b);
    expect(screen.getByRole('tooltip').textContent).toContain('Not available: Not enough gold: you need 50.');
    expect(document.getElementById(b.getAttribute('aria-describedby')!)!.textContent).toContain('Not enough gold');
    expect(screen.getByTestId('cc-status').textContent).not.toMatch(/no-op|no-target|ineligible/);
  });

  it('the dispatcher uses the same sentence as the button (disabledReason is enforced by core)', () => {
    const { core } = setup({ gold: 10 });
    const res = core.dispatch({ commandId: 'x', domain: 'rts-t', capability: 'build-barracks', entityIds: ['w1'], target: { type: 'point', x: 1, y: 1 }, args: {} });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.rejection.reason).toContain('Not enough gold: you need 50.');
  });

  it('arm flow: a card that needs a target arms with the accepted units only, then the map click sends it', () => {
    const { core, vs } = setup({}, ['w1', 'f1']);
    expect(screen.getByTestId('cc-sub-footman')).toBeTruthy(); // mixed selection: subgroup chips
    fireEvent.click(cell('attack'));
    expect(screen.getByTestId('viewport').getAttribute('data-armed')).toBe('true');
    expect(vs.get().armed?.entityIds).toEqual(['f1']); // the worker cannot attack: it is left out instead of failing the whole group
    fireEvent.pointerDown(screen.getByTestId('viewport'), { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerUp(screen.getByTestId('viewport'), { clientX: 100, clientY: 100, button: 0 });
    const rec = lastCmd(core, 'attack')!;
    expect(rec.payload!.entityIds).toEqual(['f1']);
    expect(rec.origin).toBe('command-card');
  });

  it('subgroup chips narrow the card to one kind and the command goes to that kind only', () => {
    const { core, vs } = setup({}, ['w1', 'w2', 'f1']);
    fireEvent.click(screen.getByTestId('cc-sub-footman'));
    expect(vs.get().subgroup).toBe('footman');
    expect(screen.queryByTestId('cc-burn')).toBeNull(); // worker-only command
    fireEvent.click(cell('stop'));
    expect(lastCmd(core, 'stop')!.payload!.entityIds).toEqual(['f1']);
  });

  it('confirm flow: an irreversible command needs a second press; Esc cancels it', () => {
    const { core } = setup();
    fireEvent.click(cell('burn'));
    expect(cell('burn').textContent).toContain('Confirm Burn it down');
    expect(lastCmd(core, 'burn')).toBeUndefined();
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'Escape' });
    expect(cell('burn').textContent).not.toContain('Confirm');
    fireEvent.click(cell('burn'));
    fireEvent.click(cell('burn'));
    expect(lastCmd(core, 'burn')).toBeDefined();
  });

  it('builder context: the build button starts a placement with the selected worker bound as the builder', () => {
    const { core, vs } = setup();
    act(() => vs.set({ cardPage: 'build' }));
    fireEvent.click(cell('build-barracks'));
    expect(vs.get().placing?.archetypeId).toBe('barracks');
    expect(core.registry.unmetPrerequisite('rts-t', 'barracks', { command: { domain: 'rts-t', capability: 'build-barracks', entityIds: ['w1'], args: {} }, args: {}, view: core.view(), actor: core.getSession().actor })).toBeNull();
  });

  it('a domain without command-card metadata keeps the plain card list', () => {
    const core = mk(createSurfaceFixtureDomain());
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.getByTestId('card-move')).toBeTruthy();
    expect(screen.queryByTestId('cc')).toBeNull();
  });
});

describe('card model', () => {
  it('reports two commands that want one cell and still shows both', () => {
    const reg = createRtsTestDomain();
    const core = mk({ ...reg, capabilities: (reg.capabilities ?? []).map((c) => (c.id === 'stop' ? { ...c, commandCard: { ...c.commandCard, slot: { row: 0, col: 0 } } } : c)) });
    const m = buildCard({
      reg: core.registry.registrations[0]!,
      options: undefined,
      view: core.view(),
      selection: ['w1'],
      actor: 'a',
      page: null,
      subgroup: null,
      archetypeName: (x) => x,
      explain: () => ({ ok: true }),
      unmetArchetype: () => null,
    });
    expect(m.issues.join(' ')).toContain('both want the card cell row 1, column 1');
    expect(m.cells.map((c) => c.id)).toEqual(expect.arrayContaining(['move', 'stop']));
  });
});
