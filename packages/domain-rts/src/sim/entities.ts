import type { BuildingDef, UnitDef } from '../ruleset';
import { TILE, fdiv, idiv } from './fixed';
import { dropVision } from './fog';
import { footprintCentre, footprintOrigin, setStructure, walkable, type MapNode } from './map';
import { rngStep } from './rng';
import type { RulesetIndex } from './rules';
import { blankEntity, MAX_EVENTS, type EngineEvent, type EngineState, type Entity } from './state';

/**
 * Entity lifecycle helpers shared by the engine and R2. Every function mutates the state it is given (systems always work on
 * the draft `step` hands them). Nothing here reads time or randomness except through the state.
 */

/** Appends a discrete outcome to the outbox. A full outbox drops the new event and counts it. */
export function emit(state: EngineState, ev: EngineEvent): void {
  if (state.events.length >= MAX_EVENTS) state.eventsDropped++;
  else state.events.push(ev);
}

/** Next uint32 from the engine PRNG; the PRNG state lives in `state.rng`. */
export function nextRandom(state: EngineState): number {
  const [s, v] = rngStep(state.rng);
  state.rng = s;
  return v;
}

/** Uniform integer in [0, n) from the engine PRNG, by rejection sampling. */
export function randomInt(state: EngineState, n: number): number {
  if (n <= 1) return 0;
  const limit = 4294967296 - (4294967296 % n);
  for (;;) {
    const v = nextRandom(state);
    if (v < limit) return v % n;
  }
}

const UNIT_RADIUS = { ground: 350, naval: 450, air: 300 } as const;

/** Creates a unit at a position in milli-tiles. Returns the new entity (already in `state.entities`). */
export function spawnUnit(state: EngineState, rx: RulesetIndex, def: UnitDef | string, owner: number, x: number, y: number): Entity {
  const d = typeof def === 'string' ? rx.units.get(def) : def;
  if (!d) throw new Error(`unknown unit definition ${String(def)}`);
  const e = blankEntity({
    id: state.nextId++,
    kind: 'unit',
    defId: d.id,
    role: d.role,
    faction: d.faction,
    owner,
    layer: d.layer,
    x,
    y,
    hp: d.hp,
    maxHp: d.hp,
    sight: d.sightTiles,
    bornTick: state.tick,
    speed: d.speed,
    radius: UNIT_RADIUS[d.layer],
  });
  if (d.energy) {
    e.energy = d.energy.start * 1000;
    e.maxEnergy = d.energy.max * 1000;
  }
  // spells whose definition turns auto-cast on for new casters
  const auto = d.spells.filter((id) => rx.ruleset.spells.find((s) => s.id === id)?.autoCast === true);
  if (auto.length > 0) e.data.auto = auto;
  state.entities[e.id] = e;
  emit(state, { type: 'spawn', tick: state.tick, id: e.id, kind: 'unit', defId: d.id, owner, x, y });
  return e;
}

/**
 * Creates a building with its footprint origin at tile (tx, ty) and marks the structure layer. A building that is not
 * `complete` starts as a construction site: 10 percent hit points and a `construction` block R2 advances.
 */
export function spawnBuilding(state: EngineState, rx: RulesetIndex, def: BuildingDef | string, owner: number, tx: number, ty: number, complete: boolean): Entity {
  const d = typeof def === 'string' ? rx.buildings.get(def) : def;
  if (!d) throw new Error(`unknown building definition ${String(def)}`);
  const c = footprintCentre(tx, ty, d.footprint.w, d.footprint.h);
  const e = blankEntity({
    id: state.nextId++,
    kind: 'building',
    defId: d.id,
    role: d.role,
    faction: d.faction,
    owner,
    layer: 'ground',
    x: c.x,
    y: c.y,
    hp: complete ? d.hp : Math.max(1, idiv(d.hp, 10)),
    maxHp: d.hp,
    sight: d.sightTiles,
    bornTick: state.tick,
    fw: d.footprint.w,
    fh: d.footprint.h,
  });
  if (!complete) e.construction = { progress: 0, total: d.buildTicks, builders: [] };
  state.entities[e.id] = e;
  setStructure(state.tiles, tx, ty, e.fw, e.fh, 1);
  emit(state, { type: 'spawn', tick: state.tick, id: e.id, kind: 'building', defId: d.id, owner, x: c.x, y: c.y });
  return e;
}

/** Creates a neutral resource node entity for a generated map node. */
export function spawnNode(state: EngineState, node: MapNode): Entity {
  const c = footprintCentre(node.tx, node.ty, node.w, node.h);
  const e = blankEntity({
    id: state.nextId++,
    kind: 'resource',
    defId: node.resource,
    role: node.role,
    faction: '',
    owner: -1,
    layer: 'ground',
    x: c.x,
    y: c.y,
    hp: 1,
    maxHp: 1,
    sight: 0,
    bornTick: state.tick,
    fw: node.w,
    fh: node.h,
  });
  e.node = { resource: node.resource, amount: node.amount, max: node.amount };
  state.entities[e.id] = e;
  setStructure(state.tiles, node.tx, node.ty, node.w, node.h, 1);
  emit(state, { type: 'spawn', tick: state.tick, id: e.id, kind: 'resource', defId: node.resource, owner: -1, x: c.x, y: c.y });
  return e;
}

/**
 * Deletes an entity: subtracts its vision, frees its footprint and removes it from the table. It does not emit an event;
 * the caller that knows why (kill, depletion, cancel) emits `death` itself.
 */
export function removeEntity(state: EngineState, id: number): Entity | undefined {
  const e = state.entities[id];
  if (!e) return undefined;
  dropVision(state, e);
  if (e.fw > 0 && e.fh > 0) {
    const { tx, ty } = footprintOrigin(e);
    setStructure(state.tiles, tx, ty, e.fw, e.fh, 0);
  }
  delete state.entities[id];
  return e;
}

/**
 * The first `count` walkable tiles around (tx, ty), searching rings outward in a fixed scan order, skipping tiles in `taken`.
 * Returns tile coordinates. Fewer than `count` are returned only when the map has no more room within 24 tiles.
 */
export function freeTilesNear(state: EngineState, rx: RulesetIndex, layer: 'ground' | 'air' | 'naval', tx: number, ty: number, count: number, taken: Set<number> = new Set()): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const t = state.tiles;
  for (let r = 0; r <= 24 && out.length < count; r++)
    for (let dy = -r; dy <= r && out.length < count; dy++)
      for (let dx = -r; dx <= r && out.length < count; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = tx + dx;
        const y = ty + dy;
        const key = y * t.w + x;
        if (taken.has(key) || !walkable(rx, t, layer, x, y)) continue;
        taken.add(key);
        out.push([x, y]);
      }
  return out;
}

/**
 * Recomputes `supply.used` (sum of living unit supply) and `supply.cap` (starting cap plus completed buildings, limited by the
 * ruleset cap) for every player. R2 calls it after production, completion and death.
 */
export function recomputeSupply(state: EngineState, rx: RulesetIndex): void {
  const used = state.players.map(() => 0);
  const cap = state.players.map(() => rx.ruleset.supply.startingCap);
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.owner < 0 || e.owner >= used.length) continue;
    if (e.kind === 'unit') {
      used[e.owner] = (used[e.owner] as number) + (e.data.summoned === 1 ? 0 : (rx.units.get(e.defId)?.supply ?? 0));
      // passengers left the table but still use supply (transport.ts)
      if (Array.isArray(e.data.cargo)) for (const c of e.data.cargo as unknown as Entity[]) used[e.owner] = (used[e.owner] as number) + (c.data.summoned === 1 ? 0 : (rx.units.get(c.defId)?.supply ?? 0));
    }
    else if (e.kind === 'building' && e.construction === null) cap[e.owner] = (cap[e.owner] as number) + (rx.buildings.get(e.defId)?.supplyProvided ?? 0);
  }
  state.players.forEach((p, i) => {
    p.supply = { used: used[i] as number, cap: Math.min(rx.ruleset.supply.cap, cap[i] as number) };
  });
}

/** Tile under an entity's position. */
export const entityTile = (e: Pick<Entity, 'x' | 'y'>): { tx: number; ty: number } => ({ tx: fdiv(e.x, TILE), ty: fdiv(e.y, TILE) });
