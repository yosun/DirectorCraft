import { z } from 'zod';
import type { DomainEventRegistration, Effect, StateView } from '@directorcraft/core';
import { EngineCommandSchema, EngineEventSchema, EngineSetupSchema, SnapshotSchema, parseEntityKey, type EngineCommand, type EngineEvent, type EngineSetup, type Snapshot, type SyncSummary } from './sim';

/**
 * Domain state of an RTS domain, kept in the core journal (plan section 3, design L). The engine itself lives outside the journal;
 * what the journal holds is small: the skirmish setup, the tick-stamped player orders since the last snapshot, the last sync, the last
 * snapshot, and the clock the player chose. Everything here is derived by a pure reducer from journaled domain events, so a reload
 * folds the same state, with no adapter call and no job.
 *
 * Versioning (R-o): `v` is the shape of this state; events only ever gain optional fields (zod `.default`). A newer reader accepts older
 * journals; an unknown event type is ignored by the reducer.
 */

export const STATE_VERSION = 1;

export const DifficultySchema = z.enum(['easy', 'normal', 'hard']);
export type Difficulty = z.infer<typeof DifficultySchema>;

/** What `start-skirmish` records: the engine setup (with the ruleset hash) and the choices around it. */
export const SkirmishRecordSchema = z.object({
  setup: EngineSetupSchema,
  difficulty: DifficultySchema.default('normal'),
  /** The player slot this screen controls. */
  local: z.number().int().min(0).max(3).default(0),
  /** The `start-skirmish` command that made this game (informational). */
  commandId: z.string().optional(),
});
export type SkirmishRecord = z.infer<typeof SkirmishRecordSchema>;

export const OrderRecordSchema = z.object({ tick: z.number().int().nonnegative(), cmd: EngineCommandSchema });
export type OrderRecord = z.infer<typeof OrderRecordSchema>;

/** `tick` is the engine tick at which the player paused (G-RTS-171): a reload runs to it instead of standing at the last 2 s sync. Absent on journals from before, and while running. */
export const ClockSchema = z.object({ paused: z.boolean(), speedPermille: z.number().int().min(500).max(4000), tick: z.number().int().nonnegative().optional() });
export type ClockRecord = z.infer<typeof ClockSchema>;

/** The part of a sync the domain state keeps: totals, the match status and the latest discrete outcomes. Never positions. */
export const SyncRecordSchema = z.object({
  tick: z.number().int().nonnegative(),
  hash: z.string(),
  match: z.object({ status: z.enum(['running', 'ended']), winnerTeam: z.number().int() }),
  players: SyncSummaryPlayers(),
  outcomes: z.array(EngineEventSchema).max(64),
  dropped: z.number().int().nonnegative().default(0),
});
export type SyncRecord = z.infer<typeof SyncRecordSchema>;

function SyncSummaryPlayers() {
  return z.array(
    z.object({
      id: z.number().int(),
      alive: z.boolean(),
      resources: z.record(z.string(), z.number()),
      supplyUsed: z.number().int(),
      supplyCap: z.number().int(),
      units: z.number().int(),
      buildings: z.number().int(),
    }),
  );
}

export interface RtsState {
  readonly v: number;
  readonly rulesetId: string;
  readonly skirmish: SkirmishRecord | null;
  /** Orders at or after the last snapshot's tick, journal order. */
  readonly orders: readonly OrderRecord[];
  /** Orders ever journaled for this skirmish (so a cursor survives pruning). */
  readonly orderCount: number;
  readonly snapshot: { readonly tick: number; readonly hash: string; readonly data: Snapshot } | null;
  readonly lastSync: SyncRecord | null;
  readonly syncCount: number;
  readonly clock: ClockRecord;
}

export const DEFAULT_CLOCK: ClockRecord = { paused: false, speedPermille: 1000 };

export const initialRtsState = (rulesetId: string): RtsState => ({ v: STATE_VERSION, rulesetId, skirmish: null, orders: [], orderCount: 0, snapshot: null, lastSync: null, syncCount: 0, clock: DEFAULT_CLOCK });

/** Domain event types (journaled as `domain` effects). */
export const EV = { started: 'skirmish.started', order: 'order', sync: 'sync', snapshot: 'snapshot', clock: 'clock' } as const;

export const SnapshotEventSchema = z.object({ tick: z.number().int().nonnegative(), hash: z.string(), snapshot: SnapshotSchema });

export const domainEventRegistrations: readonly DomainEventRegistration[] = [
  { type: EV.started, schema: SkirmishRecordSchema },
  { type: EV.order, schema: OrderRecordSchema },
  { type: EV.sync, schema: SyncRecordSchema },
  { type: EV.snapshot, schema: SnapshotEventSchema },
  { type: EV.clock, schema: ClockSchema },
];

/** Pure reducer. Total: a payload it cannot read is ignored, never thrown on (the core would skip the record and keep going, F-3). */
export function reduceRts(state: unknown, event: { readonly type: string; readonly payload: unknown }): RtsState {
  const s = state as RtsState;
  switch (event.type) {
    case EV.started: {
      const p = SkirmishRecordSchema.safeParse(event.payload);
      return p.success ? { ...s, skirmish: p.data, orders: [], orderCount: 0, snapshot: null, lastSync: null, syncCount: 0 } : s;
    }
    case EV.order: {
      const p = OrderRecordSchema.safeParse(event.payload);
      return p.success ? { ...s, orders: [...s.orders, p.data], orderCount: s.orderCount + 1 } : s;
    }
    case EV.sync: {
      const p = SyncRecordSchema.safeParse(event.payload);
      return p.success ? { ...s, lastSync: p.data, syncCount: s.syncCount + 1 } : s;
    }
    case EV.snapshot: {
      const p = SnapshotEventSchema.safeParse(event.payload);
      // Orders before the snapshot are inside it: drop them so the state stays small for a 30 minute game.
      return p.success ? { ...s, snapshot: { tick: p.data.tick, hash: p.data.hash, data: p.data.snapshot }, orders: s.orders.filter((o) => o.tick >= p.data.tick) } : s;
    }
    case EV.clock: {
      const p = ClockSchema.safeParse(event.payload);
      return p.success ? { ...s, clock: p.data } : s;
    }
    default:
      return s;
  }
}

/** The domain state of `domain` as an RtsState (the initial one when the core has none). */
export const rtsStateOf = (view: StateView, domain: string): RtsState => (view.domainState<RtsState | undefined>(domain) ?? initialRtsState(domain));

// -------------------------------------------------------------------------------------------------------------- thin core entities

/** Core archetype id of an engine definition. Units, buildings and resource nodes share one namespace per domain (def ids are unique). */
export const archetypeOf = (defId: string): string => defId;

const NON_ENTITY_KINDS: ReadonlySet<string> = new Set(['projectile', 'corpse']);

/**
 * Effects of a sync: one thin core entity (id, archetype, owner) per spawn, one removal per death, so selection, eligibility, the
 * inspector and the entity list work. Positions, hit points and orders are not in core state (they are in the engine).
 * Robust by construction: an id that already exists is not created twice and an unknown id is not removed (a repeated or partial
 * sync, a reload that replays events the core already folded), because the core refuses a whole command on one bad effect.
 */
export function syncEntityEffects(domain: string, events: readonly EngineEvent[], view: StateView, names: (defId: string) => string, createdBy: string): Effect[] {
  const out: Effect[] = [];
  const alive = new Set<string>();
  const gone = new Set<string>();
  const exists = (id: string): boolean => alive.has(id) || (!!view.entity(id) && !gone.has(id));
  for (const ev of events) {
    if (ev.type === 'spawn') {
      if (NON_ENTITY_KINDS.has(ev.kind)) continue;
      const key = `${ev.kind === 'unit' ? 'u' : ev.kind === 'building' ? 'b' : 'r'}${ev.id}`;
      if (exists(key)) continue;
      alive.add(key);
      gone.delete(key);
      out.push({
        kind: 'entity.created',
        entity: { id: key, archetype: archetypeOf(ev.defId), domain, label: `${names(ev.defId)} ${ev.id}`, props: { owner: ev.owner, kind: ev.kind, defId: ev.defId }, createdBy },
      });
    } else if (ev.type === 'custom' && ev.name === 'cargo-in') {
      // a unit boarded a transport: it is off the map, so the thin entity goes (an unload makes it again with a `spawn`)
      const key = `u${String(ev.data.id)}`;
      if (!exists(key)) continue;
      alive.delete(key);
      gone.add(key);
      out.push({ kind: 'entity.removed', entityId: key });
    } else if (ev.type === 'custom' && ev.name === 'morph') {
      // a building became its upgrade: the archetype is part of the thin entity, so it is replaced by one of the new definition
      const key = `b${String(ev.data.id)}`;
      const prev = view.entity(key);
      const defId = String(ev.data.defId);
      if (!prev || !exists(key)) continue;
      out.push({ kind: 'entity.removed', entityId: key });
      out.push({ kind: 'entity.created', entity: { id: key, archetype: archetypeOf(defId), domain, label: `${names(defId)} ${String(ev.data.id)}`, props: { ...(prev.props as Record<string, unknown>), defId } as never, createdBy } });
      alive.add(key);
      gone.delete(key);
    } else if (ev.type === 'death') {
      for (const prefix of ['u', 'b', 'r']) {
        const key = `${prefix}${ev.id}`;
        if (!exists(key)) continue;
        alive.delete(key);
        gone.add(key);
        out.push({ kind: 'entity.removed', entityId: key });
        break;
      }
    }
  }
  return out;
}

/** The record of a sync that the domain state keeps (no spawns: those became entities). */
export function syncRecordOf(s: SyncSummary): SyncRecord {
  const outcomes = s.events.filter((e) => e.type !== 'spawn').slice(-64);
  return { tick: s.tick, hash: s.hash, match: s.match, players: s.players, outcomes, dropped: s.eventsDropped };
}

/** Numeric engine id of a core entity id (`u12` gives 12), or null. */
export const engineIdOf = (key: string): number | null => parseEntityKey(key)?.id ?? null;

export type { EngineCommand, EngineSetup, Snapshot };
