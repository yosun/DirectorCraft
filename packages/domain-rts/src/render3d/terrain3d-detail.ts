import { hash2 } from '../render/color';

/**
 * The tileable ground detail texture, painted once from hashes (no random, no canvas, no network). Four channels, each a pattern
 * the terrain shader blends in by the ground look at the fragment:
 *  R  grass: fine speckle and short blade streaks
 *  G  grain: dirt, sand and regolith grain
 *  B  cracks: thin dark lines (rock, dry ground, panel wear)
 *  A  ripples: soft wavy bands (sand ripples)
 * Every channel wraps at the texture edge, so it repeats without a seam.
 */
export const DETAIL_SIZE = 256;

/** Smooth noise on a lattice of `period` cells that wraps at the edge (value noise, smoothstep eased). */
export function periodicNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const w = (n: number): number => ((n % period) + period) % period;
  const a = hash2(w(x0) + seed * 131, w(y0) + seed * 17);
  const b = hash2(w(x0 + 1) + seed * 131, w(y0) + seed * 17);
  const c = hash2(w(x0) + seed * 131, w(y0 + 1) + seed * 17);
  const d = hash2(w(x0 + 1) + seed * 131, w(y0 + 1) + seed * 17);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** RGBA bytes of the detail texture, `size` x `size`. Mid grey (128) means "no change" in every channel except the cracks. */
export function paintDetail(size: number = DETAIL_SIZE): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      // grass: fine speckle plus blades (noise stretched along y, two octaves)
      const speck = periodicNoise(u, v, 64, 1) * 0.5 + periodicNoise(u, v, 128, 2) * 0.5;
      const blades = periodicNoise(u, v, 48, 3) * 0.55 + periodicNoise(u, v, 96, 4) * 0.45;
      const grass = Math.max(0, Math.min(1, speck * 0.55 + smooth(0.42, 0.7, blades) * 0.55));
      // grain: pebbly, two octaves with a sharp threshold on the coarse one
      const grain = Math.max(0, Math.min(1, periodicNoise(u, v, 96, 5) * 0.6 + smooth(0.55, 0.75, periodicNoise(u, v, 32, 6)) * 0.4));
      // cracks: lines where a low-frequency noise crosses 0.5, bent by a second one
      const warp = (periodicNoise(u, v, 8, 7) - 0.5) * 0.35;
      const c1 = Math.abs(periodicNoise(u + warp * 0.2, v + warp * 0.2, 10, 8) - 0.5);
      const c2 = Math.abs(periodicNoise(u - warp * 0.2, v + warp * 0.1, 20, 9) - 0.5);
      const crack = Math.max(1 - smooth(0.0, 0.035, c1), (1 - smooth(0.0, 0.03, c2)) * 0.6);
      // ripples: bands along a slanted axis, bent by noise
      const bend = periodicNoise(u, v, 8, 10) * 2;
      const ripple = 0.5 + 0.5 * Math.sin((u * 8 + v * 3 + bend) * Math.PI * 2);
      const o = (j * size + i) * 4;
      out[o] = Math.round(grass * 255);
      out[o + 1] = Math.round(grain * 255);
      out[o + 2] = Math.round(crack * 255);
      out[o + 3] = Math.round((ripple * 0.7 + periodicNoise(u, v, 64, 11) * 0.3) * 255);
    }
  return out;
}
