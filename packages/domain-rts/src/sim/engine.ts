import { RULESET_IDS, getRuleset, type FactionRole, type Ruleset, type RulesetId } from '../ruleset';
import { seedAi } from '../ai/create';
import { aiSystem } from '../ai/system';
import { aiStateSchema } from '../ai/schema';
import { combatSystem } from './combat';
import { deathsSystem } from './combat-deaths';
import { commandsSystem } from './commands';
import { constructionSystem, repairSystem } from './build';
import { economySystem } from './economy';
import { hooksSystem } from './hooks';
import { liftSystem } from './hooks-liftoff';
import { productionSystem } from './production';
import { projectilesSystem } from './projectiles';
import { spellsSystem } from './spells';
import { TRANSPORT_ORDER, transportSystem } from './transport';
import { victorySystem } from './victory';
import { SYSTEM_ORDER, type SystemContext, type SystemFn } from './context';
import { freeTilesNear, recomputeSupply, spawnBuilding, spawnNode, spawnUnit } from './entities';
import { TILE, fdiv } from './fixed';
import { rebuildVision, updateFog } from './fog';
import { Hasher, decodeBytes, encodeBytes } from './hash';
import { CORNER_FOR_PLAYER, generateMap } from './map';
import { movementSystem, ordersSystem } from './move';
import { bindRuleset, boundRuleset, indexRuleset, rulesetHash, type RulesetIndex } from './rules';
import {
  EngineSetupSchema,
  MAP_GENERATOR_VERSION,
  SNAPSHOT_EVERY_SECONDS,
  SnapshotSchema,
  STATE_SCHEMA_VERSION,
  SYNC_SUMMARY_VERSION,
  cloneState,
  type CommandsByTick,
  type EngineCommand,
  type EngineSetupInput,
  type EngineState,
  type Entity,
  type Player,
  type Snapshot,
  type SyncSummary,
  type Tiles,
} from './state';

/**
 * The engine: system registry, `createEngine`, `step`, `snapshot` and `restore`, `hash`, `sync` and `fastForward`.
 *
 * `step(state, commands)` is pure: it copies the state, runs the registered systems in (order, name) order on the copy and
 * returns it. `stepInPlace` does the same on the object it is given and is what a driver loop uses (no copy per tick).
 * Both give identical results; a test compares them.
 */

// ---------------------------------------------------------------------------------------------------------- system registry

interface Registered {
  readonly name: string;
  readonly order: number;
  readonly fn: SystemFn;
}
const registry = new Map<string, Registered>();
let sorted: Registered[] | null = null;

/**
 * Plugs a system into the step. Systems run in ascending `order`; equal orders run by name. Registering a name again
 * replaces the earlier registration (safe for hot reload and tests). A system mutates `ctx.state` and must be a pure function of it
 * (no clock, no `Math.random`, no module-level state that survives the call).
 */
export function registerSystem(name: string, order: number, fn: SystemFn): void {
  if (!Number.isInteger(order)) throw new Error(`system ${name}: order must be an integer`);
  registry.set(name, { name, order, fn });
  sorted = null;
}
export function unregisterSystem(name: string): boolean {
  sorted = null;
  return registry.delete(name);
}
export function listSystems(): ReadonlyArray<{ name: string; order: number }> {
  return systemList().map(({ name, order }) => ({ name, order }));
}
function systemList(): Registered[] {
  sorted ??= [...registry.values()].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return sorted;
}

registerSystem('commands', SYSTEM_ORDER.commands, commandsSystem);
// R5: the skirmish AI is an engine system, so its decisions are part of the state and replay recomputes them (see ai/system.ts).
registerSystem('ai', SYSTEM_ORDER.ai, aiSystem);
registerSystem('orders', SYSTEM_ORDER.orders, ordersSystem);
registerSystem('transport', TRANSPORT_ORDER, transportSystem);
registerSystem('movement', SYSTEM_ORDER.movement, movementSystem);
// R2 rules systems. Lanes: hooks 250 (power, larvae, creep, shields), economy 300, construction and repair 380, production 400,
// combat 500, spells 620 (energy, effects, casts), liftoff 650, projectiles 750, deaths 800, victory 850.
registerSystem('hooks', 250, hooksSystem);
registerSystem('economy', SYSTEM_ORDER.economy, economySystem);
registerSystem('construction', 380, constructionSystem);
registerSystem('repair', 390, repairSystem);
registerSystem('production', SYSTEM_ORDER.production, productionSystem);
registerSystem('combat', SYSTEM_ORDER.combat, combatSystem);
registerSystem('spells', 620, spellsSystem);
registerSystem('liftoff', 650, liftSystem);
registerSystem('projectiles', SYSTEM_ORDER.projectiles, projectilesSystem);
registerSystem('deaths', SYSTEM_ORDER.deaths, deathsSystem);
registerSystem('victory', 850, victorySystem);
registerSystem('fog', SYSTEM_ORDER.fog, (ctx) => updateFog(ctx.state));

// ------------------------------------------------------------------------------------------------------------ ruleset lookup

/** The ruleset a state was created with. Found through `bindRuleset` (done by createEngine and restore) or the bundled data. */
export function rulesetOf(state: Pick<EngineState, 'rulesetHash' | 'rulesetId'>): Ruleset {
  const bound = boundRuleset(state.rulesetHash);
  if (bound) return bound;
  if ((RULESET_IDS as readonly string[]).includes(state.rulesetId)) {
    const r = getRuleset(state.rulesetId as RulesetId);
    if (bindRuleset(r) === state.rulesetHash) return r;
  }
  throw new Error(`ruleset ${state.rulesetId} (${state.rulesetHash}) is not bound: pass it to createEngine or restore first`);
}

// ----------------------------------------------------------------------------------------------------------------- createEngine

const requireDef = (ruleset: Ruleset, faction: string, role: FactionRole): string => {
  const f = ruleset.factions.find((x) => x.id === faction);
  if (!f) throw new Error(`unknown faction ${faction} in ruleset ${ruleset.id}`);
  const m = f.roles[role];
  if (!m || !('def' in m)) throw new Error(`faction ${faction} has no ${role}`);
  return m.def;
};

/**
 * Builds the initial state: generated map, resource nodes, one completed town hall and `startingWorkers` workers per
 * player, starting stock, supply, and the first vision. Deterministic in (ruleset, setup).
 */
export function createEngine(ruleset: Ruleset, setupInput: EngineSetupInput): EngineState {
  const setup = EngineSetupSchema.parse(setupInput);
  const hash = bindRuleset(ruleset);
  if (setup.rulesetHash !== undefined && setup.rulesetHash !== hash) throw new Error(`ruleset hash mismatch: setup ${setup.rulesetHash}, ruleset ${hash}`);
  const rx = indexRuleset(ruleset);
  const size = setup.mapSize;
  const map = generateMap(rx, setup.seed, size);
  const n = setup.players.length;
  const tiles: Tiles = {
    w: size,
    h: size,
    terrain: map.terrain.slice(),
    structure: new Uint8Array(size * size),
    flags: setup.players.map(() => new Uint8Array(size * size)),
    vision: setup.players.map(() => new Uint16Array(size * size)),
  };
  const players: Player[] = setup.players.map((p, i) => {
    const base = map.bases[CORNER_FOR_PLAYER[i] as number] as { x: number; y: number };
    requireDef(ruleset, p.faction, 'town-hall');
    return {
      id: i,
      name: p.name,
      faction: p.faction,
      team: p.team,
      controller: p.controller,
      aiLevel: p.aiLevel,
      resources: Object.fromEntries(ruleset.resources.map((r) => [r.id, r.startingStock])),
      supply: { used: 0, cap: 0 },
      upgrades: [],
      alive: true,
      startTile: { x: base.x, y: base.y },
    };
  });
  const state: EngineState = {
    schemaVersion: STATE_SCHEMA_VERSION,
    rulesetId: ruleset.id,
    rulesetHash: hash,
    ticksPerSecond: ruleset.ticksPerSecond,
    tick: 0,
    nextId: 1,
    rng: (setup.seed ^ 0x9e3779b9) | 0,
    seed: setup.seed,
    map: { w: size, h: size, seed: setup.seed, generator: MAP_GENERATOR_VERSION, starts: players.map((p, i) => ({ x: p.startTile.x, y: p.startTile.y, corner: CORNER_FOR_PLAYER[i] as number })) },
    players,
    entities: {},
    match: { status: 'running', winnerTeam: -1, endedTick: -1 },
    gameOver: null,
    events: [],
    eventsDropped: 0,
    lastSyncTick: 0,
    ext: {},
    tiles,
  };

  for (const node of map.nodes) spawnNode(state, node);
  const taken = new Set<number>();
  players.forEach((p, i) => {
    const hall = rx.buildings.get(requireDef(ruleset, p.faction, 'town-hall'));
    if (!hall) throw new Error(`town hall definition missing for ${p.faction}`);
    spawnBuilding(state, rx, hall, i, p.startTile.x - fdiv(hall.footprint.w, 2), p.startTile.y - fdiv(hall.footprint.h, 2), true);
    const worker = requireDef(ruleset, p.faction, 'worker');
    const spots = freeTilesNear(state, rx, 'ground', p.startTile.x, p.startTile.y + fdiv(hall.footprint.h, 2) + 1, setup.startingWorkers, taken);
    for (const [tx, ty] of spots) spawnUnit(state, rx, worker, i, tx * TILE + 500, ty * TILE + 500);
  });
  recomputeSupply(state, rx);
  updateFog(state);
  seedAi(state, setup.players);
  return state;
}

// ------------------------------------------------------------------------------------------------------------------------ step

/** Runs one tick on `state` itself and returns it. Commands whose `tick` differs from `state.tick` are rejected. */
export function stepInPlace(state: EngineState, commands: readonly EngineCommand[] = []): EngineState {
  const ruleset = rulesetOf(state);
  const ctx: SystemContext = { state, rx: indexRuleset(ruleset), ruleset, tick: state.tick, commands, scratch: new Map() };
  // After the game is over only the command system runs (it answers every command with `match-ended`); time still passes.
  const ended = state.match.status === 'ended';
  for (const s of systemList()) if (!ended || s.name === 'commands') s.fn(ctx);
  state.tick++;
  return state;
}

/** Pure step: the input state is not modified. */
export const step = (state: EngineState, commands: readonly EngineCommand[] = []): EngineState => stepInPlace(cloneState(state), commands);

/** Runs `stepInPlace` from `state.tick` up to `toTick`, feeding `commandsByTick[tick]` each tick. */
export function runUntil(state: EngineState, commandsByTick: CommandsByTick, toTick: number): EngineState {
  while (state.tick < toTick) stepInPlace(state, commandsByTick[state.tick] ?? []);
  return state;
}

// -------------------------------------------------------------------------------------------------------------------------- hash

/**
 * Stable 64-bit hash (16 hex characters) of everything that decides future behaviour. Not covered: the event outbox,
 * `eventsDropped` and `lastSyncTick` (they depend on when the host drained them) and the vision counters (derived from `vis`).
 * Throws if any number in the state is not an integer.
 */
export function hash(state: EngineState): string {
  const h = new Hasher();
  const { events: _e, eventsDropped: _d, lastSyncTick: _l, tiles, gameOver, ...rest } = state;
  void _e;
  void _d;
  void _l;
  // `gameOver` joins the hash only once it is set, so a running game hashes as it did before the field existed.
  h.value(gameOver === null ? rest : { ...rest, gameOver });
  h.value({ terrain: tiles.terrain, structure: tiles.structure, flags: tiles.flags, w: tiles.w, h: tiles.h });
  return h.digest();
}

// --------------------------------------------------------------------------------------------------------------------- snapshot

export class SnapshotError extends Error {
  constructor(
    readonly code: 'version' | 'schema' | 'ruleset' | 'tiles',
    message: string,
  ) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** Fields of an entity that the schema defaults; a snapshot leaves them out when they hold the default. */
const DEFAULTED = ['shield', 'maxShield', 'energy', 'maxEnergy', 'speed', 'orders', 'nav', 'queue', 'rally', 'construction', 'cooldowns', 'status', 'carry', 'node', 'projectile', 'corpse', 'data'] as const;
const isDefault = (v: unknown): boolean => v === 0 || v === null || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

/** JSON-safe, versioned snapshot. It shares nothing with the live state. */
export function snapshot(state: EngineState): Snapshot {
  const { tiles, events, eventsDropped, lastSyncTick, entities, ...rest } = state;
  const compact: Record<string, unknown> = {};
  for (const k in entities) {
    const e: Record<string, unknown> = { ...(entities[k] as Entity) };
    for (const f of DEFAULTED) if (isDefault(e[f])) delete e[f];
    compact[k] = e;
  }
  const out = {
    kind: 'rts-engine-snapshot' as const,
    ...rest,
    entities: compact,
    events,
    eventsDropped,
    lastSyncTick,
    tiles: { w: tiles.w, h: tiles.h, terrain: encodeBytes(tiles.terrain), structure: encodeBytes(tiles.structure), flags: tiles.flags.map(encodeBytes) },
  };
  return JSON.parse(JSON.stringify(out)) as Snapshot;
}

/**
 * Rebuilds an engine state from a snapshot (parsed JSON of any origin). Validates the shape, the version, the ruleset hash
 * and the tile data, and recomputes the vision counters. Throws `SnapshotError`.
 */
export function restore(input: unknown, ruleset?: Ruleset): EngineState {
  if (typeof input === 'object' && input !== null && 'schemaVersion' in input && (input as { schemaVersion: unknown }).schemaVersion !== STATE_SCHEMA_VERSION)
    throw new SnapshotError('version', `unsupported snapshot schemaVersion ${String((input as { schemaVersion: unknown }).schemaVersion)} (this engine reads ${STATE_SCHEMA_VERSION})`);
  const parsed = SnapshotSchema.safeParse(input);
  if (!parsed.success) throw new SnapshotError('schema', parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const { tiles: tj, kind: _kind, ...core } = parsed.data;
  void _kind;
  let rs = ruleset;
  if (!rs) {
    try {
      rs = rulesetOf(core);
    } catch (err) {
      throw new SnapshotError('ruleset', (err as Error).message);
    }
  }
  if (rulesetHash(rs) !== core.rulesetHash) throw new SnapshotError('ruleset', `snapshot was made with ruleset hash ${core.rulesetHash}, got ${rulesetHash(rs)}`);
  bindRuleset(rs);
  const n = tj.w * tj.h;
  let tiles: Tiles;
  try {
    tiles = {
      w: tj.w,
      h: tj.h,
      terrain: decodeBytes(tj.terrain, n),
      structure: decodeBytes(tj.structure, n),
      flags: tj.flags.map((f) => decodeBytes(f, n)),
      vision: tj.flags.map(() => new Uint16Array(n)),
    };
  } catch (err) {
    throw new SnapshotError('tiles', (err as Error).message);
  }
  if (core.ext.ai !== undefined) {
    const ai = aiStateSchema.safeParse(core.ext.ai);
    if (!ai.success) throw new SnapshotError('schema', `ext.ai: ${ai.error.issues.slice(0, 2).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  if (tiles.flags.length !== core.players.length) throw new SnapshotError('tiles', 'flag layers do not match the player count');
  const terrainCount = rs.terrain.length;
  for (let i = 0; i < n; i++) if ((tiles.terrain[i] as number) >= terrainCount) throw new SnapshotError('tiles', `terrain index out of range at tile ${i}`);
  for (const k in core.entities) {
    const e = core.entities[k] as Entity;
    if (String(e.id) !== k || e.id >= core.nextId) throw new SnapshotError('schema', `entity key ${k} does not match its id or nextId`);
  }
  const state: EngineState = { ...core, tiles };
  rebuildVision(state);
  return state;
}

/**
 * State at `toTick` from a snapshot plus the commands recorded after it. Pure with respect to its inputs. Equal to the
 * uninterrupted run when the engine is deterministic; the sync hash exists to prove that.
 */
export function fastForward(snap: unknown, commandsByTick: CommandsByTick, toTick: number, ruleset?: Ruleset): EngineState {
  const state = restore(snap, ruleset);
  if (toTick < state.tick) throw new Error(`fastForward: target tick ${toTick} is before the snapshot tick ${state.tick}`);
  return runUntil(state, commandsByTick, toTick);
}

// ------------------------------------------------------------------------------------------------------------------------ sync

/** The sync summary for the current tick, and the outbox cleared. Mutates `state` (clears events, sets lastSyncTick). */
export function syncInPlace(state: EngineState): SyncSummary {
  const players = state.players.map((p) => ({ id: p.id, alive: p.alive, resources: { ...p.resources }, supplyUsed: p.supply.used, supplyCap: p.supply.cap, units: 0, buildings: 0 }));
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    const p = players[e.owner];
    if (!p) continue;
    if (e.kind === 'unit') p.units++;
    else if (e.kind === 'building') p.buildings++;
  }
  const summary: SyncSummary = {
    v: SYNC_SUMMARY_VERSION,
    tick: state.tick,
    fromTick: state.lastSyncTick,
    hash: hash(state),
    match: { status: state.match.status, winnerTeam: state.match.winnerTeam },
    players,
    events: state.events,
    eventsDropped: state.eventsDropped,
  };
  state.events = [];
  state.eventsDropped = 0;
  state.lastSyncTick = state.tick;
  return summary;
}

/** Pure form of `syncInPlace`: returns the summary and the drained copy of the state. */
export function sync(state: EngineState): { state: EngineState; summary: SyncSummary } {
  const next = cloneState(state);
  const summary = syncInPlace(next);
  return { state: next, summary };
}

/** Ticks of game time between snapshots for this state (60 s of game time). */
export const snapshotEveryTicks = (state: Pick<EngineState, 'ticksPerSecond'>): number => SNAPSHOT_EVERY_SECONDS * state.ticksPerSecond;

export type { RulesetIndex };
