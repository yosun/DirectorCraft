import { getRuleset, type RulesetId } from '../ruleset';
import { createEngine, stepInPlace, syncInPlace } from '../sim/engine';
import type { EngineSetupInput, EngineState } from '../sim/state';
import { attachAi, type AttachAiOptions } from './setup';

/** Helpers of the AI tests. Not part of the public surface. */

export interface Slot {
  faction?: string;
  /** Omit for an idle human player. */
  ai?: Omit<AttachAiOptions, 'playerId' | 'faction'>;
  team?: number;
}

export const FACTIONS: Record<RulesetId, [string, string]> = { 'rts-fantasy': ['highmark', 'thornveil'], 'rts-scifi': ['halcyon', 'hollow'] };

export function setupFor(ruleset: RulesetId, seed: number, slots: Slot[], size = 64): EngineSetupInput {
  let setup: EngineSetupInput = {
    seed,
    mapSize: size,
    startingWorkers: 4,
    players: slots.map((s, i) => ({ name: `p${i}`, faction: s.faction ?? FACTIONS[ruleset][i % 2] as string, team: s.team ?? i, controller: 'human' as const, aiLevel: null })),
  };
  slots.forEach((s, i) => {
    if (s.ai) setup = attachAi(setup, { playerId: i, faction: s.faction ?? (FACTIONS[ruleset][i % 2] as string), ...s.ai });
  });
  return setup;
}

export const newAiGame = (ruleset: RulesetId, seed: number, slots: Slot[], size = 64): EngineState => createEngine(getRuleset(ruleset), setupFor(ruleset, seed, slots, size));

export interface RunResult {
  ticks: number;
  winners: number[] | null;
  reason: string;
  rejected: Array<{ tick: number; player: number; command: string; reason: string }>;
  maxSupplyOver: number;
}

/** Runs until the game is over or `cap` ticks, draining the event outbox every 20 ticks like the host does. */
export function runGame(state: EngineState, cap: number, each?: (s: EngineState) => void): RunResult {
  const rejected: RunResult['rejected'] = [];
  let maxSupplyOver = 0;
  while (state.tick < cap && state.match.status === 'running') {
    stepInPlace(state, []);
    for (const p of state.players) if (p.alive && p.controller === 'ai') maxSupplyOver = Math.max(maxSupplyOver, p.supply.used - p.supply.cap);
    each?.(state);
    if (state.tick % 20 === 0) {
      for (const e of syncInPlace(state).events) if (e.type === 'rejected') rejected.push({ tick: e.tick, player: e.player, command: e.command, reason: e.reason });
    }
  }
  for (const e of state.events) if (e.type === 'rejected') rejected.push({ tick: e.tick, player: e.player, command: e.command, reason: e.reason });
  const go = state.gameOver;
  return { ticks: state.tick, winners: go ? go.winners : null, reason: go ? go.reason : 'timeout', rejected, maxSupplyOver };
}
