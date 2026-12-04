import type { Pt } from './iso';

/** Pure animation helpers; time is always passed in (ms). */
export const SPAWN_MS = 1700;
export const PULSE_MS = 700;
export const PING_MS = 900;

export interface SpawnState {
  readonly start: number;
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
  readonly invoked?: boolean;
}

export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** A body that just appeared is built in place: `progress` runs 0..1 over SPAWN_MS (construction reveal), then it stands still. */
export function spawnProgress(spawn: SpawnState | undefined, now: number): { deploying: boolean; progress: number } {
  if (!spawn) return { deploying: false, progress: 1 };
  const p = (now - spawn.start) / SPAWN_MS;
  return p >= 1 ? { deploying: false, progress: 1 } : { deploying: true, progress: Math.max(0, p) };
}
