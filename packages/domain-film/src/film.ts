import { z } from 'zod';
import {
  defineCapability,
  type DomainRegistration,
  type Effect,
  type StateView,
  type TimedContentProvider,
  type TimelineTrack,
} from '@directorcraft/core';
import {
  ADDED_COLORS,
  FLOOR,
  MARK_IDS,
  MAX_NAME,
  MAX_PERFORMERS,
  PERFORMERS,
  SHOT_ID,
  centroid,
  deleteCue,
  editCue,
  freeSpot,
  initialFilmState,
  insertCue,
  performerPositionAt,
  planMove,
  planPlace,
  quantisePoint,
  retimeCue,
  validateDeleteCue,
  validateEditCue,
  validateMove,
  validatePlace,
  validateRetime,
  validateShotLength,
  validateSpot,
  type Cue,
  type FilmState,
  type NameOf,
  type StageTarget,
} from './shot';
import { reasons } from './reasons';
import { autoKey } from './player';
import { movieExporter } from './stage/movieExport';
import { FALLBACK_SHIRT, HAIR_STYLES, HEADWEAR, HEX_HINT, HEX_PATTERN, MAX_NOTES, POSES, lookOf, lookProblem, lookUnchanged, normaliseLook, type Look, type LookPatch } from './cast';

export const FILM_DOMAIN = 'film';
export const STAGE_POINT = 'stage-point';

const PtSchema = z.object({ x: z.number(), y: z.number() });
const CueSchema = z.object({ id: z.string(), time: z.number(), x: z.number(), y: z.number() });

/**
 * A stage-point target is a named mark or a free point (R-q). `{mark}` payloads are unchanged, so old journals and the demo replay.
 * A free point is clamped to the floor and quantised to 0.05 here, so click, typed and SDK payloads compare equal.
 */
const MarkTarget = z.object({ type: z.literal(STAGE_POINT), mark: z.enum(MARK_IDS) });
const PointTarget = z
  .object({ type: z.literal(STAGE_POINT), x: z.number().finite(), y: z.number().finite() })
  .transform((t) => ({ type: t.type, ...quantisePoint(t) }));
const StagePointTarget = z.union([MarkTarget, PointTarget]);
const stageTarget = (c: { target?: unknown }): StageTarget => c.target as unknown as StageTarget;

export const filmState = (view: StateView): FilmState => view.domainState<FilmState>(FILM_DOMAIN);

const nameOf = (view: StateView): NameOf => (id) => view.entity(id)?.label ?? id;
/** Display name of a performer: the entity label (renames included), else the id. */
export const performerName = (view: StateView, id: string): string => nameOf(view)(id);

/** `edited` marks a waypoint edit: it may itself change the start cue, so the reducer must not read the start from it (RA1 H-1 property test). */
const cuesSet = (performerId: string, cues: readonly Cue[], anchor?: { x: number; y: number }, edited = false): Effect => ({
  kind: 'domain',
  domain: FILM_DOMAIN,
  type: 'cues-set',
  payload: { performerId, cues, ...(anchor ? { anchor } : {}), ...(edited ? { edited: true } : {}) },
});
const domainEffect = (type: string, payload: unknown): Effect => ({ kind: 'domain', domain: FILM_DOMAIN, type, payload });

// ------------------------------------------------------------------ reducer

const RestoreEntry = z.object({
  label: z.string().optional(),
  props: z.record(z.string(), z.unknown()),
  createdBy: z.string().optional(),
  cues: z.array(CueSchema),
  lastEditBy: z.string().nullable(),
  index: z.number().int().nonnegative(),
  /** The authored look at removal (additive; absent in journals written before looks). */
  look: z.record(z.string(), z.unknown()).optional(),
  lookBy: z.string().nullable().optional(),
});

/** Looks with empty maps left out, so undoing every look edit gives back the exact state (and hash) from before looks. */
function withLooks(s: FilmState, looks: Record<string, Readonly<Record<string, unknown>>>, lookBy: Record<string, string | null>): FilmState {
  const { looks: _l, lookBy: _b, ...rest } = s;
  return Object.keys(looks).length ? { ...rest, looks, lookBy } : (rest as FilmState);
}
const RestoreSchema = z.record(z.string(), RestoreEntry);
type Restore = z.infer<typeof RestoreSchema>;

/**
 * Pure reducer. History snapshots make undo a compensating event (R-h), never log truncation.
 * Every field it reads from an event has a default, so journals written before shot length and performers replay (R-o).
 */
function reduce(state: unknown, e: { type: string; payload: unknown; commandId?: string }): FilmState {
  const s = state as FilmState;
  if (e.type === 'cues-set') {
    const p = e.payload as { performerId: string; cues: Cue[]; edited?: boolean };
    const by = e.commandId ?? 'unknown';
    const entry = s.history[by] ?? { prev: {} };
    let prev = entry.prev[p.performerId] ?? { cues: s.cues[p.performerId] ?? [], lastEditBy: s.lastEditBy[p.performerId] ?? null };
    // Seed positions have changed since journals were recorded (Dee: (-8, 7), then (-5, 3.5), now (-4, 3.5)). The first edit of a seed
    // performer carries the start she really had when it was issued (cue 0), so undo history uses that, not today's seed (S9 F-5).
    // A no-op for every journal written since the seed last changed, where the two agree.
    const start = p.cues[0];
    if (!p.edited && !entry.prev[p.performerId] && prev.lastEditBy === null && prev.cues.length === 1 && prev.cues[0]!.time === 0 && start?.time === 0 && (prev.cues[0]!.x !== start.x || prev.cues[0]!.y !== start.y)) {
      prev = { ...prev, cues: [{ ...prev.cues[0]!, x: start.x, y: start.y }] };
    }
    return {
      ...s,
      cues: { ...s.cues, [p.performerId]: p.cues },
      lastEditBy: { ...s.lastEditBy, [p.performerId]: by },
      history: { ...s.history, [by]: { ...entry, prev: { ...entry.prev, [p.performerId]: prev } } },
    };
  }
  if (e.type === 'cues-restored') {
    const target = (e.payload as { targetCommandId: string }).targetCommandId;
    const entry = s.history[target];
    if (!entry) return s;
    const cues = { ...s.cues };
    const lastEditBy = { ...s.lastEditBy };
    for (const [pid, prev] of Object.entries(entry.prev)) {
      if (!s.performerIds.includes(pid)) continue; // the performer was removed since; nothing to restore
      cues[pid] = [...prev.cues];
      lastEditBy[pid] = prev.lastEditBy;
    }
    const { [target]: _gone, ...history } = s.history;
    return { ...s, cues, lastEditBy, history };
  }
  if (e.type === 'duration-set') {
    const by = e.commandId ?? 'unknown';
    const entry = s.history[by] ?? { prev: {} };
    const d = (e.payload as { duration: number }).duration;
    return { ...s, duration: d, durationBy: by, history: { ...s.history, [by]: { ...entry, duration: s.duration, durationBy: s.durationBy ?? null } } };
  }
  if (e.type === 'duration-restored') {
    const target = (e.payload as { targetCommandId: string }).targetCommandId;
    const entry = s.history[target];
    if (entry?.duration === undefined) return s;
    const { [target]: _gone, ...history } = s.history;
    return { ...s, duration: entry.duration, durationBy: entry.durationBy ?? null, history };
  }
  if (e.type === 'performer-added') {
    const p = e.payload as { id: string; x: number; y: number; seq?: number };
    if (s.performerIds.includes(p.id)) return s;
    const by = e.commandId ?? 'unknown';
    return {
      ...s,
      // remembered so that undoing the add puts the counter (and so the authored hash) back
      history: { ...s.history, [by]: { prev: {}, seq: s.performerSeq ?? PERFORMERS.length } },
      performerIds: [...s.performerIds, p.id],
      cues: { ...s.cues, [p.id]: [{ id: `${p.id}:c0`, time: 0, x: p.x, y: p.y }] },
      lastEditBy: { ...s.lastEditBy, [p.id]: null },
      performerSeq: Math.max(s.performerSeq ?? PERFORMERS.length, p.seq ?? 0),
    };
  }
  if (e.type === 'performers-removed') {
    const gone = new Set((e.payload as { ids: string[] }).ids);
    const undoOf = (e.payload as { undoOf?: string }).undoOf;
    const back = undoOf ? s.history[undoOf]?.seq : undefined;
    const { [undoOf ?? '']: _spent, ...history } = s.history;
    const cues = { ...s.cues };
    const lastEditBy = { ...s.lastEditBy };
    for (const id of gone) {
      delete cues[id];
      delete lastEditBy[id];
    }
    const next: FilmState = { ...s, performerIds: s.performerIds.filter((id) => !gone.has(id)), cues, lastEditBy, ...(back !== undefined ? { performerSeq: back, history } : {}) };
    if (!s.looks || ![...gone].some((id) => Object.hasOwn(s.looks as object, id))) return next;
    const keep = <T,>(m: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(m).filter(([id]) => !gone.has(id)));
    return withLooks(next, keep(s.looks), keep(s.lookBy ?? {}));
  }
  if (e.type === 'performers-restored') {
    const restore = (e.payload as { restore: Restore }).restore;
    const ids = [...s.performerIds];
    const cues = { ...s.cues };
    const lastEditBy = { ...s.lastEditBy };
    let looks: Record<string, Readonly<Record<string, unknown>>> | undefined;
    let lookBy: Record<string, string | null> | undefined;
    for (const [id, r] of Object.entries(restore).sort((a, b) => a[1].index - b[1].index)) {
      if (ids.includes(id)) continue;
      ids.splice(Math.min(r.index, ids.length), 0, id);
      cues[id] = r.cues.map((c) => ({ ...c }));
      lastEditBy[id] = r.lastEditBy;
      if (r.look) {
        looks ??= { ...(s.looks ?? {}) };
        lookBy ??= { ...(s.lookBy ?? {}) };
        looks[id] = { ...r.look };
        lookBy[id] = r.lookBy ?? null;
      }
    }
    return { ...s, performerIds: ids, cues, lastEditBy, ...(looks ? { looks, lookBy } : {}) };
  }
  if (e.type === 'looks-set') {
    const next = (e.payload as { looks: Record<string, Readonly<Record<string, unknown>>> }).looks;
    const by = e.commandId ?? 'unknown';
    const entry = s.history[by] ?? { prev: {} };
    const prevLooks: Record<string, Readonly<Record<string, unknown>> | null> = {};
    const prevBy: Record<string, string | null> = {};
    for (const id of Object.keys(next)) {
      prevLooks[id] = s.looks && Object.hasOwn(s.looks, id) ? (s.looks[id] as Readonly<Record<string, unknown>>) : null;
      prevBy[id] = s.lookBy && Object.hasOwn(s.lookBy, id) ? (s.lookBy[id] ?? null) : null;
    }
    const lookBy = { ...(s.lookBy ?? {}) };
    for (const id of Object.keys(next)) lookBy[id] = by;
    return {
      ...s,
      looks: { ...(s.looks ?? {}), ...next },
      lookBy,
      history: { ...s.history, [by]: { ...entry, looks: { ...(entry.looks ?? {}), ...prevLooks }, lookBy: { ...(entry.lookBy ?? {}), ...prevBy } } },
    };
  }
  if (e.type === 'looks-restored') {
    const target = (e.payload as { targetCommandId: string }).targetCommandId;
    const entry = s.history[target];
    if (!entry?.looks) return s;
    const looks: Record<string, Readonly<Record<string, unknown>>> = { ...(s.looks ?? {}) };
    const lookBy: Record<string, string | null> = { ...(s.lookBy ?? {}) };
    for (const [id, prev] of Object.entries(entry.looks)) {
      if (!s.performerIds.includes(id)) continue;
      if (prev) {
        looks[id] = prev;
        lookBy[id] = entry.lookBy?.[id] ?? null;
      } else {
        delete looks[id];
        delete lookBy[id];
      }
    }
    const { [target]: _gone, ...history } = s.history;
    return withLooks({ ...s, history }, looks, lookBy);
  }
  return s;
}

/** Undo only when no later command edited the same performers (shortcut: no merge of interleaved edits). */
function undoRestore(view: StateView, commandId: string, performerIds: readonly string[]): readonly Effect[] | string {
  const s = filmState(view);
  const name = nameOf(view);
  if (!s.history[commandId]) return reasons.undoNothing;
  const gone = performerIds.find((id) => !s.performerIds.includes(id));
  if (gone) return reasons.undoGone(name(gone));
  const later = performerIds.find((id) => s.lastEditBy[id] !== commandId);
  if (later) return reasons.undoLater(name(later));
  return [domainEffect('cues-restored', { targetCommandId: commandId })];
}

// ------------------------------------------------------------------ capabilities

const performerOnly = {
  archetypes: ['performer'] as const,
  each: (e: { id: string }, view: StateView) => (filmState(view).performerIds.includes(e.id) ? (true as const) : reasons.notInShot(e.id)),
};

// `key` is an object so the Options form (which skips objects) never shows it: the app sets it, not the person.
const MoveArgs = z.object({ key: z.object({ at: z.number().positive() }).optional().describe('Key at the playhead'), duration: z.number().positive('Move duration (seconds) must be more than 0.').optional().describe('Move duration (seconds). Left empty, the move fills the whole shot.'), anchor: PtSchema.optional() });
const PlaceArgs = z.object({});
const RetimeArgs = z.object({ shotId: z.string(), performerId: z.string(), cueId: z.string(), newTime: z.number() });
const DeleteCueArgs = z.object({ shotId: z.string().default(SHOT_ID), performerId: z.string(), cueId: z.string() });
const MoveCueArgs = z.object({
  shotId: z.string().default(SHOT_ID),
  performerId: z.string(),
  cueId: z.string(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  newTime: z.number().optional(),
});
const ShotLengthArgs = z.object({ seconds: z.number().describe('Shot length in seconds (1 to 60)') });
const NameField = z.string().max(MAX_NAME, reasons.nameTooLong(MAX_NAME));
const AddPerformerArgs = z.object({ name: NameField.default('').describe('Name (optional)'), x: z.number().finite().optional(), y: z.number().finite().optional() });
const RemovePerformerArgs = z.object({ restore: RestoreSchema.optional() }).default({});
const PreviousSchema = z.object({ label: z.string().optional(), props: z.record(z.string(), z.unknown()), createdBy: z.string().optional() });
const RenameArgs = z.object({ name: NameField.describe('New name'), previous: PreviousSchema.optional() });

const move = defineCapability({
  id: 'move',
  label: 'Move',
  source: 'Operator edit',
  acceptedTargets: [STAGE_POINT],
  selection: { ...performerOnly, min: 1 },
  argsSchema: MoveArgs,
  prerequisites: [
    {
      id: 'move-duration',
      check: (c) => {
        const a = MoveArgs.parse(c.args ?? {});
        const s = filmState(c.view);
        if (a.key) return a.key.at <= s.duration ? true : reasons.placeOutside(a.key.at, s.duration);
        return validateMove(s, a.duration ?? s.duration) ?? true;
      },
    },
  ],
  describe: (a) => (a.key ? `Keyframe at ${a.key.at} s` : 'Move'),
  arming: { pick: STAGE_POINT, prompt: 'Click mark A, B or C, or any spot on the floor, to send the group there', cardLabel: 'Move to…' },
  // R-c: the anchor is the group centroid at issue time, captured in the payload.
  resolveArgs: ({ args, entityIds, view }) => {
    const raw = (args ?? {}) as Partial<z.infer<typeof MoveArgs>>;
    const s = filmState(view);
    // Auto keyframe: with the playhead past the start and no duration asked for, a send keys the performers at the playhead
    // (the same edit as "Place at playhead") instead of replacing their whole path. The time is captured here, in the payload.
    const keyAt = raw.duration === undefined && raw.key === undefined && entityIds.length && entityIds.every((id) => s.cues[id]) ? autoKey.keyTime(s.duration) : null;
    if (keyAt !== null) return { ...raw, key: { at: keyAt } };
    if (raw.key) return raw;
    // A move with no duration given fills the shot: a 12 s shot sends the group over 12 s, not 4. A 4 s shot resolves to 4,
    // the same payload as before, so old journals and the demo replay unchanged.
    const a = { ...raw, duration: raw.duration ?? s.duration };
    if (a.anchor || !entityIds.length || entityIds.some((id) => !s.cues[id])) return a;
    return { ...a, anchor: centroid(entityIds.map((id) => performerPositionAt(s, id, 0))) };
  },
  execute: (ctx) => {
    const s = filmState(ctx.view);
    if (ctx.args.key) {
      // A keyframe at the playhead: a new cue, or the existing cue at that time moved. Groups keep their formation.
      const time = ctx.args.key.at;
      const placed = planPlace(s, ctx.command.entityIds, stageTarget(ctx.command), time, (pid) => ctx.derive(`${pid}:cue`));
      return {
        effects: ctx.command.entityIds.map((pid) => {
          const list = s.cues[pid] ?? [];
          const cue = placed[pid] as Cue;
          const same = list.find((c) => c.time === time);
          return cuesSet(pid, same ? list.map((c) => (c === same ? { ...c, x: cue.x, y: cue.y } : c)) : insertCue(list, cue));
        }),
      };
    }
    const plan = planMove(s, ctx.command.entityIds, stageTarget(ctx.command), ctx.args.duration ?? s.duration, ctx.args.anchor, (pid, w) => ctx.derive(`${pid}:${w}`));
    return { effects: ctx.command.entityIds.map((pid) => cuesSet(pid, plan.cues[pid] as Cue[], plan.anchor)) };
  },
  undo: (ctx) => undoRestore(ctx.view, ctx.commandId, ctx.command.entityIds),
});

/** Waypoints (R-q): one or several performers get a cue at the captured shot time. A group keeps its formation around the point. */
const placeAtPlayhead = defineCapability({
  id: 'place-at-playhead',
  label: 'Place at playhead',
  source: 'Operator edit',
  acceptedTargets: [STAGE_POINT],
  selection: { ...performerOnly, min: 1 },
  argsSchema: PlaceArgs,
  prerequisites: [
    {
      id: 'place-time',
      check: (c) => {
        const s = filmState(c.view);
        for (const id of c.command.entityIds) {
          const r = validatePlace(s, id, c.command.shotTime, nameOf(c.view));
          if (r) return r;
        }
        return true;
      },
    },
  ],
  arming: { pick: STAGE_POINT, prompt: 'Click a mark or a spot on the floor to place the selection there at the playhead' },
  execute: (ctx) => {
    const s = filmState(ctx.view);
    const time = ctx.command.shotTime as number;
    const cues = planPlace(s, ctx.command.entityIds, stageTarget(ctx.command), time, (pid) => ctx.derive(`${pid}:cue`));
    return { effects: ctx.command.entityIds.map((pid) => cuesSet(pid, insertCue(s.cues[pid] ?? [], cues[pid] as Cue))) };
  },
  undo: (ctx) => undoRestore(ctx.view, ctx.commandId, ctx.command.entityIds),
});

const retime = defineCapability({
  id: 'retime-cue',
  label: 'Retime cue',
  source: 'Operator edit',
  selection: { ...performerOnly, min: 1, max: 1 },
  argsSchema: RetimeArgs,
  prerequisites: [
    {
      id: 'retime-bounds',
      check: (c) => {
        // The surface probes eligibility with args `{}`; the dispatcher always validates real args first.
        const parsed = RetimeArgs.safeParse(c.args);
        if (!parsed.success) return true;
        const a = parsed.data;
        if (c.command.entityIds[0] !== a.performerId) return reasons.ownerMismatch;
        return validateRetime(filmState(c.view), a.shotId, a.performerId, a.cueId, a.newTime, nameOf(c.view)) ?? true;
      },
    },
  ],
  execute: (ctx) => {
    const s = filmState(ctx.view);
    const { performerId, cueId, newTime } = ctx.args;
    return { effects: [cuesSet(performerId, retimeCue(s.cues[performerId] ?? [], cueId, newTime))] };
  },
  undo: (ctx) => undoRestore(ctx.view, ctx.commandId, ctx.command.entityIds),
});

const deleteCueCap = defineCapability({
  id: 'delete-cue',
  label: 'Delete waypoint',
  source: 'Operator edit',
  selection: { ...performerOnly, min: 1, max: 1 },
  argsSchema: DeleteCueArgs,
  prerequisites: [
    {
      id: 'cue-deletable',
      check: (c) => {
        const parsed = DeleteCueArgs.safeParse(c.args);
        if (!parsed.success) return true;
        const a = parsed.data;
        if (c.command.entityIds[0] !== a.performerId) return reasons.ownerMismatch;
        return validateDeleteCue(filmState(c.view), a.shotId, a.performerId, a.cueId, nameOf(c.view)) ?? true;
      },
    },
  ],
  execute: (ctx) => {
    const s = filmState(ctx.view);
    return { effects: [cuesSet(ctx.args.performerId, deleteCue(s.cues[ctx.args.performerId] ?? [], ctx.args.cueId))] };
  },
  undo: (ctx) => undoRestore(ctx.view, ctx.commandId, ctx.command.entityIds),
});

const moveCue = defineCapability({
  id: 'move-waypoint',
  label: 'Move waypoint',
  source: 'Operator edit',
  selection: { ...performerOnly, min: 1, max: 1 },
  argsSchema: MoveCueArgs,
  // Position is clamped and quantised at issue time so every entry path captures the same payload (R-q).
  resolveArgs: ({ args }) => {
    const a = args as z.infer<typeof MoveCueArgs>;
    if (a.x === undefined || a.y === undefined || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return args;
    return { ...a, ...quantisePoint({ x: a.x, y: a.y }) };
  },
  prerequisites: [
    {
      id: 'waypoint-editable',
      check: (c) => {
        const parsed = MoveCueArgs.safeParse(c.args);
        if (!parsed.success) return true;
        const a = parsed.data;
        if (c.command.entityIds[0] !== a.performerId) return reasons.ownerMismatch;
        return validateEditCue(filmState(c.view), a.shotId, a.performerId, a.cueId, a, nameOf(c.view)) ?? true;
      },
    },
  ],
  execute: (ctx) => {
    const s = filmState(ctx.view);
    const { performerId, cueId, x, y, newTime } = ctx.args;
    return { effects: [cuesSet(performerId, editCue(s.cues[performerId] ?? [], cueId, { x, y, newTime }), undefined, true)] };
  },
  undo: (ctx) => undoRestore(ctx.view, ctx.commandId, ctx.command.entityIds),
});

const setShotLength = defineCapability({
  id: 'set-shot-length',
  label: 'Set shot length',
  source: 'Operator edit',
  argsSchema: ShotLengthArgs,
  prerequisites: [
    {
      id: 'shot-length',
      check: (c) => {
        const parsed = ShotLengthArgs.safeParse(c.args);
        return parsed.success ? (validateShotLength(filmState(c.view), parsed.data.seconds, nameOf(c.view)) ?? true) : true;
      },
    },
  ],
  execute: (ctx) => ({ effects: [domainEffect('duration-set', { duration: ctx.args.seconds })] }),
  undo: (ctx) => {
    const s = filmState(ctx.view);
    const entry = s.history[ctx.commandId];
    if (entry?.duration === undefined) return reasons.undoNothing;
    if (s.durationBy !== ctx.commandId) return reasons.undoLengthLater;
    for (const id of s.performerIds) {
      const late = [...(s.cues[id] ?? [])].reverse().find((c) => c.time > (entry.duration as number));
      if (late) return reasons.undoLength(nameOf(ctx.view)(id), late.time, entry.duration);
    }
    return [domainEffect('duration-restored', { targetCommandId: ctx.commandId })];
  },
});

// ---- performers (R-q): ids from derive, never reused; removal restores entity and cues on undo.

const addPerformer = defineCapability({
  id: 'add-performer',
  label: 'Add performer',
  source: 'Operator edit',
  argsSchema: AddPerformerArgs,
  // Captured at issue time (INV-011): the trimmed name and the quantised spot (the first free spot when none was given).
  resolveArgs: ({ args, view }) => {
    const a = args as z.infer<typeof AddPerformerArgs>;
    const name = (a.name ?? '').trim();
    if (a.x !== undefined && a.y !== undefined) return { ...a, name, ...quantisePoint({ x: a.x, y: a.y }) };
    const spot = freeSpot(filmState(view));
    return spot ? { ...a, name, ...spot } : { ...a, name };
  },
  prerequisites: [
    {
      id: 'room-on-stage',
      check: (c) => {
        const s = filmState(c.view);
        if (s.performerIds.length >= MAX_PERFORMERS) return reasons.stageFull(MAX_PERFORMERS);
        const a = c.args as z.infer<typeof AddPerformerArgs>;
        if (a.x === undefined || a.y === undefined) return reasons.noFreeSpot;
        return validateSpot(s, { x: a.x, y: a.y }, nameOf(c.view)) ?? true;
      },
    },
  ],
  execute: (ctx) => {
    const s = filmState(ctx.view);
    const n = s.performerSeq + 1;
    const id = ctx.derive('performer');
    const label = ctx.args.name || `Performer ${n}`;
    const color = ADDED_COLORS[(n - PERFORMERS.length - 1) % ADDED_COLORS.length] as string;
    return {
      effects: [
        { kind: 'entity.created', entity: { id, archetype: 'performer', domain: FILM_DOMAIN, label, props: { color }, createdBy: ctx.commandId } },
        domainEffect('performer-added', { id, x: ctx.args.x as number, y: ctx.args.y as number, seq: n }),
      ],
    };
  },
  undo: (ctx) => {
    const id = `${ctx.commandId}:performer`;
    const s = filmState(ctx.view);
    const name = nameOf(ctx.view)(id);
    if (!ctx.view.entity(id) || !s.performerIds.includes(id)) return reasons.undoGone(name);
    if (s.lastEditBy[id] !== null) return reasons.undoAddedEdited(name);
    return [{ kind: 'entity.removed', entityId: id }, domainEffect('performers-removed', { ids: [id], undoOf: ctx.commandId })];
  },
});

const removePerformer = defineCapability({
  id: 'remove-performer',
  label: 'Remove performer',
  source: 'Operator edit',
  selection: { ...performerOnly, min: 1 },
  argsSchema: RemovePerformerArgs,
  // Captured at issue time so undo puts the performer back exactly as it was (INV-011).
  resolveArgs: ({ args, entityIds, view }) => {
    const s = filmState(view);
    const restore: Restore = {};
    for (const id of entityIds) {
      const e = view.entity(id);
      const index = s.performerIds.indexOf(id);
      if (e?.archetype !== 'performer' || index < 0) continue;
      restore[id] = {
        ...(e.label !== undefined ? { label: e.label } : {}),
        props: e.props,
        ...(e.createdBy !== undefined ? { createdBy: e.createdBy } : {}),
        cues: [...(s.cues[id] ?? [])],
        lastEditBy: s.lastEditBy[id] ?? null,
        index,
        ...(s.looks && Object.hasOwn(s.looks, id) ? { look: { ...(s.looks[id] as Record<string, unknown>) }, lookBy: s.lookBy?.[id] ?? null } : {}),
      };
    }
    return { ...((args ?? {}) as object), restore };
  },
  execute: (ctx) => ({
    effects: [...ctx.command.entityIds.map((id) => ({ kind: 'entity.removed' as const, entityId: id })), domainEffect('performers-removed', { ids: [...ctx.command.entityIds] })],
  }),
  undo: (ctx) => {
    const restore = ctx.args.restore as Restore | undefined;
    if (!restore || !Object.keys(restore).length) return reasons.undoNoDetails;
    const back = Object.entries(restore).filter(([id]) => !ctx.view.entity(id));
    return [
      ...back.map(([id, r]) => ({
        kind: 'entity.created' as const,
        entity: { id, archetype: 'performer', domain: FILM_DOMAIN, ...(r.label !== undefined ? { label: r.label } : {}), props: r.props, ...(r.createdBy !== undefined ? { createdBy: r.createdBy } : {}) },
      })),
      domainEffect('performers-restored', { restore: Object.fromEntries(back) }),
    ];
  },
});

/**
 * Rename keeps the id. Core's `entity.updated` changes props only, so the label changes by removing and re-creating the entity
 * with the same id in one atomic effect list (shortcut: the entity moves to the end of the entity list; a core `label` update would avoid it).
 */
const renamed = (id: string, base: { label?: string; props: Record<string, unknown>; createdBy?: string }, label: string): Effect[] => [
  { kind: 'entity.removed', entityId: id },
  { kind: 'entity.created', entity: { id, archetype: 'performer', domain: FILM_DOMAIN, label, props: base.props, ...(base.createdBy !== undefined ? { createdBy: base.createdBy } : {}) } },
];
const renamePerformer = defineCapability({
  id: 'rename-performer',
  label: 'Rename performer',
  source: 'Operator edit',
  selection: { ...performerOnly, min: 1, max: 1 },
  argsSchema: RenameArgs,
  resolveArgs: ({ args, entityIds, view }) => {
    const a = args as z.infer<typeof RenameArgs>;
    const e = entityIds.length === 1 ? view.entity(entityIds[0] as string) : undefined;
    const name = a.name.trim();
    if (!e) return { ...a, name };
    return { ...a, name, previous: { ...(e.label !== undefined ? { label: e.label } : {}), props: e.props, ...(e.createdBy !== undefined ? { createdBy: e.createdBy } : {}) } };
  },
  prerequisites: [
    {
      id: 'name-valid',
      check: (c) => {
        const a = c.args as z.infer<typeof RenameArgs>;
        if (!a.name) return reasons.nameEmpty;
        const cur = c.view.entity(c.command.entityIds[0] as string)?.label;
        return cur === a.name ? reasons.sameName(a.name) : true;
      },
    },
  ],
  execute: (ctx) => {
    const id = ctx.command.entityIds[0] as string;
    const e = ctx.view.entity(id) as NonNullable<ReturnType<StateView['entity']>>;
    return { effects: renamed(id, { props: e.props, ...(e.createdBy !== undefined ? { createdBy: e.createdBy } : {}) }, ctx.args.name) };
  },
  undo: (ctx) => {
    const id = ctx.command.entityIds[0] as string;
    const prev = ctx.args.previous;
    const cur = ctx.view.entity(id);
    if (!cur || !prev) return reasons.undoNoDetails;
    if (cur.label !== ctx.args.name) return reasons.undoRenameLater(ctx.args.name);
    return renamed(id, prev, prev.label ?? id);
  },
});

// ---- looks (Character Caster): authored, journaled, undoable. Every field is optional, so one command can set a colour, a pose or all.

const Hex = z.string().regex(HEX_PATTERN, HEX_HINT);
const SetLookArgs = z.object({
  skin: Hex.optional(),
  hair: Hex.optional(),
  shirt: Hex.optional(),
  pants: Hex.optional(),
  shoes: Hex.optional(),
  hairStyle: z.enum(HAIR_STYLES).optional(),
  headwear: z.enum(HEADWEAR).optional(),
  glasses: z.boolean().optional(),
  pose: z.enum(POSES).optional(),
  notes: z.string().max(MAX_NOTES, `Notes can be at most ${MAX_NOTES} characters.`).optional(),
});

/** The look of a performer as the stage draws it: the authored one, else the default for its id and colour. */
export function filmLook(view: StateView, id: string): Look {
  return lookOf(filmState(view).looks as Readonly<Record<string, LookPatch>> | undefined, id, (view.entity(id)?.props['color'] as string | undefined) ?? FALLBACK_SHIRT);
}

const setLook = defineCapability({
  id: 'set-look',
  label: 'Set look',
  source: 'Operator edit',
  // The Character Caster widget is this command's form; a generic card form of ten optional fields would only get in the way.
  card: false,
  selection: { ...performerOnly, min: 1 },
  argsSchema: SetLookArgs,
  resolveArgs: ({ args }) => normaliseLook(args as LookPatch),
  prerequisites: [
    {
      id: 'look-changes',
      check: (c) => {
        const parsed = SetLookArgs.safeParse(c.args);
        if (!parsed.success) return true;
        const patch = normaliseLook(parsed.data as LookPatch);
        const bad = lookProblem(patch);
        if (bad) return bad;
        // Probing eligibility with empty args (the command card) must not show "nothing to change".
        if (!Object.values(patch).some((v) => v !== undefined)) return true;
        return c.command.entityIds.every((id) => lookUnchanged(filmLook(c.view, id), patch)) ? reasons.lookSame : true;
      },
    },
  ],
  execute: (ctx) => {
    const patch = Object.fromEntries(Object.entries(ctx.args).filter(([, v]) => v !== undefined)) as LookPatch;
    const looks: Record<string, Look> = {};
    for (const id of ctx.command.entityIds) looks[id] = { ...filmLook(ctx.view, id), ...patch };
    return { effects: [domainEffect('looks-set', { looks })] };
  },
  undo: (ctx) => {
    const s = filmState(ctx.view);
    const entry = s.history[ctx.commandId];
    if (!entry?.looks) return reasons.undoNothing;
    const name = nameOf(ctx.view);
    const gone = ctx.command.entityIds.find((id) => !s.performerIds.includes(id));
    if (gone) return reasons.undoGone(name(gone));
    const later = ctx.command.entityIds.find((id) => (s.lookBy?.[id] ?? null) !== ctx.commandId);
    if (later) return reasons.lookLater(name(later));
    return [domainEffect('looks-restored', { targetCommandId: ctx.commandId })];
  },
});

/** Timed content for the optional timeline widget (INV-009). Same shot model the viewport reads. */
export const shotProvider: TimedContentProvider = {
  id: 'film-shot',
  duration: (view) => filmState(view).duration,
  tracks: (view): readonly TimelineTrack[] => {
    const s = filmState(view);
    return s.performerIds.map((pid) => {
      const cues = s.cues[pid] ?? [];
      return {
        id: pid,
        label: view.entity(pid)?.label ?? pid,
        entityId: pid,
        clips: cues.slice(1).map((c, i) => ({ id: `${pid}:clip:${(cues[i] as Cue).id}`, start: (cues[i] as Cue).time, end: c.time, label: 'Move' })),
        keyframes: cues.map((c) => ({ id: c.id, time: c.time, label: `${c.time}s` })),
      };
    });
  },
  retime: ({ trackId, keyframeId, time }) => ({
    domain: FILM_DOMAIN,
    capability: 'retime-cue',
    entityIds: [trackId],
    args: { shotId: SHOT_ID, performerId: trackId, cueId: keyframeId, newTime: time },
    origin: 'widget',
  }),
  commands: [{ capability: 'place-at-playhead', label: 'Place at playhead', needsPlayhead: true, arming: { pick: STAGE_POINT } }],
};

/** The timeline widget's optional extension (see `DeletableTimedContent` in widget-timeline): the Delete key removes a waypoint. */
export const shotProviderWithDelete = {
  ...shotProvider,
  deleteKeyframe: ({ trackId, keyframeId }: { trackId: string; keyframeId: string }) => ({
    domain: FILM_DOMAIN,
    capability: 'delete-cue',
    entityIds: [trackId],
    args: { shotId: SHOT_ID, performerId: trackId, cueId: keyframeId },
    origin: 'widget' as const,
  }),
  /** The timeline widget shows the same "Export movie" button as the director camera (see `ExportableTimedContent`). */
  export: movieExporter,
  /** The timeline's "Auto keyframe" checkbox (see `AutoKeyTimedContent`). */
  autoKey: {
    label: 'Auto keyframe',
    hint: 'On: sending a performer somewhere while the playhead is past 0 adds a keyframe at the playhead, and a "key here" dot appears on each selected performer to drag.',
    subscribe: autoKey.subscribe,
    state: autoKey.state,
    set: autoKey.set,
  },
  /** Double-click a track, or "Add keyframe": a keyframe at this time where the performers already are, ready to drag. */
  addKeyframe: (view: StateView, { trackIds, time }: { trackIds: readonly string[]; time: number }) => {
    const s = filmState(view);
    const at = quantisePoint(centroid(trackIds.map((id) => performerPositionAt(s, id, time))));
    return { domain: FILM_DOMAIN, capability: 'place-at-playhead', entityIds: [...trackIds], target: { type: STAGE_POINT, x: at.x, y: at.y }, args: {}, shotTime: time, origin: 'widget' as const };
  },
} as TimedContentProvider;

const PerformerParams = z.object({ name: NameField.default('').describe('Name (optional)') });

export function filmBase(): DomainRegistration {
  return {
    domain: FILM_DOMAIN,
    label: 'FilmCraft',
    initialState: initialFilmState,
    domainEvents: [
      { type: 'cues-set', schema: z.object({ performerId: z.string(), cues: z.array(CueSchema), anchor: PtSchema.optional(), edited: z.boolean().optional() }) },
      { type: 'cues-restored', schema: z.object({ targetCommandId: z.string() }) },
      { type: 'duration-set', schema: z.object({ duration: z.number() }) },
      { type: 'duration-restored', schema: z.object({ targetCommandId: z.string() }) },
      { type: 'performer-added', schema: z.object({ id: z.string(), x: z.number(), y: z.number(), seq: z.number().optional() }) },
      { type: 'performers-removed', schema: z.object({ ids: z.array(z.string()), undoOf: z.string().optional() }) },
      { type: 'performers-restored', schema: z.object({ restore: RestoreSchema }) },
      { type: 'looks-set', schema: z.object({ looks: z.record(z.string(), z.record(z.string(), z.unknown())) }) },
      { type: 'looks-restored', schema: z.object({ targetCommandId: z.string() }) },
    ],
    reduce,
    targetTypes: [{ id: STAGE_POINT, label: 'Stage point', schema: StagePointTarget }],
    archetypes: [
      {
        id: 'performer',
        name: 'Performer',
        keywords: ['actor', 'performer', 'person', 'extra'],
        art: { world: 'film/performer-mannequin', portrait: 'film/performer-portrait', inspector: 'film/performer-inspector' },
        createCapability: 'add-performer',
        paramsSchema: PerformerParams,
        // Spatial: the point is a stage point (the renderer's `toWorld`). Preview uses the same rules as the command.
        placement: {
          kind: 'spatial',
          preview: (point, view) => {
            if (point.x < FLOOR.x0 || point.x > FLOOR.x1 || point.y < FLOOR.y0 || point.y > FLOOR.y1) return { valid: false, reason: reasons.offStage };
            const s = filmState(view);
            if (s.performerIds.length >= MAX_PERFORMERS) return { valid: false, reason: reasons.stageFull(MAX_PERFORMERS) };
            const bad = validateSpot(s, quantisePoint(point), nameOf(view));
            return bad ? { valid: false, reason: bad } : { valid: true };
          },
          toCommand: (point, params) => ({
            domain: FILM_DOMAIN,
            capability: 'add-performer',
            args: { name: ((params as { name?: string } | undefined)?.name ?? '').trim(), ...quantisePoint(point) },
            origin: 'viewport',
          }),
        },
      },
    ],
    entities: PERFORMERS.map((p) => ({ id: p.id, archetype: 'performer', label: p.label, props: { color: p.color } })),
    capabilities: [move, placeAtPlayhead, retime, deleteCueCap, moveCue, setShotLength, addPerformer, removePerformer, renamePerformer, setLook],
    widgets: [{ id: 'timeline', title: 'Timeline', slot: 'timeline', provider: shotProviderWithDelete }],
  };
}
