import type { EngineState } from '../sim/state';

/** A jump longer than this (tiles) between two ticks is a teleport or a spawn, not motion: it is not tweened. */
export const MAX_TWEEN_TILES = 3;

export interface Pos {
  x: number;
  y: number;
}

/**
 * Draws between sim ticks. The engine steps at 10 ticks per second; the screen refreshes at 60 Hz. At each new tick the
 * positions of the moving entities are remembered, and a draw at `alpha` (0..1 through the current tick) sits between the
 * positions of the previous tick and the current one. The picture runs one tick behind the sim, which is the price of smooth
 * motion without guessing the future.
 *
 * Read-only over the state: it copies numbers and keeps no entity object.
 */
export class Interpolator {
  private prev = new Map<number, Pos>();
  private cur = new Map<number, Pos>();
  private tick = -1;

  /** Call once per frame with the live state. Returns true when the tick changed since the last call. */
  update(state: Pick<EngineState, 'tick' | 'entities'>): boolean {
    if (state.tick === this.tick) return false;
    const next = this.prev;
    this.prev = this.cur;
    this.cur = next;
    next.clear();
    for (const k in state.entities) {
      const e = state.entities[k];
      if (e && (e.kind === 'unit' || e.kind === 'projectile')) next.set(e.id, { x: e.x / 1000, y: e.y / 1000 });
    }
    this.tick = state.tick;
    return true;
  }

  /** World position (tiles) of an entity at `alpha` between the previous tick and the current one. */
  pos(e: { id: number; x: number; y: number }, alpha: number, out: Pos = { x: 0, y: 0 }): Pos {
    const cx = e.x / 1000;
    const cy = e.y / 1000;
    const p = this.prev.get(e.id);
    if (!p || alpha >= 1) {
      out.x = cx;
      out.y = cy;
      return out;
    }
    const dx = cx - p.x;
    const dy = cy - p.y;
    if (dx * dx + dy * dy > MAX_TWEEN_TILES * MAX_TWEEN_TILES) {
      out.x = cx;
      out.y = cy;
      return out;
    }
    const a = alpha <= 0 ? 0 : alpha;
    out.x = p.x + dx * a;
    out.y = p.y + dy * a;
    return out;
  }

  /** Forget everything (new game, restore). */
  reset(): void {
    this.prev.clear();
    this.cur.clear();
    this.tick = -1;
  }
}
