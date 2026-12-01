import type { UPGRADE_STATS, UnitDef } from '../ruleset';
import { emit } from './entities';
import { idiv } from './fixed';
import { ruleParams } from './params';
import { extraOf } from './production-util';
import type { RulesetIndex } from './rules';
import type { EngineState, Entity, StatusEffect } from './state';

/**
 * Upgrades and the stats they change, status effects and their stacking, and the one function that turns (definition,
 * upgrades, effects, creep) into the live numbers on an entity.
 *
 * Stats that are read when needed (damage, armour, range) are summed by `statBonus`. Stats that live in entity fields
 * (speed, sight, maxHp) are written by `recomputeStats`, which is idempotent: calling it twice changes nothing.
 */

export type StatName = (typeof UPGRADE_STATS)[number];

/** Most effects one entity carries; a new effect beyond it is ignored. */
export const MAX_STATUS = 16;

/** Sum of the upgrade and status adjustments to one stat for an entity. */
export function statBonus(state: EngineState, rx: RulesetIndex, e: Entity, stat: StatName): number {
  let sum = 0;
  const owner = state.players[e.owner];
  if (owner && owner.upgrades.length > 0) {
    const ups = extraOf(rx.ruleset).upgrades;
    for (const id of owner.upgrades) {
      const u = ups.get(id);
      if (!u) continue;
      for (const ef of u.effects) if (ef.kind === 'stat' && ef.stat === stat && (ef.roles as readonly string[]).includes(e.role)) sum += ef.add;
    }
  }
  for (const s of e.status) if (s.data.stat === stat && typeof s.data.add === 'number') sum += s.data.add;
  return sum;
}

/** Writes speed, sight and maxHp from the definition plus upgrades, effects and creep. `fresh` also fills hit points (a new unit). */
export function recomputeStats(state: EngineState, rx: RulesetIndex, e: Entity, fresh = false): void {
  if (e.kind !== 'unit' && e.kind !== 'building') return;
  const def = e.kind === 'unit' ? rx.units.get(e.defId) : rx.buildings.get(e.defId);
  if (!def) return;
  if (e.kind === 'unit') {
    const base = (def as UnitDef).speed;
    let speed = base + statBonus(state, rx, e, 'speed');
    if (e.data.creep === 1) speed = idiv(speed * (100 + ruleParams(rx.ruleset).creepSpeedPct), 100);
    e.speed = base === 0 ? 0 : Math.max(idiv(base, 4), speed);
  }
  e.sight = Math.min(20, Math.max(1, def.sightTiles + statBonus(state, rx, e, 'sight')));
  const maxHp = Math.max(1, def.hp + statBonus(state, rx, e, 'hp'));
  if (maxHp !== e.maxHp) {
    if (maxHp > e.maxHp && e.hp > 0) e.hp += maxHp - e.maxHp;
    e.maxHp = maxHp;
    if (e.hp > maxHp) e.hp = maxHp;
  }
  if (fresh) e.hp = e.maxHp;
}

/**
 * Adds a status effect. The same id again refreshes the expiry (it does not stack with itself); different ids add up.
 * Returns false when the entity already carries MAX_STATUS different effects.
 */
export function applyStatus(state: EngineState, rx: RulesetIndex, e: Entity, fx: Omit<StatusEffect, 'stacks'>): boolean {
  const old = e.status.find((s) => s.id === fx.id);
  if (old) {
    if (fx.expires > old.expires) old.expires = fx.expires;
    old.source = fx.source;
    return true;
  }
  if (e.status.length >= MAX_STATUS) return false;
  e.status.push({ ...fx, stacks: 1 });
  recomputeStats(state, rx, e);
  return true;
}

export const hasStatus = (e: Entity, id: string): boolean => e.status.some((s) => s.id === id);

/** Drops expired effects of one entity. True when something was removed. */
export function expireStatus(state: EngineState, rx: RulesetIndex, e: Entity, tick: number): boolean {
  if (e.status.length === 0) return false;
  const keep = e.status.filter((s) => s.expires > tick);
  if (keep.length === e.status.length) return false;
  e.status = keep;
  recomputeStats(state, rx, e);
  return true;
}

/** An upgrade finished: remember it for the owner and bring every entity of the owner up to date. */
export function completeUpgrade(state: EngineState, rx: RulesetIndex, owner: number, upgradeId: string, tick: number): void {
  const p = state.players[owner];
  if (!p || p.upgrades.includes(upgradeId)) return;
  p.upgrades.push(upgradeId);
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.owner === owner) recomputeStats(state, rx, e);
  }
  emit(state, { type: 'research', tick, owner, upgrade: upgradeId });
}
