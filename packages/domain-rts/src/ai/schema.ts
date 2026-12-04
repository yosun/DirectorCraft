import { z } from 'zod';
import { AI_DIFFICULTIES, AI_PERSONALITIES } from './options';

/**
 * The serialisable AI state: everything the skirmish AI remembers between decisions. It lives in `state.ext.ai`, so it is
 * hashed with the engine state, written into snapshots and rebuilt by `restore`. Integers only; ids are entity ids.
 *
 * Versioning: `schemaVersion` is checked by `restore`. A change that alters what the AI does for an old state bumps it and
 * keeps a fixture of the old record (same rule as the engine state, see sim-contract.md section 6).
 */

export const AI_SCHEMA_VERSION = 1;
export const AI_EXT_KEY = 'ai';

const Nat = z.int().min(0);
const Id = z.int().min(0);
const Str = z.string().max(64);
const Counts = z.record(Str, z.int());

export const GROUP_MODES = ['gather', 'attack', 'retreat', 'defend'] as const;
export type GroupMode = (typeof GROUP_MODES)[number];

/** A squad the AI drives: the main army or the harassing squad. */
export const GroupSchema = z.strictObject({
  mode: z.enum(GROUP_MODES),
  since: Nat,
  /** Waves launched so far. */
  wave: Nat,
  /** Units sent on the current wave (ids; dead ones are dropped at each decision). */
  ids: z.array(Id).max(400),
  /** Target of the wave in milli-tiles, with the id of the known building it belongs to (0 = none, a search point). */
  target: z.strictObject({ x: z.int(), y: z.int(), id: Id }).nullable(),
  /** No new wave before this tick (after a retreat or a lost fight). */
  holdUntil: Nat,
  /** Value of the wave when it was launched (reinforcements and retreat checks read it). */
  value: Nat,
  /** Tick of the last focus-fire order. */
  focusAt: Nat,
});
export type Group = z.infer<typeof GroupSchema>;

/** An enemy building the AI saw. Memory, not a read of the live state: it is only updated from what the AI can see. */
export const KnownSchema = z.strictObject({
  id: Id,
  def: Str,
  owner: z.int().min(0).max(3),
  /** Footprint centre in tiles. */
  x: Nat,
  y: Nat,
  /** Tick it was last seen. */
  seen: Nat,
});
export type Known = z.infer<typeof KnownSchema>;

export const AiPlayerSchema = z.strictObject({
  player: z.int().min(0).max(3),
  faction: Str,
  difficulty: z.enum(AI_DIFFICULTIES),
  personality: z.enum(AI_PERSONALITIES),
  /** The labelled cheats. Both off unless the setup turned them on. */
  cheat: z.strictObject({ fog: z.boolean(), incomePct: z.int().min(0).max(300) }),
  /** Overrides of difficulty parameters from the setup. */
  tune: z.record(z.string().max(32), z.int()),
  /** Own PRNG state (mulberry32), seeded from the engine seed and the player id when the AI is created. */
  rng: z.int(),
  /** Tick of the next decision. */
  next: Nat,
  /** Tick the first enemy entity was seen (or -1). Attack orders need contact. */
  contact: z.int().min(-1),
  /** Where the army gathers, in milli-tiles (null until the first decision). */
  gather: z.strictObject({ x: z.int(), y: z.int() }).nullable(),
  army: GroupSchema,
  harass: GroupSchema,
  /** The fleet of warships (naval layer). Absent until the AI first has a ship, so records made before it still parse. */
  fleet: GroupSchema.optional(),
  /** The ferry: units carried by a transport to an enemy shore (`ids`), the landing spot (`target`). Absent until first used. */
  ferry: GroupSchema.optional(),
  /** The scouting unit and how many enemy start positions it has been sent to. */
  scout: z.strictObject({ id: Id, leg: Nat, done: Nat }),
  /** An expansion in progress: the node it is for, the worker sent to see the place, when it started. */
  expand: z.strictObject({ node: Id, worker: Id, since: Nat }).nullable(),
  /** Enemy buildings seen (newest sightings last, at most `MAX_KNOWN`). */
  known: z.array(KnownSchema).max(64),
  /** Estimated value of the enemy army the AI saw last, and when. */
  enemy: z.strictObject({ value: Nat, at: Nat }),
  /** Tick each search grid point was last in sight (-1 never). */
  sweep: z.array(z.int()).max(256),
  /** Earliest tick an action may be tried again, by key (placement failures and so on). */
  wait: Counts,
  /** Footprint origins that the engine refused, with the tick they expire. */
  bad: z.array(z.strictObject({ tx: Nat, ty: Nat, until: Nat })).max(32),
  /** Resource bookkeeping: what the AI gathered, the stock after its last decision, the cheat income remainder. */
  econ: z.strictObject({ gathered: Counts, last: Counts, rem: Counts, incomeAt: Nat }),
  /** Counters for tests and the notes: commands issued and refused, refusal reasons, decisions made and skipped. */
  stats: z.strictObject({ issued: Nat, rejected: Nat, reasons: Counts, decisions: Nat, skipped: Nat }),
});
export type AiPlayer = z.infer<typeof AiPlayerSchema>;

export const aiStateSchema = z.strictObject({
  schemaVersion: z.literal(AI_SCHEMA_VERSION),
  /** Keyed by player id (as a string). */
  players: z.record(z.string().regex(/^[0-3]$/), AiPlayerSchema),
});
export type AiState = z.infer<typeof aiStateSchema>;

export const MAX_KNOWN = 64;
export const MAX_BAD = 32;

/** The AI state of a game, or null when no AI was ever created. Cheap shape check; `aiStateSchema` is the full validation. */
export function readAi(ext: Readonly<Record<string, unknown>>): AiState | null {
  const v = ext[AI_EXT_KEY] as AiState | undefined;
  return v !== undefined && typeof v === 'object' && v !== null && v.schemaVersion === AI_SCHEMA_VERSION ? v : null;
}

/** Plain words for the label next to an AI player: names the cheats when they are on. */
export function cheatLabel(p: Pick<AiPlayer, 'difficulty' | 'cheat'>): string {
  const bits: string[] = [];
  if (p.cheat.fog) bits.push('sees through the fog');
  if (p.cheat.incomePct > 0) bits.push(`+${p.cheat.incomePct}% income`);
  return bits.length === 0 ? `${p.difficulty} AI` : `${p.difficulty} AI (cheating: ${bits.join(', ')})`;
}
