import type { Layer, NodeRole } from '../ruleset';
import { LAYER_INDEX, type RulesetIndex } from './rules';
import { Rng } from './rng';
import { TILE, fdiv } from './fixed';
import type { Entity, Tiles } from './state';

/**
 * Seeded map generator and tile queries.
 *
 * Generation is a pure function of (ruleset terrain classes, seed, size). Obstacles, lakes and decoration are stamped with
 * four-fold rotational symmetry on a square map, so the four corner bases are exact rotations of each other: every
 * player, on every player count from 2 to 4, gets the same terrain around the start and the same resource template
 * (rotated). Resource totals per start are therefore equal by construction, and a test checks it.
 *
 * shortcut: the map is square and has four candidate bases (one per corner). 3 players use three corners and the fourth
 * base carries neutral nodes. Rectangular maps and more than four players need a new layout.
 */

export const MIN_MAP_SIZE = 64;
export const MAX_MAP_SIZE = 128;
/** Player slot to corner. Two players get opposite corners. */
export const CORNER_FOR_PLAYER = [0, 2, 1, 3] as const;

export interface MapNode {
  readonly resource: string;
  readonly role: NodeRole;
  /** Footprint origin tile and size. */
  readonly tx: number;
  readonly ty: number;
  readonly w: number;
  readonly h: number;
  readonly amount: number;
  /** Corner the node belongs to (0..3). */
  readonly corner: number;
  /** 'main' lies beside the town hall, 'expansion' on the pad along the edge. */
  readonly site: 'main' | 'expansion';
}

export interface MapBase {
  readonly corner: number;
  /** Tile the town hall footprint is centred on (origin + floor(size / 2)). */
  readonly x: number;
  readonly y: number;
}

export interface GeneratedMap {
  readonly size: number;
  readonly seed: number;
  readonly terrain: Uint8Array;
  /** All four corner bases, in corner order. */
  readonly bases: readonly MapBase[];
  readonly nodes: readonly MapNode[];
}

const rotTile = (x: number, y: number, k: number, size: number): [number, number] => {
  for (let i = 0; i < k; i++) [x, y] = [size - 1 - y, x];
  return [x, y];
};
const rotRect = (x: number, y: number, w: number, h: number, k: number, size: number): [number, number, number, number] => {
  for (let i = 0; i < k; i++) [x, y, w, h] = [size - y - h, x, h, w];
  return [x, y, w, h];
};

/** Canonical (corner 0) layout. Everything else is a rotation of these numbers. */
const START = { x: 12, y: 12 };
const CLEAR_RADIUS = 13;
const PAD = { x: 30, y: 12 };
const MAIN_MINE = { x: 17, y: 10, w: 3, h: 3 };
const MAIN_VENT = { x: 4, y: 10, w: 3, h: 3 };
const MAIN_TREES: ReadonlyArray<readonly [number, number]> = [8, 9, 10, 11, 12].flatMap((x) => [19, 20].map((y) => [x, y] as const));
const PAD_MINE = { x: 29, y: 11, w: 3, h: 3 };
const PAD_TREES: ReadonlyArray<readonly [number, number]> = [33, 34].flatMap((x) => [11, 12, 13].map((y) => [x, y] as const));

type BlobKind = 'forest' | 'blocked' | 'lake' | 'high' | 'rough' | 'variant';

export function generateMap(rx: RulesetIndex, seed: number, size: number): GeneratedMap {
  if (!Number.isInteger(size) || size < MIN_MAP_SIZE || size > MAX_MAP_SIZE) throw new Error(`map size ${String(size)} outside ${MIN_MAP_SIZE}..${MAX_MAP_SIZE}`);
  const c = rx.classes;
  const open = c.open[0];
  if (open === undefined) throw new Error('ruleset has no open buildable ground terrain');
  const terrain = new Uint8Array(size * size).fill(open);
  const rng = new Rng((seed ^ Math.imul(size, 0x9e3779b1) ^ 0x1234abcd) | 0);
  rng.next();
  rng.next();

  const disk = (cx: number, cy: number, r: number, value: number): void => {
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && y >= 0 && x < size && y < size) terrain[y * size + x] = value;
      }
  };
  const stamp4 = (cx: number, cy: number, r: number, value: number): void => {
    for (let k = 0; k < 4; k++) {
      const [x, y] = rotTile(cx, cy, k, size);
      disk(x, y, r, value);
    }
  };
  const pick = (list: readonly number[]): number => list[rng.int(list.length)] as number;

  const kinds: Array<[BlobKind, number]> = [];
  if (c.forest.length) kinds.push(['forest', 40]);
  if (c.blocked.length) kinds.push(['blocked', 20]);
  if (c.deep >= 0) kinds.push(['lake', 15]);
  if (c.high.length) kinds.push(['high', 15]);
  if (c.rough.length) kinds.push(['rough', 12]);
  if (c.open.length > 1) kinds.push(['variant', 12]);
  const totalWeight = kinds.reduce((s, [, w]) => s + w, 0);
  const blobs = fdiv(size * size, 200);
  for (let b = 0; b < blobs && totalWeight > 0; b++) {
    let roll = rng.int(totalWeight);
    let kind: BlobKind = kinds[0]![0];
    for (const [k, w] of kinds) {
      if (roll < w) {
        kind = k;
        break;
      }
      roll -= w;
    }
    const parts = rng.range(1, 3);
    const cx = rng.int(size);
    const cy = rng.int(size);
    const disks: Array<[number, number, number]> = [];
    for (let i = 0; i < parts; i++) disks.push([cx + rng.range(-3, 3), cy + rng.range(-3, 3), rng.range(2, 5)]);
    const value = kind === 'forest' ? pick(c.forest) : kind === 'blocked' ? pick(c.blocked) : kind === 'high' ? pick(c.high) : kind === 'rough' ? pick(c.rough) : kind === 'variant' ? pick(c.open) : c.deep;
    // Two phases so overlapping rotations of one lake cannot disagree: the rim first, then the water.
    if (kind === 'lake' && c.shallow >= 0) for (const [x, y, r] of disks) stamp4(x, y, r + 1, c.shallow);
    for (const [x, y, r] of disks) stamp4(x, y, r, value);
  }

  // Clear the four bases and expansion pads, and lay the corridors that join them.
  const band = (x0: number, y0: number, x1: number, y1: number, k: number): void => {
    // Three tiles wide, axis-aligned, carved in all four rotations. Water becomes a ford when the ruleset has one.
    const [ax, ay] = rotTile(x0, y0, k, size);
    const [bx, by] = rotTile(x1, y1, k, size);
    for (let y = Math.min(ay, by) - 1; y <= Math.max(ay, by) + 1; y++)
      for (let x = Math.min(ax, bx) - 1; x <= Math.max(ax, bx) + 1; x++) {
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const t = terrain[y * size + x] as number;
        if (rx.pass[0][t]) continue;
        terrain[y * size + x] = rx.pass[2][t] && c.shallow >= 0 ? c.shallow : open;
      }
  };
  for (let k = 0; k < 4; k++) {
    const [sx, sy] = rotTile(START.x, START.y, k, size);
    disk(sx, sy, CLEAR_RADIUS, open);
    const [px, py] = rotTile(PAD.x, PAD.y, k, size);
    disk(px, py, 6, open);
    band(START.x, START.y + 3, PAD.x, START.y + 3, k);
  }

  const connected = (): boolean => {
    const seen = new Uint8Array(size * size);
    const stack: number[] = [START.y * size + START.x];
    seen[START.y * size + START.x] = 1;
    while (stack.length) {
      const i = stack.pop() as number;
      const x = i % size;
      const y = fdiv(i, size);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const j = ny * size + nx;
        if (seen[j] || !rx.pass[0][terrain[j] as number]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    for (let k = 1; k < 4; k++) {
      const [sx, sy] = rotTile(START.x, START.y, k, size);
      if (!seen[sy * size + sx]) return false;
    }
    for (let k = 0; k < 4; k++) {
      const [px, py] = rotTile(PAD.x, PAD.y, k, size);
      if (!seen[py * size + px]) return false;
    }
    return true;
  };
  if (!connected()) {
    // Join each base to the map centre with an L-shaped corridor (same in all four rotations).
    const mid = fdiv(size, 2);
    for (let k = 0; k < 4; k++) {
      band(START.x, START.y, mid, START.y, k);
      band(mid, START.y, mid, mid, k);
    }
    if (!connected()) throw new Error('generated map is not connected');
  }

  const nodes: MapNode[] = [];
  const bases: MapBase[] = [];
  const mined = rx.ruleset.resources.find((r) => r.nodeRole === 'node-mined');
  const timber = rx.ruleset.resources.find((r) => r.nodeRole === 'node-timber');
  const vent = rx.ruleset.resources.find((r) => r.nodeRole === 'node-vent');
  for (let k = 0; k < 4; k++) {
    // The hall rect is 4x4 in the canonical frame (origin 10,10); rotating the rect and taking origin + 2 keeps all four bases congruent.
    const [hx, hy] = rotRect(START.x - 2, START.y - 2, 4, 4, k, size);
    bases.push({ corner: k, x: hx + 2, y: hy + 2 });
    const add = (def: { id: string; nodeAmount: number } | undefined, role: NodeRole, rect: { x: number; y: number; w: number; h: number }, site: MapNode['site']): void => {
      if (!def) return;
      const [tx, ty, w, h] = rotRect(rect.x, rect.y, rect.w, rect.h, k, size);
      nodes.push({ resource: def.id, role, tx, ty, w, h, amount: def.nodeAmount, corner: k, site });
    };
    add(mined, 'node-mined', MAIN_MINE, 'main');
    add(vent, 'node-vent', MAIN_VENT, 'main');
    for (const [x, y] of MAIN_TREES) add(timber, 'node-timber', { x, y, w: 1, h: 1 }, 'main');
    add(mined, 'node-mined', PAD_MINE, 'expansion');
    for (const [x, y] of PAD_TREES) add(timber, 'node-timber', { x, y, w: 1, h: 1 }, 'expansion');
  }
  return { size, seed, terrain, bases, nodes };
}

// ------------------------------------------------------------------------------------------------------------ tile queries

export const tileIndex = (t: Pick<Tiles, 'w'>, tx: number, ty: number): number => ty * t.w + tx;
export const inBounds = (t: Pick<Tiles, 'w' | 'h'>, tx: number, ty: number): boolean => tx >= 0 && ty >= 0 && tx < t.w && ty < t.h;

/** True when a unit of `layer` may stand on the tile: in bounds, crossable terrain and (for ground and naval) no structure. */
export function walkable(rx: RulesetIndex, t: Tiles, layer: Layer, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= t.w || ty >= t.h) return false;
  const i = ty * t.w + tx;
  if (!rx.pass[LAYER_INDEX[layer]][t.terrain[i] as number]) return false;
  return layer === 'air' || t.structure[i] === 0;
}

/** Same as `walkable` for a position in milli-tiles. */
export const walkableAt = (rx: RulesetIndex, t: Tiles, layer: Layer, x: number, y: number): boolean => walkable(rx, t, layer, fdiv(x, TILE), fdiv(y, TILE));

/** Terrain index at a tile, or -1 outside the map. */
export const terrainAt = (t: Tiles, tx: number, ty: number): number => (inBounds(t, tx, ty) ? (t.terrain[ty * t.w + tx] as number) : -1);

/** Ground tile with naval water in one of its four neighbours. Shipyards need one of these in their footprint. */
export function isShore(rx: RulesetIndex, t: Tiles, tx: number, ty: number): boolean {
  if (!inBounds(t, tx, ty) || !rx.pass[0][t.terrain[ty * t.w + tx] as number]) return false;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const n = terrainAt(t, tx + dx, ty + dy);
    if (n >= 0 && rx.pass[2][n] && !rx.pass[0][n]) return true;
  }
  return false;
}

/** Footprint origin tile of a building or node entity (x, y is the footprint centre). */
export const footprintOrigin = (e: Pick<Entity, 'x' | 'y' | 'fw' | 'fh'>): { tx: number; ty: number } => ({ tx: fdiv(e.x - e.fw * 500, TILE), ty: fdiv(e.y - e.fh * 500, TILE) });

/** Centre in milli-tiles for a footprint whose origin tile is (tx, ty). */
export const footprintCentre = (tx: number, ty: number, w: number, h: number): { x: number; y: number } => ({ x: tx * TILE + w * 500, y: ty * TILE + h * 500 });

/** Marks or clears the structure layer under a footprint. */
export function setStructure(t: Tiles, tx: number, ty: number, w: number, h: number, value: 0 | 1): void {
  for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (inBounds(t, x, y)) t.structure[y * t.w + x] = value;
}

/**
 * Can a building footprint go here: every tile in bounds, buildable terrain, no structure. With `shore`, at least one tile must
 * be a shore tile. Units standing on the tiles are the caller's business.
 */
export function canPlaceFootprint(rx: RulesetIndex, t: Tiles, tx: number, ty: number, w: number, h: number, opts: { shore?: boolean } = {}): boolean {
  let shore = false;
  for (let y = ty; y < ty + h; y++)
    for (let x = tx; x < tx + w; x++) {
      if (!inBounds(t, x, y)) return false;
      const i = y * t.w + x;
      if (t.structure[i] !== 0 || !rx.buildable[t.terrain[i] as number]) return false;
      if (opts.shore && isShore(rx, t, x, y)) shore = true;
    }
  return opts.shore ? shore : true;
}
