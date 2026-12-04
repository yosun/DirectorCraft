/**
 * Shot model (pure, headless). Stage coordinates: x to the right, y toward the camera (world z).
 * Each performer owns an ordered list of position cues {id, time, x, y}; time is shot-relative seconds.
 * The viewport, the scene player and the timeline widget all read this one model (INV-009).
 */

import { reasons } from './reasons';

export const SHOT_ID = 'shot-1';
/** Default shot length in seconds. Shot length is authored state (R-q): FilmState.duration, 1 to 60 s. */
export const SHOT_DURATION = 4;
export const MIN_SHOT_LENGTH = 1;
export const MAX_SHOT_LENGTH = 60;
export const MAX_PERFORMERS = 12;
export const MAX_NAME = 24;
export const MARK_IDS = ['A', 'B', 'C'] as const;
export type MarkId = (typeof MARK_IDS)[number];

/** The stage floor in stage coordinates (the platform footprint). Free points are clamped to it (R-q). */
export const FLOOR = { x0: -9, x1: 15, y0: -7.5, y1: 8 } as const;
/** Free points are quantised to this step so click, typed and SDK payloads compare equal (R-q). */
export const POINT_STEP = 0.05;

export interface Pt {
  readonly x: number;
  readonly y: number;
}
export interface Cue extends Pt {
  readonly id: string;
  readonly time: number;
}

export interface HistoryEntry {
  /** Performer cue lists before the command, and who last edited that performer before it. */
  readonly prev: Readonly<Record<string, { cues: readonly Cue[]; lastEditBy: string | null }>>;
  /** Shot length before a Set shot length command (additive; absent in old data). */
  readonly duration?: number;
  readonly durationBy?: string | null;
  /** Performer counter before an Add performer command (additive). */
  readonly seq?: number;
  /** Looks before a Set look command (null = no authored look) and who set them (additive). */
  readonly looks?: Readonly<Record<string, Readonly<Record<string, unknown>> | null>>;
  readonly lookBy?: Readonly<Record<string, string | null>>;
}

export interface FilmState {
  readonly shotId: string;
  readonly duration: number;
  readonly marks: Readonly<Record<MarkId, Pt>>;
  readonly performerIds: readonly string[];
  readonly cues: Readonly<Record<string, readonly Cue[]>>;
  /** Last command that edited a performer's cues (null = seed). Used to refuse out-of-order undo. */
  readonly lastEditBy: Readonly<Record<string, string | null>>;
  /** Undo snapshots keyed by the command that made the edit (R-h: undo is a compensating event). */
  readonly history: Readonly<Record<string, HistoryEntry>>;
  /** Last command that changed the shot length (null = seed). Additive: absent in states built by old code. */
  readonly durationBy: string | null;
  /** Performers ever created, seeds included. Names "Performer 5"; never decremented, so a name is not reused (R-q). */
  readonly performerSeq: number;
  /**
   * Authored looks (Character Caster), full `Look` objects keyed by performer. Additive: absent until the first Set look, so journals
   * written before looks replay to the same state; a performer without an entry is drawn with `defaultLook` (cast.ts).
   */
  readonly looks?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Last command that set each performer's look (additive). Used to refuse out-of-order undo. */
  readonly lookBy?: Readonly<Record<string, string | null>>;
}

/**
 * The ids in `ids` that have cues. Own-property check: a selection or probe argument such as "constructor" or "__proto__" must
 * never match an Object.prototype member (A3-3). Every UI site that filters ids by cues goes through this.
 */
export const cuedIds = (s: Pick<FilmState, 'cues'>, ids: readonly string[]): string[] => ids.filter((id) => Object.hasOwn(s.cues, id));

export const MARKS: Readonly<Record<MarkId, Pt>> = { A: { x: 0, y: 0 }, B: { x: 8, y: -4 }, C: { x: 5, y: 5 } };

/** Three identifiable performers around mark A, plus one extra, on camera but outside the demo box-select region. */
export const PERFORMERS: readonly { id: string; label: string; start: Pt; color: string }[] = [
  { id: 'perf-1', label: 'Ada', start: { x: -2, y: 1 }, color: '#d9534f' },
  { id: 'perf-2', label: 'Bo', start: { x: 0, y: -1.5 }, color: '#4f8fd9' },
  { id: 'perf-3', label: 'Cy', start: { x: 2, y: 1 }, color: '#5fb85f' },
  { id: 'perf-4', label: 'Dee (extra)', start: { x: -4, y: 3.5 }, color: '#d9b64f' },
];
/** Colours for performers added later, cycled by creation number. */
export const ADDED_COLORS = ['#c678dd', '#56b6c2', '#e5a050', '#98c379', '#e06c75', '#61afef'] as const;

/**
 * Skin tones and hair colours (sRGB hex) for the cast. The one bundled body has a single baked tone, so each performer's
 * look is tinted from these lists; view-only, never journaled. Spans very light to very deep.
 */
export const SKIN_TONES = ['#f4d6c0', '#e8bf9a', '#d4a276', '#b9805a', '#8f5a3c', '#6b4129', '#f0c8a8', '#a8714b'] as const;
export const HAIR_COLORS = ['#1c1410', '#4a2c17', '#8a4b22', '#c9a24a', '#a8452a', '#9a9a9a'] as const;
const FIXED_LOOKS: Readonly<Record<string, { skin: string; hair: string }>> = {
  'perf-1': { skin: SKIN_TONES[0], hair: HAIR_COLORS[2] }, // Ada: fair, auburn-brown
  'perf-2': { skin: SKIN_TONES[5], hair: HAIR_COLORS[0] }, // Bo: deep, black
  'perf-3': { skin: SKIN_TONES[2], hair: HAIR_COLORS[3] }, // Cy: tan, blond
  'perf-4': { skin: SKIN_TONES[1], hair: HAIR_COLORS[5] }, // Dee: light-medium, grey
};
/** The look of a performer: fixed for the four originals, cycled by the shirt-colour slot for added ones (stable for a given id). */
export function appearanceFor(id: string, color: string): { skin: string; hair: string } {
  const fixed = FIXED_LOOKS[id];
  if (fixed) return fixed;
  let slot = (ADDED_COLORS as readonly string[]).indexOf(color);
  if (slot < 0) slot = [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return { skin: SKIN_TONES[(slot * 3 + 1) % SKIN_TONES.length] as string, hair: HAIR_COLORS[(slot * 5 + 2) % HAIR_COLORS.length] as string };
}

export function initialFilmState(): FilmState {
  const cues: Record<string, readonly Cue[]> = {};
  const lastEditBy: Record<string, string | null> = {};
  for (const p of PERFORMERS) {
    cues[p.id] = [{ id: `${p.id}:c0`, time: 0, x: p.start.x, y: p.start.y }];
    lastEditBy[p.id] = null;
  }
  return {
    shotId: SHOT_ID,
    duration: SHOT_DURATION,
    marks: MARKS,
    performerIds: PERFORMERS.map((p) => p.id),
    cues,
    lastEditBy,
    history: {},
    durationBy: null,
    performerSeq: PERFORMERS.length,
  };
}

// ------------------------------------------------------------------ free stage points (R-q)

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const quant = (v: number) => Math.round(v / POINT_STEP) * POINT_STEP;
/** Clamp to the floor, then quantise to 0.05. The result is always on the floor (the floor bounds are multiples of 0.05). */
export function quantisePoint(p: Pt): Pt {
  return { x: round(quant(clampN(p.x, FLOOR.x0, FLOOR.x1))), y: round(quant(clampN(p.y, FLOOR.y0, FLOOR.y1))) };
}
export function clampToFloor(p: Pt): Pt {
  return { x: clampN(p.x, FLOOR.x0, FLOOR.x1), y: clampN(p.y, FLOOR.y0, FLOOR.y1) };
}

/** A `stage-point` target: a named mark, or a free point on the floor. */
export type StageTarget = { readonly mark: MarkId } | { readonly x: number; readonly y: number };
export function targetPoint(state: FilmState, t: StageTarget): Pt {
  return 'mark' in t ? state.marks[t.mark] : { x: t.x, y: t.y };
}

/** Display name of a performer in a message: the entity label if known, else the id. */
export type NameOf = (id: string) => string;

// ------------------------------------------------------------------ interpolation

/** Piecewise-linear position at shot time t. Clamps to the first/last cue. Cues must be sorted by time. */
export function positionAt(cues: readonly Cue[], t: number): Pt {
  const first = cues[0];
  if (!first) throw new Error('performer has no cues');
  if (t <= first.time) return { x: first.x, y: first.y };
  for (let i = 1; i < cues.length; i++) {
    const b = cues[i] as Cue;
    if (t <= b.time) {
      const a = cues[i - 1] as Cue;
      const k = (t - a.time) / (b.time - a.time);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
  }
  const last = cues[cues.length - 1] as Cue;
  return { x: last.x, y: last.y };
}

/** Total distance walked by time t (drives the walk cycle) and facing angle (radians, atan2(dx, dy) of the latest non-zero segment). */
export function motionAt(cues: readonly Cue[], t: number): { distance: number; heading: number; moving: boolean } {
  let distance = 0;
  let heading = 0;
  let moving = false;
  for (let i = 1; i < cues.length; i++) {
    const a = cues[i - 1] as Cue;
    const b = cues[i] as Cue;
    if (t <= a.time) break;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const k = Math.min(1, (t - a.time) / (b.time - a.time));
    distance += len * k;
    if (len > 1e-9) heading = Math.atan2(b.x - a.x, b.y - a.y);
    if (t < b.time && len > 1e-9) moving = true;
  }
  return { distance, heading, moving };
}

export function performerPositionAt(state: FilmState, performerId: string, t: number): Pt {
  return positionAt(state.cues[performerId] ?? [], t);
}

/** The performer's path sampled at `times`, for comparing paths before and after an edit. */
export function samplePath(state: FilmState, performerId: string, times: readonly number[]): Pt[] {
  return times.map((t) => performerPositionAt(state, performerId, t));
}

export function centroid(points: readonly Pt[]): Pt {
  const n = points.length || 1;
  return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n };
}

// ------------------------------------------------------------------ edits (pure; validation returns a reason or null)

/**
 * R-c with R-q: each performer's target = P + (start - anchor), where P is mark B (or any mark) or a free point.
 * `start` is the performer's pose at t=0. A mark target is exact (old payloads replay byte-identical);
 * a free target also clamps each end position to the floor.
 */
export function planMove(
  state: FilmState,
  performerIds: readonly string[],
  target: MarkId | StageTarget,
  duration: number,
  anchor: Pt | undefined,
  ids: (performerId: string, which: 'start' | 'end') => string,
): { anchor: Pt; cues: Record<string, Cue[]> } {
  const starts = performerIds.map((id) => performerPositionAt(state, id, 0));
  const a = anchor ?? centroid(starts);
  const t: StageTarget = typeof target === 'string' ? { mark: target } : target;
  const b = targetPoint(state, t);
  const free = !('mark' in t);
  const cues: Record<string, Cue[]> = {};
  performerIds.forEach((id, i) => {
    const s = starts[i] as Pt;
    const end = { x: round(b.x + (s.x - a.x)), y: round(b.y + (s.y - a.y)) };
    const at = free ? clampToFloor(end) : end;
    cues[id] = [
      { id: ids(id, 'start'), time: 0, x: s.x, y: s.y },
      { id: ids(id, 'end'), time: duration, x: round(at.x), y: round(at.y) },
    ];
  });
  return { anchor: a, cues };
}

export function validateMove(state: FilmState, duration: number): string | null {
  if (!(duration > 0)) return reasons.moveDurationPositive;
  if (duration > state.duration) return reasons.moveTooLong(duration, state.duration);
  return null;
}

/** Place at playhead: insert a cue at the captured shot time. The existing endpoint is kept. */
export function validatePlace(state: FilmState, performerId: string, time: number | undefined, nameOf: NameOf = (id) => id): string | null {
  if (time === undefined) return reasons.placeNeedsTime;
  if (!(time > 0) || time > state.duration) return reasons.placeOutside(time, state.duration);
  const cues = state.cues[performerId];
  if (!cues) return reasons.unknownPerformer(performerId);
  if (cues.some((c) => c.time === time)) return reasons.cueExists(nameOf(performerId), time);
  return null;
}

/** Group Place at playhead (R-q waypoints): target = P + (position at t - centroid at t). One performer gets P exactly. */
export function planPlace(state: FilmState, performerIds: readonly string[], target: StageTarget, time: number, cueId: (performerId: string) => string): Record<string, Cue> {
  const at = performerIds.map((id) => performerPositionAt(state, id, time));
  const c = centroid(at);
  const b = targetPoint(state, target);
  const free = !('mark' in target);
  const out: Record<string, Cue> = {};
  performerIds.forEach((id, i) => {
    const p = at[i] as Pt;
    const raw = performerIds.length === 1 ? b : { x: round(b.x + (p.x - c.x)), y: round(b.y + (p.y - c.y)) };
    const q = free ? clampToFloor(raw) : raw;
    out[id] = { id: cueId(id), time, x: q.x, y: q.y };
  });
  return out;
}

export function insertCue(cues: readonly Cue[], cue: Cue): Cue[] {
  return [...cues, cue].sort((a, b) => a.time - b.time);
}

/** R-b: retime rejects time <= previous cue, >= next cue, outside [0, duration], or onto an existing cue. The t=0 cue is pinned. */
export function validateRetime(state: FilmState, shotId: string, performerId: string, cueId: string, time: number, nameOf: NameOf = (id) => id): string | null {
  if (shotId !== state.shotId) return reasons.unknownShot(shotId);
  const cues = state.cues[performerId];
  if (!cues) return reasons.unknownPerformer(performerId);
  const i = cues.findIndex((c) => c.id === cueId);
  if (i < 0) return reasons.noCue(nameOf(performerId), cueId);
  if (!Number.isFinite(time) || time < 0 || time > state.duration) return reasons.timeOutside(time, state.duration);
  if (i === 0) return reasons.startPinned;
  if (cues[i]!.time === time) return reasons.sameTime(time);
  if (cues.some((c, j) => j !== i && c.time === time)) return reasons.cueExists(nameOf(performerId), time);
  const prev = cues[i - 1] as Cue;
  if (time <= prev.time) return reasons.afterPrev(time, prev.time);
  const next = cues[i + 1];
  if (next && time >= next.time) return reasons.beforeNext(time, next.time);
  return null;
}

export function retimeCue(cues: readonly Cue[], cueId: string, time: number): Cue[] {
  return cues.map((c) => (c.id === cueId ? { ...c, time } : c));
}

/** Delete a waypoint (R-q). The first and last cue stay: they anchor the path over [0, length]. */
export function validateDeleteCue(state: FilmState, shotId: string, performerId: string, cueId: string, nameOf: NameOf = (id) => id): string | null {
  if (shotId !== state.shotId) return reasons.unknownShot(shotId);
  const cues = state.cues[performerId];
  if (!cues) return reasons.unknownPerformer(performerId);
  const i = cues.findIndex((c) => c.id === cueId);
  if (i < 0) return reasons.noCue(nameOf(performerId), cueId);
  if (i === 0) return reasons.firstCueKeep;
  if (i === cues.length - 1) return reasons.lastCueKeep;
  return null;
}
export const deleteCue = (cues: readonly Cue[], cueId: string): Cue[] => cues.filter((c) => c.id !== cueId);

export interface CuePatch {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly newTime?: number | undefined;
}
/** Move a waypoint in space and/or time (R-q). A new time follows the Retime rules; a new position is clamped and quantised. */
export function validateEditCue(state: FilmState, shotId: string, performerId: string, cueId: string, patch: CuePatch, nameOf: NameOf = (id) => id): string | null {
  if (shotId !== state.shotId) return reasons.unknownShot(shotId);
  const cues = state.cues[performerId];
  if (!cues) return reasons.unknownPerformer(performerId);
  const cue = cues.find((c) => c.id === cueId);
  if (!cue) return reasons.noCue(nameOf(performerId), cueId);
  const hasPos = patch.x !== undefined || patch.y !== undefined;
  if (hasPos && (patch.x === undefined || patch.y === undefined)) return reasons.badPoint;
  if (hasPos && (!Number.isFinite(patch.x) || !Number.isFinite(patch.y))) return reasons.badPoint;
  const samePos = hasPos && quantisePoint({ x: patch.x as number, y: patch.y as number }).x === cue.x && quantisePoint({ x: patch.x as number, y: patch.y as number }).y === cue.y;
  const sameTime = patch.newTime === undefined || patch.newTime === cue.time;
  if ((!hasPos || samePos) && sameTime) return reasons.nothingToEdit;
  if (patch.newTime !== undefined && patch.newTime !== cue.time) return validateRetime(state, shotId, performerId, cueId, patch.newTime, nameOf);
  return null;
}
export function editCue(cues: readonly Cue[], cueId: string, patch: CuePatch): Cue[] {
  const p = patch.x !== undefined && patch.y !== undefined ? quantisePoint({ x: patch.x, y: patch.y }) : null;
  return cues.map((c) => (c.id === cueId ? { ...c, ...(p ?? {}), time: patch.newTime ?? c.time } : c));
}

/** Shot length (R-q): 1 to 60 s, and never shorter than the latest cue. */
export function validateShotLength(state: FilmState, seconds: number, nameOf: NameOf = (id) => id): string | null {
  if (!Number.isFinite(seconds) || seconds < MIN_SHOT_LENGTH || seconds > MAX_SHOT_LENGTH) return reasons.lengthRange(MIN_SHOT_LENGTH, MAX_SHOT_LENGTH);
  if (seconds === state.duration) return reasons.lengthSame(seconds);
  for (const id of state.performerIds) {
    const late = [...(state.cues[id] ?? [])].reverse().find((c) => c.time > seconds);
    if (late) return reasons.lengthCutsCue(nameOf(id), late.time, seconds);
  }
  return null;
}

/** First free spot for a new performer: nearest the camera target that no performer stands on at t=0. Deterministic. */
const SPOT_MIN_GAP = 1;
export function validateSpot(state: FilmState, p: Pt, nameOf: NameOf = (id) => id): string | null {
  for (const id of state.performerIds) {
    const at = performerPositionAt(state, id, 0);
    if (Math.hypot(at.x - p.x, at.y - p.y) < SPOT_MIN_GAP) return reasons.spotTaken(nameOf(id));
  }
  return null;
}
export function freeSpot(state: FilmState): Pt | null {
  const spots: Pt[] = [];
  for (let x = -5; x <= 11; x += 1.5) for (let y = -4; y <= 6; y += 1.5) spots.push({ x, y });
  const focus = { x: 3, y: 0.5 };
  spots.sort((a, b) => Math.hypot(a.x - focus.x, a.y - focus.y) - Math.hypot(b.x - focus.x, b.y - focus.y) || a.x - b.x || a.y - b.y);
  const taken = spots.find((p) => validateSpot(state, quantisePoint(p)) === null);
  return taken ? quantisePoint(taken) : null;
}
