import type { Ruleset, TerrainDef } from '../ruleset/schema';
import type { EngineState } from '../sim/state';
import { fromHsl, hash2, mix, shade, toCss, toHsl, type RGB } from './color';
import type { CanvasLike, CreateCanvas, Ctx2D } from './canvasTypes';
import type { RtsTokens } from './tokens';

/** Terrain is drawn in chunks of CHUNK x CHUNK tiles, each pre-rendered once at 32 px per tile and blitted while on screen. */
export const CHUNK = 16;
export const CHUNK_TILE_PX = 32;
const MAX_CHUNKS = 96;

export type TerrainLook = 'open' | 'dirt' | 'road' | 'high' | 'forest' | 'cliff' | 'chasm' | 'shallow' | 'deep' | 'overlay';

/** What a terrain definition looks like, from the flags the ruleset gives it (no ids are named: any ruleset works). */
export function terrainLook(t: TerrainDef): TerrainLook {
  if (t.overlay) return 'overlay';
  const { ground, naval } = t.passable;
  if (naval && !ground) return 'deep';
  if (naval && ground) return 'shallow';
  if (!ground) return t.blocksSight ? (t.elevation > 1 ? 'cliff' : 'forest') : t.elevation > 0 ? 'cliff' : 'chasm';
  if (t.elevation > 0) return 'high';
  if (t.moveCostPct < 100) return 'road';
  if (t.moveCostPct > 100 || !t.buildable) return 'dirt';
  return 'open';
}

/** Base colour of a terrain, derived from the theme tokens. `index` spreads terrains that share a look. */
export function terrainColour(look: TerrainLook, t: RtsTokens, index: number): RGB {
  const g = t.ground;
  const spread = ((index % 5) - 2) * 0.03;
  const lum = toHsl(g)[2];
  switch (look) {
    // a dark theme gets lifted grass so units and buildings read against it; a light theme keeps its own ground
    case 'open':
      return lum < 0.3 ? shade(mix(g, t.ok, 0.5), 0.1 + spread) : shade(mix(g, t.ok, 0.3), spread);
    case 'dirt':
      return lum < 0.3 ? shade(mix(g, t.accent, 0.22), 0.04 + spread) : shade(mix(g, t.accent, 0.18), spread - 0.04);
    case 'road':
      return shade(mix(g, t.text, 0.22), spread);
    case 'high':
      return shade(mix(g, t.unitEdge, 0.2), 0.12 + spread);
    case 'forest':
      return shade(mix(g, t.ok, 0.45), -0.25);
    case 'cliff':
      return shade(mix(g, t.textDim, 0.45), -0.12);
    case 'chasm':
      return mix(t.bg, [0, 0, 0], 0.5);
    case 'shallow':
      return fromHsl(200, 0.35, Math.min(0.6, lum + 0.28));
    case 'deep':
      return fromHsl(213, 0.42, Math.min(0.5, lum + 0.12));
    case 'overlay':
      return mix(t.select, g, 0.55);
  }
}

/** Cheap checksum of the terrain bytes of one chunk (creep and similar overlays change tiles over time). */
export function chunkChecksum(state: Pick<EngineState, 'tiles'>, cx: number, cy: number): number {
  const t = state.tiles;
  let h = 0;
  const x1 = Math.min(t.w, (cx + 1) * CHUNK);
  const y1 = Math.min(t.h, (cy + 1) * CHUNK);
  for (let y = cy * CHUNK; y < y1; y++) for (let x = cx * CHUNK; x < x1; x++) h = (Math.imul(h, 31) + (t.terrain[y * t.w + x] as number) + 1) | 0;
  return h;
}

// ------------------------------------------------------------------------------------------------------------- tile painting
// Everything below runs once per chunk (the chunk is a cached canvas), so it may spend a few thousand fillRects per chunk. Only
// plain path and rect calls are used (no gradients), so the counting fake context in tests supports it.

/** Which look bleeds over which where two meet: the higher number spreads a ragged edge onto the lower one. */
const PRIORITY: Record<TerrainLook, number> = { deep: 0, chasm: 0, shallow: 1, road: 2, dirt: 3, open: 4, overlay: 4, high: 5, forest: 6, cliff: 7 };
const isWater = (l: TerrainLook): boolean => l === 'shallow' || l === 'deep';
const isRaised = (l: TerrainLook): boolean => l === 'high' || l === 'cliff';

/** Smooth 0..1 value noise over tile coordinates (bilinear between hashed lattice points, smoothstep eased). */
function vnoise(x: number, y: number): number {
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

/** Colours a chunk paints with, derived once from the theme tokens. */
interface Palette {
  readonly base: readonly RGB[];
  readonly sand: RGB;
  readonly foam: RGB;
  readonly leaf: RGB;
  readonly leafLight: RGB;
  readonly leafDark: RGB;
  readonly trunk: RGB;
  readonly stone: RGB;
  readonly flower: RGB;
  readonly shadow: RGB;
}

function makePalette(tk: RtsTokens, looks: readonly TerrainLook[]): Palette {
  const base = looks.map((l, i) => terrainColour(l, tk, i));
  const green = mix(tk.ground, tk.ok, 0.55);
  return {
    base,
    sand: mix(tk.ground, tk.text, 0.32),
    foam: mix(tk.text, fromHsl(200, 0.4, 0.8), 0.5),
    leaf: shade(green, -0.12),
    leafLight: shade(green, 0.14),
    leafDark: shade(green, -0.42),
    trunk: shade(mix(tk.ground, tk.warn, 0.5), -0.38),
    stone: mix(tk.ground, tk.textDim, 0.5),
    flower: mix(tk.warn, tk.text, 0.3),
    shadow: mix(tk.bg, [0, 0, 0], 0.65),
  };
}

type Side = 0 | 1 | 2 | 3; // north, east, south, west
const SIDE_STEP: ReadonlyArray<readonly [number, number]> = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/** A ragged strip along one side of a tile, three layers fading inward. `depth` is the deepest reach in px. */
function edgeStrip(g: Ctx2D, x: number, y: number, px: number, side: Side, colour: RGB, depth: number, tx: number, ty: number, alpha = 1): void {
  g.fillStyle = toCss(colour);
  const seg = px / 4;
  const layers: ReadonlyArray<readonly [number, number]> = [[0.5, 0.55], [0.75, 0.32], [1, 0.16]];
  for (const [reach, a] of layers) {
    g.globalAlpha = a * alpha;
    for (let k = 0; k < 4; k++) {
      const d = depth * reach * (0.45 + 0.55 * hash2(tx * 4 + k + side * 977, ty * 4 + side));
      if (side === 0) g.fillRect(x + k * seg, y, seg, d);
      else if (side === 2) g.fillRect(x + k * seg, y + px - d, seg, d);
      else if (side === 3) g.fillRect(x, y + k * seg, d, seg);
      else g.fillRect(x + px - d, y + k * seg, d, seg);
    }
  }
  g.globalAlpha = 1;
}

function tuft(g: Ctx2D, x: number, y: number, h: number): void {
  g.moveTo(x, y);
  g.lineTo(x - 2, y - h);
  g.moveTo(x, y);
  g.lineTo(x, y - h - 1);
  g.moveTo(x, y);
  g.lineTo(x + 2, y - h);
}

function drawTree(g: Ctx2D, cx: number, cy: number, r: number, pal: Palette, n: number): void {
  g.globalAlpha = 0.3;
  g.fillStyle = toCss(pal.shadow);
  g.beginPath();
  g.ellipse(cx + r * 0.25, cy + r * 0.95, r * 0.95, r * 0.38, 0, 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 1;
  g.fillStyle = toCss(pal.trunk);
  g.fillRect(cx - 1.5, cy + r * 0.35, 3, r * 0.7);
  g.fillStyle = toCss(shade(pal.leafDark, n * 0.06));
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = toCss(shade(pal.leaf, n * 0.08 - 0.04));
  g.beginPath();
  g.arc(cx - r * 0.12, cy - r * 0.16, r * 0.8, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = toCss(shade(pal.leafLight, n * 0.1 - 0.05));
  g.beginPath();
  g.arc(cx - r * 0.32, cy - r * 0.4, r * 0.42, 0, Math.PI * 2);
  g.fill();
}

interface Neighbourhood {
  /** Looks of the 8 neighbours, row-major without the centre; out of the map counts as the tile's own look. */
  readonly n: readonly TerrainLook[];
  readonly side: readonly [TerrainLook, TerrainLook, TerrainLook, TerrainLook];
}

function neighbours(lookAt: (tx: number, ty: number) => TerrainLook, tx: number, ty: number): Neighbourhood {
  const n: TerrainLook[] = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx !== 0 || dy !== 0) n.push(lookAt(tx + dx, ty + dy));
  return { n, side: [lookAt(tx, ty - 1), lookAt(tx + 1, ty), lookAt(tx, ty + 1), lookAt(tx - 1, ty)] };
}

/** The ground of one tile: base colour with smooth patches, then the details of its look. Trees are a later pass (they overlap). */
function paintGround(g: Ctx2D, x: number, y: number, px: number, look: TerrainLook, base: RGB, pal: Palette, tk: RtsTokens, tx: number, ty: number, nb: Neighbourhood, alphaOverlay: boolean): void {
  const patchy = look === 'open' || look === 'dirt' || look === 'high' || look === 'road' || look === 'overlay';
  if (alphaOverlay) g.globalAlpha = 0.7;
  if (patchy) {
    // 4 x 4 blocks, each a little lighter or darker: large soft patches (value noise) plus a fine grain
    const sub = px / 4;
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) {
        const wx = tx + i / 4;
        const wy = ty + j / 4;
        const big = vnoise(wx / 5, wy / 5) - 0.5;
        const mid = vnoise(wx / 1.7 + 40, wy / 1.7 + 11) - 0.5;
        g.fillStyle = toCss(shade(base, big * 0.16 + mid * 0.07 + (hash2(tx * 4 + i, ty * 4 + j) - 0.5) * 0.03));
        g.fillRect(x + i * sub, y + j * sub, sub + 0.5, sub + 0.5);
      }
  } else {
    g.fillStyle = toCss(shade(base, (hash2(tx, ty) - 0.5) * 0.05));
    g.fillRect(x, y, px, px);
  }
  const n = hash2(tx, ty);
  const m = hash2(ty + 91, tx + 17);
  switch (look) {
    case 'open': {
      if (n < 0.62) {
        g.strokeStyle = toCss(shade(base, n < 0.3 ? 0.16 : -0.14));
        g.lineWidth = 1;
        g.beginPath();
        tuft(g, x + px * (0.15 + 0.7 * m), y + px * (0.45 + 0.4 * n), 3 + 3 * m);
        if (m > 0.4) tuft(g, x + px * (0.2 + 0.6 * n), y + px * (0.2 + 0.3 * m), 2 + 2 * n);
        g.stroke();
      }
      if (hash2(tx + 5, ty + 9) < 0.035) {
        g.fillStyle = toCss(mix(base, pal.flower, 0.6));
        g.fillRect(x + px * m, y + px * n, 2, 2);
      }
      break;
    }
    case 'dirt': {
      g.fillStyle = toCss(shade(base, -0.16));
      g.beginPath();
      g.ellipse(x + px * (0.2 + 0.6 * n), y + px * (0.25 + 0.5 * m), 2.5, 1.6, 0, 0, Math.PI * 2);
      g.ellipse(x + px * (0.15 + 0.7 * m), y + px * (0.6 + 0.3 * n), 1.8, 1.2, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = toCss(shade(base, 0.14));
      g.fillRect(x + px * m * 0.8, y + px * n * 0.8, 2, 1);
      break;
    }
    case 'road': {
      // cobbles
      for (let k = 0; k < 3; k++) {
        const a = hash2(tx * 3 + k, ty);
        const b = hash2(tx, ty * 3 + k + 5);
        g.fillStyle = toCss(shade(base, k === 1 ? 0.16 : -0.14));
        g.fillRect(x + px * (0.1 + 0.7 * a), y + px * (0.1 + 0.7 * b), 4, 3);
      }
      break;
    }
    case 'high': {
      g.fillStyle = toCss(shade(base, -0.1));
      g.fillRect(x + n * px * 0.8, y + m * px * 0.8, 3, 2);
      break;
    }
    case 'forest': {
      // the ground under the trees: dark, with leaf litter
      g.fillStyle = toCss(shade(pal.leafDark, -0.1));
      g.fillRect(x, y, px, px);
      break;
    }
    case 'chasm': {
      // a dark drop with a few cracks, not a black square
      g.fillStyle = toCss(mix(tk.bg, [0, 0, 0], 0.55));
      g.fillRect(x, y, px, px);
      g.fillStyle = toCss(mix(tk.bg, tk.textDim, 0.18));
      g.fillRect(x + px * n * 0.7, y + px * m * 0.8, px * 0.3, 1.5);
      g.fillRect(x + px * m * 0.6, y + px * (0.3 + n * 0.5), 1.5, px * 0.25);
      break;
    }
    case 'shallow':
    case 'deep': {
      const wave = shade(base, look === 'deep' ? 0.1 : 0.2);
      g.fillStyle = toCss(wave);
      g.globalAlpha = 0.7;
      g.fillRect(x + n * px * 0.5, y + px * (0.22 + m * 0.2), px * 0.3, 1.5);
      g.fillRect(x + m * px * 0.5 + 4, y + px * (0.62 + n * 0.2), px * 0.25, 1.5);
      if (hash2(tx + 3, ty + 4) < 0.12) {
        g.fillStyle = toCss(pal.foam);
        g.fillRect(x + px * n, y + px * m, 2, 1);
      }
      g.globalAlpha = 1;
      break;
    }
    case 'cliff': {
      // lit top, dark face where the ground below is not rock; facets either way
      const south = nb.side[2];
      g.fillStyle = toCss(shade(base, 0.08));
      g.beginPath();
      g.moveTo(x, y + px * 0.55);
      g.lineTo(x + px * (0.3 + 0.2 * n), y + px * 0.1);
      g.lineTo(x + px * (0.7 + 0.2 * m), y + px * 0.3);
      g.lineTo(x + px, y + px * 0.5);
      g.lineTo(x + px, y + px);
      g.lineTo(x, y + px);
      g.closePath();
      g.fill();
      g.fillStyle = toCss(shade(base, -0.2));
      g.beginPath();
      g.moveTo(x + px * (0.3 + 0.2 * n), y + px * 0.1);
      g.lineTo(x + px * (0.7 + 0.2 * m), y + px * 0.3);
      g.lineTo(x + px * 0.5, y + px * 0.75);
      g.closePath();
      g.fill();
      if (south !== 'cliff') {
        g.fillStyle = toCss(shade(base, -0.42));
        g.fillRect(x, y + px * 0.62, px, px * 0.38);
        g.fillStyle = toCss(shade(base, -0.55));
        for (let k = 0; k < 4; k++) g.fillRect(x + px * (0.1 + 0.22 * k + 0.08 * hash2(tx + k, ty)), y + px * 0.66, 2, px * 0.34);
      }
      break;
    }
    case 'overlay': {
      g.fillStyle = toCss(shade(base, 0.18));
      g.fillRect(x + n * px * 0.7, y + m * px * 0.7, 3, 3);
      break;
    }
  }
  if (alphaOverlay) g.globalAlpha = 1;
}

/** Soft blends, shores, plateau rims and shadows along the sides of a tile. */
function paintEdges(g: Ctx2D, x: number, y: number, px: number, look: TerrainLook, pal: Palette, tk: RtsTokens, tx: number, ty: number, nb: Neighbourhood, colours: readonly RGB[], idx: readonly number[]): void {
  for (let s = 0; s < 4; s++) {
    const nl = nb.side[s] as TerrainLook;
    if (nl === look) continue;
    const side = s as Side;
    if (isWater(look) && !isWater(nl)) {
      // water meeting land: a foam line on the water
      g.globalAlpha = 0.75;
      g.fillStyle = toCss(pal.foam);
      const w = 2;
      if (side === 0) g.fillRect(x, y, px, w);
      else if (side === 2) g.fillRect(x, y + px - w, px, w);
      else if (side === 3) g.fillRect(x, y, w, px);
      else g.fillRect(x + px - w, y, w, px);
      g.globalAlpha = 1;
      continue;
    }
    if (!isWater(look) && isWater(nl)) {
      edgeStrip(g, x, y, px, side, pal.sand, px * 0.3, tx, ty, 0.9);
      continue;
    }
    if (isWater(look) && isWater(nl)) {
      if (PRIORITY[nl] > PRIORITY[look]) edgeStrip(g, x, y, px, side, colours[idx[s] as number] as RGB, px * 0.34, tx, ty);
      continue;
    }
    if (PRIORITY[nl] > PRIORITY[look] && nl !== 'cliff') {
      edgeStrip(g, x, y, px, side, colours[idx[s] as number] as RGB, px * (nl === 'forest' ? 0.3 : 0.36), tx, ty, nl === 'forest' ? 0.7 : 1);
    }
  }
  // raised ground: a lit rim on the sides that face lower ground, and a shadow thrown onto the ground south of it
  if (look === 'high') {
    g.fillStyle = toCss(shade(colours[idx[4] as number] as RGB, 0.3));
    if (!isRaised(nb.side[0] as TerrainLook)) {
      g.globalAlpha = 0.55;
      g.fillRect(x, y, px, 2);
      g.globalAlpha = 1;
    }
    if (!isRaised(nb.side[2] as TerrainLook)) {
      const c = colours[idx[4] as number] as RGB;
      g.fillStyle = toCss(shade(c, -0.42));
      g.fillRect(x, y + px - 8, px, 8);
      g.fillStyle = toCss(shade(c, -0.58));
      for (let k = 0; k < 5; k++) g.fillRect(x + px * (0.06 + 0.2 * k + 0.05 * hash2(tx + k, ty)), y + px - 7, 2, 7);
    }
    for (const [side, edgeX] of [[1, px - 2], [3, 0]] as const)
      if (!isRaised(nb.side[side] as TerrainLook)) {
        g.globalAlpha = 0.4;
        g.fillStyle = toCss(shade(colours[idx[4] as number] as RGB, -0.4));
        g.fillRect(x + edgeX, y, 2, px);
        g.globalAlpha = 1;
      }
  } else if (!isRaised(look) && isRaised(nb.side[0] as TerrainLook)) {
    g.globalAlpha = 0.34;
    g.fillStyle = toCss(pal.shadow);
    g.fillRect(x, y, px, px * 0.28);
    g.globalAlpha = 1;
  }
  void tk;
}

function paintTrees(g: Ctx2D, x: number, y: number, px: number, pal: Palette, tx: number, ty: number, nb: Neighbourhood): void {
  const same = nb.n.reduce((c, l) => c + (l === 'forest' ? 1 : 0), 0);
  const count = same >= 7 ? 4 : same >= 4 ? 3 : 2;
  for (let k = 0; k < count; k++) {
    const jx = hash2(tx * 7 + k, ty * 5);
    const jy = hash2(tx * 3, ty * 11 + k);
    const cx = x + px * (0.27 + 0.46 * (k & 1) + (jx - 0.5) * 0.14);
    const cy = y + px * (0.36 + 0.3 * (k >> 1) + (jy - 0.5) * 0.12);
    const r = px * (0.24 + 0.05 * hash2(tx + k * 13, ty + 7));
    drawTree(g, cx, cy, r, pal, hash2(tx + k, ty * 2 + k) );
  }
}

interface Chunk {
  readonly canvas: CanvasLike;
  readonly version: string;
}

/** Pre-rendered terrain chunks with an LRU. A chunk is rebuilt when the tokens or its tiles change. */
export class TerrainLayer {
  private readonly chunks = new Map<string, Chunk>();
  private looks: readonly TerrainLook[] = [];
  private looksFor: Ruleset | null = null;
  private versions = new Map<string, number>();
  private versionTick = -1;
  built = 0;

  constructor(private readonly createCanvas: CreateCanvas) {}

  private ensureLooks(ruleset: Ruleset): void {
    if (this.looksFor === ruleset) return;
    this.looks = ruleset.terrain.map(terrainLook);
    this.looksFor = ruleset;
  }

  /** Returns the chunk canvas, rebuilding it when stale. */
  chunk(state: Pick<EngineState, 'tiles' | 'tick'>, ruleset: Ruleset, tk: RtsTokens, tkey: string, cx: number, cy: number): CanvasLike {
    this.ensureLooks(ruleset);
    if (state.tick !== this.versionTick) {
      this.versions.clear();
      this.versionTick = state.tick;
    }
    const key = `${cx},${cy}`;
    let sum = this.versions.get(key);
    if (sum === undefined) this.versions.set(key, (sum = chunkChecksum(state as Pick<EngineState, 'tiles'>, cx, cy)));
    const version = `${sum}|${tkey}`;
    const hit = this.chunks.get(key);
    if (hit && hit.version === version) {
      this.chunks.delete(key);
      this.chunks.set(key, hit);
      return hit.canvas;
    }
    const canvas = hit?.canvas ?? this.createCanvas(CHUNK * CHUNK_TILE_PX, CHUNK * CHUNK_TILE_PX);
    this.render(canvas, state, ruleset, tk, cx, cy);
    this.chunks.delete(key);
    this.chunks.set(key, { canvas, version });
    this.built++;
    if (this.chunks.size > MAX_CHUNKS) this.chunks.delete(this.chunks.keys().next().value as string);
    return canvas;
  }

  private render(canvas: CanvasLike, state: Pick<EngineState, 'tiles'>, ruleset: Ruleset, tk: RtsTokens, cx: number, cy: number): void {
    const g = canvas.getContext('2d') as Ctx2D;
    const t = state.tiles;
    g.clearRect(0, 0, canvas.width, canvas.height);
    const pal = makePalette(tk, this.looks);
    const colours = pal.base;
    const open = this.looks.findIndex((l) => l === 'open');
    const indexAt = (tx: number, ty: number, own: number): number => (tx < 0 || ty < 0 || tx >= t.w || ty >= t.h ? own : (t.terrain[ty * t.w + tx] as number));
    const lookOf = (i: number): TerrainLook => this.looks[i] as TerrainLook;
    const x0 = cx * CHUNK;
    const y0 = cy * CHUNK;
    const x1 = Math.min(t.w, x0 + CHUNK);
    const y1 = Math.min(t.h, y0 + CHUNK);
    // Pass 1: the ground of every tile (overlay terrain such as creep goes over the open ground below it), then its edges
    for (let ty = y0; ty < y1; ty++) {
      for (let tx = x0; tx < x1; tx++) {
        const idx = t.terrain[ty * t.w + tx] as number;
        const look = lookOf(idx);
        const x = (tx - x0) * CHUNK_TILE_PX;
        const y = (ty - y0) * CHUNK_TILE_PX;
        const nb = neighbours((a, b) => lookOf(indexAt(a, b, idx)), tx, ty);
        if (look === 'overlay' && open >= 0) paintGround(g, x, y, CHUNK_TILE_PX, 'open', colours[open] as RGB, pal, tk, tx, ty, nb, false);
        paintGround(g, x, y, CHUNK_TILE_PX, look, colours[idx] as RGB, pal, tk, tx, ty, nb, look === 'overlay');
      }
    }
    for (let ty = y0; ty < y1; ty++) {
      for (let tx = x0; tx < x1; tx++) {
        const idx = t.terrain[ty * t.w + tx] as number;
        const look = lookOf(idx);
        const nb = neighbours((a, b) => lookOf(indexAt(a, b, idx)), tx, ty);
        const sides = [indexAt(tx, ty - 1, idx), indexAt(tx + 1, ty, idx), indexAt(tx, ty + 1, idx), indexAt(tx - 1, ty, idx), idx];
        paintEdges(g, (tx - x0) * CHUNK_TILE_PX, (ty - y0) * CHUNK_TILE_PX, CHUNK_TILE_PX, look, pal, tk, tx, ty, nb, colours, sides);
      }
    }
    // Pass 2: trees, row by row so a lower row covers the one above
    for (let ty = y0; ty < y1; ty++) {
      for (let tx = x0; tx < x1; tx++) {
        const idx = t.terrain[ty * t.w + tx] as number;
        if (lookOf(idx) !== 'forest') continue;
        paintTrees(g, (tx - x0) * CHUNK_TILE_PX, (ty - y0) * CHUNK_TILE_PX, CHUNK_TILE_PX, pal, tx, ty, neighbours((a, b) => lookOf(indexAt(a, b, idx)), tx, ty));
      }
    }
  }

  clear(): void {
    this.chunks.clear();
    this.versions.clear();
    this.versionTick = -1;
  }
  get size(): number {
    return this.chunks.size;
  }
}
