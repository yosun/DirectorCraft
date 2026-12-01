import { getRuleset, type Ruleset, type RulesetId } from '../ruleset';
import { createEngine, stepInPlace, syncInPlace } from '../sim/engine';
import type { EngineCommand, EngineEvent, EngineSetupInput, EngineState } from '../sim/state';
import { simVisibility, type EngineView } from './engineView';

/**
 * A real R1 engine behind the `EngineView` interface, for tests and the perf harness. Not used at runtime: R3 provides the
 * runtime view. `step` runs real ticks (`stepInPlace`), so positions, fog and events are what the sim produces.
 */
export interface FakeEngineView extends EngineView {
  /** Runs `n` real ticks. `commands` may be a function of the state, called before each tick, to stamp the tick. */
  step(n?: number, commands?: readonly EngineCommand[] | ((state: EngineState) => readonly EngineCommand[])): void;
  setAlpha(alpha: number): void;
  setLocalPlayer(player: number): void;
  setClock(c: { paused: boolean; speedPermille: number }): void;
  /** Delivers any undelivered events, then drains the outbox like the host does every two seconds. */
  syncNow(): void;
}

export interface FakeEngineOptions {
  readonly ruleset?: RulesetId | Ruleset;
  readonly seed?: number;
  readonly mapSize?: number;
  readonly players?: number;
  readonly workers?: number;
  readonly localPlayer?: number;
  /** Replace the generated setup (for example to start from a restored state). */
  readonly state?: EngineState;
}

export function createFakeEngineView(opts: FakeEngineOptions = {}): FakeEngineView {
  const ruleset = typeof opts.ruleset === 'object' ? opts.ruleset : getRuleset(opts.ruleset ?? 'rts-fantasy');
  const n = opts.players ?? 2;
  const setup: EngineSetupInput = {
    seed: opts.seed ?? 7,
    mapSize: opts.mapSize ?? 64,
    startingWorkers: opts.workers ?? 4,
    players: Array.from({ length: n }, (_, i) => ({
      name: `Player ${i + 1}`,
      faction: (ruleset.factions[i % ruleset.factions.length] as { id: string }).id,
      team: i,
      controller: i === 0 ? ('human' as const) : ('ai' as const),
      aiLevel: null,
    })),
  };
  const state = opts.state ?? createEngine(ruleset, setup);
  let local = opts.localPlayer ?? 0;
  let alpha = 0;
  let clock = { paused: false, speedPermille: 1000 };
  let delivered = 0;
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(e: EngineEvent) => void>();

  const deliver = (): void => {
    if (state.events.length < delivered) delivered = 0;
    for (; delivered < state.events.length; delivered++) for (const l of eventListeners) l(state.events[delivered] as EngineEvent);
  };

  const view: FakeEngineView = {
    ruleset,
    state: () => state,
    tick: () => state.tick,
    alpha: () => alpha,
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    subscribeEvents(l) {
      eventListeners.add(l);
      return () => void eventListeners.delete(l);
    },
    localPlayer: () => local,
    clock: () => clock,
    ...simVisibility(
      () => state,
      () => local,
    ),
    step(count = 1, commands) {
      for (let i = 0; i < count; i++) {
        const cmds = typeof commands === 'function' ? commands(state) : (commands ?? []);
        stepInPlace(state, cmds);
        deliver();
      }
      for (const l of listeners) l();
    },
    setAlpha(a) {
      alpha = Math.max(0, Math.min(1, a));
    },
    setLocalPlayer(p) {
      local = p;
    },
    setClock(c) {
      clock = c;
    },
    syncNow() {
      deliver();
      syncInPlace(state);
      delivered = 0;
    },
  };
  return view;
}
