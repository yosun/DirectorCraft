import type { SystemContext, SystemFn } from '../sim/context';
import { rngStep } from '../sim/rng';
import type { EngineCommandInput } from '../sim/state';
import { runArmy } from './army';
import { buildOrderFor } from './buildorders';
import { newAiPlayer, ensureAi } from './create';
import { resolveParams } from './difficulty';
import { closeLedger, manageSupply, manageWorkers, trainWorkers, trackIncome } from './economy';
import { rolesOf, type Mind } from './mind';
import { runNaval } from './naval';
import { research, rescueSites, runPlan, trainArmy } from './production';
import { readAi, type AiPlayer } from './schema';
import { runScout, updateSweep } from './scout';
import { runSpells } from './spells';
import { observe } from './view';

/**
 * The skirmish AI as an engine system (lane `ai`, order 50: after the commands of the tick, before the orders system). It is a
 * pure function of the engine state and of the AI's own serialisable state (`state.ext.ai`), so nothing it does is journaled:
 * replay, fast-forward and snapshot restore recompute the same decisions.
 *
 * Reaction time: each AI decides every `interval` ticks (difficulty data) and does nothing in between. A decision builds a
 * `View` of what the AI can see, then runs the managers in order of urgency: army (defence first), economy, build order, army
 * production, research, spells, scouting. Commands go through the engine's command system, so they meet the validation of a
 * player's command and show up as `rejected` events when refused.
 */

export type AiTrace = (player: number, cmd: EngineCommandInput, reason: string | null) => void;

export interface AiSystemOptions {
  /** Observer of every command the AI issues and what the engine answered. Tests record traces with it; it never changes behaviour. */
  trace?: AiTrace;
}

const rand = (ai: AiPlayer, n: number): number => {
  const [s, v] = rngStep(ai.rng);
  ai.rng = s;
  return v % n;
};

/** Drops expired entries of the wait table once it grows. */
function pruneWaits(ai: AiPlayer, tick: number): void {
  const keys = Object.keys(ai.wait);
  if (keys.length < 48) return;
  for (const k of keys) if ((ai.wait[k] as number) <= tick) delete ai.wait[k];
}

function decide(ctx: SystemContext, ai: AiPlayer, trace: AiTrace | undefined): void {
  const { state, rx, ruleset, tick } = ctx;
  const prm = resolveParams(ai.difficulty, ai.personality, ai.tune);
  ai.next = tick + prm.interval + (ai.difficulty === 'easy' ? rand(ai, 6) : 0);
  ai.stats.decisions++;
  const p = state.players[ai.player];
  if (!p) return;
  if (prm.mistakePct > 0 && rand(ai, 100) < prm.mistakePct) {
    ai.stats.skipped++;
    return;
  }
  const roles = rolesOf(ruleset, ai.faction);
  const m: Mind = {
    sctx: ctx,
    state,
    rx,
    ai,
    me: ai.player,
    tick,
    prm,
    order: buildOrderFor(ruleset.id, ai.faction, roles),
    roles,
    view: observe(state, rx, ai),
    budget: prm.commands,
    workerWant: prm.workerCap,
    reserve: {},
    trace: trace ? (cmd, reason) => trace(ai.player, cmd, reason) : undefined,
  };
  trackIncome(m);
  updateSweep(m);
  runArmy(m);
  manageWorkers(m);
  trainWorkers(m);
  runNaval(m);
  manageSupply(m);
  runPlan(m);
  trainArmy(m);
  research(m);
  runSpells(m);
  runScout(m);
  rescueSites(m);
  closeLedger(m);
  pruneWaits(ai, tick);
}

/** Builds the AI system. `aiSystem` below is the registered default. */
export function createAiSystem(opts: AiSystemOptions = {}): SystemFn {
  return (ctx) => {
    const { state, tick } = ctx;
    if (state.match.status === 'ended') return;
    // an AI controlled player without state (the setup carried no AI options) gets the defaults for its difficulty
    for (const p of state.players) {
      if (p.controller !== 'ai' || p.aiLevel === null || !p.alive) continue;
      const ai = readAi(state.ext);
      if (!ai || !ai.players[String(p.id)]) ensureAi(state).players[String(p.id)] = newAiPlayer(state, p.id, p.faction, p.aiLevel, undefined);
    }
    const all = readAi(state.ext);
    if (!all) return;
    for (const key in all.players) {
      const ai = all.players[key] as AiPlayer;
      const p = state.players[ai.player];
      if (!p || !p.alive || tick < ai.next) continue;
      decide(ctx, ai, opts.trace);
    }
  };
}

export const aiSystem: SystemFn = createAiSystem();
