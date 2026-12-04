import type { Layer } from '../ruleset';
import type { SystemContext } from './context';
import { TILE, approach, clamp, dist, dist2, facingOf, fdiv, idiv, isqrt, stepLength } from './fixed';
import { inBounds, walkable } from './map';
import { getNavGrid, findPath, smoothPath, toWaypoints, type NavGrid } from './path';
import type { Entity, EngineState, Nav, Order } from './state';

/**
 * Orders to navigation, and navigation to motion.
 *
 * Jams are resolved in escalating steps: sidestep around the blocker, ask an idle friend to step aside, after
 * GHOST_AFTER_TICKS pass through units of a higher id, after STUCK_REPATH plan again, after MAX_REPATHS give up the order.
 *
 * Two systems:
 *  - `orders` (lane 100) turns the active order of each unit into a navigation request (`nav`) and retires finished orders.
 *    It handles move, attack-move, patrol, hold and follow. Orders R2 adds (attack, gather, build, ...) leave `nav` to R2,
 *    which calls `requestMove`.
 *  - `movement` (lane 700) executes every `nav`: pathing within a per-tick query budget, waypoint following, avoidance of
 *    other units on the same layer, stuck resolution. Air units fly straight; ground and naval units use A*.
 */

export const PATH_BUDGET_PER_TICK = 32;
/** Ticks of being blocked before a repath. */
export const STUCK_REPATH = 20;
/** Repaths (each after STUCK_REPATH blocked ticks) before the order is abandoned: about 24 s of being blocked at 10 ticks per second. */
export const MAX_REPATHS = 12;
/** Blocked ticks after which a unit stops colliding with units of a higher id (it ghosts through them), so a jam always has one unit that can move. */
export const GHOST_AFTER_TICKS = 4;
/** A unit blocked this long within GIVE_UP_DISTANCE of its goal counts as arrived (crowded goal). */
export const GIVE_UP_DISTANCE = 2500;
export const GIVE_UP_NEAR_TICKS = 8;
export const FOLLOW_DISTANCE = 2000;
export const FOLLOW_REPATH_TICKS = 8;
export const MAX_ORDER_QUEUE = 16;
const PUSH_STEP = 300;
const BEST_RESET = 1_000_000_000;
/** A tick counts as progress when it brings the unit this much closer (milli-tiles) than ever before to the current corner. */
const PROGRESS_EPS = 40;
/** Intermediate path corners closer than this (milli-tiles) count as reached. Under half a tile, so a corner is never skipped through a wall. */
export const WAYPOINT_REACH = 300;

// ------------------------------------------------------------------------------------------------------------- requests

/** Asks the movement system to take `e` to (gx, gy). Re-requesting the same goal keeps the current path. */
export function requestMove(e: Entity, gx: number, gy: number, range: number, speedCap: number): void {
  const n = e.nav;
  if (n && n.gx === gx && n.gy === gy && n.range === range && n.state !== 'failed' && n.state !== 'arrived') {
    n.speedCap = speedCap;
    return;
  }
  e.nav = { gx, gy, range, state: 'pending', path: [], wp: 0, stuck: 0, best: BEST_RESET, repaths: 0, speedCap, rem: n ? n.rem : 0, pathTick: -1 };
}

export const clearNav = (e: Entity): void => {
  e.nav = null;
};

/**
 * Slot targets for a group move: a near-square grid centred on (x, y), one tile apart. Units nearest the target take the
 * slots nearest the group, so the group does not cross itself. Returns one [x, y] per input unit, in input order.
 */
export function formationTargets(units: readonly Entity[], x: number, y: number, size: number): Array<[number, number]> {
  const n = units.length;
  if (n <= 1) return units.map(() => [x, y]);
  let cols = isqrt(n);
  if (cols * cols < n) cols++;
  const rows = fdiv(n + cols - 1, cols);
  const max = size * TILE - HALF;
  const slots: Array<{ x: number; y: number; order: number }> = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      slots.push({ x: clamp(x + (2 * c - (cols - 1)) * 500, HALF, max), y: clamp(y + (2 * r - (rows - 1)) * 500, HALF, max), order: r * cols + c });
    }
  let cx = 0;
  let cy = 0;
  for (const u of units) {
    cx += u.x;
    cy += u.y;
  }
  cx = idiv(cx, n);
  cy = idiv(cy, n);
  slots.sort((a, b) => dist2(a.x, a.y, cx, cy) - dist2(b.x, b.y, cx, cy) || a.order - b.order);
  const byDistance = units.map((u, i) => ({ i, d: dist2(u.x, u.y, x, y), id: u.id })).sort((a, b) => a.d - b.d || a.id - b.id);
  const out: Array<[number, number]> = units.map(() => [x, y]);
  byDistance.forEach((u, k) => {
    const s = slots[k] as { x: number; y: number };
    out[u.i] = [s.x, s.y];
  });
  return out;
}
const HALF = 500;

// ------------------------------------------------------------------------------------------------------------- orders system

const popOrder = (e: Entity): void => {
  e.orders.shift();
  e.nav = null;
};

/** Runs the order handlers once. A finished order is retired and the next one is started in the same tick. */
export function ordersSystem(ctx: SystemContext): void {
  const { state } = ctx;
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind !== 'unit') continue;
    for (let guard = 0; guard < 4; guard++) {
      const o = e.orders[0];
      if (!o) {
        if (e.nav && (e.nav.state === 'arrived' || e.nav.state === 'failed')) e.nav = null;
        break;
      }
      if (!handleOrder(state, e, o, ctx.tick)) break;
    }
  }
}

/** Returns true when the order finished and the next one should be looked at immediately. */
function handleOrder(state: EngineState, e: Entity, o: Order, tick: number): boolean {
  switch (o.type) {
    case 'move':
    case 'attack-move': {
      if (e.nav && e.nav.gx === o.x && e.nav.gy === o.y && (e.nav.state === 'arrived' || e.nav.state === 'failed')) {
        popOrder(e);
        return true;
      }
      requestMove(e, o.x, o.y, 0, o.speedCap);
      return false;
    }
    case 'patrol': {
      const tx = o.leg === 0 ? o.bx : o.ax;
      const ty = o.leg === 0 ? o.by : o.ay;
      if (e.nav && e.nav.gx === tx && e.nav.gy === ty && (e.nav.state === 'arrived' || e.nav.state === 'failed')) {
        o.leg = o.leg === 0 ? 1 : 0;
        e.nav = null;
        return false;
      }
      requestMove(e, tx, ty, 0, o.speedCap);
      return false;
    }
    case 'hold':
      e.nav = null;
      return false;
    case 'follow': {
      const target = state.entities[o.target];
      if (!target) {
        popOrder(e);
        return true;
      }
      const d = dist(e.x, e.y, target.x, target.y);
      if (d <= o.dist) {
        if (e.nav) e.nav = null;
        return false;
      }
      const stale = !e.nav || e.nav.state === 'arrived' || e.nav.state === 'failed' || (dist(e.nav.gx, e.nav.gy, target.x, target.y) > 1500 && tick - e.nav.pathTick >= FOLLOW_REPATH_TICKS);
      if (stale) requestMove(e, target.x, target.y, o.dist, o.speedCap);
      return false;
    }
    default:
      // attack, gather, return, build, repair, cast, load, unload and custom orders belong to R2 and R5 systems.
      return false;
  }
}

// ------------------------------------------------------------------------------------------------------------ unit index

/** Spatial hash of collidable units, one cell per tile. Rebuilt every step. Lookups never depend on insertion order. */
class UnitGrid {
  private cells = new Map<number, Entity[]>();
  constructor(private readonly w: number) {}
  private key(x: number, y: number): number {
    return fdiv(y, TILE) * this.w + fdiv(x, TILE);
  }
  add(e: Entity): void {
    const k = this.key(e.x, e.y);
    const c = this.cells.get(k);
    if (c) c.push(e);
    else this.cells.set(k, [e]);
  }
  remove(e: Entity, x: number, y: number): void {
    const c = this.cells.get(this.key(x, y));
    if (!c) return;
    const i = c.indexOf(e);
    if (i >= 0) c.splice(i, 1);
  }
  /** The lowest-id unit on the same layer that currently overlaps `e`. */
  overlapping(e: Entity): Entity | undefined {
    const cx = fdiv(e.x, TILE);
    const cy = fdiv(e.y, TILE);
    let best: Entity | undefined;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const c = this.cells.get((cy + dy) * this.w + cx + dx);
        if (!c) continue;
        for (const u of c) {
          if (u === e || u.layer !== e.layer) continue;
          const sep = e.radius + u.radius;
          if (dist2(e.x, e.y, u.x, u.y) < sep * sep && (!best || u.id < best.id)) best = u;
        }
      }
    return best;
  }
  /** Lowest-id unit on the same layer that `e` would run into at (nx, ny), or undefined. Overlapping units may move apart. */
  blocker(e: Entity, nx: number, ny: number, ghost = false): Entity | undefined {
    const cx = fdiv(nx, TILE);
    const cy = fdiv(ny, TILE);
    let best: Entity | undefined;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const c = this.cells.get((cy + dy) * this.w + cx + dx);
        if (!c) continue;
        for (const u of c) {
          if (u === e || u.layer !== e.layer || (ghost && u.id > e.id)) continue;
          const sep = e.radius + u.radius;
          const dn = dist2(nx, ny, u.x, u.y);
          if (dn < sep * sep && dn < dist2(e.x, e.y, u.x, u.y) && (!best || u.id < best.id)) best = u;
        }
      }
    return best;
  }
}

function unitGrid(ctx: SystemContext): UnitGrid {
  let g = ctx.scratch.get('unit-grid') as UnitGrid | undefined;
  if (!g) {
    g = new UnitGrid(ctx.state.tiles.w);
    for (const k in ctx.state.entities) {
      const e = ctx.state.entities[k] as Entity;
      if (e.kind === 'unit' && e.radius > 0) g.add(e);
    }
    ctx.scratch.set('unit-grid', g);
  }
  return g;
}

function navGrid(ctx: SystemContext, layer: Layer): NavGrid {
  const key = `nav:${layer}`;
  let g = ctx.scratch.get(key) as NavGrid | undefined;
  if (!g) {
    g = getNavGrid(ctx.rx, ctx.state.tiles, layer);
    ctx.scratch.set(key, g);
  }
  return g;
}

// --------------------------------------------------------------------------------------------------------- movement system

/** May a unit of `layer` go from (ax, ay) to (bx, by)? The destination must be walkable and no corner may be cut. */
function stepAllowed(ctx: SystemContext, layer: Layer, ax: number, ay: number, bx: number, by: number): boolean {
  const t = ctx.state.tiles;
  const tax = fdiv(ax, TILE);
  const tay = fdiv(ay, TILE);
  const tbx = fdiv(bx, TILE);
  const tby = fdiv(by, TILE);
  if (!inBounds(t, tbx, tby)) return false;
  // A unit standing on a blocked tile (a building went up under it) may walk out in any direction.
  if (!walkable(ctx.rx, t, layer, tax, tay)) return true;
  if (tax === tbx && tay === tby) return true;
  if (!walkable(ctx.rx, t, layer, tbx, tby)) return false;
  if (tax !== tbx && tay !== tby) return walkable(ctx.rx, t, layer, tbx, tay) && walkable(ctx.rx, t, layer, tax, tby);
  return true;
}

function move(grid: UnitGrid | null, e: Entity, x: number, y: number): void {
  if (grid && e.radius > 0 && (fdiv(e.x, TILE) !== fdiv(x, TILE) || fdiv(e.y, TILE) !== fdiv(y, TILE))) {
    grid.remove(e, e.x, e.y);
    e.x = x;
    e.y = y;
    grid.add(e);
  } else {
    e.x = x;
    e.y = y;
  }
}

/** Candidate sidestep vectors for a blocked step (vx, vy): 45 and 90 degrees to each side, side order set by id parity. */
function sidesteps(vx: number, vy: number, id: number): Array<[number, number]> {
  const l45: [number, number] = [idiv((vx - vy) * 707, 1000), idiv((vx + vy) * 707, 1000)];
  const r45: [number, number] = [idiv((vx + vy) * 707, 1000), idiv((vy - vx) * 707, 1000)];
  const l90: [number, number] = [-vy, vx];
  const r90: [number, number] = [vy, -vx];
  return id % 2 === 0 ? [l45, r45, l90, r90] : [r45, l45, r90, l90];
}

function computePath(ctx: SystemContext, e: Entity, nav: Nav): boolean {
  const size = ctx.state.tiles.w * TILE;
  if (e.layer === 'air') {
    nav.path = [clamp(nav.gx, 0, size - 1), clamp(nav.gy, 0, ctx.state.tiles.h * TILE - 1)];
  } else {
    const g = navGrid(ctx, e.layer);
    const res = findPath(g, fdiv(e.x, TILE), fdiv(e.y, TILE), fdiv(nav.gx, TILE), fdiv(nav.gy, TILE));
    if (!res) {
      nav.state = 'failed';
      return false;
    }
    // A route that already got stuck once is walked tile by tile: the safe fallback when a shortcut misjudged a corner.
    const wps = toWaypoints(g, nav.repaths === 0 ? smoothPath(g, res.tiles) : res.tiles);
    if (!res.partial) {
      if (wps.length >= 2) {
        wps[wps.length - 2] = nav.gx;
        wps[wps.length - 1] = nav.gy;
      } else wps.push(nav.gx, nav.gy);
    }
    nav.path = wps;
  }
  nav.wp = 0;
  nav.best = BEST_RESET;
  nav.state = 'moving';
  nav.pathTick = ctx.tick;
  return true;
}

export function movementSystem(ctx: SystemContext): void {
  const { state } = ctx;
  let budget = PATH_BUDGET_PER_TICK;
  let grid: UnitGrid | null = null;
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    const nav = e.nav;
    if (!nav || e.kind !== 'unit' || nav.state === 'arrived' || nav.state === 'failed') continue;

    if (nav.range > 0 && dist2(e.x, e.y, nav.gx, nav.gy) <= nav.range * nav.range) {
      nav.state = 'arrived';
      continue;
    }
    if (nav.state === 'pending') {
      if (e.layer !== 'air') {
        if (budget <= 0) continue;
        budget--;
      }
      if (!computePath(ctx, e, nav)) continue;
    }
    if (nav.wp * 2 >= nav.path.length) {
      nav.state = 'arrived';
      continue;
    }
    // Intermediate corners within reach count as reached, so a unit parked beside a corner cannot hold up the column behind it.
    while (nav.wp * 2 + 2 < nav.path.length && dist2(e.x, e.y, nav.path[nav.wp * 2] as number, nav.path[nav.wp * 2 + 1] as number) <= WAYPOINT_REACH * WAYPOINT_REACH) {
      nav.wp++;
      nav.best = BEST_RESET;
    }
    const wx = nav.path[nav.wp * 2] as number;
    const wy = nav.path[nav.wp * 2 + 1] as number;
    // The next corner became blocked (a building went up): plan again.
    if (e.layer !== 'air' && !walkable(ctx.rx, state.tiles, e.layer, fdiv(wx, TILE), fdiv(wy, TILE))) {
      nav.state = 'pending';
      nav.repaths++;
      if (nav.repaths > MAX_REPATHS) nav.state = 'failed';
      continue;
    }

    const cap = nav.speedCap > 0 && nav.speedCap < e.speed ? nav.speedCap : e.speed;
    const sl = stepLength(cap, state.ticksPerSecond, nav.rem);
    nav.rem = sl.rem;
    if (sl.step === 0) continue;
    const [px, py] = approach(e.x, e.y, wx, wy, sl.step);
    if (px === e.x && py === e.y) {
      nav.wp++;
      nav.best = BEST_RESET;
      if (nav.wp * 2 >= nav.path.length) nav.state = 'arrived';
      continue;
    }
    // Progress is measured against the best distance to this corner, so a unit that shuffles sideways in a jam still counts as stuck.
    const before = dist(e.x, e.y, wx, wy);
    const progressed = before < nav.best - PROGRESS_EPS;
    if (progressed) nav.best = before;
    const vx = px - e.x;
    const vy = py - e.y;
    let nx = px;
    let ny = py;
    let ok = stepAllowed(ctx, e.layer, e.x, e.y, nx, ny);
    if (ok && e.radius > 0) {
      grid ??= unitGrid(ctx);
      const ghost = nav.stuck >= GHOST_AFTER_TICKS;
      let b = grid.blocker(e, nx, ny, ghost);
      if (b && b.owner === e.owner && b.orders.length === 0 && b.nav === null) {
        // Idle friend in the way: ask it to step aside.
        const away = approach(b.x, b.y, b.x + (b.x - e.x || 1), b.y + (b.y - e.y || 1), PUSH_STEP);
        if (stepAllowed(ctx, b.layer, b.x, b.y, away[0], away[1]) && !grid.blocker(b, away[0], away[1])) {
          move(grid, b, away[0], away[1]);
          b = grid.blocker(e, nx, ny, ghost);
        }
      }
      if (b) {
        ok = false;
        for (const [sx, sy] of sidesteps(vx, vy, e.id)) {
          const cx = e.x + sx;
          const cy = e.y + sy;
          if (stepAllowed(ctx, e.layer, e.x, e.y, cx, cy) && !grid.blocker(e, cx, cy, ghost)) {
            nx = cx;
            ny = cy;
            ok = true;
            break;
          }
        }
      }
    }
    if (progressed) nav.stuck = 0;
    else noProgress(e, nav);
    if (nav.state !== 'moving') continue;
    if (!ok) continue;
    e.facing = facingOf(nx - e.x, ny - e.y, e.facing);
    move(grid, e, nx, ny);
    if (nx === wx && ny === wy) {
      nav.stuck = 0;
      nav.wp++;
      nav.best = BEST_RESET;
      if (nav.wp * 2 >= nav.path.length) nav.state = 'arrived';
    }
  }
  settle(ctx);
}

/** The most an idle unit slides per tick to get out from under another unit. */
const SETTLE_STEP = 100;

/**
 * Idle units that overlap another unit drift apart (the one with the higher id moves, or the idle one when the other is on
 * the move), so a group that finished its move does not stay stacked. Walls and other units still block the drift.
 */
function settle(ctx: SystemContext): void {
  const { state } = ctx;
  let grid: UnitGrid | undefined;
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind !== 'unit' || e.radius === 0 || e.nav !== null) continue;
    grid ??= unitGrid(ctx);
    const u = grid.overlapping(e);
    if (!u) continue;
    if (u.nav === null && u.id > e.id) continue; // the higher id of an idle pair is the one that moves
    const sep = e.radius + u.radius;
    const d = dist(e.x, e.y, u.x, u.y);
    const len = Math.min(SETTLE_STEP, idiv(sep - d, 2) + 1);
    const dx = e.x - u.x;
    const dy = e.y - u.y;
    const [tx, ty] = dx === 0 && dy === 0 ? [e.x + (e.id % 2 === 0 ? 1000 : 0), e.y + (e.id % 2 === 0 ? 0 : 1000)] : [e.x + dx, e.y + dy];
    const [nx, ny] = approach(e.x, e.y, tx, ty, len);
    if (stepAllowed(ctx, e.layer, e.x, e.y, nx, ny) && !grid.blocker(e, nx, ny)) move(grid, e, nx, ny);
  }
}

/** One more tick without progress toward the next corner: arrive when crowded out near the goal, repath when stuck for long, give up eventually. */
function noProgress(e: Entity, nav: Nav): void {
  nav.stuck++;
  if (nav.stuck >= GIVE_UP_NEAR_TICKS && dist(e.x, e.y, nav.gx, nav.gy) <= GIVE_UP_DISTANCE) nav.state = 'arrived';
  else if (nav.stuck >= STUCK_REPATH) {
    nav.stuck = 0;
    nav.repaths++;
    nav.state = nav.repaths > MAX_REPATHS ? 'failed' : 'pending';
  }
}
