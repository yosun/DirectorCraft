import { FOG_EXPLORED_ALPHA } from '../render/fog';
import { fromHsl, hash2, mix, shade, type RGB } from '../render/color';
import type { RtsTokens } from '../render/tokens';
import type { MapSize } from '../render/camera';

/**
 * Pixel painter of the 3D fog texture. It is the paint logic of the 2D `FogLayer` (render/fog.ts: blurred tile mask, smooth
 * blend between tile centres, ragged cloud edge from noise, plateaus kept exact, rim glow on the slope) writing straight into an
 * RGBA byte array, so it needs no canvas and can be tested in node. The slow drifting mottle of the never-seen ground is not
 * painted here: the shader animates it from `buildMottle`.
 */

/**
 * The colour of the unseen in 3D: a near-black cool navy in every theme (fog is darkness, never brown smoke). The theme only
 * nudges it: a touch of the background's own darkness keeps it from going dead blue next to a warm UI.
 */
export const fogShroud3d = (tk: Pick<RtsTokens, 'bg'>): RGB => mix(fromHsl(226, 0.5, 0.05), shade(tk.bg, -0.95), 0.2);
/** The faint light along the edge of what the player sees: cool, from the sky side of the palette, a hint of the accent. */
export const fogRim3d = (tk: Pick<RtsTokens, 'accent'>): RGB => mix(fromHsl(208, 0.6, 0.6), tk.accent, 0.12);

/** Pixels per tile of the fog texture (same rule as the 2D layer: the texture stays near 200k pixels on any map). */
export const fogDetail3d = (map: MapSize): number => Math.max(2, Math.min(6, Math.floor(Math.sqrt(200_000 / Math.max(1, map.w * map.h)))));

export const smooth01 = (lo: number, hi: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/** Smooth value noise on a lattice of `cell` pixels. With `period` (lattice cells) it repeats, so it tiles. */
export function valueNoise(px: number, py: number, cell: number, salt: number, period = 0): number {
  const fx = px / cell;
  const fy = py / cell;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = smooth01(0, 1, fx - x0);
  const ty = smooth01(0, 1, fy - y0);
  const wrap = (v: number): number => (period > 0 ? ((v % period) + period) % period : v);
  const ax = wrap(x0) + salt;
  const bx = wrap(x0 + 1) + salt;
  const ay = wrap(y0);
  const by = wrap(y0 + 1);
  const a = hash2(ax, ay);
  const b = hash2(bx, ay);
  const c = hash2(ax, by);
  const d = hash2(bx, by);
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

/** A square, seamlessly tiling grey noise texture (one byte per pixel) for the drifting mottle. */
export function buildMottle(size: number): Uint8Array {
  const out = new Uint8Array(size * size);
  const cellA = size / 8;
  const cellB = size / 20;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const v = valueNoise(x, y, cellA, 303, 8) * 0.62 + valueNoise(x, y, cellB, 509, 20) * 0.38;
      out[y * size + x] = Math.round(Math.min(1, Math.max(0, v)) * 255);
    }
  return out;
}

/** Rounds the stair-steps of a tile vision circle: two passes of a 3x3 binomial blur. Same as the 2D layer. */
export function blurMask(src: Uint8Array, w: number, h: number, tmp: Float32Array, out: Float32Array, passes = 2): void {
  for (let pass = 0; pass < passes; pass++) {
    const from = pass === 0 ? null : out;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const xl = x > 0 ? x - 1 : x;
        const xr = x < w - 1 ? x + 1 : x;
        const i = y * w;
        tmp[i + x] = from ? ((from[i + xl] as number) + 2 * (from[i + x] as number) + (from[i + xr] as number)) / 4 : ((src[i + xl] as number) + 2 * (src[i + x] as number) + (src[i + xr] as number)) / 4;
      }
    for (let y = 0; y < h; y++) {
      const yu = y > 0 ? y - 1 : y;
      const yd = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) out[y * w + x] = ((tmp[yu * w + x] as number) + 2 * (tmp[y * w + x] as number) + (tmp[yd * w + x] as number)) / 4;
    }
  }
}

/**
 * Narrows each slope of the blurred mask (visible to remembered, remembered to never seen) to about half its width, keeping the
 * round contour the two blur passes give and the plateau values exact. `lo` is the remembered level (0..1).
 */
export function tighten(a: number, lo: number): number {
  if (a <= lo) return smooth01(0.3, 0.7, a / lo) * lo;
  return lo + smooth01(0.3, 0.7, (a - lo) / (1 - lo)) * (1 - lo);
}

/** How much the noise roughens the slope of the vision edge (the 2D layer uses 0.6: ragged; 3D wants a clean, soft boundary). */
const EDGE_ROUGH = 0.22;
/** Strength of the cool rim light on the slope (0..1 of the way from the shroud to the rim colour). */
const RIM_GLOW = 0.3;

export class FogPainter {
  readonly ss: number;
  readonly width: number;
  readonly height: number;
  /** RGBA, row 0 = world y 0 (no flip), straight (not premultiplied) alpha. */
  readonly pixels: Uint8Array;
  private readonly edgeNoise: Float32Array;
  private readonly tmp: Float32Array;
  private readonly soft: Float32Array;
  private readonly x0: Int32Array;
  private readonly x1: Int32Array;
  private readonly wx: Float32Array;

  constructor(readonly map: MapSize) {
    const { w, h } = map;
    const ss = (this.ss = fogDetail3d(map));
    const W = (this.width = w * ss);
    const H = (this.height = h * ss);
    this.pixels = new Uint8Array(W * H * 4);
    const edge = (this.edgeNoise = new Float32Array(W * H));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) edge[y * W + x] = valueNoise(x, y, ss * 2.6, 11) * 0.7 + valueNoise(x, y, ss * 1.5, 97) * 0.3;
    this.tmp = new Float32Array(w * h);
    this.soft = new Float32Array(w * h);
    this.x0 = new Int32Array(W);
    this.x1 = new Int32Array(W);
    this.wx = new Float32Array(W);
    for (let px = 0; px < W; px++) {
      const f = Math.min(w - 1, Math.max(0, (px + 0.5) / ss - 0.5));
      this.x0[px] = Math.floor(f);
      this.x1[px] = Math.min(w - 1, this.x0[px]! + 1);
      this.wx[px] = f - this.x0[px]!;
    }
  }

  /** Writes the mask (0 visible .. 255 never seen, one byte per tile) into `pixels`. */
  paint(mask: Uint8Array, shroud: RGB, rim: RGB): void {
    const { w, h } = this.map;
    const ss = this.ss;
    const W = this.width;
    const H = this.height;
    const d = this.pixels;
    const edgeN = this.edgeNoise;
    blurMask(mask, w, h, this.tmp, this.soft, 5);
    const m = this.soft;
    const x0 = this.x0;
    const x1 = this.x1;
    const wxs = this.wx;
    const lo = FOG_EXPLORED_ALPHA / 255;
    const sr = Math.round(shroud[0]);
    const sg = Math.round(shroud[1]);
    const sb = Math.round(shroud[2]);
    for (let py = 0; py < H; py++) {
      const f = Math.min(h - 1, Math.max(0, (py + 0.5) / ss - 0.5));
      const y0 = Math.floor(f);
      const y1 = Math.min(h - 1, y0 + 1);
      const wy = f - y0;
      for (let px = 0; px < W; px++) {
        const a00 = m[y0 * w + x0[px]!] as number;
        const a10 = m[y0 * w + x1[px]!] as number;
        const a01 = m[y1 * w + x0[px]!] as number;
        const a11 = m[y1 * w + x1[px]!] as number;
        const tx = wxs[px] as number;
        const top = a00 + (a10 - a00) * tx;
        const bot = a01 + (a11 - a01) * tx;
        const a = tighten((top + (bot - top) * wy) / 255, lo);
        const o = (py * W + px) * 4;
        if (a <= 0.004) {
          // clear: keep the shroud colour under a zero alpha so linear filtering does not pull black into the glow
          d[o] = sr;
          d[o + 1] = sg;
          d[o + 2] = sb;
          d[o + 3] = 0;
          continue;
        }
        // 0 on a plateau (visible, explored, never seen), 1 mid-slope: the noise and the glow live on the slope only
        const edge = Math.min(1, 4 * Math.min(a, Math.abs(a - lo), 1 - a));
        const alpha = Math.min(1, Math.max(0, a + ((edgeN[py * W + px] as number) - 0.5) * EDGE_ROUGH * edge));
        const glow = Math.max(0, 1 - Math.abs(alpha - 0.3) / 0.22) * edge * RIM_GLOW;
        d[o] = Math.min(255, shroud[0] * (1 - glow) + rim[0] * glow);
        d[o + 1] = Math.min(255, shroud[1] * (1 - glow) + rim[1] * glow);
        d[o + 2] = Math.min(255, shroud[2] * (1 - glow) + rim[2] * glow);
        d[o + 3] = Math.round(Math.min(1, alpha + glow * 0.05) * 255);
      }
    }
  }
}
