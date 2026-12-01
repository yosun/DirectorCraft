import { BARRACKS_DOOR_OFFSET } from './constants';
import type { Pt } from './iso';

/** Pure animation helpers; time is always passed in (ms). */
export const SPAWN_MS = 1700;
export const PULSE_MS = 700;
export const PING_MS = 900;

export interface SpawnState {
  readonly start: number;
  readonly from: Pt;
}
export interface Ping {
  readonly start: number;
  readonly tile: Pt;
  readonly kind: 'move' | 'target' | 'bad';
}
export interface Pulse {
  readonly start: number;
  readonly id: string;
  readonly color: string;
}

export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Door of a barracks at tile (x, y): units appear here and walk to their slot. */
export const doorOf = (barracks: Pt): Pt => ({ x: barracks.x + BARRACKS_DOOR_OFFSET.x, y: barracks.y + BARRACKS_DOOR_OFFSET.y });

/** Current tile position of a unit with a spawn animation, plus a "drop height" in px (falls in at the start). */
export function animatedTile(rest: Pt, spawn: SpawnState | undefined, now: number): { tile: Pt; lift: number; deploying: boolean; progress: number } {
  if (!spawn) return { tile: rest, lift: 0, deploying: false, progress: 1 };
  const p = (now - spawn.start) / SPAWN_MS;
  if (p >= 1) return { tile: rest, lift: 0, deploying: false, progress: 1 };
  const e = ease((p - 0.18) / 0.82);
  return {
    tile: { x: spawn.from.x + (rest.x - spawn.from.x) * e, y: spawn.from.y + (rest.y - spawn.from.y) * e },
    lift: p < 0.18 ? (1 - p / 0.18) * 26 : 0,
    deploying: true,
    progress: p,
  };
}
