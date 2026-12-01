import { FLAG_EXPLORED, FLAG_VISIBLE, type EngineState } from '../sim/state';
import { BASE_TILE_PX, screenToWorld, type CameraState, type MapSize, type Size } from './camera';
import { toCss, type RGB } from './color';
import type { CanvasLike, Ctx2D } from './canvasTypes';

/** Darkness (0..255) of a tile the player has explored but cannot see now, and of a tile never explored. */
export const FOG_EXPLORED_ALPHA = 140;
export const FOG_UNEXPLORED_ALPHA = 255;

/**
 * Target darkness per tile for `player`: 0 visible, `FOG_EXPLORED_ALPHA` explored, 255 unexplored. Allies share vision. A
 * spectator (`player < 0`) sees the whole map. `out` must hold w * h bytes.
 */
export function computeFogMask(state: Pick<EngineState, 'tiles' | 'players'>, player: number, out: Uint8Array): void {
  const t = state.tiles;
  const n = t.w * t.h;
  if (player < 0) {
    out.fill(0, 0, n);
    return;
  }
  const team = state.players[player]?.team;
  const sources: Uint8Array[] = [];
  for (let p = 0; p < t.flags.length; p++) if (p === player || (team !== undefined && state.players[p]?.team === team)) sources.push(t.flags[p] as Uint8Array);
  for (let i = 0; i < n; i++) {
    let f = 0;
    for (let s = 0; s < sources.length; s++) f |= (sources[s] as Uint8Array)[i] as number;
    out[i] = f & FLAG_VISIBLE ? 0 : f & FLAG_EXPLORED ? FOG_EXPLORED_ALPHA : FOG_UNEXPLORED_ALPHA;
  }
}

/**
 * Moves the drawn darkness toward the target a little each frame, so the edge of vision fades instead of popping. With
 * `instant` (reduced motion, first frame, a new game) it jumps. Returns true when anything changed.
 */
export function smoothMask(current: Uint8Array, target: Uint8Array, n: number, maxStep: number, instant: boolean): boolean {
  let changed = false;
  for (let i = 0; i < n; i++) {
    const c = current[i] as number;
    const g = target[i] as number;
    if (c === g) continue;
    changed = true;
    current[i] = instant ? g : g > c ? Math.min(g, c + maxStep) : Math.max(g, c - maxStep);
  }
  return changed;
}

/** Tile alpha at a world point with bilinear blending, as the smooth draw shows it. */
export function maskAt(mask: Uint8Array, w: number, h: number, wx: number, wy: number): number {
  const fx = Math.min(w - 1, Math.max(0, wx - 0.5));
  const fy = Math.min(h - 1, Math.max(0, wy - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = (mask[y0 * w + x0] as number) * (1 - tx) + (mask[y0 * w + x1] as number) * tx;
  const b = (mask[y1 * w + x0] as number) * (1 - tx) + (mask[y1 * w + x1] as number) * tx;
  return a * (1 - ty) + b * ty;
}

/**
 * One pixel per tile on an offscreen canvas; the shroud colour is the theme background and only alpha varies. Drawing it
 * scaled with smoothing on gives soft edges at no per-tile cost.
 */
export class FogLayer {
  private readonly canvas: CanvasLike;
  private readonly g: Ctx2D;
  private image: { data: Uint8ClampedArray } | null = null;
  private colourKey = '';
  private dirty = true;

  constructor(
    readonly map: MapSize,
    createCanvas: (w: number, h: number) => CanvasLike,
  ) {
    this.canvas = createCanvas(map.w, map.h);
    this.g = this.canvas.getContext('2d') as Ctx2D;
  }

  /** Writes the mask into the pixels. Call only when the mask or the colour changed. */
  paint(mask: Uint8Array, shroud: RGB): void {
    const key = toCss(shroud);
    if (!this.image) this.image = this.g.createImageData(this.map.w, this.map.h) as { data: Uint8ClampedArray };
    const d = this.image.data;
    const n = this.map.w * this.map.h;
    for (let i = 0; i < n; i++) {
      d[i * 4] = shroud[0];
      d[i * 4 + 1] = shroud[1];
      d[i * 4 + 2] = shroud[2];
      d[i * 4 + 3] = mask[i] as number;
    }
    this.g.putImageData(this.image as unknown as ImageData, 0, 0);
    this.colourKey = key;
    this.dirty = false;
  }

  get needsPaint(): boolean {
    return this.dirty;
  }
  invalidate(): void {
    this.dirty = true;
  }
  get colour(): string {
    return this.colourKey;
  }

  /** Draws the part of the map on screen. */
  draw(ctx: Ctx2D, cam: CameraState, size: Size): void {
    const a = screenToWorld(cam, size, 0, 0);
    const b = screenToWorld(cam, size, size.w, size.h);
    const x0 = Math.max(0, Math.floor(a.x) - 1);
    const y0 = Math.max(0, Math.floor(a.y) - 1);
    const x1 = Math.min(this.map.w, Math.ceil(b.x) + 1);
    const y1 = Math.min(this.map.h, Math.ceil(b.y) + 1);
    if (x1 <= x0 || y1 <= y0) return;
    const t = BASE_TILE_PX * cam.zoom;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.canvas as unknown as CanvasImageSource, x0, y0, x1 - x0, y1 - y0, (x0 - cam.x) * t + size.w / 2, (y0 - cam.y) * t + size.h / 2, (x1 - x0) * t, (y1 - y0) * t);
  }
}
