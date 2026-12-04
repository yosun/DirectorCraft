import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import { canonicalJson, createCore, createCounterIds, createMemoryStore, createStorageStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState } from './index';

afterEach(cleanup);
const mk = (): Core => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
const dc = () => (window as unknown as { __dc: Record<string, (...a: unknown[]) => unknown> }).__dc;

describe('DirectorSurface (fixture domain)', () => {
  it('mounts with exactly one domain registration and exposes the HUD hooks', () => {
    render(<DirectorSurface core={mk()} theme="neutral" />);
    for (const id of ['surface', 'viewport', 'hud', 'minimap', 'portrait', 'inspector', 'command-card', 'queue', 'widget-toolbar', 'shortcuts-input']) expect(screen.getByTestId(id)).toBeTruthy();
    expect(screen.getByTestId('shortcuts-label').textContent).toContain('Command shortcuts');
  });

  it('lets an operator narrow a group from the shared selection bay without issuing an order', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} initialSelection={['u1', 'u2', 'u3']} />);
    expect(screen.getByRole('heading', { name: '3 selected' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('selection-cell-u1'), { shiftKey: true });
    expect(vs.get().selection).toEqual(['u2', 'u3']);
    fireEvent.click(screen.getByTestId('selection-cell-u3'));
    expect(vs.get().selection).toEqual(['u3']);
    expect(screen.getByTestId('inspector').dataset.entityId).toBe('u3');
    expect(core.probe.stats().commandsAccepted).toBe(0);
  });

  it('theme switch keeps selection and active work (state lives above the theme)', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    const { rerender } = render(<DirectorSurface core={core} theme="skeleton-crew" viewState={vs} />);
    expect(screen.getAllByTestId('skeleton-portrait').length).toBeGreaterThan(0); // idle crew portrait
    act(() => vs.set({ selection: ['u1', 'u2'] }));
    act(() => void core.dispatch({ commandId: 'c1', domain: 'fx', capability: 'heavy', entityIds: ['u1'] }));
    expect(screen.getByTestId('surface').getAttribute('data-theme')).toBe('skeleton-crew');
    rerender(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(screen.getByTestId('surface').getAttribute('data-theme')).toBe('neutral');
    expect(screen.getByTestId('surface').getAttribute('data-selected-ids')).toBe('u1,u2');
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
    expect(screen.queryAllByTestId('skeleton-portrait')).toHaveLength(0);
    expect(dc().theme!()).toBe('neutral');
  });

  it('probe is read-only and shows domain probes (T-211)', () => {
    render(<DirectorSurface core={mk()} theme="neutral" />);
    const names = Object.keys(dc());
    expect(names).toEqual(expect.arrayContaining(['state', 'selection', 'groups', 'queue', 'theme', 'positionOf']));
    expect(names.filter((n) => /dispatch|undo|ingest/i.test(n))).toEqual([]);
    expect(dc().positionOf!('u2')).toEqual({ x: 1, y: 0 });
  });

  it('typed shortcut and SDK dispatch produce the same canonical payload (T-014, T-062)', () => {
    const a = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={a} theme="neutral" viewState={vs} />);
    act(() => {
      vs.setGroup(1, ['u2', 'u1']);
    });
    fireEvent.change(screen.getByTestId('shortcuts-input'), { target: { value: 'move group 1 to mark B' } });
    fireEvent.submit(screen.getByTestId('shortcuts-input').closest('form')!);
    const b = mk();
    b.dispatch({ commandId: 'x', domain: 'fx', capability: 'move', entityIds: ['u1', 'u2'], target: { type: 'point', x: 3, y: 2 }, args: { duration: 4 }, origin: 'viewport' });
    const payload = (c: Core) => canonicalJson(Object.values(c.getState().ledger.commands).find((r) => r.payload)!.payload);
    expect(payload(a)).toBe(payload(b));
    expect(screen.getByTestId('result').getAttribute('data-origin')).toBe('typed');
    expect(screen.getByTestId('result').getAttribute('data-source')).toBe('Local simulator');
  });

  it('ineligible group is rejected with a reason and changes no authored state (T-053)', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u3'] }));
    const before = core.probe.hash();
    fireEvent.click(screen.getByTestId('card-heavy'));
    expect(screen.getByTestId('result').getAttribute('data-ok')).toBe('false');
    expect(screen.getByTestId('result-reason').textContent).toContain('busy');
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats().jobsSubmitted).toBe(0);
  });

  it('widget slot: unmounted by default, mounted through the public SDK, closes cleanly (T-040)', () => {
    render(<DirectorSurface core={mk()} theme="neutral" />);
    expect(screen.queryByTestId('widget-fx-timeline')).toBeNull();
    fireEvent.click(screen.getByTestId('widget-toggle-fx-timeline'));
    expect(screen.getByTestId('widget-fx-timeline')).toBeTruthy();
    fireEvent.click(screen.getByTestId('widget-close-fx-timeline'));
    expect(screen.queryByTestId('widget-fx-timeline')).toBeNull();
  });

  it('reload from the event store replays with zero new jobs (T-232 shape)', () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const open = () => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, store: createStorageStore(ls, 'dc:journal:fx') });
    const a = open();
    a.dispatch({ commandId: 'm1', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 2, y: 2 } });
    const b = open();
    expect(b.probe.fullHash()).toBe(a.probe.fullHash());
    expect(b.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });
});
