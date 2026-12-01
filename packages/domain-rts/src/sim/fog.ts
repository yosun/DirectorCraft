import { TILE, fdiv } from './fixed';
import { footprintOrigin } from './map';
import { FLAG_EXPLORED, FLAG_VISIBLE, type Entity, type EngineState } from './state';

/**
 * Fog of war. Per player two bits per tile: explored (never cleared) and visible (this tick).
 *
 * Vision is a blocking-free circle: radius `sight` tiles, tile (dx, dy) is inside when dx*dx + dy*dy <= r*r + r. Terrain
 * that blocks sight and elevation are ignored in this version (see sim-contract.md, "Known limits"). Teammates share vision.
 *
 * Updates are incremental. Each entity remembers the circle it contributes (`vis`). When its tile or radius changes, the old
 * circle is subtracted and the new one added in the owner's per-tile counters. A tile is visible while its counter is above 0.
 * `explored` is set the first time a counter leaves 0, so it can only grow.
 */

const circles = new Map<number, Int16Array>();

/** Offsets (dx, dy pairs) of the tiles inside a vision circle of radius r. */
export function circleOffsets(r: number): Int16Array {
  let c = circles.get(r);
  if (c) return c;
  const out: number[] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + r) out.push(dx, dy);
  c = Int16Array.from(out);
  circles.set(r, c);
  return c;
}

/** Adds (delta +1) or removes (delta -1) one viewer of radius r at tile (cx, cy) for `player`. */
export function applyCircle(state: EngineState, player: number, cx: number, cy: number, r: number, delta: 1 | -1): void {
  const t = state.tiles;
  const counts = t.vision[player];
  const flags = t.flags[player];
  if (!counts || !flags || r <= 0) return;
  const offs = circleOffsets(r);
  for (let k = 0; k < offs.length; k += 2) {
    const x = cx + (offs[k] as number);
    const y = cy + (offs[k + 1] as number);
    if (x < 0 || y < 0 || x >= t.w || y >= t.h) continue;
    const i = y * t.w + x;
    if (delta > 0) {
      if ((counts[i] as number) === 0) flags[i] = (flags[i] as number) | (FLAG_VISIBLE | FLAG_EXPLORED);
      counts[i] = (counts[i] as number) + 1;
    } else {
      counts[i] = (counts[i] as number) - 1;
      if ((counts[i] as number) === 0) flags[i] = (flags[i] as number) & ~FLAG_VISIBLE;
    }
  }
}

/** Tile an entity looks from: the tile under its position (the centre tile for footprints). */
const viewTile = (e: Entity): [number, number] => [fdiv(e.x, TILE), fdiv(e.y, TILE)];

/** Subtracts an entity's circle and clears it. Call before deleting an entity. */
export function dropVision(state: EngineState, e: Entity): void {
  if (e.vis.r > 0 && e.owner >= 0) applyCircle(state, e.owner, e.vis.x, e.vis.y, e.vis.r, -1);
  e.vis = { x: -1, y: -1, r: 0 };
}

/** The fog system: brings every entity's contribution up to date. Cost is proportional to the entities that changed tile. */
export function updateFog(state: EngineState): void {
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.owner < 0 || e.owner >= state.players.length) continue;
    const r = e.kind === 'unit' || e.kind === 'building' ? e.sight : 0;
    const [tx, ty] = viewTile(e);
    if (e.vis.r === r && (r === 0 || (e.vis.x === tx && e.vis.y === ty))) continue;
    if (e.vis.r > 0) applyCircle(state, e.owner, e.vis.x, e.vis.y, e.vis.r, -1);
    if (r > 0) applyCircle(state, e.owner, tx, ty, r, 1);
    e.vis = r > 0 ? { x: tx, y: ty, r } : { x: -1, y: -1, r: 0 };
  }
}

/** A temporary extra viewer (a reveal spell). Stored in `state.ext.reveals` so that restore can rebuild the vision counters from it. */
export interface Reveal {
  /** Player who sees. */
  p: number;
  /** Centre tile. */
  x: number;
  y: number;
  r: number;
  /** Tick at which it ends (exclusive). */
  until: number;
}
export const revealsOf = (state: Pick<EngineState, 'ext'>): Reveal[] => (Array.isArray(state.ext.reveals) ? (state.ext.reveals as unknown as Reveal[]) : []);

/** Recomputes the counters and the visible bits from the entities' `vis` circles and the active reveals. Used by restore and by tests as the oracle. */
export function rebuildVision(state: EngineState): void {
  const t = state.tiles;
  for (let p = 0; p < t.vision.length; p++) {
    (t.vision[p] as Uint16Array).fill(0);
    const f = t.flags[p] as Uint8Array;
    for (let i = 0; i < f.length; i++) f[i] = (f[i] as number) & FLAG_EXPLORED;
  }
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.vis.r > 0 && e.owner >= 0) applyCircle(state, e.owner, e.vis.x, e.vis.y, e.vis.r, 1);
  }
  for (const r of revealsOf(state)) applyCircle(state, r.p, r.x, r.y, r.r, 1);
}

// ------------------------------------------------------------------------------------------------------------------ queries

const sameTeam = (state: EngineState, a: number, b: number): boolean => a === b || (state.players[a] !== undefined && state.players[b] !== undefined && state.players[a]!.team === state.players[b]!.team);

/** Flag bits of a tile as seen by `player` and the player's teammates. */
export function tileFlags(state: EngineState, player: number, tx: number, ty: number): number {
  const t = state.tiles;
  if (tx < 0 || ty < 0 || tx >= t.w || ty >= t.h) return 0;
  const i = ty * t.w + tx;
  let f = 0;
  for (let p = 0; p < t.flags.length; p++) if (sameTeam(state, player, p)) f |= (t.flags[p] as Uint8Array)[i] as number;
  return f;
}

export const isTileVisible = (state: EngineState, player: number, tx: number, ty: number): boolean => (tileFlags(state, player, tx, ty) & FLAG_VISIBLE) !== 0;
export const isTileExplored = (state: EngineState, player: number, tx: number, ty: number): boolean => (tileFlags(state, player, tx, ty) & FLAG_EXPLORED) !== 0;

/** Is the entity visible to the player this tick: own and allied entities always, others when a tile they occupy is visible. */
export function isEntityVisibleTo(state: EngineState, player: number, e: Entity): boolean {
  if (e.owner >= 0 && sameTeam(state, player, e.owner)) return true;
  if (e.fw > 0 && e.fh > 0) {
    const { tx, ty } = footprintOrigin(e);
    for (let y = ty; y < ty + e.fh; y++) for (let x = tx; x < tx + e.fw; x++) if (isTileVisible(state, player, x, y)) return true;
    return false;
  }
  const [tx, ty] = viewTile(e);
  return isTileVisible(state, player, tx, ty);
}

/** True once any tile of the entity's footprint (or its tile) has ever been explored: buildings and nodes stay on the map as remembered. */
export function isEntityExploredBy(state: EngineState, player: number, e: Entity): boolean {
  if (e.fw > 0 && e.fh > 0) {
    const { tx, ty } = footprintOrigin(e);
    for (let y = ty; y < ty + e.fh; y++) for (let x = tx; x < tx + e.fw; x++) if (isTileExplored(state, player, x, y)) return true;
    return false;
  }
  const [tx, ty] = viewTile(e);
  return isTileExplored(state, player, tx, ty);
}
