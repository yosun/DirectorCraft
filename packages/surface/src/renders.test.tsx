import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfacePanel, type RendererComponentSlot } from './index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

interface Counts { renderer: number; panel: number }
/** The fixture domain with a counting renderer wrapper, a counting side panel and `extra` more units. */
function countingDomain(counts: Counts, extra = 0): DomainRegistration {
  const base = createSurfaceFixtureDomain();
  const r0 = base.renderers![0]!;
  const slot = r0.component as RendererComponentSlot;
  const Inner = slot.render;
  const Counted: typeof Inner = (p) => {
    counts.renderer++;
    return <Inner {...p} />;
  };
  return {
    ...base,
    archetypes: [...(base.archetypes ?? []), { id: 'extra', name: 'Extra', art: { world: 'x.svg', portrait: 'x-p.svg', inspector: 'x-i.svg' } }],
    entities: [...(base.entities ?? []), ...Array.from({ length: extra }, (_, i) => ({ id: `e${i}`, archetype: 'extra', label: `Extra ${i}` }))],
    renderers: [{ ...r0, component: { ...slot, render: Counted } }],
    resources: [...(base.resources ?? []), surfacePanel({ id: 'count', title: 'Count', slot: 'side', component: () => ((counts.panel++, (<span data-testid="count-panel">p</span>))) })],
  };
}
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const measure = (counts: Counts, fn: () => void) => {
  const [r0, p0] = [counts.renderer, counts.panel];
  fn();
  return { renderer: counts.renderer - r0, panel: counts.panel - p0 };
};

describe('G-RTS-67 re-render counts (numbers are printed as RENDERS and LISTS)', () => {
  // Before this change (same harness, measured on the tree after item 8): typing 30 characters 30/30, a 100-move drag 99/99,
  // 100 hover changes 99/99, 450 entities 453 rows, 450 queue commands 450 rows.
  const frames: (() => void)[] = [];
  beforeEach(() => {
    frames.length = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => (frames.push(() => cb(0)), frames.length));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  });
  const flush = () => act(() => void frames.splice(0).forEach((f) => f()));

  it('a keystroke, a drag, a hover and a camera move re-render only what they change; a core change renders once', () => {
    const out: Record<string, unknown> = {};
    const counts: Counts = { renderer: 0, panel: 0 };
    const core = mk(countingDomain(counts, 0));
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const vp = screen.getByTestId('viewport');
    out.mount = { ...counts };

    out.typing30 = measure(counts, () => {
      const input = screen.getByTestId('shortcuts-input');
      for (let i = 1; i <= 30; i++) fireEvent.change(input, { target: { value: 'x'.repeat(i) } });
    });
    expect(out.typing30).toEqual({ renderer: 0, panel: 0 });

    out.drag100 = measure(counts, () => {
      fireEvent.pointerDown(vp, { clientX: 5, clientY: 5, button: 0 });
      for (let i = 1; i <= 100; i++) fireEvent.pointerMove(vp, { clientX: 5 + i, clientY: 5 + i });
      flush(); // one animation frame passes
    });
    expect((out.drag100 as Counts).renderer).toBeLessThanOrEqual(2);
    expect((out.drag100 as Counts).panel).toBeLessThanOrEqual(2);
    fireEvent.pointerUp(vp, { clientX: 105, clientY: 105, button: 0 });

    out.hover100 = measure(counts, () => {
      for (let i = 0; i < 100; i++) fireEvent.pointerMove(vp, { clientX: i % 2 ? 40 : 700, clientY: 40 });
    });
    expect((out.hover100 as Counts).panel).toBe(0); // the hovered entity is the renderer's business, not the panels'
    expect((out.hover100 as Counts).renderer).toBeLessThanOrEqual(100);

    const cam = measure(counts, () => {
      for (let i = 0; i < 60; i++) act(() => vs.camera.panBy(1, 0));
    });
    out.camera60 = cam;
    expect(cam.panel).toBe(0); // the camera moves the renderer, not the panels, queue or card
    expect(cam.renderer).toBe(60);

    out.core50 = measure(counts, () => {
      for (let i = 0; i < 50; i++) act(() => void core.dispatch({ commandId: `m${i}`, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: i % 5, y: 1 } }));
    });
    expect((out.core50 as Counts).renderer).toBe(50); // exactly one render per core change (the world did change)
    expect((out.core50 as Counts).panel).toBe(50);
    // eslint-disable-next-line no-console
    console.log('RENDERS', JSON.stringify(out));
  });

  it('long lists render only what is in view: 450 entities and 450 queue rows stay under 40 elements each', () => {
    const counts: Counts = { renderer: 0, panel: 0 };
    const core = mk(countingDomain(counts, 450));
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    vs.set({ entitiesOpen: true });
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const entityRows = document.querySelectorAll('li.dc-entity').length;
    act(() => {
      for (let i = 0; i < 450; i++) core.dispatch({ commandId: `m${i}`, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: i % 5, y: 1 } });
    });
    const queueRows = screen.getAllByTestId('queue-row').length;
    // eslint-disable-next-line no-console
    console.log('LISTS', JSON.stringify({ entityRows, entitiesTotal: 453, queueRows, queueTotal: 450 }));
    expect(entityRows).toBeLessThan(40);
    expect(queueRows).toBeLessThan(40);
    expect(screen.getByTestId('queue').getAttribute('data-count')).toBe('450');
    expect(screen.getByTestId('queue-count').textContent).toBe('(450)');
    expect(screen.getByTestId('entities-toggle').textContent).toBe('Entities (453)');
  });

  it('the virtual entity list is still a keyboard list: End reaches the last entity, Enter selects it, the first tab stop is reachable', () => {
    const counts: Counts = { renderer: 0, panel: 0 };
    const core = mk(countingDomain(counts, 450));
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    vs.set({ entitiesOpen: true });
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const first = document.querySelector<HTMLElement>('li.dc-entity')!;
    expect(first.tabIndex).toBe(0);
    first.focus();
    fireEvent.keyDown(first, { key: 'End' });
    const last = document.querySelector<HTMLElement>('li.dc-entity[data-entity-id="e449"]');
    expect(last).not.toBeNull();
    expect(document.activeElement).toBe(last);
    expect(last!.getAttribute('aria-posinset')).toBe('453');
    expect(last!.getAttribute('aria-setsize')).toBe('453');
    fireEvent.keyDown(last!, { key: 'Enter' });
    expect(vs.get().selection).toEqual(['e449']);
    expect(document.querySelectorAll('li.dc-entity').length).toBeLessThan(40);
  });

  it('with the tab stop scrolled out of the window the list itself takes Tab and hands focus to the row', () => {
    const counts: Counts = { renderer: 0, panel: 0 };
    const core = mk(countingDomain(counts, 450));
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    vs.set({ entitiesOpen: true });
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const list = screen.getByTestId('entity-list');
    list.scrollTop = 24 * 300;
    fireEvent.scroll(list);
    expect(list.tabIndex).toBe(0);
    act(() => list.focus());
    expect(document.activeElement).toBe(document.querySelector('li.dc-entity[data-entity-id="u1"]'));
  });

  it('the virtual queue shows the newest rows and follows the scroll position', () => {
    const counts: Counts = { renderer: 0, panel: 0 };
    const core = mk(countingDomain(counts, 0));
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => {
      for (let i = 0; i < 300; i++) core.dispatch({ commandId: `m${i}`, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: i % 5, y: 1 } });
    });
    const q = screen.getByTestId('queue');
    expect(q.getAttribute('data-virtual')).toBe('true');
    q.scrollTop = 0;
    fireEvent.scroll(q);
    const ids = screen.getAllByTestId('queue-row').map((r) => r.getAttribute('data-command-id'));
    expect(ids[0]).toBe('m0');
    expect(ids.length).toBeLessThan(40);
  });

  it('a short queue and a short entity list are not virtualised (every row is a real element, as before)', () => {
    const counts: Counts = { renderer: 0, panel: 0 };
    const core = mk(countingDomain(counts, 50));
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    vs.set({ entitiesOpen: true });
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => {
      for (let i = 0; i < 20; i++) core.dispatch({ commandId: `m${i}`, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 } });
    });
    expect(document.querySelectorAll('li.dc-entity')).toHaveLength(53);
    expect(screen.getAllByTestId('queue-row')).toHaveLength(20);
    expect(screen.getByTestId('queue').getAttribute('data-virtual')).toBeNull();
  });
});
