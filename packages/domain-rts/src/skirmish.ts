import { z } from 'zod';
import type { Ruleset } from './ruleset';
import { AI_PERSONALITIES, attachAi } from './ai';
import { createEngine, registerCommand, EngineSetupSchema, type EngineSetup, type EngineSetupInput, type EngineState } from './sim';
import { DifficultySchema, type Difficulty } from './runtime-state';

/**
 * Skirmish setup (R3): the arguments of the `start-skirmish` command, how they become an `EngineSetup`, the map-only preview the
 * renderer shows before a game exists, and the hooks the engine needs that are not rules (resign, the AI).
 *
 * The AI (R5) is an engine system in the `ai` lane; it keeps its memory in `state.ext` and is part of the deterministic sim, so it
 * needs no journaling. This file only says which slots are AI players (`attachAi` from `./ai`): the journaled `start-skirmish`
 * setup then carries the difficulty and the AI options, and replay rebuilds the same AI.
 */

export const MAP_SIZES = [64, 96, 128] as const;
export const MAX_AIS = 3;

export function startSkirmishArgsSchema(ruleset: Ruleset) {
  const factions = ruleset.factions.map((f) => f.id) as [string, ...string[]];
  const faction = (what: string) => z.enum(factions, { error: `Choose ${what} from the list.` });
  return z.object({
    seed: z
      .number({ error: 'Enter a seed: a whole number from 0 to 4294967295.' })
      .int('The seed must be a whole number.')
      .min(0, 'The seed cannot be negative.')
      .max(4294967295, 'The seed is too large: use 4294967295 or less.')
      .default(1)
      .describe('Map seed'),
    mapSize: z
      .number({ error: 'Choose a map size from the list.' })
      .int('The map size must be a whole number.')
      .min(64, 'The smallest map is 64 tiles wide.')
      .max(128, 'The largest map is 128 tiles wide.')
      .default(64)
      .describe('Map size (tiles per side)'),
    faction: faction('your faction').default(factions[0]).describe('Your faction'),
    opponentFaction: faction('the opponents\' faction').default(factions[factions.length - 1] as string).describe('Opponent faction'),
    difficulty: DifficultySchema.default('normal').describe('Difficulty'),
    personality: z.enum(AI_PERSONALITIES, { error: 'Choose how the computer plays from the list.' }).default('balanced').describe('Computer style'),
    aiCount: z
      .number({ error: 'Choose how many computer players, from 0 to 3.' })
      .int('The number of computer players must be a whole number.')
      .min(0, 'The number of computer players cannot be negative.')
      .max(MAX_AIS, `There can be at most ${MAX_AIS} computer players.`)
      .default(1)
      .describe('Computer players (0 = a practice target that never acts)'),
    startingWorkers: z.number().int().min(1).max(12).default(4).describe('Starting workers'),
    rulesetHash: z.string().optional(),
  });
}
export type StartSkirmishArgs = z.infer<ReturnType<typeof startSkirmishArgsSchema>>;

/** The engine setup a set of choices stands for. Player 0 is the person at this screen, on team 0; the computer players share team 1. */
export function buildSetup(args: StartSkirmishArgs): EngineSetup {
  let setup: EngineSetupInput = {
    seed: args.seed,
    mapSize: args.mapSize,
    startingWorkers: args.startingWorkers,
    players: [{ name: 'You', faction: args.faction, team: 0, controller: 'human', aiLevel: null }],
    ...(args.rulesetHash ? { rulesetHash: args.rulesetHash } : {}),
  };
  // 0 computer players: a practice target. The second slot exists (the engine needs two sides) but nobody commands it.
  if (args.aiCount === 0) setup = { ...setup, players: [...setup.players, { name: 'Practice target', faction: args.opponentFaction, team: 1, controller: 'human', aiLevel: null }] };
  for (let i = 0; i < args.aiCount; i++) setup = attachAi(setup, { playerId: setup.players.length, faction: args.opponentFaction, difficulty: args.difficulty, personality: args.personality, team: 1, name: `Computer ${i + 1}` });
  return EngineSetupSchema.parse(setup);
}

export type { Difficulty };

// ------------------------------------------------------------------------------------------------------------------- preview

/** A map and nothing on it: what the renderer shows before the first skirmish, so a registration can exist before a game does (G-RTS-112). */
export function previewState(ruleset: Ruleset): EngineState {
  const s = createEngine(ruleset, {
    seed: 1,
    mapSize: 64,
    startingWorkers: 0,
    players: [
      { name: 'You', faction: ruleset.factions[0]!.id, team: 0, controller: 'human', aiLevel: null },
      { name: 'Computer 1', faction: ruleset.factions[ruleset.factions.length - 1]!.id, team: 1, controller: 'ai', aiLevel: 'normal' },
    ],
  });
  s.entities = {};
  return s;
}

// ---------------------------------------------------------------------------------------------------------------------- hooks

let installed = false;

/**
 * Registers what the engine needs beyond its rules, once: the `resign` command (G-RTS-120: the sim has no resign, so it is a custom
 * engine command that destroys everything the player owns, and the victory system does the rest). Called when this module loads and
 * again by the runtime, so a replay that never builds a runtime still has it.
 */
export function ensureSkirmishHooks(): void {
  if (installed) return;
  installed = true;
  registerCommand('resign', (ctx, cmd) => {
    let n = 0;
    for (const k in ctx.state.entities) {
      const e = ctx.state.entities[k]!;
      if (e.owner !== cmd.player || (e.kind !== 'unit' && e.kind !== 'building') || e.hp <= 0) continue;
      e.hp = 0;
      e.data.kb = -1;
      n++;
    }
    return n === 0 ? 'no-controllable-units' : undefined;
  });
}
ensureSkirmishHooks();
