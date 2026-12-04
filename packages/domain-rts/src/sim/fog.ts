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

/** The fog system: brings every entity's contribution up to date. Cost is proportional to the entities that changed tile, plus the buildings for the seen list. */
export function updateFog(state: EngineState): void {
  updateVision(state);
  updateSeen(state);
}

function updateVision(state: EngineState): void {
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

// ------------------------------------------------------------------------------------------------------- remembered buildings

/**
 * What a player last saw of a building that is not theirs or an ally's (G-RTS-132). `state.ext.seen` maps a player id to a list of these,
 * ordered by building id. The fog system keeps it: a building whose footprint is visible is written (or refreshed) with its present state;
 * an entry whose footprint is visible while the building is no longer there is dropped. A building destroyed or moved while unseen therefore
 * stays on the list until the player looks at the spot again. The key is absent while no list has an entry, so a game that never sees an
 * enemy building hashes as it did before this existed. Part of `ext`, so it is hashed, snapshotted and restored.
 */
export interface SeenBuilding {
  id: number;
  /** Definition id, role and faction: what to draw. */
  d: string;
  r: string;
  f: string;
  /** Owner player id (-1 neutral). */
  o: number;
  /** Footprint centre in milli-tiles and size in tiles. */
  x: number;
  y: number;
  w: number;
  h: number;
  hp: number;
  mh: number;
  /** Construction progress in permille, -1 when finished. */
  cp: number;
  /** Tick at which this state was recorded (the last tick it changed in view). */
  t: number;
}

const seenStore = (state: Pick<EngineState, 'ext'>): Record<string, SeenBuilding[]> | null =>
  state.ext.seen !== null && typeof state.ext.seen === 'object' && !Array.isArray(state.ext.seen) ? (state.ext.seen as unknown as Record<string, SeenBuilding[]>) : null;

/** The buildings `player` remembers, as last seen (read only). Empty for a spectator (-1). */
export const seenBuildings = (state: Pick<EngineState, 'ext'>, player: number): readonly SeenBuilding[] => seenStore(state)?.[String(player)] ?? [];

const footprintSeen = (state: EngineState, player: number, e: Pick<Entity, 'x' | 'y' | 'fw' | 'fh'>): boolean => {
  const { tx, ty } = footprintOrigin(e);
  for (let y = ty; y < ty + e.fh; y++) for (let x = tx; x < tx + e.fw; x++) if (isTileVisible(state, player, x, y)) return true;
  return false;
};

const snapshotOf = (e: Entity, tick: number): SeenBuilding => ({
  id: e.id,
  d: e.defId,
  r: e.role,
  f: e.faction,
  o: e.owner,
  x: e.x,
  y: e.y,
  w: e.fw,
  h: e.fh,
  hp: e.hp,
  mh: e.maxHp,
  cp: e.construction ? Math.floor((e.construction.progress * 1000) / Math.max(1, e.construction.total)) : -1,
  t: tick,
});

function updateSeen(state: EngineState): void {
  const players = state.players.length;
  let store = seenStore(state);
  let any = false;
  const buildings: Entity[] = [];
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind === 'building' && e.fw > 0 && e.fh > 0) buildings.push(e);
  }
  for (let p = 0; p < players; p++) {
    const list = store?.[String(p)];
    if (!list && buildings.length === 0) continue;
    const next: SeenBuilding[] = [];
    const fresh = new Set<number>();
    for (const e of buildings) {
      if (e.owner >= 0 && sameTeam(state, p, e.owner)) continue;
      if (!footprintSeen(state, p, e)) continue;
      fresh.add(e.id);
      next.push(snapshotOf(e, state.tick));
    }
    // an older entry stays unless its ground is in view now (then the building is either refreshed above or gone)
    for (const old of list ?? []) {
      if (fresh.has(old.id) || footprintSeen(state, p, { x: old.x, y: old.y, fw: old.w, fh: old.h })) continue;
      next.push(old);
    }
    if (next.length === 0 && !list) continue;
    next.sort((a, b) => a.id - b.id);
    // keep the old object when nothing but the tick changed, so a still scene does not rewrite state
    if (list && sameList(list, next)) continue;
    if (!store) {
      store = {};
      state.ext.seen = store as unknown as (typeof state.ext)[string];
    }
    if (next.length === 0) delete store[String(p)];
    else store[String(p)] = next;
    any = true;
  }
  if (any && store && Object.keys(store).length === 0) delete state.ext.seen;
}

const sameList = (a: readonly SeenBuilding[], b: readonly SeenBuilding[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as SeenBuilding;
    const y = b[i] as SeenBuilding;
    if (x.id !== y.id || x.d !== y.d || x.o !== y.o || x.x !== y.x || x.y !== y.y || x.hp !== y.hp || x.mh !== y.mh || x.cp !== y.cp || x.w !== y.w || x.h !== y.h) return false;
  }
  return true;
};

/** Is the building remembered by `player` (its id is on the list)? */
export const isBuildingRemembered = (state: Pick<EngineState, 'ext'>, player: number, id: number): boolean => seenBuildings(state, player).some((b) => b.id === id);
