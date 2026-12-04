import type { Layer } from '../ruleset';
import { fdiv, isqrt, octile } from './fixed';
import { hashBytes } from './hash';
import { LAYER_INDEX, type RulesetIndex } from './rules';
import type { Tiles } from './state';

/**
 * Deterministic A* on the tile grid.
 *
 * - Costs are integers: entering a tile costs 10 (orthogonal) or 14 (diagonal) times the tile's movement percent.
 * - Diagonal steps need both orthogonal neighbours open (no corner cutting), so connectivity equals 4-connectivity.
 * - The open list is an indexed binary heap ordered by (f, h, tile index): equal-cost ties always resolve the same way.
 * - The heuristic is octile distance scaled by the cheapest tile percent, so it is admissible and consistent and the
 *   result is a least-cost path (a test compares it with Dijkstra).
 * - An unreachable or blocked goal is replaced by the nearest tile of the start's connected region (`partial: true`).
 * - Results are cached by grid content, start and goal. The cache is a pure memo: a hit and a miss return equal paths.
 *
 * shortcut: a flat grid A*, no hierarchy and no jump points. A single query on an open 128x128 map expands a few hundred
 * nodes; the movement system also caps queries per tick (`PATH_BUDGET_PER_TICK`). Move to a hierarchical search if a query
 * budget miss shows up in the perf test.
 */

export const ORTHO = 10;
export const DIAG = 14;

export interface NavGrid {
  readonly w: number;
  readonly h: number;
  /** 1 where the layer may stand. */
  readonly pass: Uint8Array;
  /** Cost percent of entering each tile (100 = normal). */
  readonly cost: Uint16Array;
  readonly minPct: number;
  readonly key: string;
  comp: Int32Array | null;
}

export interface PathResult {
  /** Tile indices from the start tile to the end tile, inclusive. */
  readonly tiles: Int32Array;
  /** Total cost in the units above (0 for a single-tile path). */
  readonly cost: number;
  /** True when the goal was unreachable and the path ends at the nearest reachable tile. */
  readonly partial: boolean;
}

export function makeNavGrid(w: number, h: number, pass: Uint8Array, cost: Uint16Array, key = ''): NavGrid {
  let min = 400;
  for (let i = 0; i < pass.length; i++) if (pass[i] && (cost[i] as number) < min) min = cost[i] as number;
  return { w, h, pass, cost, minPct: min, key, comp: null };
}

interface CachedGrid {
  readonly grid: NavGrid;
  readonly terrain: Uint8Array;
  readonly structure: Uint8Array;
}
const gridCache = new Map<string, CachedGrid>();
let nextGridId = 1;
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * The nav grid for a layer, built from terrain and structure and cached by content. Air has no grid: it flies straight.
 * The 32-bit content hash only selects a bucket; a hit is confirmed byte for byte, so a collision cannot return a wrong grid.
 * `key` is a process-unique id of the verified content and keys the path cache.
 */
export function getNavGrid(rx: RulesetIndex, t: Tiles, layer: Layer): NavGrid {
  const li = LAYER_INDEX[layer];
  const bucket = `${rx.hash}:${li}:${hashBytes(t.terrain, t.structure)}:${t.w}x${t.h}`;
  const hit = gridCache.get(bucket);
  if (hit && sameBytes(hit.terrain, t.terrain) && sameBytes(hit.structure, t.structure)) return hit.grid;
  const key = `g${nextGridId++}`;
  const n = t.w * t.h;
  const pass = new Uint8Array(n);
  const cost = new Uint16Array(n);
  const table = rx.pass[li];
  for (let i = 0; i < n; i++) {
    const terr = t.terrain[i] as number;
    pass[i] = table[terr] && (layer === 'air' || t.structure[i] === 0) ? 1 : 0;
    cost[i] = layer === 'air' ? 100 : (rx.costPct[terr] as number);
  }
  const g = makeNavGrid(t.w, t.h, pass, cost, key);
  if (gridCache.size >= 12) gridCache.clear();
  gridCache.set(bucket, { grid: g, terrain: t.terrain.slice(), structure: t.structure.slice() });
  return g;
}

/** Connected-region labels (4-connectivity; equals reachability under the corner rule). 0 on blocked tiles. */
export function components(g: NavGrid): Int32Array {
  if (g.comp) return g.comp;
  const comp = new Int32Array(g.w * g.h);
  const stack = new Int32Array(g.w * g.h);
  let label = 0;
  for (let s = 0; s < comp.length; s++) {
    if (!g.pass[s] || comp[s]) continue;
    label++;
    let sp = 0;
    stack[sp++] = s;
    comp[s] = label;
    while (sp > 0) {
      const i = stack[--sp] as number;
      const x = i % g.w;
      const y = fdiv(i, g.w);
      if (x > 0 && g.pass[i - 1] && !comp[i - 1]) ((comp[i - 1] = label), (stack[sp++] = i - 1));
      if (x < g.w - 1 && g.pass[i + 1] && !comp[i + 1]) ((comp[i + 1] = label), (stack[sp++] = i + 1));
      if (y > 0 && g.pass[i - g.w] && !comp[i - g.w]) ((comp[i - g.w] = label), (stack[sp++] = i - g.w));
      if (y < g.h - 1 && g.pass[i + g.w] && !comp[i + g.w]) ((comp[i + g.w] = label), (stack[sp++] = i + g.w));
    }
  }
  g.comp = comp;
  return comp;
}

/**
 * The tile nearest to (tx, ty) that is passable and, when `region` > 0, in that connected region. Ties break by smaller
 * squared distance, then lower index. Returns -1 when none exists.
 */
export function nearestTile(g: NavGrid, tx: number, ty: number, region: number): number {
  const comp = region > 0 ? components(g) : null;
  const ok = (i: number): boolean => g.pass[i] === 1 && (comp === null || comp[i] === region);
  const cx = Math.min(g.w - 1, Math.max(0, tx));
  const cy = Math.min(g.h - 1, Math.max(0, ty));
  if (ok(cy * g.w + cx) && cx === tx && cy === ty) return cy * g.w + cx;
  let best = -1;
  let bestD = 0x7fffffff;
  const maxR = Math.max(g.w, g.h);
  for (let r = 0; r <= maxR; r++) {
    // Once a candidate exists, any ring farther than its distance cannot beat it.
    if (best >= 0 && r * r > bestD) break;
    for (let dy = -r; dy <= r; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= g.h) continue;
      const edge = dy === -r || dy === r;
      for (let dx = -r; dx <= r; dx += edge ? 1 : 2 * r || 1) {
        const x = cx + dx;
        if (x < 0 || x >= g.w) continue;
        const i = y * g.w + x;
        if (!ok(i)) continue;
        const d = (x - tx) * (x - tx) + (y - ty) * (y - ty);
        if (d < bestD || (d === bestD && i < best)) {
          bestD = d;
          best = i;
        }
      }
    }
  }
  return best;
}

// ------------------------------------------------------------------------------------------------------------ A* scratch

let capacity = 0;
let gScore = new Int32Array(0);
let keyArr = new Float64Array(0);
let hScore = new Int32Array(0);
let parent = new Int32Array(0);
let openGen = new Int32Array(0);
let closedGen = new Int32Array(0);
let heap = new Int32Array(0);
let heapPos = new Int32Array(0);
let heapSize = 0;
let generation = 0;

function ensureCapacity(n: number): void {
  if (n <= capacity) return;
  capacity = n;
  gScore = new Int32Array(n);
  keyArr = new Float64Array(n);
  hScore = new Int32Array(n);
  parent = new Int32Array(n);
  openGen = new Int32Array(n);
  closedGen = new Int32Array(n);
  heap = new Int32Array(n);
  heapPos = new Int32Array(n);
  generation = 0;
}

/** Open-list order: f, then h (prefer nodes nearer the goal), then tile index. f and h are packed into one number: f < 2^30 and h < 2^22. */
const H_SPAN = 4194304;
const less = (a: number, b: number): boolean => {
  const ka = keyArr[a] as number;
  const kb = keyArr[b] as number;
  return ka !== kb ? ka < kb : a < b;
};

function siftUp(i: number): void {
  const node = heap[i] as number;
  while (i > 0) {
    const p = (i - 1) >> 1;
    const pn = heap[p] as number;
    if (!less(node, pn)) break;
    heap[i] = pn;
    heapPos[pn] = i;
    i = p;
  }
  heap[i] = node;
  heapPos[node] = i;
}

function siftDown(i: number): void {
  const node = heap[i] as number;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= heapSize) break;
    if (c + 1 < heapSize && less(heap[c + 1] as number, heap[c] as number)) c++;
    const cn = heap[c] as number;
    if (!less(cn, node)) break;
    heap[i] = cn;
    heapPos[cn] = i;
    i = c;
  }
  heap[i] = node;
  heapPos[node] = i;
}

const pathCache = new Map<string, PathResult>();
export const PATH_CACHE_LIMIT = 4096;

export function clearPathCache(): void {
  pathCache.clear();
}
export const pathCacheSize = (): number => pathCache.size;

/** Statistics for tests and the perf report. Counters only; they never influence a result. */
export const pathStats = { queries: 0, hits: 0, expanded: 0 };

/**
 * Least-cost path from (sx, sy) to (gx, gy) in tiles. Returns null only when the start has no passable tile in reach or
 * the grid has no passable tile at all. See the module comment for the blocked and unreachable goal rules.
 */
export function findPath(g: NavGrid, sx: number, sy: number, gx: number, gy: number): PathResult | null {
  pathStats.queries++;
  const cacheKey = `${g.key}|${sx},${sy}|${gx},${gy}`;
  if (g.key) {
    const hit = pathCache.get(cacheKey);
    if (hit) {
      pathStats.hits++;
      return hit;
    }
  }
  const result = search(g, sx, sy, gx, gy);
  if (result && g.key) {
    if (pathCache.size >= PATH_CACHE_LIMIT) pathCache.clear();
    pathCache.set(cacheKey, result);
  }
  return result;
}

function search(g: NavGrid, sx: number, sy: number, gx: number, gy: number): PathResult | null {
  const { w, h } = g;
  let start = Math.min(h - 1, Math.max(0, sy)) * w + Math.min(w - 1, Math.max(0, sx));
  if (!g.pass[start]) {
    start = nearestTile(g, sx, sy, 0);
    if (start < 0) return null;
  }
  const comp = components(g);
  const region = comp[start] as number;
  let goal = Math.min(h - 1, Math.max(0, gy)) * w + Math.min(w - 1, Math.max(0, gx));
  let partial = false;
  if (!g.pass[goal] || comp[goal] !== region || gx < 0 || gy < 0 || gx >= w || gy >= h) {
    goal = nearestTile(g, gx, gy, region);
    partial = true;
    if (goal < 0) return null;
  }
  if (start === goal) return { tiles: Int32Array.of(start), cost: 0, partial };

  ensureCapacity(w * h);
  if (++generation >= 0x7fffffff) {
    openGen.fill(0);
    closedGen.fill(0);
    generation = 1;
  }
  const gen = generation;
  const o = ORTHO * g.minPct;
  const d = DIAG * g.minPct;
  const goalX = goal % w;
  const goalY = fdiv(goal, w);
  heapSize = 0;
  gScore[start] = 0;
  hScore[start] = octile((start % w) - goalX, ((start / w) | 0) - goalY, o, d);
  keyArr[start] = (hScore[start] as number) * H_SPAN + (hScore[start] as number);
  parent[start] = -1;
  openGen[start] = gen;
  heap[heapSize] = start;
  heapPos[start] = heapSize++;
  let found = false;

  while (heapSize > 0) {
    const cur = heap[0] as number;
    heapSize--;
    if (heapSize > 0) {
      heap[0] = heap[heapSize] as number;
      heapPos[heap[0] as number] = 0;
      siftDown(0);
    }
    closedGen[cur] = gen;
    pathStats.expanded++;
    if (cur === goal) {
      found = true;
      break;
    }
    const cx = cur % w;
    const cy = (cur / w) | 0;
    const gCur = gScore[cur] as number;
    for (let dir = 0; dir < 8; dir++) {
      const dx = DX[dir] as number;
      const dy = DY[dir] as number;
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (!g.pass[n] || closedGen[n] === gen) continue;
      const diagonal = dx !== 0 && dy !== 0;
      if (diagonal && (!g.pass[cy * w + nx] || !g.pass[ny * w + cx])) continue;
      const ng = gCur + (diagonal ? DIAG : ORTHO) * (g.cost[n] as number);
      if (openGen[n] === gen) {
        if (ng >= (gScore[n] as number)) continue;
        gScore[n] = ng;
        keyArr[n] = (ng + (hScore[n] as number)) * H_SPAN + (hScore[n] as number);
        parent[n] = cur;
        siftUp(heapPos[n] as number);
      } else {
        openGen[n] = gen;
        gScore[n] = ng;
        hScore[n] = octile(nx - goalX, ny - goalY, o, d);
        keyArr[n] = (ng + (hScore[n] as number)) * H_SPAN + (hScore[n] as number);
        parent[n] = cur;
        heap[heapSize] = n;
        heapPos[n] = heapSize++;
        siftUp(heapSize - 1);
      }
    }
  }
  if (!found) return null;
  let len = 1;
  for (let i = goal; (parent[i] as number) >= 0; i = parent[i] as number) len++;
  const tiles = new Int32Array(len);
  let i = goal;
  for (let k = len - 1; k >= 0; k--) {
    tiles[k] = i;
    i = parent[i] as number;
  }
  return { tiles, cost: gScore[goal] as number, partial };
}

const DX = [0, 1, 1, 1, 0, -1, -1, -1];
const DY = [-1, -1, 0, 1, 1, 1, 0, -1];

/** Half-width (milli-tiles) of the corridor a shortcut must keep clear: a unit may start anywhere in its tile and drift a little. */
const CLEAR = 480;
/** Spacing (milli-tiles) of the samples along a shortcut. Half a tile, so a blocked tile cannot sit between two samples of a corridor almost one tile wide. */
const SAMPLE = 500;

/**
 * Checks a straight walk from the centre of tile `a` to the centre of tile `b`: every sample along it, and the points
 * `CLEAR` to each side of it, must stand on open tiles. Returns the summed cost percent of the centre-line samples and
 * their count, or null when the corridor is blocked. Integer only (milli-tiles), so it is deterministic.
 */
function lineCost(g: NavGrid, a: number, b: number): { sum: number; cells: number } | null {
  const ax = (a % g.w) * 1000 + 500;
  const ay = fdiv(a, g.w) * 1000 + 500;
  const dx = (b % g.w) * 1000 + 500 - ax;
  const dy = fdiv(b, g.w) * 1000 + 500 - ay;
  const len = isqrt(dx * dx + dy * dy);
  if (len === 0) return { sum: 0, cells: 1 };
  const steps = Math.max(1, Math.ceil(len / SAMPLE));
  const ox = Math.trunc((-dy * CLEAR) / len);
  const oy = Math.trunc((dx * CLEAR) / len);
  const gw = g.w;
  const gh = g.h;
  const pass = g.pass;
  const open = (x: number, y: number): number => {
    const tx = (x / 1000) | 0;
    const ty = (y / 1000) | 0;
    return x >= 0 && y >= 0 && tx < gw && ty < gh && pass[ty * gw + tx] ? ty * gw + tx : -1;
  };
  let sum = 0;
  for (let k = 0; k <= steps; k++) {
    const x = ax + fdiv(dx * k, steps);
    const y = ay + fdiv(dy * k, steps);
    const c = open(x, y);
    if (c < 0 || open(x + ox, y + oy) < 0 || open(x - ox, y - oy) < 0) return null;
    if (k > 0) sum += g.cost[c] as number;
  }
  return { sum, cells: steps };
}

/** A shortcut may cost this many percent more than the A* sub-path it replaces (A* prices a diagonal at 14, a true diagonal is 14.14). */
const SMOOTH_SLACK_PCT = 108;
/** Farthest look-ahead, in path tiles, for one shortcut. Bounds the cost of smoothing a long path. */
const SMOOTH_REACH = 32;

/**
 * String-pulls an A* tile path: from each anchor, jumps to the farthest later tile that a straight line reaches over open
 * ground without costing noticeably more than the original route. Units then walk straight lines instead of the grid's
 * 45 degree dog-legs and stair-steps. The result is a subsequence of `tiles` (start and goal kept). Deterministic.
 */
export function smoothPath(g: NavGrid, tiles: Int32Array): Int32Array {
  const n = tiles.length;
  if (n <= 2) return tiles;
  // prefix[k] = A* cost from tiles[0] to tiles[k]
  const prefix = new Int32Array(n);
  for (let k = 1; k < n; k++) {
    const a = tiles[k - 1] as number;
    const b = tiles[k] as number;
    const diagonal = (a % g.w !== b % g.w) && fdiv(a, g.w) !== fdiv(b, g.w);
    prefix[k] = (prefix[k - 1] as number) + (diagonal ? DIAG : ORTHO) * (g.cost[b] as number);
  }
  const out: number[] = [tiles[0] as number];
  let i = 0;
  while (i < n - 1) {
    let best = i + 1;
    const hi = Math.min(n - 1, i + SMOOTH_REACH);
    for (let j = hi; j > i + 1; j--) {
      const a = tiles[i] as number;
      const b = tiles[j] as number;
      const ddx = (b % g.w) - (a % g.w);
      const ddy = fdiv(b, g.w) - fdiv(a, g.w);
      const lc = lineCost(g, a, b);
      if (!lc) continue;
      const seg = Math.floor((isqrt(100 * (ddx * ddx + ddy * ddy)) * lc.sum) / lc.cells);
      const orig = (prefix[j] as number) - (prefix[i] as number);
      if (seg * 100 <= orig * SMOOTH_SLACK_PCT) {
        best = j;
        break;
      }
    }
    out.push(tiles[best] as number);
    i = best;
  }
  return Int32Array.from(out);
}

/**
 * Drops tiles that lie on a straight run (same step direction as the previous one) and returns the remaining corner tiles,
 * excluding the start tile, as a flat list of tile-centre milli-tile coordinates [x0, y0, x1, y1, ...].
 */
export function toWaypoints(g: Pick<NavGrid, 'w'>, tiles: Int32Array): number[] {
  const out: number[] = [];
  let pdx = 0;
  let pdy = 0;
  for (let i = 1; i < tiles.length; i++) {
    const a = tiles[i - 1] as number;
    const b = tiles[i] as number;
    const dx = (b % g.w) - (a % g.w);
    const dy = fdiv(b, g.w) - fdiv(a, g.w);
    if (i > 1 && dx === pdx && dy === pdy) {
      // same direction: replace the previous waypoint with this tile
      out[out.length - 2] = (b % g.w) * 1000 + 500;
      out[out.length - 1] = fdiv(b, g.w) * 1000 + 500;
    } else {
      out.push((b % g.w) * 1000 + 500, fdiv(b, g.w) * 1000 + 500);
    }
    pdx = dx;
    pdy = dy;
  }
  return out;
}

/** Reference Dijkstra over the same movement rules, O(n^2). Test support only; never called by the engine. */
export function referenceCost(g: NavGrid, s: number, t: number): number {
  const n = g.w * g.h;
  const dist = new Array<number>(n).fill(Infinity);
  const done = new Array<boolean>(n).fill(false);
  dist[s] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && (dist[i] as number) < Infinity && (u < 0 || (dist[i] as number) < (dist[u] as number))) u = i;
    if (u < 0 || u === t) break;
    done[u] = true;
    const ux = u % g.w;
    const uy = fdiv(u, g.w);
    for (let dir = 0; dir < 8; dir++) {
      const dx = DX[dir] as number;
      const dy = DY[dir] as number;
      const nx = ux + dx;
      const ny = uy + dy;
      if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
      const v = ny * g.w + nx;
      if (!g.pass[v]) continue;
      const diagonal = dx !== 0 && dy !== 0;
      if (diagonal && (!g.pass[uy * g.w + nx] || !g.pass[ny * g.w + ux])) continue;
      const nd = (dist[u] as number) + (diagonal ? DIAG : ORTHO) * (g.cost[v] as number);
      if (nd < (dist[v] as number)) dist[v] = nd;
    }
  }
  return dist[t] as number;
}
