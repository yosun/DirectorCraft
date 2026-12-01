// @vitest-environment jsdom
/**
 * Minimal host (production bar, quality.md item 5): a bare core plus each RTS registration, composed only through the PUBLIC entry
 * points of the packages (`@directorcraft/core`, `@directorcraft/surface`, `@directorcraft/domain-rts`), the surface mounted in jsdom
 * and a fake scheduler instead of animation frames. No pixel is drawn (jsdom has no canvas): what is checked is what the player can
 * read and press, and what lands in the journal.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { DirectorSurface, createSurfaceViewState, type SurfaceViewState } from '@directorcraft/surface';
import { registerRtsFantasy, registerRtsScifi, rtsHandleOf, type RuntimeStatus, type Scheduler } from '@directorcraft/domain-rts';

vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanup);

/** Frames are made by the test: `advance(ms)` calls the one callback the runtime asked for. */
function fakeScheduler(): Scheduler & { advance(ms: number): void; pending(): boolean } {
  let t = 0;
  let cb: ((now: number) => void) | null = null;
  return {
    now: () => t,
    request: (c) => ((cb = c), 1),
    cancel: () => void (cb = null),
    advance(ms) {
      t += ms;
      const c = cb;
      cb = null;
      c?.(t);
    },
    pending: () => cb !== null,
  };
}

interface Host {
  readonly core: Core;
  readonly reg: DomainRegistration;
  readonly vs: SurfaceViewState;
  readonly sched: ReturnType<typeof fakeScheduler>;
  readonly rt: NonNullable<ReturnType<typeof rtsHandleOf>>['runtime'];
}

function mount(register: () => DomainRegistration): Host {
  const reg = register();
  const handle = rtsHandleOf(reg)!;
  const core = createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
  const sched = fakeScheduler();
  handle.runtime.useScheduler(sched);
  handle.runtime.attach(core);
  handle.runtime.start();
  sched.advance(0);
  const vs = createSurfaceViewState(reg.domain);
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} tick={() => handle.runtime.tick()} />);
  return { core, reg, vs, sched, rt: handle.runtime };
}

const play = (h: Host, seconds: number): void => {
  for (let i = 0; i < seconds * 10; i++) act(() => h.sched.advance(100));
};

describe.each([
  ['rts-fantasy', registerRtsFantasy, 'RealmCraft', 'Gold', 'M'],
  ['rts-scifi', registerRtsScifi, 'OutpostCraft', 'Minerals', 'Q'],
] as const)('minimal host with %s', (domain, register, label, resource, moveKey) => {
  it('opens the skirmish setup, starts a game from it, and the HUD, card and clock work through the one dispatcher', () => {
    const h = mount(register);
    expect(h.reg.label).toBe(label);
    // no game yet: the setup is offered, nothing is selectable, orders say why not
    const setup = screen.getByRole('dialog', { name: 'New skirmish' });
    for (const name of ['Your faction', 'Opponent faction', 'Computer players', 'Difficulty', 'Computer style', 'Map size', /^Map seed/]) expect(within(setup).getByLabelText(name), String(name)).toBeTruthy();
    expect(h.rt.tick()).toBeUndefined();
    fireEvent.click(within(setup).getByRole('button', { name: 'Start skirmish' }));
    expect(screen.queryByRole('dialog', { name: 'New skirmish' })).toBeNull();
    expect(h.rt.status().kind).toBe('running');
    const start = Object.values(h.core.getState().ledger.commands).find((c) => c.payload?.capability === 'start-skirmish')!;
    expect(start.origin).toBe('command-card');
    expect((start.payload!.args as { rulesetHash?: string }).rulesetHash).toMatch(/^[0-9a-f]+$/);

    // five seconds of game time through the fake scheduler: syncs at 0, 20 and 40 ticks, a snapshot at tick 0
    play(h, 5);
    expect(h.rt.tick()).toBe(50);
    expect(h.core.engine(domain)!.recorded().map((m) => `${m.kind}${m.tick}`)).toEqual(['sync0', 'snapshot0', 'sync20', 'sync40']);
    expect(h.core.probe.stats()).toMatchObject({ adapterCalls: 0, jobsSubmitted: 0 });

    // HUD: resources and supply, the map, the clock controls
    expect(within(screen.getByTestId('rts-resource-bar')).getByText(new RegExp(resource))).toBeTruthy();
    expect(screen.getByTestId('rts-battlefield').getAttribute('data-ruleset')).toBe(domain);
    expect(screen.getByTestId('rts-controls').getAttribute('data-paused')).toBe('false');

    // select a worker: the card lists its orders with their keys; the keys have no conflict on any page
    const worker = Object.values(h.core.getState().entities).find((e) => e.props.kind === 'unit' && e.props.owner === 0)!;
    act(() => h.vs.set({ selection: [worker.id] }));
    expect(within(screen.getByTestId('cc-move')).getByText(moveKey)).toBeTruthy();
    expect(screen.getByTestId('cc-page:build')).toBeTruthy();
    const dc = window.__dc as unknown as { surfaceKeys(): { id: string; conflict: boolean }[]; rts(): { tick: number; hash: string; players: { resources: Record<string, number> }[] } };
    expect(dc.surfaceKeys().filter((b) => b.conflict)).toEqual([]);

    // an order from the card is stamped with the engine tick and journaled by the dispatcher (no undo: orders are final)
    act(() => void fireEvent.click(screen.getByTestId('cc-stop')));
    const stop = Object.values(h.core.getState().ledger.commands).find((c) => c.payload?.capability === 'stop')!;
    expect(stop.origin).toBe('command-card');
    expect(stop.payload!.tick).toBe(50);
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();

    // the build page lists the buildings with their costs
    act(() => void fireEvent.click(screen.getByTestId('cc-page:build')));
    expect(screen.getAllByTestId(/^cc-build-/).length).toBeGreaterThanOrEqual(7);

    // pause from the HUD: a journaled command; the scheduler keeps asking for frames but no tick runs
    act(() => void fireEvent.click(screen.getByTestId('rts-pause')));
    expect(h.rt.status().paused).toBe(true);
    const before = h.rt.tick();
    play(h, 2);
    expect(h.rt.tick()).toBe(before);
    expect(dc.rts()).toMatchObject({ tick: before });
  });

  it('target orders arm from the card and the hotkey before they have a target (surface check runs with no target)', () => {
    const h = mount(register);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New skirmish' })).getByRole('button', { name: 'Start skirmish' }));
    play(h, 1);
    const worker = Object.values(h.core.getState().entities).find((e) => e.props.kind === 'unit' && e.props.owner === 0)!;
    act(() => h.vs.set({ selection: [worker.id] }));
    const dc = window.__dc as unknown as { armed(): { capability: string } | null; surfaceCard(): { cells: { id: string; reason: string | null }[] } };
    for (const c of ['move', 'attack', 'attack-move', 'harvest', 'repair', 'rally']) {
      const cell = dc.surfaceCard().cells.find((x) => x.id === c);
      if (cell) expect(cell.reason, c).toBeNull();
    }
    expect(screen.getByTestId('cc-move').getAttribute('aria-disabled')).not.toBe('true');
    act(() => void fireEvent.click(screen.getByTestId('cc-move')));
    expect(dc.armed()?.capability).toBe('move');
    act(() => void fireEvent.keyDown(screen.getByTestId('rts-battlefield'), { key: 'Escape' }));
    act(() => void fireEvent.keyDown(screen.getByTestId('rts-battlefield'), { key: moveKey.toLowerCase() }));
    expect(dc.armed()?.capability).toBe('move');
  });

  it('a reload mounts the same game from the journal: same tick, same engine hash, no adapter call', () => {
    const h = mount(register);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New skirmish' })).getByRole('button', { name: 'Start skirmish' }));
    play(h, 7);
    const journal = h.core.probe.journal();
    // what a reload can know: the journal holds a sync every 2 s of game time, so the game comes back at the last one
    const last = h.core.engine(domain)!.recorded().filter((m) => m.kind === 'sync').at(-1)!;
    expect(last.tick).toBe(60);
    cleanup();
    h.rt.detach();
    const reg2 = register();
    const core2 = createCore({ registrations: [reg2], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore(journal as never) });
    rtsHandleOf(reg2)!.runtime.attach(core2);
    const rt2 = rtsHandleOf(reg2)!.runtime;
    expect(rt2.tick()).toBe(last.tick);
    expect(rt2.engineHash()).toBe(last.hash);
    expect(core2.probe.stats().adapterCalls).toBe(0);
    render(<DirectorSurface core={core2} theme="neutral" tick={() => rt2.tick()} />);
    // a game is running, so the setup is not offered again
    expect(screen.queryByRole('dialog', { name: 'New skirmish' })).toBeNull();
    const status: RuntimeStatus = rt2.status();
    expect(status.kind).toBe('running');
  });
});
