import type { Ruleset } from '../ruleset/schema';
import type { EngineState } from '../sim/state';
import { fromHsl, hash2, mix, shade, toHsl, type RGB } from '../render/color';
import { styleOfRuleset } from '../render/placeholderArt';
import { CHUNK, chunkChecksum, terrainColour, terrainLook, type TerrainLook } from '../render/terrain';
import type { RtsTokens } from '../render/tokens';

/**
 * Pure part of the 3D terrain: the height field, the per-vertex colour (smooth blend between looks, detail noise, baked ambient
 * occlusion) and the chunk bookkeeping. Nothing here touches three.js or the DOM, so it is unit tested directly.
 *
 * The ground is a grid of vertices, GRID per tile in each direction (vertex (i, j) sits at world (i / GRID, j / GRID)). Tile data
 * is read at the tile CENTRES and blended bilinearly, so a plateau is flat on top and slopes down over about one tile.
 */

/** Vertices per tile along one axis. */
export const GRID = 2;
/** World height of the water surface (tiles). Ground below it is under water. */
export const WATER_Y = -0.06;

export { CHUNK, chunkChecksum };

// ------------------------------------------------------------------------------------------------------------------ looks
const HEIGHT: Record<TerrainLook, number> = { open: 0, dirt: 0, road: 0, overlay: 0, forest: 0.02, high: 0.5, cliff: 0.95, chasm: -0.9, shallow: -0.25, deep: -0.75 };
const AMP: Record<TerrainLook, number> = { open: 0.07, dirt: 0.05, road: 0.012, overlay: 0.07, forest: 0.05, high: 0.06, cliff: 0.3, chasm: 0.1, shallow: 0.02, deep: 0.02 };

/** Base height of a tile from its look and elevation (tiles). */
export function lookHeight(look: TerrainLook, elevation: number): number {
  if (look === 'high') return 0.5 * Math.max(1, elevation);
  if (look === 'cliff') return 0.55 * Math.max(1, elevation) + 0.4;
  return HEIGHT[look];
}

export const isWaterLook = (l: TerrainLook): boolean => l === 'shallow' || l === 'deep';

/** Colours the ground paints with, all derived from the theme tokens. */
export interface GroundPalette {
  readonly sand: RGB;
  readonly rock: RGB;
  readonly rockDark: RGB;
  readonly dry: RGB;
  /** A blue-green shift for meadow patches (the other direction from `dry`). */
  readonly cool: RGB;
  readonly leaf: RGB;
  readonly leafLight: RGB;
  readonly leafDark: RGB;
  readonly trunk: RGB;
  readonly stone: RGB;
  readonly flower: RGB;
  readonly shallow: RGB;
  readonly deep: RGB;
  readonly foam: RGB;
  /** Fantasy ground: grass, tufts and flowers. False for sci-fi plating (panels, few tufts). */
  readonly grassy: boolean;
  /** Colour the ground fades to beyond the map edge. */
  readonly edge: RGB;
  /** Base colour of open ground (grass, or steel-green regolith). */
  readonly grass: RGB;
}

export interface TerrainModel {
  readonly w: number;
  readonly h: number;
  /** The live terrain bytes (indices into the ruleset terrain list). Not copied: the field re-reads them on `recompute`. */
  readonly terrain: Uint8Array;
  readonly look: readonly TerrainLook[];
  readonly height: Float32Array;
  readonly amp: Float32Array;
  readonly wet: Uint8Array;
  readonly deep: Uint8Array;
  readonly forest: Uint8Array;
  readonly cliff: Uint8Array;
  readonly open: Uint8Array;
  /** Looks the shader paints with the grass detail, the grain detail and the rock detail. */
  readonly grass: Uint8Array;
  readonly grain: Uint8Array;
  readonly rocky: Uint8Array;
  /** Looks that roll gently (open ground, roads, plateaus). */
  readonly hilly: Uint8Array;
  /** Start positions (tiles): the ground is kept flat around them, where the first buildings go. */
  readonly starts: ReadonlyArray<readonly [number, number]>;
  readonly colour: readonly RGB[];
  readonly pal: GroundPalette;
}

export function makePalette(tk: RtsTokens, style: 'fantasy' | 'scifi' = 'fantasy'): GroundPalette {
  const scifi = style === 'scifi';
  const okHue = toHsl(tk.ok)[0];
  // the grass hue follows the theme's "ok" green (clamped so it stays a grass), saturation and lightness are fixed so every theme is vivid
  const grass = scifi ? mix(fromHsl(214, 0.09, 0.52), tk.ok, 0.07) : fromHsl(Math.max(92, Math.min(118, okHue)), 0.36, 0.315);
  const openBase = grass;
  const green = scifi ? mix(grass, tk.ok, 0.2) : grass;
  const rockHue = scifi ? 214 : 34;
  const rock = fromHsl(rockHue, scifi ? 0.12 : 0.16, scifi ? 0.46 : 0.42);
  const shallow = fromHsl(scifi ? 188 : 192, 0.58, 0.46);
  const deep = fromHsl(scifi ? 208 : 211, 0.64, 0.28);
  return {
    sand: scifi ? fromHsl(48, 0.2, 0.62) : fromHsl(Math.max(36, Math.min(52, toHsl(tk.warn)[0])), 0.4, 0.68),
    rock,
    rockDark: shade(rock, -0.38),
    dry: scifi ? shade(grass, 0.06) : mix(openBase, fromHsl(74, 0.36, 0.31), 0.55),
    cool: scifi ? shade(grass, -0.04) : mix(openBase, fromHsl(150, 0.3, 0.27), 0.55),
    leaf: shade(green, -0.1),
    leafLight: shade(green, 0.18),
    leafDark: shade(green, -0.42),
    trunk: fromHsl(28, 0.4, 0.2),
    stone: shade(rock, 0.06),
    flower: fromHsl(52, 0.85, 0.72),
    shallow,
    deep,
    foam: fromHsl(190, 0.35, 0.93),
    grassy: !scifi,
    edge: shade(mix(tk.bg, tk.ground, 0.4), -0.1),
    grass,
  };
}

/** Per terrain-index tables for one ruleset, one theme and one tile array. */
export function makeModel(ruleset: Pick<Ruleset, 'terrain' | 'id'>, tk: RtsTokens, tiles: Pick<EngineState['tiles'], 'w' | 'h' | 'terrain'>, starts: ReadonlyArray<{ x: number; y: number }> = []): TerrainModel {
  const defs = ruleset.terrain;
  const style = styleOfRuleset(ruleset.id);
  const look = defs.map(terrainLook);
  const pal = makePalette(tk, style);
  const colour = defs.map((_d, i): RGB => {
    const l = look[i] as TerrainLook;
    const spread = ((i % 3) - 1) * 0.035;
    switch (l) {
      case 'open':
        return shade(style === 'scifi' ? pal.grass : mix(pal.grass, pal.dry, i % 2 ? 0.18 : 0), spread);
      case 'overlay':
        return mix(pal.grass, terrainColour('overlay', tk, i), 0.78);
      case 'dirt':
        return style === 'scifi' ? fromHsl(36, 0.26, 0.4) : fromHsl(30, 0.32, 0.36);
      case 'road':
        return fromHsl(34, 0.26, 0.5);
      case 'high':
        return style === 'scifi' ? shade(pal.grass, 0.12) : shade(mix(pal.grass, pal.dry, 0.42), 0.1);
      case 'forest':
        return shade(pal.leafDark, 0.02);
      case 'cliff':
        return pal.rock;
      case 'chasm':
        return terrainColour('chasm', tk, i);
      case 'shallow':
        return mix(pal.sand, pal.shallow, 0.4);
      case 'deep':
        return shade(mix(pal.sand, pal.deep, 0.85), -0.25);
    }
  });
  const flag = (f: (l: TerrainLook) => boolean): Uint8Array => Uint8Array.from(look, (l) => (f(l) ? 1 : 0));
  return {
    w: tiles.w,
    h: tiles.h,
    terrain: tiles.terrain,
    look,
    height: Float32Array.from(defs, (d, i) => lookHeight(look[i] as TerrainLook, d.elevation)),
    amp: Float32Array.from(look, (l) => AMP[l]),
    wet: flag(isWaterLook),
    deep: flag((l) => l === 'deep'),
    forest: flag((l) => l === 'forest'),
    cliff: flag((l) => l === 'cliff'),
    open: flag((l) => l === 'open' || l === 'overlay'),
    grass: flag((l) => l === 'open' || l === 'overlay' || l === 'high' || l === 'forest'),
    grain: flag((l) => l === 'dirt' || l === 'road'),
    rocky: flag((l) => l === 'cliff' || l === 'chasm'),
    hilly: flag((l) => l === 'open' || l === 'overlay' || l === 'dirt' || l === 'road' || l === 'high'),
    starts: starts.map((p) => [p.x + 0.5, p.y + 0.5] as const),
    colour,
    pal,
  };
}

// ----------------------------------------------------------------------------------------------------------------- noise
/** Smooth 0..1 value noise over world coordinates. */
export function vnoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0);
  const b = hash2(x0 + 1, y0);
  const c = hash2(x0, y0 + 1);
  const d = hash2(x0 + 1, y0 + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Eases a bilinear fraction: k = 1 is a smoothstep, a larger k makes the transition shorter (steeper cliffs). */
export function sharpen(f: number, k: number): number {
  const t = Math.max(0, Math.min(1, (f - 0.5) * k + 0.5));
  return t * t * (3 - 2 * t);
}

// -------------------------------------------------------------------------------------------------------------- field
const wIdx = new Int32Array(4);
const wVal = new Float32Array(4);

/** Fills wIdx / wVal with the four tile indices around the world point and their blend weights. Tiles outside the map clamp. */
function tileWeights(m: TerrainModel, x: number, y: number, k: number): void {
  const u = x - 0.5;
  const v = y - 0.5;
  const i0 = Math.floor(u);
  const j0 = Math.floor(v);
  const fx = sharpen(u - i0, k);
  const fy = sharpen(v - j0, k);
  const ax = Math.max(0, Math.min(m.w - 1, i0));
  const bx = Math.max(0, Math.min(m.w - 1, i0 + 1));
  const ay = Math.max(0, Math.min(m.h - 1, j0));
  const by = Math.max(0, Math.min(m.h - 1, j0 + 1));
  wIdx[0] = m.terrain[ay * m.w + ax] as number;
  wIdx[1] = m.terrain[ay * m.w + bx] as number;
  wIdx[2] = m.terrain[by * m.w + ax] as number;
  wIdx[3] = m.terrain[by * m.w + bx] as number;
  wVal[0] = (1 - fx) * (1 - fy);
  wVal[1] = fx * (1 - fy);
  wVal[2] = (1 - fx) * fy;
  wVal[3] = fx * fy;
}

function blendTable(m: TerrainModel, x: number, y: number, k: number, table: ArrayLike<number>): number {
  tileWeights(m, x, y, k);
  return (table[wIdx[0] as number] as number) * (wVal[0] as number) + (table[wIdx[1] as number] as number) * (wVal[1] as number) + (table[wIdx[2] as number] as number) * (wVal[2] as number) + (table[wIdx[3] as number] as number) * (wVal[3] as number);
}

/** Height-field steepness: larger gives shorter slopes between plateau and plain. */
const HEIGHT_SHARP = 1.6;

export class TerrainField {
  readonly vw: number;
  readonly vh: number;
  /** Ground height per vertex. */
  readonly H: Float32Array;
  /** Water fraction per vertex (0..1, smooth) and the deep share of it. */
  readonly W: Float32Array;
  readonly D: Float32Array;
  /** Height a unit stands at: the ground, or the water surface where the ground is under water. */
  readonly S: Float32Array;

  constructor(public model: TerrainModel) {
    this.vw = model.w * GRID + 1;
    this.vh = model.h * GRID + 1;
    const n = this.vw * this.vh;
    this.H = new Float32Array(n);
    this.W = new Float32Array(n);
    this.D = new Float32Array(n);
    this.S = new Float32Array(n);
    this.recompute(0, 0, this.vw - 1, this.vh - 1);
  }

  /** Raw undulation at a world point, before it is scaled by the terrain amplitude. */
  private static wobble(x: number, y: number, cliffW: number): number {
    const n = (vnoise(x * 0.3 + 13, y * 0.3 + 7) - 0.5) + (vnoise(x * 1.15, y * 1.15 + 3) - 0.5) * 0.45;
    return n + cliffW * ((vnoise(x * 2.7 + 5, y * 2.7) - 0.5) * 0.9 + (vnoise(x * 5.3, y * 5.3 + 9) - 0.5) * 0.35);
  }

  /** Smooth low-frequency rolling hills (a few tenths of a tile), the same everywhere for the same map. */
  static hills(x: number, y: number): number {
    return (vnoise(x / 9 + 3.7, y / 9 + 8.1) - 0.5) * 1.3 + (vnoise(x / 4.2 + 9.2, y / 4.2 + 1.3) - 0.5) * 0.4;
  }

  /** 0 at a start position, 1 farther than 11 tiles from every start: the first buildings stand on level ground. */
  static startFade(m: TerrainModel, x: number, y: number): number {
    let d = 99;
    for (const s of m.starts) d = Math.min(d, Math.hypot(x - s[0], y - s[1]));
    return smooth(4, 11, d);
  }

  /** Recomputes an inclusive vertex range from the (possibly changed) tile bytes. Returns true when a height changed. */
  recompute(i0: number, j0: number, i1: number, j1: number): boolean {
    const m = this.model;
    let changed = false;
    const a = Math.max(0, i0);
    const b = Math.min(this.vw - 1, i1);
    const c = Math.max(0, j0);
    const d = Math.min(this.vh - 1, j1);
    for (let j = c; j <= d; j++) {
      for (let i = a; i <= b; i++) {
        const x = i / GRID;
        const y = j / GRID;
        const base = blendTable(m, x, y, HEIGHT_SHARP, m.height);
        const amp = blendTable(m, x, y, 1, m.amp);
        const cliffW = blendTable(m, x, y, 1, m.cliff);
        const hilly = blendTable(m, x, y, 1, m.hilly);
        const h = base + amp * TerrainField.wobble(x, y, cliffW) + hilly * TerrainField.hills(x, y) * TerrainField.startFade(m, x, y);
        const wet = blendTable(m, x, y, 1, m.wet);
        const deep = blendTable(m, x, y, 1, m.deep);
        const k = j * this.vw + i;
        if (Math.abs((this.H[k] as number) - h) > 1e-6) changed = true;
        this.H[k] = h;
        this.W[k] = wet;
        this.D[k] = wet > 0.001 ? Math.min(1, deep / wet) : 0;
        this.S[k] = wet > 0.5 && h < WATER_Y ? WATER_Y : h;
      }
    }
    return changed;
  }

  /** Recomputes the vertices a tile rectangle (tx0..tx1 exclusive) can influence. */
  recomputeTiles(tx0: number, ty0: number, tx1: number, ty1: number): boolean {
    return this.recompute((tx0 - 1) * GRID, (ty0 - 1) * GRID, (tx1 + 1) * GRID, (ty1 + 1) * GRID);
  }

  private bilinear(arr: Float32Array, wx: number, wy: number): number {
    const gx = Math.max(0, Math.min(this.vw - 1, wx * GRID));
    const gy = Math.max(0, Math.min(this.vh - 1, wy * GRID));
    const i0 = Math.min(this.vw - 2, Math.floor(gx));
    const j0 = Math.min(this.vh - 2, Math.floor(gy));
    const fx = gx - i0;
    const fy = gy - j0;
    const k = j0 * this.vw + i0;
    const a = arr[k] as number;
    const b = arr[k + 1] as number;
    const c = arr[k + this.vw] as number;
    const d = arr[k + this.vw + 1] as number;
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }

  /** Ground height at a world point, bilinear over the vertex grid. Flat 0 outside the map. */
  at(wx: number, wy: number): number {
    if (wx < 0 || wy < 0 || wx > this.model.w || wy > this.model.h) return 0;
    return this.bilinear(this.H, wx, wy);
  }

  /** Height to stand at (water surface over water). This is what the shared height holder serves. */
  standAt(wx: number, wy: number): number {
    if (wx < 0 || wy < 0 || wx > this.model.w || wy > this.model.h) return 0;
    return this.bilinear(this.S, wx, wy);
  }

  wetAt(wx: number, wy: number): number {
    return this.bilinear(this.W, wx, wy);
  }

  deepAt(wx: number, wy: number): number {
    return this.bilinear(this.D, wx, wy);
  }

  /** Unit normal of the ground at a vertex. */
  normalAt(i: number, j: number, out: number[]): void {
    const il = Math.max(0, i - 1);
    const ir = Math.min(this.vw - 1, i + 1);
    const jt = Math.max(0, j - 1);
    const jb = Math.min(this.vh - 1, j + 1);
    const sx = (((this.H[j * this.vw + ir] as number) - (this.H[j * this.vw + il] as number)) * GRID) / (ir - il);
    const sz = (((this.H[jb * this.vw + i] as number) - (this.H[jt * this.vw + i] as number)) * GRID) / (jb - jt);
    const len = Math.hypot(sx, 1, sz);
    out[0] = -sx / len;
    out[1] = 1 / len;
    out[2] = -sz / len;
  }

  /** Ambient occlusion factor at a vertex: below 1 at the foot of higher ground and under forest, a hair above 1 on convex rims. */
  occlusionAt(i: number, j: number): number {
    const self = this.H[j * this.vw + i] as number;
    let occ = 0;
    let rim = 0;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue;
        const ni = Math.max(0, Math.min(this.vw - 1, i + di * GRID));
        const nj = Math.max(0, Math.min(this.vh - 1, j + dj * GRID));
        const d = (this.H[nj * this.vw + ni] as number) - self;
        if (d > 0.1) occ += Math.min(1, (d - 0.1) / 0.7);
        else if (d < -0.1) rim += Math.min(1, (-d - 0.1) / 0.7);
      }
    return 1 - Math.min(0.6, occ * 0.2) + Math.min(0.14, rim * 0.035);
  }

  /**
   * Colour (sRGB 0..255) of a vertex into `out`. When `det` is given it receives the detail weights the shader blends the ground
   * texture by: grass, grain, rock, sand (each 0..1).
   */
  colourAt(i: number, j: number, out: number[], det?: number[]): void {
    const m = this.model;
    const x = i / GRID;
    const y = j / GRID;
    tileWeights(m, x, y, 1);
    let r = 0;
    let g = 0;
    let b = 0;
    for (let q = 0; q < 4; q++) {
      const c = m.colour[wIdx[q] as number] as RGB;
      const w = wVal[q] as number;
      r += c[0] * w;
      g += c[1] * w;
      b += c[2] * w;
    }
    const forestW = blendTable(m, x, y, 1, m.forest);
    const openW = blendTable(m, x, y, 1, m.open);
    const grassW = blendTable(m, x, y, 1, m.grass);
    const grainW = blendTable(m, x, y, 1, m.grain);
    const rockyW = blendTable(m, x, y, 1, m.rocky);
    const k = j * this.vw + i;
    const wetW = this.W[k] as number;
    let c: RGB = [r, g, b];
    const pal = m.pal;
    // large soft variation, and dry patches on open grass
    const big = vnoise(x / 5, y / 5) - 0.5;
    const mid = vnoise(x / 1.7 + 40, y / 1.7 + 11) - 0.5;
    if (openW > 0 && pal.grassy) {
      c = mix(c, pal.dry, openW * 0.4 * smooth(0.45, 0.75, vnoise(x / 7 + 90, y / 7 + 33)));
      c = mix(c, pal.cool, openW * 0.4 * smooth(0.5, 0.78, vnoise(x / 8 + 17, y / 8 + 61)));
    }
    // a sandy band where land meets water
    const shore = smooth(0.04, 0.5, wetW) * (1 - smooth(0.5, 0.95, wetW));
    const sand = shore * (1 - (this.D[k] as number));
    if (shore > 0) c = mix(c, pal.sand, sand * 0.9);
    // rock on steep ground, with strata
    const n: number[] = [0, 0, 0];
    this.normalAt(i, j, n);
    const steep = 1 - (n[1] as number);
    const rockAmt = smooth(0.1, 0.4, steep) * (1 - smooth(0.4, 0.8, wetW));
    if (rockAmt > 0) {
      const h = this.H[k] as number;
      const strata = Math.sin(h * 19 + vnoise(x * 1.3, y * 1.3) * 5) * 0.5 + 0.5;
      const rock = mix(pal.rock, pal.rockDark, 0.12 + 0.6 * strata * smooth(0.15, 0.55, steep));
      c = mix(c, rock, Math.min(1, rockAmt * 1.2));
    }
    // detail noise, baked occlusion (dark creases), and relief shading toward the sun
    const fine = hash2(i * 7 + 3, j * 5 + 11) - 0.5;
    let f = 1 + big * 0.13 + mid * 0.07 + fine * 0.035;
    f *= this.occlusionAt(i, j);
    f *= 1 - 0.18 * forestW;
    f *= 1 + Math.max(-0.3, Math.min(0.32, 1.5 * ((n[0] as number) * SUN[0] + (n[1] as number) * SUN[1] + (n[2] as number) * SUN[2] - SUN[1])));
    out[0] = Math.max(0, Math.min(255, c[0] * f));
    out[1] = Math.max(0, Math.min(255, c[1] * f));
    out[2] = Math.max(0, Math.min(255, c[2] * f));
    if (det) {
      const land = 1 - smooth(0.35, 0.8, wetW);
      det[0] = Math.min(1, grassW) * land * (1 - rockAmt) * (1 - sand);
      det[1] = Math.min(1, grainW) * land * (1 - rockAmt);
      det[2] = Math.min(1, Math.max(rockyW, rockAmt)) * land;
      det[3] = Math.min(1, sand + wetW * 0.8);
    }
  }
}

/** Unit vector toward the sun (the same direction the light rig uses for fantasy). */
const SUN = [-0.6, 0.72, 0.36].map((v, _i, a) => v / Math.hypot(a[0] as number, a[1] as number, a[2] as number)) as [number, number, number];

// -------------------------------------------------------------------------------------------------------------- chunks
export const chunkCountX = (w: number): number => Math.ceil(w / CHUNK);
export const chunkCountY = (h: number): number => Math.ceil(h / CHUNK);

/** Tile rectangle (x1, y1 exclusive) of a chunk index. */
export function chunkRect(w: number, h: number, ci: number): { tx0: number; ty0: number; tx1: number; ty1: number; cx: number; cy: number } {
  const nx = chunkCountX(w);
  const cx = ci % nx;
  const cy = Math.floor(ci / nx);
  return { cx, cy, tx0: cx * CHUNK, ty0: cy * CHUNK, tx1: Math.min(w, (cx + 1) * CHUNK), ty1: Math.min(h, (cy + 1) * CHUNK) };
}

/** Compares the checksums of every chunk with `prev` (updated in place) and returns the indices that changed. */
export function changedChunks(prev: Int32Array, tiles: EngineState['tiles']): number[] {
  const nx = chunkCountX(tiles.w);
  const ny = chunkCountY(tiles.h);
  const out: number[] = [];
  for (let cy = 0; cy < ny; cy++)
    for (let cx = 0; cx < nx; cx++) {
      const sum = chunkChecksum({ tiles }, cx, cy);
      const ci = cy * nx + cx;
      if (prev[ci] !== sum) {
        prev[ci] = sum;
        out.push(ci);
      }
    }
  return out;
}

/** The changed chunks and their 8 neighbours (colour, occlusion and tree density read across the chunk border). */
export function withNeighbours(changed: Iterable<number>, w: number, h: number): Set<number> {
  const nx = chunkCountX(w);
  const ny = chunkCountY(h);
  const out = new Set<number>();
  for (const ci of changed) {
    const cx = ci % nx;
    const cy = Math.floor(ci / nx);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const ax = cx + dx;
        const ay = cy + dy;
        if (ax >= 0 && ay >= 0 && ax < nx && ay < ny) out.add(ay * nx + ax);
      }
  }
  return out;
}

/** Pending chunk indices nearest to a tile first. */
export function chunkBuildOrder(pending: Iterable<number>, w: number, h: number, focusX: number, focusY: number): number[] {
  const nx = chunkCountX(w);
  const d = (ci: number): number => {
    const cx = (ci % nx) * CHUNK + CHUNK / 2;
    const cy = Math.floor(ci / nx) * CHUNK + CHUNK / 2;
    return (cx - focusX) ** 2 + (cy - focusY) ** 2;
  };
  return [...pending].sort((a, b) => d(a) - d(b) || a - b);
}
