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
    case 'open':
      return shade(mix(g, t.ok, 0.12), spread);
    case 'dirt':
      return shade(mix(g, t.accent, 0.18), spread - 0.04);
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

function paintTile(g: Ctx2D, x: number, y: number, px: number, look: TerrainLook, base: RGB, tk: RtsTokens, tx: number, ty: number, alphaOverlay: boolean): void {
  const n = hash2(tx, ty);
  const m = hash2(ty + 91, tx + 17);
  g.fillStyle = toCss(shade(base, (n - 0.5) * 0.1));
  if (alphaOverlay) g.globalAlpha = 0.7;
  g.fillRect(x, y, px, px);
  switch (look) {
    case 'open':
    case 'dirt':
    case 'high': {
      g.fillStyle = toCss(shade(base, look === 'dirt' ? -0.12 : 0.1));
      g.fillRect(x + n * px * 0.8, y + m * px * 0.8, 2, 2);
      g.fillRect(x + m * px * 0.7, y + n * px * 0.6, 2, 1);
      break;
    }
    case 'road':
      g.fillStyle = toCss(shade(base, -0.14));
      g.fillRect(x, y + px * 0.2, px, 2);
      g.fillRect(x, y + px * 0.75, px, 2);
      break;
    case 'forest': {
      g.fillStyle = toCss(shade(base, -0.2));
      g.beginPath();
      g.ellipse(x + px * 0.5, y + px * 0.62, px * 0.42, px * 0.3, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = toCss(shade(base, 0.12));
      g.beginPath();
      g.ellipse(x + px * (0.35 + n * 0.3), y + px * 0.4, px * 0.26, px * 0.22, 0, 0, Math.PI * 2);
      g.fill();
      break;
    }
    case 'cliff': {
      g.fillStyle = toCss(shade(base, -0.22));
      g.beginPath();
      g.moveTo(x, y + px);
      g.lineTo(x + px * 0.35, y + px * 0.25);
      g.lineTo(x + px * 0.7, y + px * 0.7);
      g.lineTo(x + px, y + px * 0.2);
      g.lineTo(x + px, y + px);
      g.closePath();
      g.fill();
      break;
    }
    case 'chasm':
      g.fillStyle = toCss(mix(tk.bg, [0, 0, 0], 0.7));
      g.fillRect(x + px * 0.1, y + px * 0.1, px * 0.8, px * 0.8);
      break;
    case 'shallow':
    case 'deep':
      g.fillStyle = toCss(shade(base, look === 'deep' ? -0.14 : 0.16));
      g.fillRect(x + n * px * 0.5, y + px * (0.25 + m * 0.2), px * 0.35, 1.5);
      g.fillRect(x + m * px * 0.5, y + px * (0.65 + n * 0.2), px * 0.3, 1.5);
      break;
    case 'overlay':
      g.fillStyle = toCss(shade(base, 0.18));
      g.fillRect(x + n * px * 0.7, y + m * px * 0.7, 3, 3);
      break;
  }
  if (alphaOverlay) g.globalAlpha = 1;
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
    const colours = ruleset.terrain.map((_, i) => terrainColour(this.looks[i] as TerrainLook, tk, i));
    // Pass 1: base layer. Overlay terrain (creep) is painted over the open ground below it.
    const open = this.looks.findIndex((l) => l === 'open');
    for (let ty = cy * CHUNK; ty < Math.min(t.h, (cy + 1) * CHUNK); ty++) {
      for (let tx = cx * CHUNK; tx < Math.min(t.w, (cx + 1) * CHUNK); tx++) {
        const idx = t.terrain[ty * t.w + tx] as number;
        const look = this.looks[idx] as TerrainLook;
        const x = (tx - cx * CHUNK) * CHUNK_TILE_PX;
        const y = (ty - cy * CHUNK) * CHUNK_TILE_PX;
        if (look === 'overlay' && open >= 0) paintTile(g, x, y, CHUNK_TILE_PX, 'open', colours[open] as RGB, tk, tx, ty, false);
        paintTile(g, x, y, CHUNK_TILE_PX, look, colours[idx] as RGB, tk, tx, ty, look === 'overlay');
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
