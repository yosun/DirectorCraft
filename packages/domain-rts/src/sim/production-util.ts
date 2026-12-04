import type { BuildingDef, MechanicHook, Ruleset, SpellDef, UnitDef, UpgradeDef } from '../ruleset';
import { MAX_ORDER_QUEUE } from './move';
import type { RulesetIndex } from './rules';
import { isqrt } from './fixed';
import type { EngineState, Entity, Order } from './state';

/**
 * Small shared helpers of the rules systems: geometry against footprints, teams, typed access to the free `data` slot,
 * lookups the ruleset index does not carry, prerequisites, and issuing orders. No state of its own.
 */

// ------------------------------------------------------------------------------------------------------------ data slot

export const numData = (e: Entity, key: string): number | undefined => {
  const v = e.data[key];
  return typeof v === 'number' ? v : undefined;
};
export const strData = (e: Entity, key: string): string | undefined => {
  const v = e.data[key];
  return typeof v === 'string' ? v : undefined;
};

/** Lift state of a hook-lifted building, or undefined. See hooks.ts. */
export interface LiftData {
  /** 'lifting' (still on the ground), 'air', 'landing'. */
  s: 'lifting' | 'air' | 'landing';
  /** Ticks left in lifting or landing. */
  n: number;
  /** Destination in milli-tiles (centre) when flying to a landing spot; -1 = none. */
  dx: number;
  dy: number;
  /** Speed accumulator remainder. */
  rem: number;
}
export const liftOf = (e: Entity): LiftData | undefined => (typeof e.data.lift === 'object' && e.data.lift !== null && !Array.isArray(e.data.lift) ? (e.data.lift as unknown as LiftData) : undefined);
/** A building that is off the ground or leaving it: it neither produces nor accepts cargo nor blocks tiles. */
export const isAirborne = (e: Entity): boolean => liftOf(e) !== undefined;

// ---------------------------------------------------------------------------------------------------------------- lookups

interface Extra {
  readonly upgrades: ReadonlyMap<string, UpgradeDef>;
  readonly spells: ReadonlyMap<string, SpellDef>;
  readonly unlockedBy: ReadonlyMap<string, readonly string[]>;
  readonly hooks: ReadonlyMap<string, MechanicHook>;
}
const cache = new WeakMap<Ruleset, Extra>();

export function extraOf(r: Ruleset): Extra {
  let x = cache.get(r);
  if (x) return x;
  const unlock = new Map<string, string[]>();
  for (const u of r.upgrades) for (const ef of u.effects) if (ef.kind === 'unlock') unlock.set(ef.def, [...(unlock.get(ef.def) ?? []), u.id]);
  x = {
    upgrades: new Map(r.upgrades.map((u) => [u.id, u])),
    spells: new Map(r.spells.map((s) => [s.id, s])),
    unlockedBy: unlock,
    hooks: new Map(r.hooks.map((h) => [h.kind, h])),
  };
  cache.set(r, x);
  return x;
}

export const hookOf = <K extends MechanicHook['kind']>(r: Ruleset, kind: K): Extract<MechanicHook, { kind: K }> | undefined => extraOf(r).hooks.get(kind) as Extract<MechanicHook, { kind: K }> | undefined;

/** The definition behind a unit or building entity. */
export const unitDefOf = (rx: RulesetIndex, e: Pick<Entity, 'kind' | 'defId'>): UnitDef | undefined => (e.kind === 'unit' ? rx.units.get(e.defId) : undefined);
export const buildingDefOf = (rx: RulesetIndex, e: Pick<Entity, 'kind' | 'defId'>): BuildingDef | undefined => (e.kind === 'building' ? rx.buildings.get(e.defId) : undefined);

// ----------------------------------------------------------------------------------------------------------------- teams

export const sameTeam = (state: Pick<EngineState, 'players'>, a: number, b: number): boolean => a === b || (a >= 0 && b >= 0 && state.players[a] !== undefined && state.players[b] !== undefined && state.players[a]!.team === state.players[b]!.team);
export const isEnemy = (state: Pick<EngineState, 'players'>, a: number, b: number): boolean => a >= 0 && b >= 0 && state.players[a] !== undefined && state.players[b] !== undefined && state.players[a]!.team !== state.players[b]!.team;

// -------------------------------------------------------------------------------------------------------------- geometry

/** Distance in milli-tiles from the point (ax, ay) to the footprint of `t`, or to its centre when it has none. */
export function edgeDist(ax: number, ay: number, t: Pick<Entity, 'x' | 'y' | 'fw' | 'fh'>): number {
  if (t.fw > 0 && t.fh > 0) {
    const dx = Math.max(Math.abs(ax - t.x) - t.fw * 500, 0);
    const dy = Math.max(Math.abs(ay - t.y) - t.fh * 500, 0);
    return isqrt(dx * dx + dy * dy);
  }
  return isqrt((ax - t.x) * (ax - t.x) + (ay - t.y) * (ay - t.y));
}

/** Distance in tiles (whole) between two footprints given as origin tile and size; 0 when they touch or overlap. */
export function tileGap(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): number {
  const dx = Math.max(bx - (ax + aw), ax - (bx + bw), 0);
  const dy = Math.max(by - (ay + ah), ay - (by + bh), 0);
  return Math.max(dx, dy);
}

// ------------------------------------------------------------------------------------------------------------------ orders

/** Gives an order the way R1's commands do. False when the queue is full (nothing changed). */
export function giveOrder(e: Entity, order: Order, queue: boolean): boolean {
  if (!queue) {
    e.orders = [order];
    e.nav = null;
    return true;
  }
  if (e.orders[0]?.type === 'hold') e.orders = [];
  if (e.orders.length >= MAX_ORDER_QUEUE) return false;
  e.orders.push(order);
  return true;
}

/** Retires the active order and its navigation. */
export function popOrder(e: Entity): void {
  e.orders.shift();
  e.nav = null;
}

// ------------------------------------------------------------------------------------------------------------ prerequisites

/** `defId` and every building it upgrades into, in chain order (`BuildingDef.upgradesTo`). */
export function chainFrom(rx: RulesetIndex, defId: string): string[] {
  const out: string[] = [];
  for (let cur: string | undefined = defId; cur !== undefined && !out.includes(cur); cur = rx.buildings.get(cur)?.upgradesTo) out.push(cur);
  return out;
}

/**
 * Does `owner` have a finished (not airborne is irrelevant) building of this definition. A tier counts for the buildings it grew
 * from: a Keep satisfies "requires Hall". Without `rx` only the exact definition counts.
 */
export function hasBuilding(state: EngineState, owner: number, defId: string, rx?: RulesetIndex): boolean {
  const ok = rx ? chainFrom(rx, defId) : [defId];
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind === 'building' && e.owner === owner && e.construction === null && e.hp > 0 && ok.includes(e.defId)) return true;
  }
  return false;
}

/** Are all prerequisites (buildings and upgrades) met by `owner`. */
export function requirementsMet(state: EngineState, rx: RulesetIndex, owner: number, requires: readonly string[]): boolean {
  const p = state.players[owner];
  if (!p) return false;
  for (const id of requires) {
    if (rx.buildings.has(id)) {
      if (!hasBuilding(state, owner, id, rx)) return false;
    } else if (!p.upgrades.includes(id)) return false;
  }
  return true;
}

/** A definition some upgrade unlocks is available only after the owner has one of those upgrades. */
export function isUnlocked(state: EngineState, rx: RulesetIndex, owner: number, defId: string): boolean {
  const by = extraOf(rx.ruleset).unlockedBy.get(defId);
  if (!by) return true;
  const p = state.players[owner];
  return !!p && by.some((u) => p.upgrades.includes(u));
}

/** Depth of a definition in the `requires` graph: a definition with no requirement is tier 1, one that needs a tier-n building is tier n + 1. */
export function techTier(rx: RulesetIndex, defId: string): number {
  const seen = new Set<string>();
  const walk = (id: string): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const d = rx.units.get(id) ?? rx.buildings.get(id) ?? extraOf(rx.ruleset).upgrades.get(id);
    if (!d) return 0;
    let m = 0;
    for (const r of d.requires) m = Math.max(m, walk(r));
    return m + 1;
  };
  return walk(defId);
}

export { MAX_ORDER_QUEUE };
