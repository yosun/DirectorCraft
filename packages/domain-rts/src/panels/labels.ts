import { ROLE_TABLE, type Role } from '../ruleset/roles';
import type { Ruleset } from '../ruleset/schema';
import type { EngineState, Entity, Order } from '../sim/state';

/**
 * Plain-words text for entities, orders and numbers. Pure functions of the state and the ruleset: panels, the entity list
 * and tests all use them, so the same unit is called the same thing everywhere.
 */

export type Relation = 'own' | 'ally' | 'enemy' | 'neutral';

export function relationTo(state: Pick<EngineState, 'players'>, local: number, owner: number): Relation {
  if (owner < 0) return 'neutral';
  if (owner === local) return 'own';
  const a = state.players[local];
  const b = state.players[owner];
  return a && b && a.team === b.team ? 'ally' : 'enemy';
}

export const resourceName = (rs: Ruleset, id: string): string => rs.resources.find((r) => r.id === id)?.name ?? id;

const NODE_WORD: Readonly<Record<string, string>> = { 'node-mined': 'deposit', 'node-timber': 'grove', 'node-vent': 'vent' };

/** The name of a thing as the player knows it: "Shieldsman", "Crown Hall", "Gold deposit". */
export function entityName(e: Pick<Entity, 'kind' | 'defId' | 'role'>, rs: Ruleset): string {
  if (e.kind === 'resource') return `${resourceName(rs, e.defId)} ${NODE_WORD[e.role] ?? 'source'}`;
  if (e.kind === 'projectile') return 'Projectile';
  const def = rs.units.find((u) => u.id === e.defId) ?? rs.buildings.find((b) => b.id === e.defId);
  const name = def?.name ?? e.defId;
  return e.kind === 'corpse' ? `Remains of ${name}` : name;
}

export const roleLabel = (role: string): string => ROLE_TABLE[role as Role]?.label ?? role;

export function ownerName(state: Pick<EngineState, 'players'>, owner: number): string {
  return owner < 0 ? 'Neutral' : (state.players[owner]?.name ?? `Player ${owner + 1}`);
}

const RELATION_WORD: Readonly<Record<Relation, string>> = { own: 'yours', ally: 'ally', enemy: 'enemy', neutral: 'neutral' };
export const relationWord = (r: Relation): string => RELATION_WORD[r];

/** Tiles from milli-tiles, for text. */
export const tileText = (milliX: number, milliY: number): string => `${Math.floor(milliX / 1000)}, ${Math.floor(milliY / 1000)}`;

const nameOfId = (state: Pick<EngineState, 'entities'>, rs: Ruleset, id: number): string => {
  const t = state.entities[id];
  return t ? entityName(t, rs) : 'a target that is gone';
};

/** What an order says in words, for the selection panel and the entity list. */
export function orderText(o: Order, state: Pick<EngineState, 'entities'>, rs: Ruleset): string {
  switch (o.type) {
    case 'move':
      return `Moving to tile ${tileText(o.x, o.y)}`;
    case 'attack-move':
      return `Attack-moving to tile ${tileText(o.x, o.y)}`;
    case 'patrol':
      return `Patrolling to tile ${tileText(o.bx, o.by)}`;
    case 'hold':
      return 'Holding position';
    case 'follow':
      return `Following ${nameOfId(state, rs, o.target)}`;
    case 'attack':
      return `Attacking ${nameOfId(state, rs, o.target)}`;
    case 'gather': {
      const n = state.entities[o.node];
      return n ? `Gathering ${resourceName(rs, n.defId)}` : 'Gathering';
    }
    case 'return':
      return `Returning cargo to ${nameOfId(state, rs, o.dropOff)}`;
    case 'build':
      return `Building ${rs.buildings.find((b) => b.id === o.def)?.name ?? o.def} at tile ${tileText(o.x, o.y)}`;
    case 'repair':
      return `Repairing ${nameOfId(state, rs, o.target)}`;
    case 'cast':
      return `Casting ${rs.spells.find((s) => s.id === o.spell)?.name ?? o.spell}`;
    case 'load':
      return `Boarding ${nameOfId(state, rs, o.target)}`;
    case 'unload':
      return `Unloading at tile ${tileText(o.x, o.y)}`;
    case 'custom':
      return o.name.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }
}

export function activityText(e: Entity, state: Pick<EngineState, 'entities'>, rs: Ruleset): string {
  if (e.kind === 'corpse') return 'Dead';
  if (e.construction) return `Under construction, ${Math.floor((100 * e.construction.progress) / Math.max(1, e.construction.total))} percent`;
  const first = e.orders[0];
  if (first) return orderText(first, state, rs);
  if (e.nav && (e.nav.state === 'moving' || e.nav.state === 'pending')) return 'Moving';
  if (e.kind === 'building' && e.queue.length > 0) return `Working: ${e.queue.length} in the queue`;
  return 'Idle';
}

/**
 * One line for the entity list and for screen readers: name, whose it is, health, what it is doing.
 * Example: "Shieldsman, yours, 45 of 60 hit points, moving to tile 12, 14".
 */
export function entityLabel(e: Entity, state: Pick<EngineState, 'entities' | 'players'>, rs: Ruleset, local: number): string {
  const parts = [entityName(e, rs)];
  if (e.kind === 'unit' || e.kind === 'building') parts.push(relationWord(relationTo(state, local, e.owner)));
  if (e.kind === 'resource' && e.node) parts.push(`${e.node.amount} of ${e.node.max} left`);
  else if ((e.kind === 'unit' || e.kind === 'building') && e.maxHp > 1) parts.push(`${e.hp} of ${e.maxHp} hit points`);
  if (e.kind !== 'resource' && e.kind !== 'projectile') parts.push(activityText(e, state, rs).replace(/^./, (c) => c.toLowerCase()));
  return parts.join(', ');
}

export function costText(cost: Readonly<Record<string, number>>, rs: Ruleset): string {
  const parts = Object.entries(cost)
    .filter(([, n]) => n > 0)
    .map(([id, n]) => `${n} ${resourceName(rs, id).toLowerCase()}`);
  return parts.length > 0 ? parts.join(', ') : 'free';
}

/** Seconds of game time for a count of ticks, to one decimal. */
export const secondsText = (ticks: number, tps: number): string => `${(ticks / Math.max(1, tps)).toFixed(1)} s`;

export function clockText(tick: number, tps: number): string {
  const total = Math.floor(tick / Math.max(1, tps));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const sentence = (s: string): string => s.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
