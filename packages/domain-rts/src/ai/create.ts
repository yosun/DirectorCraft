import { rngStep } from '../sim/rng';
import type { EngineState } from '../sim/state';
import type { AiOptions } from './options';
import { AI_EXT_KEY, AI_SCHEMA_VERSION, type AiPlayer, type AiState, type Group, readAi } from './schema';
import { gridSide } from './util';

/** Creation of the AI state. Part of the engine's `createEngine` (for players the setup marks as AI) and of the lazy path in the system. */

const idleGroup = (): Group => ({ mode: 'gather', since: 0, wave: 0, ids: [], target: null, holdUntil: 0, value: 0, focusAt: 0 });

export function newAiPlayer(state: Pick<EngineState, 'seed' | 'tiles'>, player: number, faction: string, difficulty: AiPlayer['difficulty'], options: AiOptions | undefined): AiPlayer {
  const side = gridSide(state.tiles.w);
  const [rng] = rngStep((state.seed ^ Math.imul(player + 1, 0x9e3779b9)) | 0);
  return {
    player,
    faction,
    difficulty,
    personality: options?.personality ?? 'balanced',
    cheat: { fog: options?.cheat?.fog ?? false, incomePct: options?.cheat?.incomePct ?? 0 },
    tune: { ...(options?.tune ?? {}) },
    rng,
    // the AIs of one game decide on different ticks
    next: player,
    contact: -1,
    gather: null,
    army: idleGroup(),
    harass: idleGroup(),
    scout: { id: 0, leg: 0, done: 0 },
    expand: null,
    known: [],
    enemy: { value: 0, at: 0 },
    sweep: new Array<number>(side * side).fill(-1),
    wait: {},
    bad: [],
    econ: { gathered: {}, last: {}, rem: {}, incomeAt: 0 },
    stats: { issued: 0, rejected: 0, reasons: {}, decisions: 0, skipped: 0 },
  };
}

/** The AI state object of a game, created empty when it does not exist yet. */
export function ensureAi(state: Pick<EngineState, 'ext'>): AiState {
  const have = readAi(state.ext);
  if (have) return have;
  const fresh: AiState = { schemaVersion: AI_SCHEMA_VERSION, players: {} };
  (state.ext as Record<string, unknown>)[AI_EXT_KEY] = fresh;
  return fresh;
}

/** Called by `createEngine`: one AI entry per player the setup marks as AI controlled with a difficulty. */
export function seedAi(state: EngineState, setupPlayers: ReadonlyArray<{ ai?: AiOptions | undefined }>): void {
  for (const p of state.players) {
    if (p.controller !== 'ai' || p.aiLevel === null) continue;
    ensureAi(state).players[String(p.id)] = newAiPlayer(state, p.id, p.faction, p.aiLevel, setupPlayers[p.id]?.ai);
  }
}
