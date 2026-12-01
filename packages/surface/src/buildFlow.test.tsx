import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceViewState, type SurfaceOptions } from './index';
import { createRtsTestDomain, rtsContract, type RtsTestOptions } from './testing/rtsDomain';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const OPTS: SurfaceOptions = { commandCard: { pages: [{ id: 'build', label: 'Build', hotkey: 'B', slot: { row: 1, col: 0 } }] } };
const setup = (o: RtsTestOptions = {}, sel: string[] = ['w1']) => {
  const core = mk(createRtsTestDomain({ options: OPTS, ...o }));
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: sel, cardPage: 'build' });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { core, vs, vp: screen.getByTestId('viewport') };
};
const move = (vp: HTMLElement, x: number, y: number) => fireEvent.pointerMove(vp, { clientX: x, clientY: y });
const click = (vp: HTMLElement, x: number, y: number, shiftKey = false) => {
  fireEvent.pointerDown(vp, { clientX: x, clientY: y, button: 0, shiftKey });
  fireEvent.pointerUp(vp, { clientX: x, clientY: y, button: 0, shiftKey });
};
const built = (core: Core) => Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'build-barracks' && !r.rejected);

describe('G-RTS-54 build flow', () => {
  it('the ghost snaps to the grid and reads valid when a builder is selected', () => {
    const { vs, vp } = setup();
    fireEvent.click(screen.getByTestId('cc-build-barracks'));
    expect(vs.get().placing?.archetypeId).toBe('barracks');
    move(vp, 95, 37); // world (2.375, 0.925) snaps to (2, 0)
    const g = screen.getByTestId('rts-ghost');
    expect([g.dataset.x, g.dataset.y]).toEqual(['2', '0']);
    expect(g.dataset.valid).toBe('true');
    const ghost = screen.getByTestId('placement-ghost'); // drawn by the surface (renderer gave toViewport and footprint)
    expect([ghost.style.left, ghost.style.top, ghost.style.width]).toEqual(['80px', '0px', '80px']);
    expect(ghost.dataset.valid).toBe('true');
    expect(screen.getByTestId('placement-preview').textContent).toBe('Valid placement');
  });

  it('with no builder selected the ghost is invalid and says what to do; clicking does not build', () => {
    const { core, vs, vp } = setup({}, ['w1']);
    fireEvent.click(screen.getByTestId('cc-build-barracks'));
    act(() => vs.set({ selection: ['f1'] })); // the footman cannot build
    move(vp, 95, 37);
    expect(screen.getByTestId('placement-ghost').dataset.valid).toBe('false');
    expect(screen.getByTestId('placement-preview').textContent).toContain('Select a worker to build with.');
    click(vp, 95, 37);
    expect(built(core)).toHaveLength(0);
    expect(screen.getByTestId('result').textContent).toContain('Select a worker to build with.');
  });

  it('the placement is judged where the ghost is: off the map reads invalid with the domain reason', () => {
    const { vp } = setup();
    fireEvent.click(screen.getByTestId('cc-build-barracks'));
    move(vp, 520, 40); // x = 13 > 10
    expect(screen.getByTestId('placement-preview').textContent).toContain('That spot is off the map.');
  });

  it('place sends the builder: toCommand gets the selection and the snapped point; the worker stays selected', () => {
    const { core, vs, vp } = setup({}, ['f1', 'w2']);
    fireEvent.click(screen.getByTestId('cc-build-barracks'));
    move(vp, 95, 37);
    click(vp, 95, 37);
    const rec = built(core)[0]!;
    expect(rec.payload!.entityIds).toEqual(['w2']);
    expect(rec.payload!.target).toEqual({ type: 'point', x: 2, y: 0 });
    expect(vs.get().placing).toBeNull();
    expect(vs.get().selection).toEqual(['f1', 'w2']);
    expect(core.view().domainState<{ gold: number }>('rts-t').gold).toBe(50);
  });

  it('Shift keeps placing: the second click builds again, a plain click ends it', () => {
    const { core, vs, vp } = setup();
    fireEvent.click(screen.getByTestId('cc-build-barracks'), { shiftKey: true });
    expect(vs.get().placing?.keep).toBe(true);
    move(vp, 40, 40);
    click(vp, 40, 40);
    expect(vs.get().placing).not.toBeNull();
    click(vp, 120, 40);
    expect(built(core)).toHaveLength(2);
  });

  it('Shift on the placing click keeps placing even when the card was clicked plainly', () => {
    const { core, vs, vp } = setup();
    fireEvent.click(screen.getByTestId('cc-build-barracks'));
    move(vp, 40, 40);
    click(vp, 40, 40, true);
    expect(vs.get().placing).not.toBeNull();
    click(vp, 160, 40);
    expect(built(core)).toHaveLength(2);
    expect(vs.get().placing).toBeNull();
  });

  it('the build button shows the prerequisite reason from the archetype (no Town Hall) and the dispatcher agrees', () => {
    const { core } = setup({ hall: false });
    const b = screen.getByTestId('cc-build-barracks');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(b);
    expect(screen.getByTestId('cc-status').textContent).toContain('Build a Town Hall first');
    const res = core.dispatch({ commandId: 'z', domain: 'rts-t', capability: 'build-barracks', entityIds: ['w1'], target: { type: 'point', x: 1, y: 1 }, args: {} });
    expect(!res.ok && res.rejection.reason).toContain('Build a Town Hall first');
  });

  it('the palette is tied to the selection: an archetype with an unmet prerequisite is listed with its reason and cannot be chosen', () => {
    setup({ hall: false });
    fireEvent.click(screen.getByTestId('palette-toggle'));
    const item = screen.getByTestId('palette-item-barracks');
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('palette-why-barracks').textContent).toContain('Build a Town Hall first');
    fireEvent.click(item);
    expect(screen.queryByTestId('palette-config')).toBeNull();
  });

  it('the palette places with the selected worker as the builder', () => {
    const { core, vp } = setup({}, ['w1']);
    fireEvent.click(screen.getByTestId('palette-toggle'));
    fireEvent.click(screen.getByTestId('palette-item-barracks'));
    move(vp, 95, 37);
    click(vp, 95, 37);
    expect(built(core)[0]!.payload!.entityIds).toEqual(['w1']);
  });

  it('Esc and Close on the palette give focus back, so keys keep working (G-RTS-177)', () => {
    setup();
    const toggle = screen.getByTestId('palette-toggle');
    toggle.focus();
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(screen.getByTestId('palette-search'));
    fireEvent.keyDown(screen.getByTestId('palette-search'), { key: 'Escape' });
    expect(screen.queryByTestId('palette')).toBeNull();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('palette-close'));
    expect(screen.queryByTestId('palette')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('with nothing focused when the palette opened, closing it with Esc puts focus on the map (G-RTS-177)', () => {
    const { vp } = setup();
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(screen.getByTestId('palette-toggle'));
    fireEvent.keyDown(screen.getByTestId('palette-search'), { key: 'Escape' });
    expect(screen.queryByTestId('palette')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(vp.closest('[data-testid="surface"]')!.contains(document.activeElement)).toBe(true);
  });

  it('a domain whose renderer has no snap or footprint keeps the old placement behaviour (no surface ghost)', () => {
    // covered by the existing fixture-domain palette tests; this asserts the surface draws no ghost without the renderer's help
    const core = mk(createRtsTestDomain({ options: OPTS, contract: { ...rtsContract, toViewport: undefined, footprint: undefined, snap: undefined } }));
    const vs = createSurfaceViewState('rts-t');
    vs.set({ selection: ['w1'], cardPage: 'build' });
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    fireEvent.click(screen.getByTestId('cc-build-barracks'));
    move(screen.getByTestId('viewport'), 95, 37);
    expect(screen.queryByTestId('placement-ghost')).toBeNull();
    expect(screen.getByTestId('rts-ghost').dataset.x).toBe('2.375'); // unsnapped
  });
});
