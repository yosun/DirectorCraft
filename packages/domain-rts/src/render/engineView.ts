import type { Ruleset } from '../ruleset';
import { isBuildingRemembered, isEntityExploredBy, isEntityVisibleTo, tileFlags } from '../sim/fog';
import { FLAG_EXPLORED, FLAG_VISIBLE, type EngineEvent, type EngineState, type Entity } from '../sim/state';
import { footprintOrigin } from '../sim/map';

/**
 * The only thing the renderer and the panels know about the running game (R4 depends on nothing else but the ruleset).
 * R3 provides an implementation at runtime: it owns the engine, the driver loop, the pause and speed state. All members are
 * reads. Nothing here can change the game; commands go through the core dispatcher, not through this interface.
 *
 * Contract for the implementer:
 *  - `state()` may return the SAME object every call and mutate it in place at each tick (`stepInPlace`). Readers must not keep
 *    an entity object across ticks; they copy the numbers they need.
 *  - `subscribe` listeners run after a batch of ticks has been applied (once per animation frame at most), never inside a tick.
 *  - `subscribeEvents` must deliver every engine event once, in order, BEFORE a sync drains the outbox (`syncInPlace`).
 */
export interface EngineView {
  readonly ruleset: Ruleset;
  /** Current engine state. Read only. */
  state(): EngineState;
  /** Tick of `state()`. */
  tick(): number;
  /**
   * Progress from the current tick toward the next one, 0 (just stepped) to 1 (next step due). The driver accumulator gives
   * it for free. The renderer draws between the previous and the current tick with it, so it must not run ahead of `tick()`.
   */
  alpha(): number;
  /** Called after ticks were applied. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Every engine event once, in order. Returns an unsubscribe function. */
  subscribeEvents(listener: (event: EngineEvent) => void): () => void;
  /** The player slot (0..3) this screen belongs to. -1 for a spectator (everything visible). */
  localPlayer(): number;
  /** Pause and speed as the driver has them. */
  clock(): { readonly paused: boolean; readonly speedPermille: number };
  /** What the local player knows about a tile. */
  tileVisibility(tx: number, ty: number): TileVisibility;
  /** Drawn live, drawn as a remembered building or node, or not drawn at all. */
  entityVisibility(e: Entity): EntityVisibility;
}

export type TileVisibility = 'visible' | 'explored' | 'unexplored';
export type EntityVisibility = 'visible' | 'remembered' | 'hidden';

/**
 * Visibility queries over a state, for an implementer that has nothing special to add (the test fake uses it). A spectator
 * (`player < 0`) sees everything. Teammates share vision (`tileFlags`).
 */
export function simVisibility(getState: () => EngineState, getPlayer: () => number): Pick<EngineView, 'tileVisibility' | 'entityVisibility'> {
  return {
    tileVisibility(tx, ty) {
      const p = getPlayer();
      if (p < 0) return 'visible';
      const f = tileFlags(getState(), p, tx, ty);
      return f & FLAG_VISIBLE ? 'visible' : f & FLAG_EXPLORED ? 'explored' : 'unexplored';
    },
    entityVisibility(e) {
      const p = getPlayer();
      if (p < 0) return 'visible';
      const s = getState();
      if (isEntityVisibleTo(s, p, e)) return 'visible';
      // A building stays on the map as the player last saw it (the engine's seen list; the renderer draws that record, not the live entity).
      // A neutral node stays once its ground is explored. Units, projectiles and corpses do not.
      if (e.kind === 'building') return isBuildingRemembered(s, p, e.id) ? 'remembered' : 'hidden';
      if (e.kind === 'resource' && isEntityExploredBy(s, p, e)) return 'remembered';
      return 'hidden';
    },
  };
}

/** Relation of an owner to the local player. */
export function relationOf(state: Pick<EngineState, 'players'>, local: number, owner: number): 'own' | 'ally' | 'enemy' | 'neutral' {
  if (owner < 0) return 'neutral';
  if (owner === local) return 'own';
  const a = state.players[local];
  const b = state.players[owner];
  if (a && b && a.team === b.team) return 'ally';
  return 'enemy';
}

/** The tile an entity stands on (centre tile for footprints). */
export const entityFootprint = (e: Entity): { tx: number; ty: number; w: number; h: number } => {
  if (e.fw > 0 && e.fh > 0) {
    const o = footprintOrigin(e);
    return { tx: o.tx, ty: o.ty, w: e.fw, h: e.fh };
  }
  return { tx: Math.floor(e.x / 1000), ty: Math.floor(e.y / 1000), w: 1, h: 1 };
};
