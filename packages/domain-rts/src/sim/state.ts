import { z } from 'zod';
import { AiOptionsSchema } from '../ai/options';

/**
 * Engine state: types and Zod schemas for everything the sim streams need (R1 core, R2 rules, R5 AI).
 * R2 fills logic by reading and writing these fields. It must not need new fields: `data` on an entity and `ext` on the state are
 * the sanctioned free slots (JSON only), and the `custom` order and command carry anything else.
 *
 * Units: positions are milli-tiles (1000 per tile). Time is integer ticks. `hp`, `shield` are whole points; `energy` is
 * milli-points (1000 = 1 energy) so regeneration per tick stays an integer. Ids are positive integers, never reused.
 *
 * Two forms exist. The runtime form (`EngineState`) holds tile data in typed arrays for speed. The snapshot form
 * (`Snapshot`) is JSON-safe: tile arrays are run-length coded base64 strings, default-valued entity fields are dropped.
 */

export const STATE_SCHEMA_VERSION = 1;
/** Version of the map generator. A different version produces a different map for the same seed, so it is part of the state. */
export const MAP_GENERATOR_VERSION = 1;

const Int = z.int();
const Nat = z.int().min(0);
const Id = z.int().min(0);
const Milli = z.int();
const Str = z.string().max(64);
const Json = z.json();

export const LayerEnum = z.enum(['ground', 'air', 'naval']);
export const EntityKindEnum = z.enum(['unit', 'building', 'resource', 'projectile', 'corpse']);
export type EntityKind = z.infer<typeof EntityKindEnum>;

/** Tile flag bits stored per player per tile. */
export const FLAG_EXPLORED = 1;
export const FLAG_VISIBLE = 2;

// ---------------------------------------------------------------------------------------------------------------- orders

const speedCap = Nat;
/**
 * The order queue of an entity: element 0 is the active order. R1 executes move, attack-move, patrol, hold and follow. The
 * other kinds are defined here so R2 adds behaviour without changing the schema; `custom` is the open slot.
 */
export const OrderSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('move'), x: Milli, y: Milli, speedCap }),
  z.strictObject({ type: z.literal('attack-move'), x: Milli, y: Milli, speedCap }),
  z.strictObject({ type: z.literal('patrol'), ax: Milli, ay: Milli, bx: Milli, by: Milli, leg: z.union([z.literal(0), z.literal(1)]), speedCap }),
  z.strictObject({ type: z.literal('hold') }),
  z.strictObject({ type: z.literal('follow'), target: Id, dist: Nat, speedCap }),
  z.strictObject({ type: z.literal('attack'), target: Id }),
  z.strictObject({ type: z.literal('gather'), node: Id, phase: Str, timer: Int }),
  z.strictObject({ type: z.literal('return'), dropOff: Id }),
  z.strictObject({ type: z.literal('build'), def: Str, x: Milli, y: Milli, site: Int }),
  z.strictObject({ type: z.literal('repair'), target: Id }),
  z.strictObject({ type: z.literal('cast'), spell: Str, target: Int, x: Milli, y: Milli }),
  /** A ground unit walks to a transport and boards it (see transport.ts). */
  z.strictObject({ type: z.literal('load'), target: Id }),
  /** A transport goes to (x, y) and puts `unit` (0 = everyone) on free ground there. */
  z.strictObject({ type: z.literal('unload'), x: Milli, y: Milli, unit: Id.default(0) }),
  z.strictObject({ type: z.literal('custom'), name: Str, data: z.record(z.string(), Json) }),
]);
export type Order = z.infer<typeof OrderSchema>;
export type OrderType = Order['type'];

/**
 * Navigation request of an entity. Any system may set it with `requestMove`; the movement system executes it and writes
 * `state` ('moving' while walking, 'arrived' or 'failed' when finished). `path` is a flat list of milli-tile waypoints
 * [x0, y0, x1, y1, ...]; it is replaced, never edited in place.
 */
export const NavSchema = z.strictObject({
  gx: Milli,
  gy: Milli,
  /** Stop when within this many milli-tiles of the goal (attack range, drop-off reach). 0 = go to the exact point. */
  range: Nat,
  state: z.enum(['pending', 'moving', 'arrived', 'failed']),
  path: z.array(Milli),
  wp: Nat,
  /** Ticks without getting closer to the current waypoint. */
  stuck: Nat,
  /** Closest distance to the current waypoint so far (reset when the waypoint changes). Progress means beating it. */
  best: Nat,
  repaths: Nat,
  speedCap: Nat,
  /** Speed accumulator remainder (see `stepLength`). */
  rem: Nat,
  /** Tick of the last path computation, to rate-limit repaths. */
  pathTick: Int,
});
export type Nav = z.infer<typeof NavSchema>;

export const QueueItemSchema = z.strictObject({
  /** `upgrade`: the building becomes the def named in `def` when it is done (see production.ts). */
  kind: z.enum(['train', 'research', 'custom', 'upgrade']),
  def: Str,
  progress: Nat,
  total: z.int().min(1),
  /** What was paid, so a cancel can refund it. */
  paid: z.record(z.string(), Nat),
});
export type QueueItem = z.infer<typeof QueueItemSchema>;

export const StatusEffectSchema = z.strictObject({ id: Str, expires: Int, source: Int, stacks: z.int().min(1), data: z.record(z.string(), Json) });
export type StatusEffect = z.infer<typeof StatusEffectSchema>;

export const EntitySchema = z.strictObject({
  id: z.int().min(1),
  kind: EntityKindEnum,
  /** Unit or building definition id; the resource id for a node; the defId of the dead for a corpse; the attack source def for a projectile. */
  defId: Str,
  /** Role from the shared role table ('melee', 'town-hall', 'node-mined', ...). Empty for projectiles. */
  role: Str,
  faction: Str,
  /** Player id, or -1 for neutral. */
  owner: Int,
  layer: LayerEnum,
  x: Milli,
  y: Milli,
  /** 0..7 in the order n, ne, e, se, s, sw, w, nw. */
  facing: z.int().min(0).max(7),
  /** Soft collision radius in milli-tiles (units); 0 for buildings, nodes and air units that do not collide. */
  radius: Nat,
  /** Footprint in tiles for buildings and nodes; 0 for everything else. x, y is the footprint centre. */
  fw: Nat,
  fh: Nat,
  hp: Nat,
  maxHp: Nat,
  shield: Nat.default(0),
  maxShield: Nat.default(0),
  energy: Nat.default(0),
  maxEnergy: Nat.default(0),
  /** Current movement speed in milli-tiles per second (definition speed plus upgrades and effects; R2 updates it). 0 for static entities. */
  speed: Nat.default(0),
  /** Vision radius in tiles. 0 = sees nothing (neutral nodes, corpses). */
  sight: Nat,
  /** The circle this entity currently contributes to its owner's vision. r = 0: none. */
  vis: z.strictObject({ x: Int, y: Int, r: Nat }),
  orders: z.array(OrderSchema).default([]),
  nav: NavSchema.nullable().default(null),
  /** Production and research queue (buildings). */
  queue: z.array(QueueItemSchema).default([]),
  rally: z.strictObject({ x: Milli, y: Milli, target: Int }).nullable().default(null),
  /** Present while a building is under construction. `builders` are unit ids. */
  construction: z.strictObject({ progress: Nat, total: z.int().min(1), builders: z.array(Id) }).nullable().default(null),
  /** Tick at which each ability is ready again, by key ('attack', a spell id). */
  cooldowns: z.record(z.string(), Int).default({}),
  status: z.array(StatusEffectSchema).default([]),
  carry: z.strictObject({ resource: Str, amount: Nat }).nullable().default(null),
  /** Resource node contents. */
  node: z.strictObject({ resource: Str, amount: Nat, max: Nat }).nullable().default(null),
  projectile: z
    .strictObject({
      source: Id,
      target: Int,
      tx: Milli,
      ty: Milli,
      speed: Nat,
      damage: Nat,
      damageType: Str,
      splash: Nat,
      sourceOwner: Int,
    })
    .nullable()
    .default(null),
  corpse: z.strictObject({ ticksLeft: Nat }).nullable().default(null),
  bornTick: Nat,
  /** Free slot for R2 and R5. JSON only. */
  data: z.record(z.string(), Json).default({}),
});
export type Entity = z.infer<typeof EntitySchema>;

// --------------------------------------------------------------------------------------------------------------- players

export const PlayerSchema = z.strictObject({
  id: z.int().min(0).max(3),
  name: Str,
  faction: Str,
  team: z.int().min(0).max(3),
  controller: z.enum(['human', 'ai']),
  aiLevel: z.enum(['easy', 'normal', 'hard']).nullable().default(null),
  /** Stockpiles by resource id. */
  resources: z.record(z.string(), Nat),
  /** `used` is the sum of living units' supply; `cap` is the sum provided by completed buildings, limited by the ruleset cap. R2 maintains both. */
  supply: z.strictObject({ used: Nat, cap: Nat }),
  /** Completed upgrade ids. */
  upgrades: z.array(Str).default([]),
  alive: z.boolean(),
  /** Start position in tiles. */
  startTile: z.strictObject({ x: Nat, y: Nat }),
});
export type Player = z.infer<typeof PlayerSchema>;

// ----------------------------------------------------------------------------------------------------------------- events

/** Discrete outcomes systems append; the host drains them into a sync summary. Capped, see `MAX_EVENTS`. */
export const EngineEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('spawn'), tick: Nat, id: Id, kind: EntityKindEnum, defId: Str, owner: Int, x: Milli, y: Milli }),
  z.strictObject({ type: z.literal('death'), tick: Nat, id: Id, defId: Str, owner: Int, killer: Int }),
  z.strictObject({ type: z.literal('complete'), tick: Nat, id: Id, defId: Str, owner: Int }),
  z.strictObject({ type: z.literal('research'), tick: Nat, owner: Int, upgrade: Str }),
  z.strictObject({ type: z.literal('alert'), tick: Nat, owner: Int, alert: Str, x: Milli, y: Milli }),
  z.strictObject({ type: z.literal('rejected'), tick: Nat, player: Int, command: Str, reason: Str }),
  z.strictObject({ type: z.literal('match'), tick: Nat, status: z.enum(['running', 'ended']), winnerTeam: Int }),
  z.strictObject({ type: z.literal('custom'), tick: Nat, name: Str, data: z.record(z.string(), Json) }),
]);
export type EngineEvent = z.infer<typeof EngineEventSchema>;
export const MAX_EVENTS = 4096;

// -------------------------------------------------------------------------------------------------------------- map and tiles

export const MapInfoSchema = z.strictObject({
  w: z.int().min(8).max(256),
  h: z.int().min(8).max(256),
  seed: Nat,
  generator: z.int().min(1),
  /** One start per player slot, in player order (tile of the town hall centre). */
  starts: z.array(z.strictObject({ x: Nat, y: Nat, corner: z.int().min(0).max(3) })),
});
export type MapInfo = z.infer<typeof MapInfoSchema>;

/** Runtime tile data. `terrain` holds indices into `ruleset.terrain`. */
export interface Tiles {
  readonly w: number;
  readonly h: number;
  terrain: Uint8Array;
  /** 1 where a building or resource node footprint stands; ground and naval movement treat it as blocked. */
  structure: Uint8Array;
  /** Per player: bit 0 explored, bit 1 visible. */
  flags: Uint8Array[];
  /** Per player: how many entities currently see each tile. Derived from entity `vis`; rebuilt on restore. */
  vision: Uint16Array[];
}

export const MatchSchema = z.strictObject({ status: z.enum(['running', 'ended']), winnerTeam: Int, endedTick: Int });

/**
 * The result of a finished game (R2). `winners` are player ids (ascending); empty on a draw. Not part of `hash` while null,
 * so states of games still running hash as they did before it existed.
 */
export const GameOverSchema = z.strictObject({
  winners: z.array(z.int().min(0).max(3)),
  winnerTeam: Int,
  reason: z.enum(['elimination', 'draw']),
  tick: Nat,
});
export type GameOver = z.infer<typeof GameOverSchema>;

const core = {
  schemaVersion: z.literal(STATE_SCHEMA_VERSION),
  rulesetId: Str,
  rulesetHash: z.string().min(1).max(32),
  ticksPerSecond: z.int().min(1).max(60),
  tick: Nat,
  /** Next entity id to hand out. */
  nextId: z.int().min(1),
  /** Engine PRNG state (uint32 stored as int32). Systems draw through `nextRandom`. */
  rng: Int,
  seed: Nat,
  map: MapInfoSchema,
  players: z.array(PlayerSchema).min(1).max(4),
  /** Keyed by entity id. Integer keys iterate in ascending order, which gives every system a deterministic id order. */
  entities: z.record(z.string().regex(/^[1-9][0-9]*$/), EntitySchema),
  match: MatchSchema,
  /** Set once when the game ends (see victory.ts); null while it runs. */
  gameOver: GameOverSchema.nullable().default(null),
  /** Outbox of discrete outcomes since the last sync. Not part of `hash`. */
  events: z.array(EngineEventSchema).default([]),
  eventsDropped: Nat.default(0),
  lastSyncTick: Nat.default(0),
  /** Free slot for systems: AI memory, tech state, timers. JSON only, hashed and snapshotted. */
  ext: z.record(z.string(), Json).default({}),
};

const CoreSchema = z.strictObject(core);
export type EngineCore = z.infer<typeof CoreSchema>;
export interface EngineState extends EngineCore {
  tiles: Tiles;
}

/** JSON-safe form of the tile arrays. Vision counts are not stored; restore rebuilds them. */
export const TilesSnapshotSchema = z.strictObject({
  w: z.int().min(8).max(256),
  h: z.int().min(8).max(256),
  terrain: z.string(),
  structure: z.string(),
  flags: z.array(z.string()).min(1).max(4),
});

export const SnapshotSchema = z.strictObject({ ...core, tiles: TilesSnapshotSchema, kind: z.literal('rts-engine-snapshot') });
export type Snapshot = z.infer<typeof SnapshotSchema>;
/** What `restore` accepts: fields that carry defaults may be missing. */
export type SnapshotInput = z.input<typeof SnapshotSchema>;

// --------------------------------------------------------------------------------------------------------------- setup

export const PlayerSetupSchema = z.strictObject({
  name: Str,
  faction: Str,
  team: z.int().min(0).max(3),
  controller: z.enum(['human', 'ai']),
  aiLevel: z.enum(['easy', 'normal', 'hard']).nullable().default(null),
  /** Options of an AI player (personality, labelled cheats, parameter overrides). Set by `attachAi`; absent for the defaults. */
  ai: AiOptionsSchema.optional(),
});

/**
 * The `start-skirmish` payload the journal records. Same setup and ruleset hash give the same initial state, bit for bit.
 * `mapSize` is the side of a square map. `rulesetHash` is optional on input; when present `createEngine` rejects a mismatch.
 */
export const EngineSetupSchema = z.strictObject({
  seed: z.int().min(0).max(4294967295),
  mapSize: z.int().min(64).max(128),
  players: z.array(PlayerSetupSchema).min(2).max(4),
  /** Workers each player starts with, beside the town hall. */
  startingWorkers: z.int().min(0).max(12).default(4),
  rulesetHash: z.string().optional(),
});
export type EngineSetup = z.infer<typeof EngineSetupSchema>;
export type EngineSetupInput = z.input<typeof EngineSetupSchema>;

// ------------------------------------------------------------------------------------------------------------ engine commands

export const STANCES = ['aggressive', 'defensive', 'hold', 'passive'] as const;
export type Stance = (typeof STANCES)[number];

const IdList = z.array(Id).min(1).max(400);
const cmdBase = { tick: Nat, player: z.int().min(0).max(3) };
const queued = z.boolean().default(false);

/**
 * Tick-stamped player commands. `tick` is the tick the engine is on when the command is applied (the state's `tick` before
 * the step). Coordinates are milli-tiles. `queue: true` appends to the order queue (Shift-click); otherwise it replaces it.
 * Commands naming entities the player does not own, or that do not exist, are skipped with a `rejected` event.
 */
export const EngineCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...cmdBase, type: z.literal('move'), ids: IdList, x: Milli, y: Milli, queue: queued, formation: z.boolean().default(true) }),
  z.strictObject({ ...cmdBase, type: z.literal('attack-move'), ids: IdList, x: Milli, y: Milli, queue: queued, formation: z.boolean().default(true) }),
  z.strictObject({ ...cmdBase, type: z.literal('patrol'), ids: IdList, x: Milli, y: Milli, queue: queued }),
  z.strictObject({ ...cmdBase, type: z.literal('stop'), ids: IdList }),
  z.strictObject({ ...cmdBase, type: z.literal('hold'), ids: IdList }),
  z.strictObject({ ...cmdBase, type: z.literal('follow'), ids: IdList, target: Id, queue: queued }),
  // ---- R2 rules commands. Coordinates are milli-tiles unless the name says tile.
  /** One builder (the nearest of `ids` that can build `def`) raises `def` with its footprint origin at tile (tx, ty). Cost is paid now. */
  z.strictObject({ ...cmdBase, type: z.literal('build'), ids: IdList, def: Str, tx: Int, ty: Int, queue: queued }),
  z.strictObject({ ...cmdBase, type: z.literal('train'), building: Id, def: Str }),
  /** Removes the queue item at `index` (-1 = the last one queued) and refunds what it cost. */
  z.strictObject({ ...cmdBase, type: z.literal('cancel-train'), building: Id, index: Int.default(-1) }),
  /** Cancels an unfinished building and refunds its full cost. */
  z.strictObject({ ...cmdBase, type: z.literal('cancel-build'), site: Id }),
  z.strictObject({ ...cmdBase, type: z.literal('research'), building: Id, upgrade: Str }),
  /** Rally point: a ground point, a resource node (workers harvest it) or a unit (followed) when `target` is not 0. */
  z.strictObject({ ...cmdBase, type: z.literal('rally'), building: Id, x: Milli, y: Milli, target: Id.default(0) }),
  z.strictObject({ ...cmdBase, type: z.literal('repair'), ids: IdList, target: Id, queue: queued }),
  z.strictObject({ ...cmdBase, type: z.literal('harvest'), ids: IdList, node: Id, queue: queued }),
  z.strictObject({ ...cmdBase, type: z.literal('return-cargo'), ids: IdList }),
  z.strictObject({ ...cmdBase, type: z.literal('attack'), ids: IdList, target: Id, queue: queued }),
  /** `auto: true` turns auto-cast on for the spell (and casts nothing); `auto: false` turns it off. Absent = cast now. */
  z.strictObject({ ...cmdBase, type: z.literal('cast'), ids: IdList, spell: Str, target: Id.default(0), x: Milli.default(0), y: Milli.default(0), queue: queued, auto: z.boolean().optional() }),
  z.strictObject({ ...cmdBase, type: z.literal('liftoff'), building: Id }),
  z.strictObject({ ...cmdBase, type: z.literal('land'), building: Id, tx: Int, ty: Int }),
  z.strictObject({ ...cmdBase, type: z.literal('set-stance'), ids: IdList, stance: z.enum(STANCES) }),
  z.strictObject({ ...cmdBase, type: z.literal('self-destruct'), ids: IdList }),
  /** Queues the in-place upgrade of `building` (`BuildingDef.upgradesTo`). Cancel it with `cancel-train` on its queue index. */
  z.strictObject({ ...cmdBase, type: z.literal('upgrade'), building: Id }),
  /** Ground units walk to the transport `target` and board it, as many as it has room for. */
  z.strictObject({ ...cmdBase, type: z.literal('load'), ids: IdList, target: Id }),
  /** Transports go to (x, y) and unload there: `unit` names one passenger, 0 unloads all. */
  z.strictObject({ ...cmdBase, type: z.literal('unload'), ids: IdList, x: Milli, y: Milli, unit: Id.default(0) }),
  /** Open slot: R2 and R5 register a handler with `registerCommand(name, fn)` and define the data shape. */
  z.strictObject({ ...cmdBase, type: z.literal('custom'), name: Str, ids: z.array(Id).max(400).default([]), queue: queued, data: z.record(z.string(), Json).default({}) }),
]);
export type EngineCommand = z.infer<typeof EngineCommandSchema>;
export type EngineCommandInput = z.input<typeof EngineCommandSchema>;
export type CommandsByTick = Readonly<Record<number, readonly EngineCommand[]>>;

// ------------------------------------------------------------------------------------------------------------ sync summary

export const SYNC_SUMMARY_VERSION = 1;
/** Journal cadence (plan section 3): a sync every 2 s of game time, a snapshot every 60 s of game time. */
export const SYNC_EVERY_SECONDS = 2;
export const SNAPSHOT_EVERY_SECONDS = 60;
export const syncIntervalTicks = (ticksPerSecond: number): number => SYNC_EVERY_SECONDS * ticksPerSecond;
export const snapshotIntervalTicks = (ticksPerSecond: number): number => SNAPSHOT_EVERY_SECONDS * ticksPerSecond;

/**
 * What a sync carries into the journal: the discrete outcomes since the previous sync plus the state hash. Positions, hit
 * points and orders are not in it (they live in the engine and in snapshots). A sync is small: it grows with the number of
 * spawns and deaths, not with the number of units.
 */
export const SyncSummarySchema = z.strictObject({
  v: z.literal(SYNC_SUMMARY_VERSION),
  tick: Nat,
  fromTick: Nat,
  hash: z.string().length(16),
  match: z.strictObject({ status: z.enum(['running', 'ended']), winnerTeam: Int }),
  players: z.array(
    z.strictObject({
      id: Nat,
      alive: z.boolean(),
      resources: z.record(z.string(), Nat),
      supplyUsed: Nat,
      supplyCap: Nat,
      units: Nat,
      buildings: Nat,
    }),
  ),
  /** Spawn, death, complete, research, alert, rejected, match and custom events since `fromTick`, in order. */
  events: z.array(EngineEventSchema),
  /** Events lost because the outbox filled up. 0 in normal play. */
  eventsDropped: Nat,
});
export type SyncSummary = z.infer<typeof SyncSummarySchema>;

// ------------------------------------------------------------------------------------------------------------------ helpers

const clonePlain = (v: unknown): unknown => {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(clonePlain);
  const out: Record<string, unknown> = {};
  for (const k in v as Record<string, unknown>) out[k] = clonePlain((v as Record<string, unknown>)[k]);
  return out;
};

const cloneRecord = <T>(o: Record<string, T>): Record<string, T> => ({ ...o });

/** Copy of an entity that shares nothing mutable with the original. Paths are replaced, never edited, so they are shared. */
export function cloneEntity(e: Entity): Entity {
  return {
    ...e,
    vis: { ...e.vis },
    orders: e.orders.map((o) => (o.type === 'custom' ? { ...o, data: clonePlain(o.data) } : { ...o }) as Order),
    nav: e.nav ? { ...e.nav } : null,
    queue: e.queue.map((q) => ({ ...q, paid: { ...q.paid } })),
    rally: e.rally ? { ...e.rally } : null,
    construction: e.construction ? { ...e.construction, builders: e.construction.builders.slice() } : null,
    cooldowns: cloneRecord(e.cooldowns),
    status: e.status.map((s) => ({ ...s, data: clonePlain(s.data) as StatusEffect['data'] })),
    carry: e.carry ? { ...e.carry } : null,
    node: e.node ? { ...e.node } : null,
    projectile: e.projectile ? { ...e.projectile } : null,
    corpse: e.corpse ? { ...e.corpse } : null,
    data: Object.keys(e.data).length === 0 ? {} : (clonePlain(e.data) as Entity['data']),
  } as Entity;
}

/** Deep copy of the whole state. `step` uses it so the input state is never mutated. */
export function cloneState(s: EngineState): EngineState {
  const entities: Record<string, Entity> = {};
  for (const k in s.entities) entities[k] = cloneEntity(s.entities[k] as Entity);
  return {
    ...s,
    map: { ...s.map, starts: s.map.starts.map((p) => ({ ...p })) },
    players: s.players.map((p) => ({ ...p, resources: { ...p.resources }, supply: { ...p.supply }, upgrades: p.upgrades.slice(), startTile: { ...p.startTile } })),
    entities,
    match: { ...s.match },
    gameOver: s.gameOver ? { ...s.gameOver, winners: s.gameOver.winners.slice() } : null,
    events: s.events.map((e) => (e.type === 'custom' ? { ...e, data: clonePlain(e.data) } : { ...e })) as EngineEvent[],
    ext: Object.keys(s.ext).length === 0 ? {} : (clonePlain(s.ext) as EngineState['ext']),
    tiles: {
      w: s.tiles.w,
      h: s.tiles.h,
      terrain: s.tiles.terrain.slice(),
      structure: s.tiles.structure.slice(),
      flags: s.tiles.flags.map((f) => f.slice()),
      vision: s.tiles.vision.map((v) => v.slice()),
    },
  };
}

export type EntityPrefix = 'u' | 'b' | 'r' | 'p' | 'c';
const PREFIX: Readonly<Record<EntityKind, EntityPrefix>> = { unit: 'u', building: 'b', resource: 'r', projectile: 'p', corpse: 'c' };

/** The core entity id the surface and journal use for an engine entity: kind letter plus number, for example `u17`. */
export const entityKey = (e: Pick<Entity, 'kind' | 'id'>): string => `${PREFIX[e.kind]}${e.id}`;

/** Inverse of `entityKey`; null when the key is not one of ours. */
export function parseEntityKey(key: string): { kind: EntityKind; id: number } | null {
  const m = /^([ubrpc])([1-9][0-9]*)$/.exec(key);
  if (!m) return null;
  const kind = (Object.keys(PREFIX) as EntityKind[]).find((k) => PREFIX[k] === m[1]);
  return kind ? { kind, id: Number(m[2]) } : null;
}

/** A fully populated entity with neutral defaults; callers override what they need. */
export function blankEntity(partial: Pick<Entity, 'id' | 'kind' | 'defId' | 'role' | 'faction' | 'owner' | 'layer' | 'x' | 'y' | 'hp' | 'maxHp' | 'sight' | 'bornTick'> & Partial<Entity>): Entity {
  return {
    facing: 4,
    radius: 0,
    fw: 0,
    fh: 0,
    shield: 0,
    maxShield: 0,
    energy: 0,
    maxEnergy: 0,
    speed: 0,
    vis: { x: -1, y: -1, r: 0 },
    orders: [],
    nav: null,
    queue: [],
    rally: null,
    construction: null,
    cooldowns: {},
    status: [],
    carry: null,
    node: null,
    projectile: null,
    corpse: null,
    data: {},
    ...partial,
  };
}

/** Entities in ascending id order (the order every system must iterate in). */
export function entityList(s: Pick<EngineState, 'entities'>): Entity[] {
  const out: Entity[] = [];
  for (const k in s.entities) out.push(s.entities[k] as Entity);
  return out;
}

export const getEntity = (s: Pick<EngineState, 'entities'>, id: number): Entity | undefined => s.entities[id];
