import type { AiDifficulty, AiPersonality } from './options';

/**
 * Difficulty and personality as data. Every number is an integer (booleans are 0 or 1) so a setup can override single keys
 * through `AiOptions.tune` and the whole table stays JSON. Times are ticks unless the name says seconds.
 */
export interface Params {
  /** Reaction time: ticks between two decisions of the AI. */
  interval: number;
  /** Commands the AI may issue in one decision (its "actions per minute"). */
  commands: number;
  /** Percent chance that a decision is skipped altogether (a mistake). */
  mistakePct: number;
  /** Stretch of the time gates of the build order in percent (100 = as written; more = slower build). */
  planDelayPct: number;
  /** Upper bound of workers alive plus queued. */
  workerCap: number;
  /** Train queue depth per building (more depth ties up resources early). */
  queueDepth: number;
  /** Production buildings the macro loop may reach (the plan can ask for more). */
  prodMax: number;
  /** Town halls the AI may own (main included). */
  maxBases: number;
  /** Workers alive needed before the AI expands. */
  expandWorkers: number;
  /** Defence towers per town hall asked for by the plan's tower steps (a ceiling). */
  towersPerBase: number;
  /** Army value of the first wave; each later wave asks `waveStep` more, up to `waveMax`. */
  waveBase: number;
  waveStep: number;
  waveMax: number;
  /** A wave needs this percent of the enemy strength the AI believes defends the target. */
  launchPct: number;
  /** Retreat when the own value near the front falls under this percent of the enemy value there. 0 = never retreat. */
  retreatBelowPct: number;
  /** 1: scout the enemy start positions (otherwise the AI never finds the enemy by itself). */
  scout: number;
  /** Seconds of game time before the scout leaves. */
  scoutAtSec: number;
  /** 1: research upgrades. */
  research: number;
  /** 1: casters use their spells by hand (auto-cast is always switched on). */
  spells: number;
  /** 1: focus fire on dangerous units. */
  focus: number;
  /** 1: a small squad raids the enemy workers. */
  harass: number;
  /** Units the harassing squad waits for. */
  harassSize: number;
  /** 1: pull workers to fight a small raid when no army is at home. */
  pullWorkers: number;
  /** 1: bring the attacking army home when the base is in real danger. */
  recall: number;
  /** Percent of the wave value kept home as the base guard when attacking. */
  guardPct: number;
  /** 1: build a shipyard and a fleet when the sea reaches the enemy (water maps). */
  naval: number;
  /** Most warships the fleet keeps. */
  fleetMax: number;
}

export const DIFFICULTY: Readonly<Record<AiDifficulty, Params>> = {
  easy: {
    interval: 30, commands: 3, mistakePct: 40, planDelayPct: 260, workerCap: 6, queueDepth: 1, prodMax: 1, maxBases: 1, expandWorkers: 99,
    towersPerBase: 0, waveBase: 300, waveStep: 100, waveMax: 800, launchPct: 60, retreatBelowPct: 0, scout: 1, scoutAtSec: 240, research: 0,
    spells: 0, focus: 0, harass: 0, harassSize: 99, pullWorkers: 0, recall: 0, guardPct: 0, naval: 0, fleetMax: 0,
  },
  normal: {
    interval: 10, commands: 8, mistakePct: 3, planDelayPct: 100, workerCap: 20, queueDepth: 2, prodMax: 3, maxBases: 2, expandWorkers: 9,
    towersPerBase: 1, waveBase: 700, waveStep: 250, waveMax: 2400, launchPct: 120, retreatBelowPct: 60, scout: 1, scoutAtSec: 150, research: 1,
    spells: 1, focus: 1, harass: 0, harassSize: 99, pullWorkers: 1, recall: 0, guardPct: 10, naval: 1, fleetMax: 3,
  },
  hard: {
    interval: 5, commands: 16, mistakePct: 0, planDelayPct: 70, workerCap: 28, queueDepth: 2, prodMax: 5, maxBases: 3, expandWorkers: 7,
    towersPerBase: 2, waveBase: 800, waveStep: 300, waveMax: 4000, launchPct: 140, retreatBelowPct: 70, scout: 1, scoutAtSec: 45, research: 1,
    spells: 1, focus: 1, harass: 1, harassSize: 3, pullWorkers: 1, recall: 1, guardPct: 15, naval: 1, fleetMax: 6,
  },
};

/** Personality: additive and percent changes on top of the difficulty. Unlisted keys stay as they are. */
export interface PersonalityDelta {
  /** Percent factor on `waveBase`, `waveStep` and `waveMax`. */
  waveScalePct: number;
  /** Added to `maxBases`. */
  bases: number;
  /** Added to `towersPerBase` (never below 0). */
  towers: number;
  /** Added to `expandWorkers` (negative: expands sooner). */
  expandWorkers: number;
  /** Added to `launchPct`. */
  launchPct: number;
  /** Percent factor on the time gates of the plan. */
  planDelayScalePct: number;
}

export const PERSONALITY: Readonly<Record<AiPersonality, PersonalityDelta>> = {
  balanced: { waveScalePct: 100, bases: 0, towers: 0, expandWorkers: 0, launchPct: 0, planDelayScalePct: 100 },
  rusher: { waveScalePct: 55, bases: -1, towers: -1, expandWorkers: 6, launchPct: -30, planDelayScalePct: 80 },
  turtle: { waveScalePct: 150, bases: 0, towers: 1, expandWorkers: 0, launchPct: 20, planDelayScalePct: 110 },
  boomer: { waveScalePct: 130, bases: 1, towers: 0, expandWorkers: -3, launchPct: 10, planDelayScalePct: 100 },
};

export const PARAM_KEYS: readonly string[] = Object.keys(DIFFICULTY.normal);

const pct = (v: number, p: number): number => Math.trunc((v * p) / 100);

/** The parameters in force: difficulty, then personality, then the setup's overrides. Unknown override keys are ignored. */
export function resolveParams(level: AiDifficulty, personality: AiPersonality, tune: Readonly<Record<string, number>>): Params {
  const base = DIFFICULTY[level];
  const d = PERSONALITY[personality];
  const out: Params = {
    ...base,
    waveBase: pct(base.waveBase, d.waveScalePct),
    waveStep: pct(base.waveStep, d.waveScalePct),
    waveMax: pct(base.waveMax, d.waveScalePct),
    maxBases: Math.max(1, base.maxBases + d.bases),
    towersPerBase: Math.max(0, base.towersPerBase + d.towers),
    expandWorkers: Math.max(4, base.expandWorkers + d.expandWorkers),
    launchPct: base.launchPct + d.launchPct,
    planDelayPct: pct(base.planDelayPct, d.planDelayScalePct),
  };
  const rec = out as unknown as Record<string, number>;
  for (const k in tune) if (PARAM_KEYS.includes(k)) rec[k] = tune[k] as number;
  return out;
}
