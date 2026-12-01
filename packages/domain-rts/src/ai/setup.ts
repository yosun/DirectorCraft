import type { EngineSetupInput } from '../sim/state';
import { PARAM_KEYS } from './difficulty';
import { AiOptionsSchema, type AiDifficulty, type AiOptionsInput, type AiPersonality } from './options';

export interface AttachAiOptions {
  /** Player slot the AI takes: an existing slot is converted, the slot after the last one is appended. */
  playerId: number;
  faction: string;
  difficulty: AiDifficulty;
  personality?: AiPersonality;
  /** The labelled cheats; both off by default. */
  cheat?: { fog?: boolean; incomePct?: number };
  /** Overrides of single difficulty parameters (see `Params` in `difficulty.ts`). */
  tune?: Record<string, number>;
  /** Team of an appended slot (default: its own team). An existing slot keeps its team. */
  team?: number;
  name?: string;
}

/**
 * Makes one player slot of an engine setup an AI player. Returns a new setup, the input is not touched. The result is what the
 * journaled `start-skirmish` payload carries: it holds the difficulty and the AI options, so replay rebuilds the same AI.
 * The engine creates the AI state in `createEngine`; nothing else has to be wired up besides the engine's own `ai` system.
 */
export function attachAi(setup: EngineSetupInput, o: AttachAiOptions): EngineSetupInput {
  const players = setup.players.slice();
  if (!Number.isInteger(o.playerId) || o.playerId < 0 || o.playerId > players.length || o.playerId > 3) throw new Error(`attachAi: player slot ${o.playerId} is outside 0..${players.length}`);
  for (const k of Object.keys(o.tune ?? {})) if (!PARAM_KEYS.includes(k)) throw new Error(`attachAi: unknown difficulty parameter ${k}`);
  const options: AiOptionsInput = {};
  if (o.personality) options.personality = o.personality;
  if (o.cheat && (o.cheat.fog || (o.cheat.incomePct ?? 0) > 0)) options.cheat = { fog: o.cheat.fog ?? false, incomePct: o.cheat.incomePct ?? 0 };
  if (o.tune && Object.keys(o.tune).length > 0) options.tune = { ...o.tune };
  const ai = AiOptionsSchema.parse(options);
  const old = players[o.playerId];
  players[o.playerId] = {
    name: o.name ?? old?.name ?? `AI ${o.playerId + 1}`,
    faction: o.faction,
    team: old?.team ?? o.team ?? o.playerId,
    controller: 'ai',
    aiLevel: o.difficulty,
    ai,
  };
  return { ...setup, players };
}
