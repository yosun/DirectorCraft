import type { Ruleset } from '../ruleset';
import type { RulesetIndex } from './rules';
import type { EngineCommand, EngineState } from './state';

/** What a system receives. `state` is the draft for this step: mutate it freely, never keep a reference past the call. */
export interface SystemContext {
  readonly state: EngineState;
  readonly rx: RulesetIndex;
  readonly ruleset: Ruleset;
  /** The tick being simulated (equal to `state.tick` during the step; `state.tick` increments after the last system). */
  readonly tick: number;
  /** Commands for this tick, already filtered to `cmd.tick === tick` by the `commands` system. */
  readonly commands: readonly EngineCommand[];
  /** Per-step memo shared by systems (nav grids, unit index). Cleared every step; never part of the state. */
  readonly scratch: Map<string, unknown>;
}

export type SystemFn = (ctx: SystemContext) => void;

/**
 * Canonical order slots. A system may use any integer; these are the reserved lanes. Systems with equal order run by name.
 * Orders in a lane are for: commands (apply tick commands), ai (R5 decisions that emit orders directly), orders (R1 order
 * to navigation), then R2 lanes, movement (executes `nav`), projectiles, deaths, fog, cleanup.
 */
export const SYSTEM_ORDER = {
  commands: 0,
  ai: 50,
  orders: 100,
  economy: 300,
  production: 400,
  combat: 500,
  tech: 600,
  movement: 700,
  projectiles: 750,
  deaths: 800,
  fog: 900,
  cleanup: 1000,
} as const;
