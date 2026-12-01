import type { SpellDef } from '../ruleset';
import { ruleParams } from '../sim/params';
import { checkCast } from '../sim/spells';
import type { Entity } from '../sim/state';
import { issue, type Mind } from './mind';
import { around, within } from './util';

/**
 * Caster handling. Every caster gets auto-cast switched on for its unit-target heal and damage spells (the engine's own
 * auto-cast then covers them). With `spells` on, the AI also casts by hand: heals the weakest friend, bolts the most dangerous
 * enemy, drops area damage and slows on clusters (never on its own units where the ruleset hurts them), buffs the group when a
 * fight is on, and reveals the next search point. Every cast is checked with the engine's `checkCast` first, so none is refused.
 */

const rank = (e: Entity): number => (e.role === 'caster' ? 5 : e.role === 'siege' ? 4 : e.role === 'ranged' ? 3 : e.role === 'melee' || e.role === 'air' ? 2 : 1);

function pickEnemy(m: Mind, from: Entity, tiles: number): Entity | undefined {
  let best: Entity | undefined;
  for (const e of m.view.seenUnits) {
    if (!within(e, from, tiles)) continue;
    if (!best || rank(e) > rank(best) || (rank(e) === rank(best) && (e.hp < best.hp || (e.hp === best.hp && e.id < best.id)))) best = e;
  }
  return best;
}

/** The enemy unit with the most enemy units around it within `radius` tiles, among those near the caster. */
function densest(m: Mind, from: Entity, reach: number, radius: number): { at: Entity; n: number } | undefined {
  let best: { at: Entity; n: number } | undefined;
  for (const e of m.view.seenUnits) {
    if (!within(e, from, reach)) continue;
    const n = around(m.view.seenUnits, e, radius).length;
    if (!best || n > best.n) best = { at: e, n };
  }
  return best;
}

function cast(m: Mind, caster: Entity, spell: SpellDef, target: number, x: number, y: number): boolean {
  if (checkCast(m.state, m.rx, caster, spell, target, x, y, m.tick) !== null) return false;
  return issue(m, { type: 'cast', ids: [caster.id], spell: spell.id, target, x, y, queue: false }) === null;
}

function tryHeal(m: Mind, c: Entity, s: SpellDef): boolean {
  if (s.effect.kind !== 'heal') return false;
  const amount = s.effect.amount;
  let best: Entity | undefined;
  for (const u of m.view.units) {
    if (u.hp + Math.trunc(amount / 2) > u.maxHp || u.hp * 100 > u.maxHp * 75 || !within(u, c, s.rangeTiles + 3)) continue;
    // a friend another caster is already healing would be full by the time a second windup ends
    if (m.view.army.some((x) => x.orders[0]?.type === 'cast' && x.orders[0].target === u.id)) continue;
    if (!best || u.hp * best.maxHp < best.hp * u.maxHp) best = u;
  }
  return !!best && cast(m, c, s, best.id, 0, 0);
}

function tryDamage(m: Mind, c: Entity, s: SpellDef): boolean {
  if (s.effect.kind !== 'damage') return false;
  if (s.target === 'unit') {
    const t = pickEnemy(m, c, s.rangeTiles + 3);
    return !!t && cast(m, c, s, t.id, 0, 0);
  }
  const radius = s.effect.radiusTiles;
  const d = densest(m, c, s.rangeTiles + 2, Math.max(1, radius));
  if (!d || d.n < 2) return false;
  if (ruleParams(m.rx.ruleset).friendlyFireSpells && around(m.view.units, d.at, radius + 1).length > 0) return false;
  return cast(m, c, s, 0, d.at.x, d.at.y);
}

function tryBuff(m: Mind, c: Entity, s: SpellDef): boolean {
  if (s.effect.kind !== 'buff') return false;
  const radius = s.effect.radiusTiles;
  if (s.effect.add < 0) {
    // a slow on a cluster of three or more
    const d = densest(m, c, s.rangeTiles + 2, Math.max(1, radius));
    return !!d && d.n >= 3 && cast(m, c, s, 0, d.at.x, d.at.y);
  }
  // a boost for the group: an enemy is near and at least three friends stand in the area
  const foe = pickEnemy(m, c, 10);
  if (!foe || around(m.view.army, c, radius + 1).length < 3) return false;
  return s.target === 'self' ? cast(m, c, s, 0, c.x, c.y) : cast(m, c, s, c.id, 0, 0);
}

function tryReveal(m: Mind, c: Entity, s: SpellDef): boolean {
  const t = m.ai.army.mode === 'attack' ? m.ai.army.target : null;
  if (s.effect.kind !== 'reveal' || !t || t.id > 0) return false;
  if (m.view.seenUnits.some((e) => within(e, t, 6)) || !within(c, t, s.rangeTiles + 6)) return false;
  return cast(m, c, s, 0, t.x, t.y);
}

export function runSpells(m: Mind): void {
  const p = m.state.players[m.me];
  if (!p) return;
  for (const c of m.view.army) {
    if (m.budget <= 1) return;
    const def = m.rx.units.get(c.defId);
    if (!def || def.spells.length === 0 || c.maxEnergy === 0) continue;
    // auto-cast on for unit-target heal and damage spells (once per caster)
    const auto = Array.isArray(c.data.auto) ? (c.data.auto as unknown[]) : [];
    for (const id of def.spells) {
      const s = m.rx.ruleset.spells.find((x) => x.id === id);
      if (!s || s.target !== 'unit' || (s.effect.kind !== 'heal' && s.effect.kind !== 'damage') || auto.includes(id)) continue;
      issue(m, { type: 'cast', ids: [c.id], spell: id, target: 0, x: 0, y: 0, queue: false, auto: true });
    }
    if (m.prm.spells !== 1 || c.orders[0]?.type === 'cast' || (m.view.seenUnits.length === 0 && m.ai.army.mode !== 'attack')) continue;
    for (const id of def.spells) {
      const s = m.rx.ruleset.spells.find((x) => x.id === id);
      if (!s || (s.requires && !p.upgrades.includes(s.requires)) || c.energy < s.energyCost * 1000 || (c.cooldowns[s.id] ?? 0) > m.tick) continue;
      const done = tryHeal(m, c, s) || tryDamage(m, c, s) || tryBuff(m, c, s) || tryReveal(m, c, s);
      if (done) break;
    }
  }
}
