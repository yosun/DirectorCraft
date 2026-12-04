import { z } from 'zod';
import { BUILDING_ROLES, FACTION_ROLES, NODE_ROLES, UNIT_ROLES } from './roles';
import { validateRuleset } from './validate';

/**
 * Ruleset schemas. A ruleset is DATA: the engine reads it and never names a unit. Types are z.infer of these schemas.
 * Time is integer ticks (`ticksPerSecond` converts), speed is milli-tiles per second, ranges are whole tiles, so the sim
 * stays integer and deterministic.
 */

/** Lower-case kebab id. */
export const IdSchema = z.string().min(1).max(48).regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'ids are lower-case kebab-case');
const NameSchema = z.string().min(1).max(40);
const Count = z.int().min(0);
const Ticks = z.int().min(1);
const Refs = z.array(IdSchema).default([]);

export const LayerSchema = z.enum(['ground', 'air', 'naval']);
export const CostSchema = z.record(IdSchema, Count);

/** Damage and armour types are ids declared by the ruleset; the matrix gives the percent of damage that lands. */
export const DamageTypeSchema = IdSchema;
export const ArmourTypeSchema = IdSchema;
export const DamageMatrixSchema = z.record(DamageTypeSchema, z.record(ArmourTypeSchema, z.int().min(0).max(400)));

export const AttackSchema = z.strictObject({
  damageType: DamageTypeSchema,
  damage: z.int().min(0).max(1000),
  cooldownTicks: Ticks,
  rangeTiles: z.int().min(1).max(16),
  minRangeTiles: z.int().min(0).max(16).default(0),
  splashRadiusTiles: z.int().min(0).max(8).default(0),
  /** Milli-tiles per second; 0 = melee or instant hit. */
  projectileSpeed: Count.default(0),
  targets: z.array(LayerSchema).min(1),
});

const ArmourSchema = z.strictObject({ armourType: ArmourTypeSchema, value: Count.max(100) });
const EnergySchema = z.strictObject({ max: z.int().min(1), start: Count, regenPerSecond: Count });
const HarvestSchema = z.strictObject({ resources: z.array(IdSchema).min(1), carry: z.int().min(1), gatherTicks: Ticks });

const defCommon = {
  id: IdSchema,
  name: NameSchema,
  faction: IdSchema,
  cost: CostSchema,
  buildTicks: Ticks,
  hp: z.int().min(1),
  armour: ArmourSchema,
  sightTiles: z.int().min(1).max(20),
  /** Prerequisite building or upgrade ids of the same faction. */
  requires: Refs,
};

export const UnitDefSchema = z.strictObject({
  ...defCommon,
  role: z.enum(UNIT_ROLES),
  layer: LayerSchema,
  /** Milli-tiles per second. */
  speed: Count,
  /** Supply or food this unit uses. */
  supply: Count.default(0),
  /** Building definition that trains it. */
  producedAt: IdSchema,
  attack: AttackSchema.nullable().default(null),
  energy: EnergySchema.optional(),
  spells: Refs,
  harvest: HarvestSchema.optional(),
  /** Building definitions this unit can construct. */
  builds: Refs,
  /** Ground units carried; 0 for non-transports. */
  carryCapacity: Count.default(0),
});

export const BuildingDefSchema = z.strictObject({
  ...defCommon,
  role: z.enum(BUILDING_ROLES),
  footprint: z.strictObject({ w: z.int().min(1).max(6), h: z.int().min(1).max(6) }),
  placeOn: z.enum(['open-ground', 'shore', 'resource-node']),
  supplyProvided: Count.default(0),
  /** Resources workers may drop off here. */
  dropOff: Refs,
  produces: Refs,
  researches: Refs,
  attack: AttackSchema.nullable().default(null),
  /**
   * The building this one becomes in place (a town hall tier). The target keeps the role, footprint and place rule of this one.
   * An upgrade costs the target's `cost`, takes the target's `buildTicks`, needs the target's `requires`, and the building stays
   * where it is and alive while it runs. The target is never built from scratch (no worker lists it in `builds`).
   */
  upgradesTo: IdSchema.optional(),
});

export const ResourceDefSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  /** Which neutral node role holds this resource. */
  nodeRole: z.enum(NODE_ROLES),
  nodeAmount: z.int().min(1),
  /** Amount one worker trip delivers. */
  gatherAmount: z.int().min(1),
  startingStock: Count,
});

/** The supply or food cap is not a stockpile: it is a limit on the total `supply` of living units. */
export const SupplyDefSchema = z.strictObject({ id: IdSchema, name: NameSchema, cap: z.int().min(1).max(255), startingCap: Count });

export const UPGRADE_STATS = ['damage', 'armour', 'hp', 'speed', 'range', 'sight'] as const;
const UpgradeEffectSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('stat'), stat: z.enum(UPGRADE_STATS), add: z.int(), roles: z.array(z.enum(FACTION_ROLES)).min(1) }),
  /** Makes a unit or building definition available. */
  z.strictObject({ kind: z.literal('unlock'), def: IdSchema }),
]);

export const UpgradeDefSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  faction: IdSchema,
  cost: CostSchema,
  researchTicks: Ticks,
  /** Building definition that researches it. */
  researchedAt: IdSchema,
  requires: Refs,
  effects: z.array(UpgradeEffectSchema).min(1),
});

const SpellEffectSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('damage'), amount: z.int().min(1), damageType: DamageTypeSchema, radiusTiles: Count.max(8).default(0) }),
  z.strictObject({ kind: z.literal('heal'), amount: z.int().min(1) }),
  z.strictObject({ kind: z.literal('buff'), stat: z.enum(UPGRADE_STATS), add: z.int(), durationTicks: Ticks, radiusTiles: Count.max(8).default(0) }),
  z.strictObject({ kind: z.literal('summon'), unit: IdSchema, count: z.int().min(1).max(8), lifetimeTicks: Ticks }),
  z.strictObject({ kind: z.literal('reveal'), radiusTiles: z.int().min(1).max(12), durationTicks: Ticks }),
  /** The target unit (or the caster) cannot be targeted by an enemy outside a detection circle for `durationTicks`. */
  z.strictObject({ kind: z.literal('invisibility'), durationTicks: Ticks }),
  /** Enemy invisible units inside the circle can be targeted for `durationTicks`. It shows no map and uncovers no fog. */
  z.strictObject({ kind: z.literal('detection'), radiusTiles: z.int().min(1).max(12), durationTicks: Ticks }),
]);

export const SpellDefSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  faction: IdSchema,
  energyCost: Count,
  cooldownTicks: Count,
  castTicks: Count.default(0),
  rangeTiles: z.int().min(0).max(16),
  target: z.enum(['self', 'unit', 'point']),
  /** Upgrade id that unlocks it; omitted when available from the start. */
  requires: IdSchema.optional(),
  /** Auto-cast is on for new casters of this spell. The player can switch it per unit on the card. */
  autoCast: z.boolean().default(false),
  effect: SpellEffectSchema,
});

export const TerrainDefSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  passable: z.strictObject({ ground: z.boolean(), air: z.boolean(), naval: z.boolean() }),
  buildable: z.boolean(),
  /** Percent of normal movement cost; 100 = normal. */
  moveCostPct: z.int().min(25).max(400).default(100),
  /** Higher ground sees down but is not seen from below (high-ground vision rule). */
  elevation: z.int().min(0).max(4).default(0),
  blocksSight: z.boolean().default(false),
  /** Drawn on top of other terrain (for example creep). */
  overlay: z.boolean().default(false),
  /** Art variants of this tile. */
  variants: z.int().min(1).max(16).default(4),
});

/** Mechanic hooks are opt-ins: a ruleset lists the ones it uses. Fantasy lists none. */
export const MechanicHookSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('larva-creep'),
    factions: z.array(IdSchema).min(1),
    /** Building that spawns larvae. */
    spawner: IdSchema,
    larvaCap: z.int().min(1).max(8),
    larvaTicks: Ticks,
    /** Overlay terrain that spreads from the buildings in `creepSources`. */
    creepTerrain: IdSchema,
    creepSources: z.array(IdSchema).min(1),
    creepRadiusTiles: z.int().min(1).max(16),
  }),
  z.strictObject({
    kind: z.literal('power-shields'),
    factions: z.array(IdSchema).min(1),
    powerSource: IdSchema,
    radiusTiles: z.int().min(1).max(16),
    /** Buildings that do nothing outside power. */
    needsPower: z.array(IdSchema).min(1),
    /** Shield points as a percent of hp. */
    shieldPct: z.int().min(1).max(200),
    shieldRegenPerSecond: Count,
  }),
  z.strictObject({
    kind: z.literal('liftoff'),
    factions: z.array(IdSchema).min(1),
    buildings: z.array(IdSchema).min(1),
    liftTicks: Ticks,
    landTicks: Ticks,
    /** Milli-tiles per second while flying. */
    flySpeed: z.int().min(1),
  }),
]);

/** A faction's answer for one role: a definition of its own, or explicitly unused. */
export const RoleMappingSchema = z.union([z.strictObject({ def: IdSchema }), z.strictObject({ unused: z.string().min(1).max(160) })]);

export const FactionSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  blurb: z.string().min(1).max(200),
  /** Exhaustive over the unit and building roles. */
  roles: z.record(z.enum(FACTION_ROLES), RoleMappingSchema),
});

export const RulesetSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    id: IdSchema,
    name: NameSchema,
    ticksPerSecond: z.int().min(1).max(60),
    supply: SupplyDefSchema,
    resources: z.array(ResourceDefSchema).min(1),
    factions: z.array(FactionSchema).min(1).max(4),
    units: z.array(UnitDefSchema).min(1),
    buildings: z.array(BuildingDefSchema).min(1),
    upgrades: z.array(UpgradeDefSchema),
    spells: z.array(SpellDefSchema),
    damageTypes: z.array(DamageTypeSchema).min(1),
    armourTypes: z.array(ArmourTypeSchema).min(1),
    damageMatrix: DamageMatrixSchema,
    terrain: z.array(TerrainDefSchema).min(1),
    hooks: z.array(MechanicHookSchema).default([]),
    /** Node roles this ruleset does not use, each with a reason. */
    unusedNodeRoles: z.array(z.strictObject({ role: z.enum(NODE_ROLES), reason: z.string().min(1).max(160) })).default([]),
  })
  .superRefine(validateRuleset);

export type Ruleset = z.infer<typeof RulesetSchema>;
export type RulesetInput = z.input<typeof RulesetSchema>;
export type Faction = z.infer<typeof FactionSchema>;
export type RoleMapping = z.infer<typeof RoleMappingSchema>;
export type UnitDef = z.infer<typeof UnitDefSchema>;
export type BuildingDef = z.infer<typeof BuildingDefSchema>;
export type ResourceDef = z.infer<typeof ResourceDefSchema>;
export type SupplyDef = z.infer<typeof SupplyDefSchema>;
export type UpgradeDef = z.infer<typeof UpgradeDefSchema>;
export type SpellDef = z.infer<typeof SpellDefSchema>;
export type TerrainDef = z.infer<typeof TerrainDefSchema>;
export type MechanicHook = z.infer<typeof MechanicHookSchema>;
export type Attack = z.infer<typeof AttackSchema>;
export type DamageMatrix = z.infer<typeof DamageMatrixSchema>;
export type DamageType = z.infer<typeof DamageTypeSchema>;
export type ArmourType = z.infer<typeof ArmourTypeSchema>;
export type MechanicHookKind = MechanicHook['kind'];

/** Percent of `damage` that lands from `damageType` on `armourType` (100 = full). */
export const damagePercent = (r: Pick<Ruleset, 'damageMatrix'>, damageType: DamageType, armourType: ArmourType): number => r.damageMatrix[damageType]?.[armourType] ?? 0;
