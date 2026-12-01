import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { canonicalJson, createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfacePanel } from './index';

afterEach(cleanup);

/** Fixture domain plus one panel that calls the SDK (`api.dispatch`) directly. */
const sdkDomain = () => {
  const base = createSurfaceFixtureDomain();
  return {
    ...base,
    resources: [
      ...(base.resources ?? []),
      surfacePanel({
        id: 'sdk-panel',
        title: 'SDK',
        slot: 'clock',
        component: ({ api }) => (
          <button data-testid="sdk-call" onClick={() => api.dispatch({ capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 2, y: 0 }, args: { duration: 4 } })}>
            sdk
          </button>
        ),
      }),
    ],
  };
};
const mk = (): Core => createCore({ registrations: [sdkDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });

describe('T-050 (INV-002): every entry point goes through the one dispatcher', () => {
  it('command card, viewport, widget, typed input and SDK call each reach core.dispatch once with their origin; no other write path is touched', () => {
    const core = mk();
    const dispatch = vi.spyOn(core, 'dispatch');
    const undo = vi.spyOn(core, 'undo');
    const ingest = vi.spyOn(core, 'ingest');
    const replay = vi.spyOn(core, 'replay');
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);

    const origins: string[] = [];
    const seen = () => dispatch.mock.calls.map((c) => (c[0] as { origin?: string }).origin);
    const step = (name: string, act_: () => void, origin: string) => {
      const before = dispatch.mock.calls.length;
      const accepted = core.probe.stats().commandsAccepted;
      act_();
      expect(dispatch.mock.calls.length - before, `${name}: exactly one core.dispatch`).toBe(1);
      expect(seen().at(-1), `${name}: origin`).toBe(origin);
      expect(core.probe.stats().commandsAccepted - accepted, `${name}: one command accepted`).toBe(1);
      origins.push(origin);
    };

    // 1. command card (selection of eligible units, targetless capability)
    act(() => vs.set({ selection: ['u1'] }));
    step('command card', () => fireEvent.click(screen.getByTestId('card-heavy')), 'command-card');

    // 2. viewport right-click on a point (pick resolves a point target)
    step('viewport', () => fireEvent.contextMenu(screen.getByTestId('viewport'), { clientX: 200, clientY: 40 }), 'viewport');

    // 3. widget: arm "Place at playhead", then click a point in the viewport
    fireEvent.click(screen.getByTestId('widget-toggle-fx-timeline'));
    fireEvent.click(screen.getByTestId('fx-widget-place'));
    step(
      'widget',
      () => {
        fireEvent.pointerDown(screen.getByTestId('viewport'), { button: 0, clientX: 120, clientY: 40, pointerId: 1 });
        fireEvent.pointerUp(screen.getByTestId('viewport'), { button: 0, clientX: 120, clientY: 40, pointerId: 1 });
      },
      'widget',
    );

    // 4. typed input
    act(() => vs.setGroup(1, ['u2', 'u1']));
    fireEvent.change(screen.getByTestId('shortcuts-input'), { target: { value: 'move group 1 to mark B' } });
    step('typed', () => fireEvent.submit(screen.getByTestId('shortcuts-input').closest('form')!), 'typed');

    // 5. SDK call from a panel
    step('sdk', () => fireEvent.click(screen.getByTestId('sdk-call')), 'sdk');

    expect(origins).toEqual(['command-card', 'viewport', 'widget', 'typed', 'sdk']);
    // No alternate write path: nothing but dispatch was invoked on the core by any entry point.
    expect(undo).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
    expect(replay).not.toHaveBeenCalled();
    // Every authored change is a ledger command recorded by that dispatcher.
    const records = Object.values(core.getState().ledger.commands).filter((r) => r.payload);
    expect(records).toHaveLength(5);
  });

  it('equivalent commands from different entry points record the same canonical payload', () => {
    const viaViewport = mk();
    const viaSdk = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={viaViewport} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.contextMenu(screen.getByTestId('viewport'), { clientX: 200, clientY: 40 });
    fireEvent.click(screen.getByTestId('sdk-call'));
    const [a, b] = Object.values(viaViewport.getState().ledger.commands).filter((r) => r.payload);
    expect(canonicalJson(a!.payload)).toBe(canonicalJson(b!.payload));
    viaSdk.dispatch({ commandId: 'x', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 2, y: 0 }, args: { duration: 4 }, origin: 'model' });
    expect(canonicalJson(Object.values(viaSdk.getState().ledger.commands).find((r) => r.payload)!.payload)).toBe(canonicalJson(a!.payload));
  });
});
