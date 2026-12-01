import { getRuleset, type FactionRole, type Ruleset, type RulesetId } from '../ruleset';
import { spawnUnit, spawnBuilding, recomputeSupply, freeTilesNear, removeEntity } from './entities';
import { rebuildVision } from './fog';
import { createEngine, rulesetOf, stepInPlace } from './engine';
import { findPlacement } from './build';
import { recomputeStats } from './tech';
import { TILE } from './fixed';
import { indexRuleset, type RulesetIndex } from './rules';
import { Rng } from './rng';
import type { EngineCommand, EngineState, Entity } from './state';

/** Helpers for tests and the perf script. Not part of the public surface. */

export function newGame(id: RulesetId | Ruleset, seed: number, size = 64, players = 2, workers = 4): EngineState {
  const r = typeof id === 'string' ? getRuleset(id) : id;
  return createEngine(r, {
    seed,
    mapSize: size,
    startingWorkers: workers,
    players: Array.from({ length: players }, (_, i) => ({ name: `p${i}`, faction: (r.factions[i % r.factions.length] as { id: string }).id, team: i, controller: i === 0 ? ('human' as const) : ('ai' as const), aiLevel: null })),
  });
}

export const ARMY_ROLES: FactionRole[] = ['melee', 'ranged', 'worker', 'caster', 'siege', 'air'];

/** Spawns `count` units of the given roles (cycled) near the owner's start. Returns them. */
export function spawnArmy(state: EngineState, owner: number, count: number, roles: FactionRole[] = ARMY_ROLES): Entity[] {
  const rx = indexRuleset(rulesetOf(state));
  const faction = rx.ruleset.factions.find((f) => f.id === state.players[owner]!.faction)!;
  const start = state.players[owner]!.startTile;
  const taken = new Set<number>();
  const out: Entity[] = [];
  for (let i = 0; i < count; i++) {
    const m = faction.roles[roles[i % roles.length] as FactionRole];
    if (!m || !('def' in m)) continue;
    const d = rx.units.get(m.def);
    if (!d) continue;
    const [spot] = freeTilesNear(state, rx, d.layer === 'naval' ? 'ground' : d.layer, start.x, start.y + 3, 1, taken);
    if (!spot) continue;
    out.push(spawnUnit(state, rx, d, owner, spot[0] * TILE + 500, spot[1] * TILE + 500));
  }
  return out;
}

/** A reproducible batch of commands for `tick`: some players order random groups to random points. */
export function randomCommands(state: EngineState, rng: Rng, perTick = 2): EngineCommand[] {
  const out: EngineCommand[] = [];
  const mine: Entity[][] = state.players.map(() => []);
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind === 'unit' && e.owner >= 0) mine[e.owner]!.push(e);
  }
  for (let i = 0; i < perTick; i++) {
    const player = rng.int(state.players.length);
    const units = mine[player]!;
    if (units.length === 0) continue;
    const n = rng.range(1, Math.min(24, units.length));
    const start = rng.int(units.length);
    const ids = Array.from({ length: n }, (_, j) => (units[(start + j) % units.length] as Entity).id);
    const size = state.tiles.w * TILE;
    const x = rng.int(size);
    const y = rng.int(size);
    const queue = rng.chance(20);
    switch (rng.int(8)) {
      case 0:
        out.push({ type: 'stop', tick: state.tick, player, ids });
        break;
      case 1:
        out.push({ type: 'hold', tick: state.tick, player, ids });
        break;
      case 2:
        out.push({ type: 'patrol', tick: state.tick, player, ids, x, y, queue });
        break;
      case 3:
        out.push({ type: 'follow', tick: state.tick, player, ids, target: (units[rng.int(units.length)] as Entity).id, queue });
        break;
      case 4:
        out.push({ type: 'attack-move', tick: state.tick, player, ids, x, y, queue, formation: rng.chance(50) });
        break;
      default:
        out.push({ type: 'move', tick: state.tick, player, ids, x, y, queue, formation: rng.chance(60) });
    }
  }
  return out;
}

/** A game on an open, empty map: no entities, every tile open ground. For tests that place their own units and walls. */
export function emptyField(id: RulesetId | Ruleset, size = 64, players = 2): EngineState {
  const s = newGame(id, 1, size, players);
  for (const k of Object.keys(s.entities)) removeEntity(s, Number(k));
  const rx = indexRuleset(rulesetOf(s));
  s.tiles.terrain.fill(rx.classes.open[0] as number);
  s.tiles.structure.fill(0);
  s.events = [];
  rebuildVision(s);
  for (const f of s.tiles.flags) f.fill(0);
  s.nextId = 1;
  return s;
}

/** Sets a rectangle of terrain. */
export function paint(s: EngineState, x: number, y: number, w: number, h: number, terrain: number): void {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) s.tiles.terrain[j * s.tiles.w + i] = terrain;
}

// ------------------------------------------------------------------------------------------------------------ R2 rules helpers


export const rxOf = (s: EngineState): RulesetIndex => indexRuleset(rulesetOf(s));

/** Definition id a player's faction uses for a role. */
export function defFor(s: EngineState, player: number, role: FactionRole): string {
  const f = rulesetOf(s).factions.find((x) => x.id === s.players[player]!.faction)!;
  const m = f.roles[role];
  if (!m || !('def' in m)) throw new Error(`no ${role}`);
  return m.def;
}

/** Entities of a player of one role, ascending id. */
export const ownedBy = (s: EngineState, player: number, role: string): Entity[] => Object.values(s.entities).filter((e) => e.owner === player && e.role === role);

export const setStock = (s: EngineState, player: number, res: Record<string, number>): void => {
  for (const k of Object.keys(res)) s.players[player]!.resources[k] = res[k] as number;
};

/** A finished building with its footprint origin at (tx, ty). Supply is recomputed. */
export function built(s: EngineState, player: number, def: string, tx: number, ty: number): Entity {
  const rx = rxOf(s);
  const e = spawnBuilding(s, rx, def, player, tx, ty, true);
  recomputeStats(s, rx, e);
  recomputeSupply(s, rx);
  return e;
}

/** Steps `n` ticks. `feed(tick)` returns the commands for that tick. */
export function run(s: EngineState, n: number, feed?: (tick: number) => EngineCommand[]): EngineState {
  for (let i = 0; i < n; i++) stepInPlace(s, feed ? feed(s.tick) : []);
  return s;
}

/** Applies commands on the current tick (one step) and returns the reasons of the rejections they caused. */
export function send(s: EngineState, ...cmds: Array<Record<string, unknown>>): string[] {
  const before = s.events.length;
  stepInPlace(s, cmds.map((c) => ({ tick: s.tick, player: 0, ...c })) as unknown as EngineCommand[]);
  return s.events.slice(before).flatMap((e) => (e.type === 'rejected' ? [e.reason] : []));
}

export const rejections = (s: EngineState): string[] => s.events.flatMap((e) => (e.type === 'rejected' ? [e.reason] : []));

/** Finds a tile origin where `def` can be placed near the owner's start. */
export function spotFor(s: EngineState, player: number, def: string, ring = 14): { tx: number; ty: number } {
  const p = s.players[player]!.startTile;
  const spot = findPlacement(s, rxOf(s), player, def, p.x + 6, p.y + 6, ring);
  if (!spot) throw new Error(`no spot for ${def}`);
  return spot;
}

/** Reveals the whole map to a player (placement needs explored or visible ground). */
export function revealAll(s: EngineState, player: number): void {
  s.tiles.flags[player]!.fill(3);
}

/** Gives a player one more supply building (so the cap is above what the start army uses). */
export function addSupply(s: EngineState, player: number): Entity {
  revealAll(s, player);
  const def = defFor(s, player, 'supply');
  const { tx, ty } = spotFor(s, player, def);
  return built(s, player, def, tx, ty);
}
