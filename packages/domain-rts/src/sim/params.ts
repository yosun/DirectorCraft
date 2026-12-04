import type { Ruleset } from '../ruleset';

/**
 * Rule parameters the ruleset schema has no field for yet (gap G-RTS-100). They are constants of the engine build, keyed by
 * ruleset id, never part of the state. A ruleset id that is not listed gets `DEFAULT_PARAMS`. The values below are what
 * makes the two shipped rulesets play differently on top of their unit and building data.
 */
export interface RuleParams {
  /** Items in one production queue (trains and research together). */
  readonly maxQueue: number;
  /** Workers that may harvest one node at the same moment; the others wait beside it. */
  readonly gatherersPerNode: number;
  /** A waiting worker looks for a free node of the same resource after this many ticks. */
  readonly gatherWaitTicks: number;
  /** A worker whose node ran out looks for another of the same resource within this many tiles. */
  readonly nodeSearchTiles: number;
  /** 'explored': the footprint centre must be explored. 'visible': it must be in sight. 'none'. */
  readonly placementFog: 'explored' | 'visible' | 'none';
  /** Gap in tiles required between two town halls (any owner). */
  readonly townHallGapTiles: number;
  /** Gap in tiles between a town hall (any drop-off that is not an extractor) and a resource node. */
  readonly dropOffNodeGapTiles: number;
  /** A building must be within this many tiles of a finished building of the owner. 0 = no limit. */
  readonly buildRadiusTiles: number;
  /** Faction ids whose builder is consumed when construction starts (the unit becomes the building). */
  readonly builderConsumedFactions: readonly string[];
  /** Splash damage of attacks hurts the attacker's own side. */
  readonly friendlyFireSplash: boolean;
  /** Area damage spells hurt the caster's own side. */
  readonly friendlyFireSpells: boolean;
  /** Auto-acquire radius in tiles for aggressive units (never below attack range, never above sight). */
  readonly acquireTiles: number;
  /** An auto-acquired chase ends this far from where it began. */
  readonly leashTiles: number;
  /** Ticks between two target searches of one unit. */
  readonly retargetTicks: number;
  /** Ticks a dead unit's corpse stays. */
  readonly corpseTicks: number;
  readonly buildingCorpseTicks: number;
  /** After attacking, the attacker can be targeted through fog for this many ticks. */
  readonly revealOnAttackTicks: number;
  /** Percent of a building's cost that a full repair costs. */
  readonly repairCostPct: number;
  /** Elimination: 'both' = no set buildings and no units; 'buildings' = no set buildings. */
  readonly elimination: 'both' | 'buildings';
  /** Ticks without damage before shields recharge. */
  readonly shieldDelayTicks: number;
  /** Percent speed bonus of a ground unit standing on its own creep. */
  readonly creepSpeedPct: number;
  /** Ticks per tile of creep growth and retreat. */
  readonly creepGrowTicks: number;
  readonly creepRetractTicks: number;
  /** Idle players (no order) of these stances auto-acquire. Workers default to passive. */
  readonly workerStance: 'passive' | 'aggressive';
}

export const DEFAULT_PARAMS: RuleParams = {
  maxQueue: 5,
  gatherersPerNode: 1,
  gatherWaitTicks: 20,
  nodeSearchTiles: 10,
  placementFog: 'explored',
  townHallGapTiles: 3,
  dropOffNodeGapTiles: 2,
  buildRadiusTiles: 0,
  builderConsumedFactions: [],
  friendlyFireSplash: false,
  friendlyFireSpells: false,
  acquireTiles: 6,
  leashTiles: 8,
  retargetTicks: 4,
  corpseTicks: 80,
  buildingCorpseTicks: 60,
  revealOnAttackTicks: 20,
  repairCostPct: 50,
  elimination: 'both',
  shieldDelayTicks: 100,
  creepSpeedPct: 30,
  creepGrowTicks: 10,
  creepRetractTicks: 20,
  workerStance: 'passive',
};

const BY_RULESET: Readonly<Record<string, RuleParams>> = {
  // Warcraft II style: two workers per mine at a time (one made a mine yield the same whatever the worker count, G-RTS-131), splash hurts friends, you need to have explored the ground, a builder survives.
  'rts-fantasy': { ...DEFAULT_PARAMS, gatherersPerNode: 2, placementFog: 'explored', townHallGapTiles: 3, dropOffNodeGapTiles: 3, buildRadiusTiles: 0, friendlyFireSplash: true, friendlyFireSpells: true, elimination: 'both' },
  // StarCraft style: two workers per node, no friendly fire, you must see the ground, the Hollow Brood builder is consumed.
  'rts-scifi': { ...DEFAULT_PARAMS, gatherersPerNode: 2, placementFog: 'visible', townHallGapTiles: 4, dropOffNodeGapTiles: 2, buildRadiusTiles: 0, builderConsumedFactions: ['hollow'], friendlyFireSplash: false, friendlyFireSpells: false, elimination: 'buildings' },
};

/** The parameters for a ruleset. */
export const ruleParams = (r: Pick<Ruleset, 'id'>): RuleParams => BY_RULESET[r.id] ?? DEFAULT_PARAMS;
