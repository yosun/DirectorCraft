import { FLAG_EXPLORED, FLAG_VISIBLE, type EngineState } from '../sim/state';
import { BASE_TILE_PX, screenToWorld, type CameraState, type MapSize, type Size } from './camera';
import { hash2, mix, shade, toCss, type RGB } from './color';
import type { RtsTokens } from './tokens';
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
 * The colour of the unseen, derived from the theme but always dark: fog is darkness, so a light theme must not turn it into
 * pale smoke. A touch of the accent keeps it from going dead grey.
 */
export const fogShroud = (tk: Pick<RtsTokens, 'bg' | 'accent'>): RGB => shade(mix(tk.bg, tk.accent, 0.3), -0.9);
/** The glow along the edge of what the player can see. */
export const fogRim = (tk: Pick<RtsTokens, 'bg' | 'accent'>): RGB => shade(tk.accent, 0.25);

/** Pixels per tile of the fog texture, chosen so the texture stays near 200k pixels on any map size. */
export const fogDetail = (map: MapSize): number => Math.max(2, Math.min(6, Math.floor(Math.sqrt(200_000 / Math.max(1, map.w * map.h)))));

const smooth01 = (lo: number, hi: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/** Smooth value noise on a lattice of `cell` pixels, 0..1. */
function valueNoise(px: number, py: number, cell: number, salt: number): number {
  const fx = px / cell;
  const fy = py / cell;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = smooth01(0, 1, fx - x0);
  const ty = smooth01(0, 1, fy - y0);
  const a = hash2(x0 + salt, y0);
  const b = hash2(x0 + 1 + salt, y0);
  const c = hash2(x0 + salt, y0 + 1);
  const d = hash2(x0 + 1 + salt, y0 + 1);
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

/**
 * Rounds the stair-steps of a tile-based vision circle: two passes of a 3x3 binomial blur over the tile mask. Plateaus of a
 * few tiles keep their exact value; only the boundary moves.
 */
function blurMask(src: Uint8Array, w: number, h: number, tmp: Float32Array, out: Float32Array): void {
  for (let pass = 0; pass < 2; pass++) {
    const from = pass === 0 ? null : out;
    // horizontal into tmp
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const xl = x > 0 ? x - 1 : x;
        const xr = x < w - 1 ? x + 1 : x;
        const i = y * w;
        tmp[i + x] = from ? ((from[i + xl] as number) + 2 * (from[i + x] as number) + (from[i + xr] as number)) / 4 : ((src[i + xl] as number) + 2 * (src[i + x] as number) + (src[i + xr] as number)) / 4;
      }
    // vertical into out
    for (let y = 0; y < h; y++) {
      const yu = y > 0 ? y - 1 : y;
      const yd = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) out[y * w + x] = ((tmp[yu * w + x] as number) + 2 * (tmp[y * w + x] as number) + (tmp[yd * w + x] as number)) / 4;
    }
  }
}

/**
 * The fog as an offscreen texture of `fogDetail` pixels per tile. Per pixel: the tile darkness is blended smoothly between
 * tile centres, then the blend is roughened with noise near the edge of vision so the boundary reads as drifting cloud and
 * not as a blurred grid. Never-seen ground is near black with a slow mottle; remembered ground is a cool dim; the line between
 * seen and unseen carries a faint glow. The shroud and rim colours come from the theme; only the alpha follows the mask.
 */
export class FogLayer {
  private readonly canvas: CanvasLike;
  private readonly g: Ctx2D;
  private readonly ss: number;
  private image: { data: Uint8ClampedArray } | null = null;
  private colourKey = '';
  private dirty = true;
  /** Per-pixel noise, built once: x = edge roughening, y = mottle. */
  private edgeNoise: Float32Array | null = null;
  private mottle: Float32Array | null = null;
  private tmp: Float32Array | null = null;
  private soft: Float32Array | null = null;

  constructor(
    readonly map: MapSize,
    createCanvas: (w: number, h: number) => CanvasLike,
  ) {
    this.ss = fogDetail(map);
    this.canvas = createCanvas(map.w * this.ss, map.h * this.ss);
    this.g = this.canvas.getContext('2d') as Ctx2D;
  }

  private buildNoise(): void {
    const W = this.map.w * this.ss;
    const H = this.map.h * this.ss;
    const edge = new Float32Array(W * H);
    const mot = new Float32Array(W * H);
    const ss = this.ss;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        // lattice cells are in tiles, so the cloud size does not change with the detail level
        edge[y * W + x] = valueNoise(x, y, ss * 1.4, 11) * 0.65 + valueNoise(x, y, ss * 0.6, 97) * 0.35;
        mot[y * W + x] = valueNoise(x, y, ss * 5, 303) * 0.6 + valueNoise(x, y, ss * 2.2, 509) * 0.4;
      }
    this.edgeNoise = edge;
    this.mottle = mot;
  }

  /** Writes the mask into the pixels. Call only when the mask or the colour changed. */
  paint(mask: Uint8Array, shroud: RGB, rim: RGB = shroud): void {
    const key = toCss(shroud) + toCss(rim);
    const { w, h } = this.map;
    const ss = this.ss;
    const W = w * ss;
    const H = h * ss;
    if (!this.image) this.image = this.g.createImageData(W, H) as { data: Uint8ClampedArray };
    if (!this.edgeNoise) this.buildNoise();
    const edgeN = this.edgeNoise as Float32Array;
    const mot = this.mottle as Float32Array;
    const d = this.image.data;
    this.tmp ??= new Float32Array(w * h);
    this.soft ??= new Float32Array(w * h);
    blurMask(mask, w, h, this.tmp, this.soft);
    const m = this.soft;
    // bilinear tap tables per pixel column and row
    const x0 = new Int32Array(W);
    const x1 = new Int32Array(W);
    const wx = new Float32Array(W);
    for (let px = 0; px < W; px++) {
      const f = Math.min(w - 1, Math.max(0, (px + 0.5) / ss - 0.5));
      x0[px] = Math.floor(f);
      x1[px] = Math.min(w - 1, (x0[px] as number) + 1);
      wx[px] = smooth01(0.2, 0.8, f - (x0[px] as number));
    }
    const lo = FOG_EXPLORED_ALPHA / 255;
    for (let py = 0; py < H; py++) {
      const f = Math.min(h - 1, Math.max(0, (py + 0.5) / ss - 0.5));
      const y0 = Math.floor(f);
      const y1 = Math.min(h - 1, y0 + 1);
      const wy = smooth01(0.2, 0.8, f - y0);
      for (let px = 0; px < W; px++) {
        const a00 = m[y0 * w + (x0[px] as number)] as number;
        const a10 = m[y0 * w + (x1[px] as number)] as number;
        const a01 = m[y1 * w + (x0[px] as number)] as number;
        const a11 = m[y1 * w + (x1[px] as number)] as number;
        const tx = wx[px] as number;
        const top = a00 + (a10 - a00) * tx;
        const bot = a01 + (a11 - a01) * tx;
        const a = (top + (bot - top) * wy) / 255;
        const o = (py * W + px) * 4;
        if (a <= 0.004) {
          d[o + 3] = 0;
          continue;
        }
        const i = py * W + px;
        // how close this pixel is to an edge between visible and not: 0 on a plateau (0, explored, never seen), 1 mid-slope
        const edge = Math.min(1, 4 * Math.min(a, Math.abs(a - lo), 1 - a));
        // roughen only the slope, so the plateaus (140 explored, 255 never seen) stay exact
        const alpha = Math.min(1, Math.max(0, a + ((edgeN[i] as number) - 0.5) * 0.6 * edge));
        const unseen = smooth01(lo, 1, a);
        const mt = 0.78 + 0.44 * (mot[i] as number);
        const k = 1 + unseen * (mt - 1) * 0.35;
        // a thin glow where the fog meets what the player sees
        const glow = Math.max(0, 1 - Math.abs(alpha - 0.3) / 0.22) * edge;
        d[o] = Math.min(255, shroud[0] * k * (1 - glow * 0.5) + rim[0] * glow * 0.5);
        d[o + 1] = Math.min(255, shroud[1] * k * (1 - glow * 0.5) + rim[1] * glow * 0.5);
        d[o + 2] = Math.min(255, shroud[2] * k * (1 - glow * 0.5) + rim[2] * glow * 0.5);
        d[o + 3] = Math.round(Math.min(1, alpha + glow * 0.12) * 255);
      }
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
    const ss = this.ss;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.canvas as unknown as CanvasImageSource, x0 * ss, y0 * ss, (x1 - x0) * ss, (y1 - y0) * ss, (x0 - cam.x) * t + size.w / 2, (y0 - cam.y) * t + size.h / 2, (x1 - x0) * t, (y1 - y0) * t);
  }
}
