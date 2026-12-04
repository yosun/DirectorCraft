import { GRID, WATER_Y, chunkRect, type TerrainField } from './terrain3d-field';
import { mix, type RGB } from '../render/color';

/** Raw buffers for one chunk, ready to be wrapped in a BufferGeometry. */
export interface GroundBuffers {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Linear RGB, 3 floats per vertex. */
  readonly colours: Float32Array;
  /** Detail weights per vertex (grass, grain, rock, sand), 4 floats: what the shader paints the fine texture with. */
  readonly detail: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
}

export interface WaterBuffers {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Linear RGBA: colour from the depth, alpha from the depth and the shore. */
  readonly colours: Float32Array;
  /** 1 on the shoreline, 0 away from it. */
  readonly foam: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
}

/** sRGB (0..255) to linear (0..1). */
export const srgbToLinear = (c: number): number => {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** The ground mesh of one chunk (chunk index `ci`). */
export function buildGroundChunk(field: TerrainField, ci: number): GroundBuffers {
  const { tx0, ty0, tx1, ty1 } = chunkRect(field.model.w, field.model.h, ci);
  const i0 = tx0 * GRID;
  const j0 = ty0 * GRID;
  const cw = (tx1 - tx0) * GRID + 1;
  const ch = (ty1 - ty0) * GRID + 1;
  const positions = new Float32Array(cw * ch * 3);
  const normals = new Float32Array(cw * ch * 3);
  const colours = new Float32Array(cw * ch * 3);
  const detail = new Float32Array(cw * ch * 4);
  const rgb = [0, 0, 0];
  const det = [0, 0, 0, 0];
  const n = [0, 0, 0];
  let o = 0;
  for (let j = 0; j < ch; j++)
    for (let i = 0; i < cw; i++) {
      const gi = i0 + i;
      const gj = j0 + j;
      positions[o] = gi / GRID;
      positions[o + 1] = field.H[gj * field.vw + gi] as number;
      positions[o + 2] = gj / GRID;
      field.normalAt(gi, gj, n);
      normals[o] = n[0] as number;
      normals[o + 1] = n[1] as number;
      normals[o + 2] = n[2] as number;
      field.colourAt(gi, gj, rgb, det);
      detail.set(det, (o / 3) * 4);
      colours[o] = srgbToLinear(rgb[0] as number);
      colours[o + 1] = srgbToLinear(rgb[1] as number);
      colours[o + 2] = srgbToLinear(rgb[2] as number);
      o += 3;
    }
  const indices = new Uint16Array((cw - 1) * (ch - 1) * 6);
  let q = 0;
  for (let j = 0; j < ch - 1; j++)
    for (let i = 0; i < cw - 1; i++) {
      const a = j * cw + i;
      const b = a + 1;
      const c = a + cw;
      const d = c + 1;
      if (((i + j) & 1) === 0) {
        indices[q++] = a; indices[q++] = c; indices[q++] = b;
        indices[q++] = b; indices[q++] = c; indices[q++] = d;
      } else {
        indices[q++] = a; indices[q++] = c; indices[q++] = d;
        indices[q++] = a; indices[q++] = d; indices[q++] = b;
      }
    }
  return { positions, normals, colours, detail, indices, vertexCount: cw * ch };
}

/** Water surface resolution: finer than the ground so the shoreline follows the ground slope. */
export const WATER_GRID = 4;

/** Depth (tiles) over which the water goes from clear to its full tint. */
const CLEAR_DEPTH = 0.07;
const FOAM_DEPTH = 0.27;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The water surface of one chunk, or null when the chunk (and its border) has no water. */
export function buildWaterChunk(field: TerrainField, ci: number, shallow: RGB, deep: RGB): WaterBuffers | null {
  const m = field.model;
  const { tx0, ty0, tx1, ty1 } = chunkRect(m.w, m.h, ci);
  let any = false;
  for (let y = Math.max(0, ty0 - 1); y < Math.min(m.h, ty1 + 1) && !any; y++)
    for (let x = Math.max(0, tx0 - 1); x < Math.min(m.w, tx1 + 1); x++) if (m.wet[m.terrain[y * m.w + x] as number]) { any = true; break; }
  if (!any) return null;
  const cw = (tx1 - tx0) * WATER_GRID + 1;
  const ch = (ty1 - ty0) * WATER_GRID + 1;
  const positions = new Float32Array(cw * ch * 3);
  const normals = new Float32Array(cw * ch * 3);
  const colours = new Float32Array(cw * ch * 4);
  const foam = new Float32Array(cw * ch);
  const alive = new Uint8Array(cw * ch);
  let o = 0;
  let c4 = 0;
  for (let j = 0; j < ch; j++)
    for (let i = 0; i < cw; i++) {
      const x = tx0 + i / WATER_GRID;
      const y = ty0 + j / WATER_GRID;
      positions[o] = x;
      positions[o + 1] = WATER_Y;
      positions[o + 2] = y;
      normals[o + 1] = 1;
      const wet = field.wetAt(x, y);
      const depth = WATER_Y - field.at(x, y);
      const mask = smooth(0.3, 0.62, wet);
      const d = field.deepAt(x, y);
      const col = mix(shallow, deep, Math.min(1, d * 1.15 + Math.max(0, depth - 0.3) * 0.5));
      const a = mask * smooth(0, CLEAR_DEPTH, depth) * (0.5 + 0.42 * Math.min(1, depth / 0.7));
      const f = mask * (1 - smooth(0, FOAM_DEPTH, depth)) * (depth > -0.02 ? 1 : 0);
      colours[c4] = srgbToLinear(col[0]);
      colours[c4 + 1] = srgbToLinear(col[1]);
      colours[c4 + 2] = srgbToLinear(col[2]);
      colours[c4 + 3] = a;
      foam[j * cw + i] = f;
      alive[j * cw + i] = a > 0.01 || f > 0.01 ? 1 : 0;
      o += 3;
      c4 += 4;
    }
  const idx: number[] = [];
  for (let j = 0; j < ch - 1; j++)
    for (let i = 0; i < cw - 1; i++) {
      const a = j * cw + i;
      const b = a + 1;
      const c = a + cw;
      const d = c + 1;
      if (!(alive[a] || alive[b] || alive[c] || alive[d])) continue;
      idx.push(a, c, b, b, c, d);
    }
  if (idx.length === 0) return null;
  return { positions, normals, colours, foam, indices: Uint16Array.from(idx), vertexCount: cw * ch };
}

/** How far (tiles) each ring of the apron lies from the map edge. */
export const APRON_RINGS: readonly number[] = [0, 1.5, 4, 9, 18, 36];

/**
 * The ground beyond the map edge: the border heights and colours extruded outward and faded to the edge colour, so the map does
 * not end in a cut. Water at the border keeps going too. One ring mesh round the whole map.
 */
export function buildApron(field: TerrainField, shallow: RGB, deep: RGB): { ground: GroundBuffers; water: WaterBuffers | null } {
  const { vw, vh } = field;
  const per: Array<[number, number]> = [];
  for (let i = 0; i < vw; i++) per.push([i, 0]);
  for (let j = 1; j < vh; j++) per.push([vw - 1, j]);
  for (let i = vw - 2; i >= 0; i--) per.push([i, vh - 1]);
  for (let j = vh - 2; j >= 1; j--) per.push([0, j]);
  const P = per.length;
  const R = APRON_RINGS.length;
  const edge = field.model.pal.edge;
  const positions = new Float32Array(P * R * 3);
  const normals = new Float32Array(P * R * 3);
  const colours = new Float32Array(P * R * 3);
  const wpos = new Float32Array(P * R * 3);
  const wnorm = new Float32Array(P * R * 3);
  const wcol = new Float32Array(P * R * 4);
  const wfoam = new Float32Array(P * R);
  const walive = new Uint8Array(P * R);
  const rgb = [0, 0, 0];
  let anyWater = false;
  for (let p = 0; p < P; p++) {
    const [i, j] = per[p] as [number, number];
    const ox = i === 0 ? -1 : i === vw - 1 ? 1 : 0;
    const oz = j === 0 ? -1 : j === vh - 1 ? 1 : 0;
    const len = Math.hypot(ox, oz) || 1;
    const k = j * vw + i;
    const h = field.H[k] as number;
    field.colourAt(i, j, rgb);
    const wet = field.W[k] as number;
    const depth = WATER_Y - h;
    const mask = smooth(0.3, 0.62, wet);
    const col = mix(shallow, deep, Math.min(1, (field.D[k] as number) * 1.15 + Math.max(0, depth - 0.3) * 0.5));
    for (let r = 0; r < R; r++) {
      const d = APRON_RINGS[r] as number;
      const t = Math.min(1, d / 12) * 0.92;
      const o = (p * R + r) * 3;
      const x = i / GRID + (ox / len) * d;
      const z = j / GRID + (oz / len) * d;
      positions[o] = x;
      positions[o + 1] = h - smooth(0, 24, d) * 3;
      positions[o + 2] = z;
      normals[o + 1] = 1;
      const c = mix([rgb[0] as number, rgb[1] as number, rgb[2] as number], edge, t);
      colours[o] = srgbToLinear(c[0]);
      colours[o + 1] = srgbToLinear(c[1]);
      colours[o + 2] = srgbToLinear(c[2]);
      wpos[o] = x;
      wpos[o + 1] = WATER_Y;
      wpos[o + 2] = z;
      wnorm[o + 1] = 1;
      const a = mask * smooth(0, CLEAR_DEPTH, depth) * (0.5 + 0.42 * Math.min(1, depth / 0.7));
      const wc = mix(col, edge, t * 0.6);
      const o4 = (p * R + r) * 4;
      wcol[o4] = srgbToLinear(wc[0]);
      wcol[o4 + 1] = srgbToLinear(wc[1]);
      wcol[o4 + 2] = srgbToLinear(wc[2]);
      wcol[o4 + 3] = a;
      if (a > 0.01) {
        walive[p * R + r] = 1;
        anyWater = true;
      }
    }
  }
  const gi: number[] = [];
  const wi: number[] = [];
  for (let p = 0; p < P; p++) {
    const q = (p + 1) % P;
    for (let r = 0; r < R - 1; r++) {
      const a = p * R + r;
      const b = q * R + r;
      const c = p * R + r + 1;
      const d = q * R + r + 1;
      gi.push(a, b, c, b, d, c);
      if (walive[a] && walive[b] && walive[c] && walive[d]) wi.push(a, b, c, b, d, c);
    }
  }
  const idx = (v: number[]): Uint16Array | Uint32Array => (P * R > 65535 ? Uint32Array.from(v) : Uint16Array.from(v));
  const ground = { positions, normals, colours, detail: new Float32Array(P * R * 4), indices: idx(gi) as Uint16Array, vertexCount: P * R };
  const water = anyWater && wi.length > 0 ? { positions: wpos, normals: wnorm, colours: wcol, foam: wfoam, indices: idx(wi) as Uint16Array, vertexCount: P * R } : null;
  return { ground, water };
}
