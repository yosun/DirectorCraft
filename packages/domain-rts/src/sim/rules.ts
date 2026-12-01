import type { BuildingDef, Layer, Ruleset, UnitDef } from '../ruleset';
import { hashValue } from './hash';

/**
 * Derived, read-only lookups over a validated ruleset. Built once per ruleset object and cached in a WeakMap, so it never
 * enters engine state. The engine finds the ruleset for a state through the registry below (keyed by ruleset hash).
 */

export const LAYER_INDEX: Readonly<Record<Layer, 0 | 1 | 2>> = { ground: 0, air: 1, naval: 2 };
export const LAYERS: readonly Layer[] = ['ground', 'air', 'naval'];

export interface TerrainClasses {
  /** Plain buildable ground, cheapest first. The generator's base tile. */
  readonly open: readonly number[];
  /** Passable ground with a movement cost other than 100 (roads, dust). Used as decoration. */
  readonly rough: readonly number[];
  /** Passable, buildable ground above sea level. */
  readonly high: readonly number[];
  /** Ground-impassable and sight-blocking (forest, cliffs). */
  readonly forest: readonly number[];
  /** Ground-impassable, sight-clear, not water (crags, chasms). */
  readonly blocked: readonly number[];
  /** Water that only naval units cross, or -1. */
  readonly deep: number;
  /** Water both ground and naval units cross (a ford), or -1. */
  readonly shallow: number;
}

export interface RulesetIndex {
  readonly ruleset: Ruleset;
  readonly hash: string;
  readonly units: ReadonlyMap<string, UnitDef>;
  readonly buildings: ReadonlyMap<string, BuildingDef>;
  readonly terrainIndex: ReadonlyMap<string, number>;
  /** pass[layerIndex][terrainIndex] is 1 when the layer can cross that terrain. */
  readonly pass: readonly [Uint8Array, Uint8Array, Uint8Array];
  /** Movement cost in percent per terrain index (air is always 100). */
  readonly costPct: Uint16Array;
  /** The smallest cost percent over passable ground and naval terrain: the admissible-heuristic scale. */
  readonly minCostPct: number;
  readonly buildable: Uint8Array;
  readonly classes: TerrainClasses;
}

const cache = new WeakMap<Ruleset, RulesetIndex>();
const hashCache = new WeakMap<Ruleset, string>();

export function rulesetHash(r: Ruleset): string {
  let h = hashCache.get(r);
  if (!h) hashCache.set(r, (h = hashValue(r)));
  return h;
}

export function indexRuleset(r: Ruleset): RulesetIndex {
  const hit = cache.get(r);
  if (hit) return hit;
  const n = r.terrain.length;
  const pass: [Uint8Array, Uint8Array, Uint8Array] = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)];
  const costPct = new Uint16Array(n);
  const buildable = new Uint8Array(n);
  const terrainIndex = new Map<string, number>();
  const open: number[] = [];
  const rough: number[] = [];
  const high: number[] = [];
  const forest: number[] = [];
  const blocked: number[] = [];
  let deep = -1;
  let shallow = -1;
  let minCost = 400;
  r.terrain.forEach((t, i) => {
    terrainIndex.set(t.id, i);
    pass[0][i] = t.passable.ground ? 1 : 0;
    pass[1][i] = t.passable.air ? 1 : 0;
    pass[2][i] = t.passable.naval ? 1 : 0;
    costPct[i] = t.moveCostPct;
    buildable[i] = t.buildable ? 1 : 0;
    if (t.passable.ground || t.passable.naval) minCost = Math.min(minCost, t.moveCostPct);
    if (t.overlay) return;
    if (t.passable.ground && t.passable.naval) {
      if (shallow < 0) shallow = i;
    } else if (t.passable.naval) {
      if (deep < 0) deep = i;
    } else if (t.passable.ground) {
      if (t.buildable && t.elevation > 0) high.push(i);
      else if (t.buildable && t.moveCostPct === 100) open.push(i);
      else if (t.moveCostPct !== 100) rough.push(i);
    } else if (t.blocksSight) forest.push(i);
    else blocked.push(i);
  });
  // A ruleset with no plain ground still needs a base tile: fall back to the first passable buildable terrain.
  if (open.length === 0) {
    const fallback = r.terrain.findIndex((t) => t.passable.ground && t.buildable && !t.overlay);
    if (fallback >= 0) open.push(fallback);
  }
  const idx: RulesetIndex = {
    ruleset: r,
    hash: rulesetHash(r),
    units: new Map(r.units.map((u) => [u.id, u])),
    buildings: new Map(r.buildings.map((b) => [b.id, b])),
    terrainIndex,
    pass,
    costPct,
    minCostPct: minCost,
    buildable,
    classes: { open, rough, high, forest, blocked, deep, shallow },
  };
  cache.set(r, idx);
  return idx;
}

/** Rulesets the engine has been told about, by hash. `createEngine` and `restore` register theirs. */
const bound = new Map<string, Ruleset>();

export function bindRuleset(r: Ruleset): string {
  const h = rulesetHash(r);
  bound.set(h, r);
  return h;
}

export function boundRuleset(hash: string): Ruleset | undefined {
  return bound.get(hash);
}
