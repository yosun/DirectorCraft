/**
 * The shared role table (plan.md section 1). Both rulesets map their own unit and building names onto these roles,
 * and the art manifest is keyed by role slot, so one template remaps either game.
 *
 * shortcut: a faction maps ONE definition per role (one roster slot per role). A second melee unit needs a new role
 * row here, which is a deliberate change to the template, not a data edit.
 */

export const UNIT_ROLES = ['worker', 'melee', 'ranged', 'caster', 'siege', 'air', 'naval', 'transport'] as const;
export const BUILDING_ROLES = ['town-hall', 'supply', 'production', 'tech', 'air-field', 'shipyard', 'defence-tower', 'extractor'] as const;
/** Neutral resource nodes: mined (a deposit), timber (a grove) and vent (needs an extractor). */
export const NODE_ROLES = ['node-mined', 'node-timber', 'node-vent'] as const;
export const ROLES = [...UNIT_ROLES, ...BUILDING_ROLES, ...NODE_ROLES] as const;

export type UnitRole = (typeof UNIT_ROLES)[number];
export type BuildingRole = (typeof BUILDING_ROLES)[number];
export type NodeRole = (typeof NODE_ROLES)[number];
export type Role = (typeof ROLES)[number];
/** Roles a faction maps (nodes are neutral and mapped through ResourceDef). */
export type FactionRole = UnitRole | BuildingRole;

export const FACTION_ROLES = [...UNIT_ROLES, ...BUILDING_ROLES] as const;

export type RoleCategory = 'unit' | 'building' | 'node';
/** One movement layer per entity. Air and naval each have exactly one layer in this run (plan.md section 2). */
export type Layer = 'ground' | 'air' | 'naval';

export interface RoleInfo {
  readonly id: Role;
  readonly category: RoleCategory;
  readonly label: string;
  readonly description: string;
  /** Layers a definition of this role may declare. */
  readonly layers: readonly Layer[];
}

const row = (id: Role, category: RoleCategory, label: string, description: string, layers: readonly Layer[] = ['ground']): RoleInfo => ({ id, category, label, description, layers });

export const ROLE_TABLE: Readonly<Record<Role, RoleInfo>> = {
  worker: row('worker', 'unit', 'Worker', 'Gathers resources, constructs and repairs buildings.'),
  melee: row('melee', 'unit', 'Melee', 'Close-range front-line fighter.'),
  ranged: row('ranged', 'unit', 'Ranged', 'Ground fighter that attacks from a distance.'),
  caster: row('caster', 'unit', 'Caster', 'Spell user with an energy pool.'),
  siege: row('siege', 'unit', 'Siege', 'Slow long-range unit built to break structures.'),
  air: row('air', 'unit', 'Air', 'Flying combat unit.', ['air']),
  naval: row('naval', 'unit', 'Naval', 'Combat vessel that moves on water.', ['naval']),
  transport: row('transport', 'unit', 'Transport', 'Carries ground units across terrain they cannot cross.', ['naval', 'air']),
  'town-hall': row('town-hall', 'building', 'Town hall', 'Main base: accepts resources, trains workers.'),
  supply: row('supply', 'building', 'Supply building', 'Raises the supply or food cap.'),
  production: row('production', 'building', 'Production building', 'Trains ground fighters.'),
  tech: row('tech', 'building', 'Tech building', 'Researches upgrades and trains casters.'),
  'air-field': row('air-field', 'building', 'Air field', 'Trains air units and transports.'),
  shipyard: row('shipyard', 'building', 'Shipyard', 'Trains naval units. Built on the shore.'),
  'defence-tower': row('defence-tower', 'building', 'Defence tower', 'Static defence that attacks enemies in range.'),
  extractor: row('extractor', 'building', 'Extractor', 'Built on a vent node to extract its resource.'),
  'node-mined': row('node-mined', 'node', 'Mined node', 'Deposit that holds a finite amount of a resource.'),
  'node-timber': row('node-timber', 'node', 'Timber node', 'Grove that workers fell for a renewable-cost resource.'),
  'node-vent': row('node-vent', 'node', 'Vent node', 'Source that yields its resource only through an extractor.'),
};

export const isUnitRole = (r: string): r is UnitRole => (UNIT_ROLES as readonly string[]).includes(r);
export const isBuildingRole = (r: string): r is BuildingRole => (BUILDING_ROLES as readonly string[]).includes(r);
export const isNodeRole = (r: string): r is NodeRole => (NODE_ROLES as readonly string[]).includes(r);
