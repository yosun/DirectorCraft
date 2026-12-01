/**
 * Fixed-step driver logic. Pure: time is injected as `advance(realMs)`, where `realMs` is the real time since the previous
 * call (the host measures it with its own clock). The driver owns no timer and reads no clock. It answers one question:
 * how many sim ticks should run now?
 *
 * - Pause and speed are driver state. Speed is an integer in permille of real time, 500 (0.5x) to 4000 (4x).
 * - Catch-up is capped per call (`maxTicksPerAdvance`); backlog beyond the cap is dropped, not carried.
 * - A single gap above `maxFrameMs` is clamped to it (a stalled frame must not fast-forward the game).
 * - A hidden tab pauses instead of catching up: while hidden no time accumulates, and the first call after it becomes
 *   visible again ignores its `realMs` (the host's last timestamp is stale).
 *
 * The accumulator is exact integer arithmetic: it counts micro-ticks scaled so that one tick is `TICK_UNIT`.
 */

export const MIN_SPEED_PERMILLE = 500;
export const MAX_SPEED_PERMILLE = 4000;
/** Accumulator units per tick: microseconds x ticks-per-second x speed-permille, divided out. */
export const TICK_UNIT = 1_000_000_000;

export interface DriverConfig {
  readonly ticksPerSecond: number;
  /** Most ticks one `advance` call may return. */
  readonly maxTicksPerAdvance: number;
  /** Longest real gap one call may count, in ms. */
  readonly maxFrameMs: number;
}

export interface DriverState {
  readonly config: DriverConfig;
  readonly acc: number;
  readonly speedPermille: number;
  readonly paused: boolean;
  readonly hidden: boolean;
  /** Set when the tab became visible: the next call's elapsed time is discarded. */
  readonly skipNext: boolean;
  /** Ticks dropped by the catch-up cap since creation (for diagnostics). */
  readonly dropped: number;
}

export function createDriverState(ticksPerSecond: number, overrides: Partial<Omit<DriverConfig, 'ticksPerSecond'>> = {}): DriverState {
  if (!Number.isInteger(ticksPerSecond) || ticksPerSecond < 1) throw new Error('driver: ticksPerSecond must be a positive integer');
  const config: DriverConfig = { ticksPerSecond, maxTicksPerAdvance: overrides.maxTicksPerAdvance ?? 8, maxFrameMs: overrides.maxFrameMs ?? 250 };
  if (!Number.isInteger(config.maxTicksPerAdvance) || config.maxTicksPerAdvance < 1) throw new Error('driver: maxTicksPerAdvance must be a positive integer');
  return { config, acc: 0, speedPermille: 1000, paused: false, hidden: false, skipNext: false, dropped: 0 };
}

export const clampSpeed = (permille: number): number => Math.min(MAX_SPEED_PERMILLE, Math.max(MIN_SPEED_PERMILLE, Math.round(Number.isFinite(permille) ? permille : 1000)));

export const setSpeed = (d: DriverState, permille: number): DriverState => ({ ...d, speedPermille: clampSpeed(permille) });
export const setPaused = (d: DriverState, paused: boolean): DriverState => ({ ...d, paused });
export const setHidden = (d: DriverState, hidden: boolean): DriverState => (d.hidden === hidden ? d : { ...d, hidden, skipNext: hidden ? d.skipNext : true, acc: hidden ? 0 : d.acc });

/** Number of ticks to run for `realMs` of real time, and the next driver state. Never negative, never above the cap. */
export function advance(d: DriverState, realMs: number): { state: DriverState; ticks: number } {
  if (d.paused || d.hidden) return { state: d, ticks: 0 };
  if (d.skipNext) return { state: { ...d, skipNext: false }, ticks: 0 };
  const ms = Number.isFinite(realMs) && realMs > 0 ? Math.min(realMs, d.config.maxFrameMs) : 0;
  const acc = d.acc + Math.round(ms * 1000) * d.config.ticksPerSecond * d.speedPermille;
  const raw = Math.floor(acc / TICK_UNIT);
  const cap = d.config.maxTicksPerAdvance;
  if (raw <= cap) return { state: { ...d, acc: acc - raw * TICK_UNIT }, ticks: raw };
  return { state: { ...d, acc: acc % TICK_UNIT, dropped: d.dropped + (raw - cap) }, ticks: cap };
}

/** A small stateful wrapper for hosts that prefer methods. All logic is in the functions above. */
export interface Driver {
  advance(realMs: number): number;
  setSpeed(permille: number): void;
  setPaused(paused: boolean): void;
  setHidden(hidden: boolean): void;
  readonly state: DriverState;
}

export function createDriver(ticksPerSecond: number, overrides?: Partial<Omit<DriverConfig, 'ticksPerSecond'>>): Driver {
  let s = createDriverState(ticksPerSecond, overrides);
  return {
    advance(realMs) {
      const r = advance(s, realMs);
      s = r.state;
      return r.ticks;
    },
    setSpeed(p) {
      s = setSpeed(s, p);
    },
    setPaused(p) {
      s = setPaused(s, p);
    },
    setHidden(h) {
      s = setHidden(s, h);
    },
    get state() {
      return s;
    },
  };
}
