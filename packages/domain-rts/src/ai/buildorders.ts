import type { FactionRole } from '../ruleset';

/**
 * Build orders as data, one per ruleset and faction (original names from the rulesets). A build order is an ordered plan the
 * production manager walks at each decision: the first step that is open and not yet met is pursued, and when it cannot be paid
 * for yet its cost is held back from the army. Units are not listed here: the army is trained from `mix` by the ratio rule.
 * Workers, supply buildings and repairs are handled by the economy manager and need no step.
 */

/** Conditions that open a step; all that are given must hold. */
export interface Gate {
  /** Workers alive. */
  w?: number;
  /** Army units alive or queued (not workers). */
  a?: number;
  /** Seconds of game time (stretched by the difficulty's `planDelayPct`). */
  t?: number;
  /** Town halls finished. */
  b?: number;
  /** Stock of the first resource of the ruleset (gold, minerals): a surplus to spend. */
  r?: number;
}

export type Step =
  /** Have `n` buildings of this definition (finished or under construction). */
  | { b: string; n: number; g?: Gate }
  /** Have `x` town halls in total (an expansion). */
  | { x: number; g?: Gate }
  /** Have `tw` defence towers per town hall (limited by the difficulty). */
  | { tw: number; g?: Gate }
  /** Have `gas` extractors per town hall on a free vent. */
  | { gas: number; g?: Gate };

export type ArmyRole = Extract<FactionRole, 'melee' | 'ranged' | 'caster' | 'siege' | 'air'>;

export interface MixEntry {
  role: ArmyRole;
  /** Weight in the target composition. */
  w: number;
  /** Most units of this role the AI keeps (casters). */
  max?: number;
}

export interface BuildOrder {
  readonly ruleset: string;
  readonly faction: string;
  /** Workers wanted per town hall, by resource id (extractor resources are counted per extractor instead). */
  readonly workers: Readonly<Record<string, number>>;
  /** Workers per finished extractor. */
  readonly extractorWorkers: number;
  readonly steps: readonly Step[];
  readonly mix: readonly MixEntry[];
  /** Upgrades in the order they are researched. */
  readonly upgrades: readonly string[];
  /** Role of the harassing squad. */
  readonly harass: ArmyRole;
}

const fantasyMix = (siege: boolean): MixEntry[] => [
  { role: 'melee', w: 4 },
  { role: 'ranged', w: 4 },
  { role: 'siege', w: siege ? 1 : 0 },
  { role: 'caster', w: 1, max: 2 },
  { role: 'air', w: 1 },
];

export const BUILD_ORDERS: readonly BuildOrder[] = [
  {
    ruleset: 'rts-fantasy',
    faction: 'highmark',
    workers: { gold: 3, lumber: 4 },
    extractorWorkers: 0,
    steps: [
      { b: 'granary', n: 1 },
      { b: 'muster-hall', n: 1 },
      { x: 2, g: { w: 7, a: 24 } },
      { b: 'muster-hall', n: 2, g: { r: 300 } },
      { b: 'lore-hall', n: 1, g: { a: 10 } },
      { tw: 1, g: { a: 12, t: 420 } },
      { x: 3, g: { w: 10, a: 30 } },
      { b: 'skyroost', n: 1, g: { a: 22, b: 3 } },
      { tw: 2, g: { a: 24, t: 900 } },
    ],
    mix: [
      { role: 'melee', w: 6 },
      { role: 'ranged', w: 3 },
      { role: 'siege', w: 1 },
      { role: 'caster', w: 1, max: 2 },
      { role: 'air', w: 1 },
    ],
    upgrades: ['tempered-steel', 'reinforced-plate', 'keen-sight'],
    harass: 'air',
  },
  {
    ruleset: 'rts-fantasy',
    faction: 'thornveil',
    workers: { gold: 3, lumber: 4 },
    extractorWorkers: 0,
    steps: [
      { b: 'longhouse', n: 1 },
      { b: 'war-pit', n: 1 },
      { x: 2, g: { w: 7, a: 24 } },
      { b: 'war-pit', n: 2, g: { r: 300 } },
      { b: 'rune-circle', n: 1, g: { a: 10 } },
      { tw: 1, g: { a: 12, t: 420 } },
      { x: 3, g: { w: 10, a: 30 } },
      { b: 'drake-perch', n: 1, g: { a: 22, b: 3 } },
      { tw: 2, g: { a: 24, t: 900 } },
    ],
    mix: [
      { role: 'melee', w: 5 },
      { role: 'ranged', w: 4 },
      { role: 'siege', w: 1 },
      { role: 'caster', w: 1, max: 2 },
      { role: 'air', w: 1 },
    ],
    upgrades: ['honed-edges', 'hardened-hide', 'far-eyes'],
    harass: 'air',
  },
  {
    ruleset: 'rts-scifi',
    faction: 'halcyon',
    workers: { minerals: 4 },
    extractorWorkers: 3,
    steps: [
      { b: 'conduit-spire', n: 1 },
      { b: 'foundry-bay', n: 1 },
      { b: 'foundry-bay', n: 2, g: { r: 260 } },
      { gas: 1, g: { a: 8 } },
      { b: 'lattice-lab', n: 1, g: { a: 12 } },
      { x: 2, g: { w: 8, a: 16 } },
      { tw: 1, g: { a: 12, t: 420 } },
      { b: 'launch-cradle', n: 1, g: { a: 14, b: 2 } },
      { b: 'foundry-bay', n: 3, g: { a: 16, b: 2 } },
      { x: 3, g: { w: 10, a: 30 } },
      { tw: 2, g: { a: 20, t: 600 } },
    ],
    mix: [
      { role: 'melee', w: 3 },
      { role: 'ranged', w: 5 },
      { role: 'siege', w: 1 },
      { role: 'caster', w: 1, max: 2 },
      { role: 'air', w: 2 },
    ],
    upgrades: ['focused-optics', 'layered-plating', 'wide-scan'],
    harass: 'air',
  },
  {
    ruleset: 'rts-scifi',
    faction: 'hollow',
    workers: { minerals: 4 },
    extractorWorkers: 3,
    steps: [
      { b: 'brood-pool', n: 1 },
      { b: 'fang-den', n: 1 },
      { b: 'fang-den', n: 2, g: { r: 260 } },
      { gas: 1, g: { a: 8 } },
      { b: 'gene-vault', n: 1, g: { a: 12 } },
      { x: 2, g: { w: 8, a: 16 } },
      { tw: 1, g: { a: 12, t: 420 } },
      { b: 'wing-roost', n: 1, g: { a: 14, b: 2 } },
      { b: 'fang-den', n: 3, g: { a: 16, b: 2 } },
      { x: 3, g: { w: 10, a: 30 } },
      { tw: 2, g: { a: 20, t: 600 } },
    ],
    mix: [
      { role: 'melee', w: 5 },
      { role: 'ranged', w: 4 },
      { role: 'siege', w: 1 },
      { role: 'caster', w: 1, max: 2 },
      { role: 'air', w: 1 },
    ],
    upgrades: ['sharpened-claws', 'thick-carapace', 'keen-senses'],
    harass: 'air',
  },
];

/**
 * The build order for a ruleset and faction. A faction without an entry (a ruleset added later) gets a plan derived from its
 * roles, so a new ruleset plays before anyone writes data for it.
 */
export function buildOrderFor(ruleset: string, faction: string, roles: Readonly<Record<string, string>>): BuildOrder {
  const found = BUILD_ORDERS.find((b) => b.ruleset === ruleset && b.faction === faction);
  if (found) return found;
  const need = (role: string): string | undefined => roles[role];
  const steps: Step[] = [];
  const supply = need('supply');
  const production = need('production');
  const tech = need('tech');
  if (supply) steps.push({ b: supply, n: 1 });
  if (production) steps.push({ b: production, n: 1, g: { w: 5 } });
  if (tech) steps.push({ b: tech, n: 1, g: { a: 3 } });
  steps.push({ tw: 1, g: { a: 5, t: 200 } }, { x: 2, g: { w: 7, a: 4 } });
  if (production) steps.push({ b: production, n: 2, g: { a: 8 } });
  return {
    ruleset,
    faction,
    workers: {},
    extractorWorkers: 3,
    steps,
    mix: fantasyMix(true),
    upgrades: [],
    harass: 'air',
  };
}
