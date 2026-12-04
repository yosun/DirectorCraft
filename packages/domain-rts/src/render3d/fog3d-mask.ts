import { computeFogMask, smoothMask } from '../render/fog';
import type { EngineState } from '../sim/state';

/** The fog texture is hundreds of thousands of pixels: while the edge fades, repaint it at most about 30 times a second. */
export const FOG_REPAINT_MS = 32;
/** Time the drawn darkness takes to follow the mask (the same as the 2D layer). */
const FADE_MS = 250;

export interface RepaintInput {
  /** The painter was never run, or was invalidated. */
  readonly needsPaint: boolean;
  /** The shroud or rim colour changed (a theme switch). */
  readonly colourChanged: boolean;
  /** The drawn mask moved since the last paint. */
  readonly dirty: boolean;
  readonly reduced: boolean;
  readonly now: number;
  readonly paintedAt: number;
}

/** Pure repaint decision: at once for a first paint, a new colour or reduced motion (no fade, so no throttle); otherwise at ~30 Hz. */
export const repaintDue = (i: RepaintInput): boolean => i.needsPaint || i.colourChanged || (i.dirty && (i.reduced || i.now - i.paintedAt >= FOG_REPAINT_MS));

/**
 * The darkness per tile as drawn: the target from the engine's visibility flags (recomputed once per tick) and the current
 * value that walks toward it. Spectators see the whole map. A new map size or a tick that goes backwards (a new game, a load)
 * snaps at once.
 */
export class FogMaskState {
  w = 0;
  h = 0;
  target = new Uint8Array(0);
  current = new Uint8Array(0);
  tick = -1;
  dirty = false;
  paintedAt = -Infinity;
  colourKey = '';
  needsPaint = true;

  /** Returns true when the drawn mask changed. */
  update(state: Pick<EngineState, 'tiles' | 'players' | 'tick'>, player: number, dtMs: number, reduced: boolean): boolean {
    const { w, h } = state.tiles;
    let first = false;
    if (w !== this.w || h !== this.h) {
      this.w = w;
      this.h = h;
      this.target = new Uint8Array(w * h);
      this.current = new Uint8Array(w * h).fill(255);
      this.tick = -1;
      this.needsPaint = true;
    }
    if (this.tick < 0 || state.tick < this.tick) first = true;
    if (state.tick !== this.tick) {
      computeFogMask(state, player, this.target);
      this.tick = state.tick;
    }
    const step = Math.max(1, Math.round((255 * Math.min(100, Math.max(0, dtMs))) / FADE_MS));
    const changed = smoothMask(this.current, this.target, w * h, step, reduced || first);
    if (changed) this.dirty = true;
    return changed;
  }

  /** True when the texture should be repainted now. Call `painted` right after painting. */
  due(colourKey: string, reduced: boolean, now: number): boolean {
    return repaintDue({ needsPaint: this.needsPaint, colourChanged: this.colourKey !== colourKey, dirty: this.dirty, reduced, now, paintedAt: this.paintedAt });
  }

  painted(colourKey: string, now: number): void {
    this.colourKey = colourKey;
    this.paintedAt = now;
    this.dirty = false;
    this.needsPaint = false;
  }

  invalidate(): void {
    this.needsPaint = true;
  }
}
