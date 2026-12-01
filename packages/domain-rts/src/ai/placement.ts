import type { BuildingDef } from '../ruleset';
import { canAfford } from '../sim/economy';
import { TILE, dist2, fdiv, idiv } from '../sim/fixed';
import { isTileExplored, isTileVisible } from '../sim/fog';
import { validatePlacement } from '../sim/build';
import { footprintOrigin, inBounds } from '../sim/map';
import { ruleParams } from '../sim/params';
import { tileGap } from '../sim/production-util';
import type { Entity } from '../sim/state';
import { MAX_BAD } from './schema';
import { held, hold, issue, type Mind } from './mind';

/**
 * Placement search for the production manager. It scans rings of candidate footprints around an anchor, drops the obvious
 * misses with cheap tile reads (free ground with a one-tile margin so workers and units can walk between buildings, clear of
 * resource nodes and of the walk from the town hall to its nodes), and runs the engine's own `validatePlacement` (the check a
 * human player's placement meets, builder reachability, power field and creep rules included) on the rest. The first valid
 * candidate wins. At most `VALIDATIONS` engine checks are spent per search.
 */

const VALIDATIONS = 48;

export interface SpotOpts {
  /** First and last ring (Chebyshev distance in tiles from the anchor). */
  minRing: number;
  maxRing: number;
  /** Free margin around the footprint in tiles (a town hall needs none: the engine keeps it away from nodes itself). */
  pad: number;
  /** Keep this many tiles clear around resource nodes and the town hall to node walks. */
  keepClear: boolean;
}

export const SPOT_DEFAULT: SpotOpts = { minRing: 2, maxRing: 14, pad: 1, keepClear: true };

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const clearRects = (m: Mind, ax: number, ay: number, reach: number): { rects: Rect[]; lanes: Array<[number, number, number, number]> } => {
  const rects: Rect[] = [];
  const lanes: Array<[number, number, number, number]> = [];
  for (const n of m.view.nodes) {
    const nx = fdiv(n.x, TILE);
    const ny = fdiv(n.y, TILE);
    if (Math.abs(nx - ax) > reach || Math.abs(ny - ay) > reach) continue;
    const o = footprintOrigin(n);
    rects.push({ x0: o.tx - 2, y0: o.ty - 2, x1: o.tx + n.fw + 1, y1: o.ty + n.fh + 1 });
    for (const h of m.view.halls) {
      const hx = fdiv(h.x, TILE);
      const hy = fdiv(h.y, TILE);
      if (Math.abs(hx - nx) <= 14 && Math.abs(hy - ny) <= 14) lanes.push([hx, hy, nx, ny]);
    }
  }
  return { rects, lanes };
};

/** Squared distance in tiles from point (px, py) to the segment (ax, ay)-(bx, by). Integer. */
function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist2(px, py, ax, ay);
  let t = (px - ax) * dx + (py - ay) * dy;
  if (t < 0) t = 0;
  else if (t > len2) t = len2;
  // point on the segment scaled by len2: (ax + dx*t/len2); compare in units of 1/len2^2 to stay in integers
  const qx = ax * len2 + dx * t - px * len2;
  const qy = ay * len2 + dy * t - py * len2;
  return Math.trunc((qx * qx + qy * qy) / (len2 * len2));
}

/**
 * A valid footprint origin for `def` near the anchor tile, or the reason the last engine check gave (`'none'` when no candidate
 * reached it). `builder` must be a worker that can build `def`.
 */
export function findSpot(m: Mind, def: BuildingDef, ax: number, ay: number, builder: Entity, opts: SpotOpts = SPOT_DEFAULT): { tx: number; ty: number } | string {
  const t = m.state.tiles;
  const { w, h } = def.footprint;
  const { rects, lanes } = opts.keepClear ? clearRects(m, ax, ay, opts.maxRing + 8) : { rects: [], lanes: [] };
  const bad = m.ai.bad;
  const params = ruleParams(m.rx.ruleset);
  const isHall = def.role === 'town-hall';
  const dropOff = def.dropOff.length > 0 && def.role !== 'extractor';
  let tries = 0;
  let last = 'none';
  for (let r = opts.minRing; r <= opts.maxRing; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const tx = ax + dx - idiv(w, 2);
        const ty = ay + dy - idiv(h, 2);
        const p = opts.pad;
        if (tx - p < 0 || ty - p < 0 || tx + w + p > t.w || ty + h + p > t.h) continue;
        if (bad.some((b) => b.tx === tx && b.ty === ty && b.until > m.tick)) continue;
        // cheap miss test: the padded rectangle is free ground
        let free = true;
        for (let y = ty - p; y < ty + h + p && free; y++)
          for (let x = tx - p; x < tx + w + p; x++) {
            if (t.structure[y * t.w + x] !== 0) {
              free = false;
              break;
            }
          }
        if (!free) continue;
        // terrain the building may stand on, and the fog rule of the ruleset, before the engine is asked
        let ground = true;
        for (let y = ty; y < ty + h && ground; y++) for (let x = tx; x < tx + w; x++) if (!m.rx.buildable[t.terrain[y * t.w + x] as number]) {
          ground = false;
          break;
        }
        if (!ground) continue;
        const cx = tx + idiv(w, 2);
        const cy = ty + idiv(h, 2);
        if (params.placementFog === 'explored' && !isTileExplored(m.state, m.me, cx, cy)) continue;
        if (params.placementFog === 'visible' && !isTileVisible(m.state, m.me, cx, cy)) {
          last = 'not-visible';
          continue;
        }
        if (dropOff && m.view.nodes.some((n) => { const o = footprintOrigin(n); return tileGap(tx, ty, w, h, o.tx, o.ty, n.fw, n.fh) < params.dropOffNodeGapTiles; })) continue;
        if (isHall && m.view.buildings.some((b) => b.role === 'town-hall' && tileGap(tx, ty, w, h, footprintOrigin(b).tx, footprintOrigin(b).ty, b.fw, b.fh) < params.townHallGapTiles)) continue;
        if (rects.some((q) => tx + w > q.x0 && tx <= q.x1 && ty + h > q.y0 && ty <= q.y1)) continue;
        if (lanes.some((l) => segDist2(cx, cy, l[0], l[1], l[2], l[3]) < 9)) continue;
        if (tries++ >= VALIDATIONS) return last;
        const why = validatePlacement(m.state, m.rx, m.me, def, tx, ty, { builder: builder.id });
        if (why === null) return { tx, ty };
        last = why;
      }
  return last;
}

/** Nearest worker that can build `def`: not carrying, not already building, then by distance to (x, y) in milli-tiles. */
export function pickBuilder(m: Mind, def: BuildingDef, x: number, y: number): Entity | undefined {
  let best: Entity | undefined;
  let bestScore = Infinity;
  for (const w of m.view.workers) {
    if (w.construction !== null || w.id === m.ai.scout.id || !m.rx.units.get(w.defId)?.builds.includes(def.id)) continue;
    const o = w.orders[0]?.type;
    if (o === 'build' || o === 'repair') continue;
    const score = dist2(w.x, w.y, x, y) + (w.carry ? 400_000_000 : 0) + (o === 'gather' ? 0 : -1_000_000);
    if (score < bestScore) {
      bestScore = score;
      best = w;
    }
  }
  return best;
}

/** Cost plus what is already held back. */
export const plus = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): Record<string, number> => {
  const out: Record<string, number> = { ...a };
  for (const k in b) out[k] = (out[k] ?? 0) + (b[k] as number);
  return out;
};

export type PlaceResult = 'ok' | 'afford' | 'builder' | 'spot' | 'refused' | 'wait';

/**
 * Puts a building of `defId` near the anchor tile: picks the builder, finds a spot and issues `build`. 'afford' means the
 * stock is short (the caller reserves it), 'wait' that a recent failure keeps this definition off for a while.
 */
export function place(m: Mind, defId: string, ax: number, ay: number, opts: SpotOpts = SPOT_DEFAULT): PlaceResult {
  const def = m.rx.buildings.get(defId);
  if (!def) return 'spot';
  const key = `pl:${defId}`;
  if (held(m, key)) return 'wait';
  const p = m.state.players[m.me];
  if (!p || !canAfford(p, def.cost) || !canAfford(p, plus(def.cost, m.reserve))) return 'afford';
  const builder = pickBuilder(m, def, ax * TILE + 500, ay * TILE + 500);
  if (!builder) {
    hold(m, key, 40);
    return 'builder';
  }
  const spot = findSpot(m, def, ax, ay, builder, opts);
  if (typeof spot === 'string') {
    // a short wait: units may walk away, a node may open up, an unexplored tile may become visible
    hold(m, key, spot === 'not-visible' || spot === 'not-explored' ? 60 : 80);
    return 'spot';
  }
  const why = issue(m, { type: 'build', ids: [builder.id], def: defId, tx: spot.tx, ty: spot.ty, queue: false });
  if (why !== null) {
    m.ai.bad.push({ tx: spot.tx, ty: spot.ty, until: m.tick + 300 });
    if (m.ai.bad.length > MAX_BAD) m.ai.bad.shift();
    hold(m, key, 30);
    return 'refused';
  }
  noteBuilt(m, defId);
  return 'ok';
}

/**
 * After a successful `build` command the new site is added to the view, so the managers that run later in the same decision
 * count it (the view was built before the command).
 */
export function noteBuilt(m: Mind, defId: string): void {
  const site = m.state.entities[m.state.nextId - 1];
  if (!site || site.kind !== 'building' || site.owner !== m.me || site.defId !== defId) return;
  m.view.buildings.push(site);
  m.view.sites.push(site);
  m.view.have.set(defId, (m.view.have.get(defId) ?? 0) + 1);
}
