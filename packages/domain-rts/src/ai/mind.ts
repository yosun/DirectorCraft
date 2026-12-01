import type { Ruleset } from '../ruleset';
import { commandsSystem } from '../sim/commands';
import type { SystemContext } from '../sim/context';
import type { RulesetIndex } from '../sim/rules';
import type { EngineCommandInput, EngineState } from '../sim/state';
import type { BuildOrder } from './buildorders';
import type { Params } from './difficulty';
import type { AiPlayer } from './schema';
import type { View } from './view';

/** What a decision of one AI player works with. Built once per decision by `system.ts`. */
export interface Mind {
  readonly sctx: SystemContext;
  readonly state: EngineState;
  readonly rx: RulesetIndex;
  readonly ai: AiPlayer;
  readonly me: number;
  readonly tick: number;
  readonly prm: Params;
  readonly order: BuildOrder;
  /** Definition id of the faction for each role (only roles that have one). */
  readonly roles: Readonly<Record<string, string>>;
  view: View;
  /** Commands still allowed in this decision. */
  budget: number;
  /** Workers wanted (alive plus queued), set by the economy manager each decision. */
  workerWant: number;
  /** Resources the plan step in progress holds back from the army. */
  reserve: Record<string, number>;
  /** Observer of every command and its outcome (tests record a trace through it). Never changes behaviour. */
  readonly trace: ((cmd: EngineCommandInput, reason: string | null) => void) | undefined;
}

export function rolesOf(ruleset: Ruleset, faction: string): Record<string, string> {
  const out: Record<string, string> = {};
  const f = ruleset.factions.find((x) => x.id === faction);
  if (f) for (const role in f.roles) {
    const m = f.roles[role as keyof typeof f.roles];
    if (m && 'def' in m) out[role] = m.def;
  }
  return out;
}

type Body = EngineCommandInput extends infer C ? (C extends unknown ? Omit<C, 'tick' | 'player'> : never) : never;

const MAX_REASONS = 40;
const IDS_PER_COMMAND = 100;

/**
 * Hands one command to the engine's own command system, on this tick, as the AI's player. The AI uses exactly the validation a
 * human player's command meets (same handlers, same reasons) and nothing is journaled: the AI recomputes it on replay. Returns
 * the engine's refusal reason, or null when the command took effect. Counts the command against the decision budget.
 */
export function issue(m: Mind, body: Body): string | null {
  const cmd = { ...body, tick: m.tick, player: m.me } as EngineCommandInput;
  const st = m.state;
  const before = st.events.length;
  const droppedBefore = st.eventsDropped;
  commandsSystem({ ...m.sctx, commands: [cmd as never] });
  let reason: string | null = null;
  // a full outbox drops the refusal event itself; the command is then assumed to have worked
  if (st.eventsDropped === droppedBefore) {
    for (let i = before; i < st.events.length; i++) {
      const ev = st.events[i];
      if (ev && ev.type === 'rejected' && ev.player === m.me) reason = ev.reason;
    }
  }
  m.budget--;
  const s = m.ai.stats;
  s.issued++;
  if (reason !== null) {
    s.rejected++;
    if (s.reasons[reason] !== undefined || Object.keys(s.reasons).length < MAX_REASONS) s.reasons[reason] = (s.reasons[reason] ?? 0) + 1;
  }
  m.trace?.(cmd, reason);
  return reason;
}

/** Issues one command per slice of at most 100 ids (the schema limit is 400). Returns the first refusal, or null. */
export function issueIds(m: Mind, ids: readonly number[], body: (slice: number[]) => Body): string | null {
  let first: string | null = null;
  for (let i = 0; i < ids.length && m.budget > 0; i += IDS_PER_COMMAND) {
    const r = issue(m, body(ids.slice(i, i + IDS_PER_COMMAND)));
    first ??= r;
  }
  return first;
}

export const canAct = (m: Mind): boolean => m.budget > 0;

/** Marks `key` as not to be tried again before `ticks` have passed. */
export const hold = (m: Mind, key: string, ticks: number): void => {
  m.ai.wait[key] = m.tick + ticks;
};
export const held = (m: Mind, key: string): boolean => (m.ai.wait[key] ?? 0) > m.tick;
