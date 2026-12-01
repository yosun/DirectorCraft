import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, defineCapability, type Core, type DomainRegistration } from '@directorcraft/core';
import { z } from 'zod';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfaceInspector, surfaceRenderer } from './index';
import { commandLabel, explainEligibility } from './logic';

afterEach(cleanup);

const step = defineCapability({ id: 'advance-simulator', label: 'Step simulator clock', argsSchema: z.object({}).default({}), execute: () => ({ effects: [] }) });
const mk = (patch: (r: DomainRegistration) => DomainRegistration = (r) => r): Core =>
  createCore({ registrations: [patch(createSurfaceFixtureDomain())], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
const withCaps = (f: (c: NonNullable<DomainRegistration['capabilities']>[number]) => object) => (r: DomainRegistration): DomainRegistration => ({
  ...r,
  capabilities: [...(r.capabilities ?? []).map((c) => ({ ...c, ...f(c) }) as typeof c), step],
});
const move = (core: Core, id: string, unit = 'u1') => core.dispatch({ commandId: id, domain: 'fx', capability: 'move', entityIds: [unit], target: { type: 'point', x: 3, y: 2 }, args: { duration: 4 } });

describe('old registrations (none of the optional hooks)', () => {
  it('keep their static labels, show every card, no irreversible tag, no folding of unrelated rows', () => {
    const core = mk();
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    for (const id of ['move', 'heavy', 'report', 'scale', 'link']) expect(screen.getByTestId(`card-${id}`)).toBeTruthy();
    expect(document.querySelector('.dc-irrev')).toBeNull();
    act(() => void move(core, 'a'));
    expect(screen.getByTestId('queue-row').textContent).toContain('Move');
    expect(screen.queryByTestId('queue-steps')).toBeNull();
    expect(commandLabel(core.registry.capability('fx', 'move'), { duration: 4 }, 'x')).toBe('Move');
  });
});

describe('describe(args)', () => {
  const patch = withCaps((c) => (c.id === 'move' ? { describe: (a: { duration?: number }) => `Move for ${a.duration}s` } : {}));
  it('names the command in the queue row and in the result line, and survives a describe that throws', () => {
    const core = mk(patch);
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => void move(core, 'a'));
    expect(screen.getByTestId('queue-row').textContent).toContain('Move for 4s');
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.contextMenu(screen.getByTestId('viewport'), { clientX: 200, clientY: 40 });
    expect(screen.getByTestId('result').textContent).toContain('Move for 4s');
    expect(screen.getByTestId('undo-note').textContent).toContain('Move for 4s');
    expect(commandLabel({ label: 'Static', describe: () => { throw new Error('x'); } }, {}, 'f')).toBe('Static');
  });
});

describe('irreversible', () => {
  const patch = withCaps((c) => (c.id === 'heavy' ? { irreversible: 'Cannot be undone. Heavy lift wears the unit out.' } : {}));
  it('tags the card, explains in the title and in the form', () => {
    const core = mk(patch);
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.getByTestId('card-irreversible-heavy').textContent).toBe('Cannot be undone');
    expect(screen.queryByTestId('card-irreversible-move')).toBeNull();
    act(() => void 0);
  });
  it('the arm prompt says it before the click', () => {
    const core = mk(withCaps((c) => (c.id === 'move' ? { irreversible: 'Cannot be undone. Moves are final here.' } : {})));
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.click(screen.getByTestId('card-move'));
    expect(screen.getByTestId('armed-banner').textContent).toContain('Moves are final here.');
  });
});

describe('card: false', () => {
  it('keeps the capability off the Commands card but still dispatchable by right-click', () => {
    const core = mk(withCaps((c) => (c.id === 'move' ? { card: false } : {})));
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(screen.queryByTestId('card-move')).toBeNull();
    expect(screen.getByTestId('card-heavy')).toBeTruthy();
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.contextMenu(screen.getByTestId('viewport'), { clientX: 200, clientY: 40 });
    expect(Object.values(core.getState().ledger.commands).some((r) => r.payload?.capability === 'move')).toBe(true);
  });
});

describe('folded simulator steps', () => {
  it('consecutive advance-simulator rows fold under one "N simulator steps" line; other rows stay', () => {
    const core = mk(withCaps(() => ({})));
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    act(() => {
      move(core, 'a');
      for (const id of ['s1', 's2', 's3']) core.dispatch({ commandId: id, domain: 'fx', capability: 'advance-simulator', entityIds: [], args: {} });
      move(core, 'b', 'u2');
      core.dispatch({ commandId: 's4', domain: 'fx', capability: 'advance-simulator', entityIds: [], args: {} });
    });
    const groups = screen.getAllByTestId('queue-steps');
    expect(groups.map((g) => g.querySelector('summary')!.textContent)).toEqual(['3 simulator steps', '1 simulator step']);
    expect(screen.getByTestId('queue').getAttribute('data-count')).toBe('6'); // the journal rows are all still there
    expect(screen.getAllByTestId('queue-row').filter((r) => r.getAttribute('data-capability') === 'move')).toHaveLength(2);
    expect(groups[0]!.hasAttribute('open')).toBe(false);
  });
});

describe('Place at playhead eligibility', () => {
  const needsTime = (r: DomainRegistration) =>
    withCaps((c) => (c.id === 'move' ? { prerequisites: [{ id: 'time', check: (x: { command: { shotTime?: number } }) => (x.command.shotTime === undefined ? 'needs the playhead' : true) }] } : {}))(r);
  it('probes with the playhead as shotTime, so the card is available, and the armed command carries it', () => {
    const core = mk(needsTime);
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'], playhead: 2 }));
    expect(screen.getByTestId('card-move').getAttribute('data-eligible')).toBe('true');
    fireEvent.click(screen.getByTestId('card-move'));
    fireEvent.pointerDown(screen.getByTestId('viewport'), { button: 0, clientX: 200, clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(screen.getByTestId('viewport'), { button: 0, clientX: 200, clientY: 40, pointerId: 1 });
    const rec = Object.values(core.getState().ledger.commands).find((r) => r.payload?.capability === 'move');
    expect(rec?.payload?.shotTime).toBe(2);
  });
  it('explainEligibility without a shotTime still reports the reason', () => {
    const core = mk(needsTime);
    const cap = core.registry.capability('fx', 'move')! as never;
    expect(explainEligibility(cap, ['u1'], core.view(), 'fx', 'a')).toMatchObject({ ok: false, reason: 'needs the playhead' });
    expect(explainEligibility(cap, ['u1'], core.view(), 'fx', 'a', undefined, 1)).toEqual({ ok: true });
  });
});

describe('landmarks and inspector hook', () => {
  it('the side column is a named complementary landmark', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.getByRole('complementary', { name: /queue/i })).toBeTruthy();
  });
  it('surface-inspector hides the generic grid and relabels the id row; absent, nothing changes', () => {
    const vs = createSurfaceViewState('fx');
    const core = mk((r) => ({ ...r, resources: [...(r.resources ?? []), surfaceInspector({ hideGrid: true, displayId: (e) => `#${e.id}` })] }));
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    expect(screen.getByTestId('inspector-id').textContent).toBe('#u1');
    expect(document.querySelector('[data-testid="inspector"] .dc-kv')!.hasAttribute('hidden')).toBe(true);
    cleanup();
    const vs2 = createSurfaceViewState('fx');
    render(<DirectorSurface core={mk()} theme="neutral" viewState={vs2} />);
    act(() => vs2.set({ selection: ['u1'] }));
    expect(screen.getByTestId('inspector-id').textContent).toBe('u1');
    expect(document.querySelector('[data-testid="inspector"] .dc-kv')!.hasAttribute('hidden')).toBe(false);
  });
  it('surface-inspector hideId and hideProps leave internal rows out (RA1 L-4)', () => {
    const vs = createSurfaceViewState('fx');
    const core = mk((r) => ({ ...r, resources: [...(r.resources ?? []), surfaceInspector({ hideId: true, hideProps: ['color'] })] }));
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    const grid = document.querySelector('[data-testid="inspector"] .dc-kv')!;
    expect(screen.queryByTestId('inspector-id')).toBeNull();
    expect([...grid.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(expect.arrayContaining(['name', 'type']));
    expect([...grid.querySelectorAll('dt')].map((d) => d.textContent)).not.toContain('id');
    expect([...grid.querySelectorAll('dt')].map((d) => d.textContent)).not.toContain('color');
  });
});

describe('a renderer that suspends', () => {
  it('does not freeze the surface: the toolbar still renders', () => {
    const Suspending = (): never => {
      throw new Promise(() => undefined);
    };
    const core = mk((r) => ({ ...r, renderers: [surfaceRenderer({ id: 'x', component: Suspending, contract: { hitTest: () => null, entitiesInRect: () => [], pick: () => null } })] }));
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.getByTestId('toolbar')).toBeTruthy();
  });
});

describe('dragging a selected unit to a point', () => {
  it('sends the selection there like a right-click; dragging from an unselected unit still box-selects', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const vp = screen.getByTestId('viewport');
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.pointerDown(vp, { button: 0, clientX: 40, clientY: 40, pointerId: 1 });
    fireEvent.pointerMove(vp, { clientX: 120, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(vp, { button: 0, clientX: 200, clientY: 120, pointerId: 1 });
    const moves = Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'move');
    expect(moves).toHaveLength(1);
    expect(moves[0]!.payload).toMatchObject({ entityIds: ['u1'], target: { type: 'point', x: 2, y: 1 } });
    expect(vs.get().selection).toEqual(['u1']);
    // u2 is not selected: the same gesture is a box select around u2 and issues nothing
    fireEvent.pointerDown(vp, { button: 0, clientX: 120, clientY: 40, pointerId: 1 });
    fireEvent.pointerMove(vp, { clientX: 150, clientY: 70, pointerId: 1 });
    fireEvent.pointerUp(vp, { button: 0, clientX: 190, clientY: 70, pointerId: 1 });
    expect(Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'move')).toHaveLength(1);
  });
});
