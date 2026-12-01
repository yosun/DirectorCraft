/**
 * Pure transport math for the scene player (view state, INV-007). No timers, no DOM.
 * The stage frame loop and the Transport panel both use these, so the playhead is computed in one place.
 */
export const STEP_SECONDS = 0.1;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const tidy = (n: number) => Math.round(n * 1e6) / 1e6;

/** Advance the playhead by dt. At the end it stops (`ended`), or wraps to 0 and keeps playing when looping. */
export function advance(time: number, dt: number, duration: number, loop: boolean): { time: number; ended: boolean } {
  const next = time + Math.max(0, dt);
  if (next < duration) return { time: Math.min(duration, tidy(next)), ended: false };
  return loop && duration > 0 ? { time: 0, ended: false } : { time: duration, ended: true };
}

/** One step back (-1) or forward (+1), clamped to [0, duration]. */
export function stepTime(time: number, direction: 1 | -1, duration: number, step = STEP_SECONDS): number {
  return Math.min(duration, tidy(clamp(time + direction * step, 0, duration)));
}

/** True when pressing Play must restart from 0 (the playhead sits at the end). */
export const atEnd = (time: number, duration: number) => time >= duration - 1e-6;
