import type { SpellDef } from '../ruleset';
import { canTarget, dealDamage, detectsOf, entitiesWithin, hurts, targetGrid } from './combat-damage';
import type { SystemContext } from './context';
import { emit, freeTilesNear, recomputeSupply, spawnUnit } from './entities';
import { TILE, dist, fdiv } from './fixed';
import { applyCircle, revealsOf, type Reveal } from './fog';
import { setExt } from './hooks';
import { inBounds } from './map';
import { requestMove } from './move';
import { extraOf, isEnemy, numData, popOrder, sameTeam } from './production-util';
import type { ReasonCode } from './reasons';
import type { RulesetIndex } from './rules';
import type { EngineState, Entity } from './state';
import { applyStatus, expireStatus, recomputeStats } from './tech';

/**
 * Energy, spells and status effects.
 *
 *  - Energy regenerates by `regenPerSecond` energy per second; `energy` is in milli-points, and the gain of tick t is
 *    floor((t+1)R/tps) - floor(tR/tps), so no remainder is stored and the total over any span is exact.
 *  - A `cast` order walks into range, waits `castTicks` (the caster stands still; any other order cancels it at no cost), then
 *    spends the energy, starts the cooldown and applies the effect. Energy and cooldown are checked when the windup starts
 *    and again when it ends.
 *  - Buff effects with a negative `add` are harmful: they hit enemies. Positive ones help the caster's team. The same spell
 *    cast again refreshes the duration; different spells add up.
 *  - Auto-cast: `data.auto` lists spell ids an idle caster casts on its own (heal on a hurt friend, damage on an enemy in range). A
 *    new caster starts with the spells whose definition says `autoCast` (entities.ts `spawnUnit`); the `cast` command with `auto` toggles it.
 *  - Invisibility is the `invisible` status; a reveal or a detection circle (`state.ext.detects`, no map shown) exposes it to the other team.
 *
 * Entity `data` keys: `cs` tick the windup began, `auto` auto-cast list, `summoned` 1 and `life` expiry tick for summons.
 */

export const spellOf = (rx: RulesetIndex, id: string): SpellDef | undefined => extraOf(rx.ruleset).spells.get(id);

const isHarmful = (s: SpellDef): boolean => s.effect.kind === 'damage' || (s.effect.kind === 'buff' && s.effect.add < 0);

/** Can `caster` start this spell on this target now. Null when yes. Used by the `cast` command and by the windup. */
export function checkCast(state: EngineState, rx: RulesetIndex, caster: Entity, spell: SpellDef, targetId: number, x: number, y: number, tick: number): ReasonCode | null {
  const def = rx.units.get(caster.defId);
  if (!def || !def.spells.includes(spell.id)) return 'unknown-spell';
  const p = state.players[caster.owner];
  if (!p) return 'unknown-or-defeated-player';
  if (spell.requires && !p.upgrades.includes(spell.requires)) return 'spell-locked';
  if ((caster.cooldowns[spell.id] ?? 0) > tick) return 'spell-cooling-down';
  if (caster.energy < spell.energyCost * 1000) return 'not-enough-energy';
  if (spell.target === 'point') return inBounds(state.tiles, fdiv(x, TILE), fdiv(y, TILE)) ? null : 'out-of-bounds';
  if (spell.target === 'self') return null;
  const t = state.entities[targetId];
  if (!t || (t.kind !== 'unit' && t.kind !== 'building') || t.hp <= 0) return 'needs-target';
  if (!canTarget(state, caster.owner, t, tick)) return 'bad-spell-target';
  if (spell.effect.kind === 'heal') {
    if (t.kind !== 'unit' || !sameTeam(state, caster.owner, t.owner)) return 'bad-spell-target';
    return t.hp >= t.maxHp ? 'target-full-health' : null;
  }
  if (isHarmful(spell)) return isEnemy(state, caster.owner, t.owner) ? null : 'bad-spell-target';
  return sameTeam(state, caster.owner, t.owner) ? null : 'bad-spell-target';
}

function applyEffect(ctx: SystemContext, caster: Entity, spell: SpellDef, t: Entity | undefined, px: number, py: number): void {
  const { state, rx, tick } = ctx;
  const fx = spell.effect;
  const who = { id: caster.id, owner: caster.owner };
  switch (fx.kind) {
    case 'damage': {
      if (fx.radiusTiles > 0) {
        for (const v of entitiesWithin(ctx, px, py, fx.radiusTiles * TILE)) if (hurts(state, rx, caster.owner, v, 'spells')) dealDamage(state, rx, tick, v, fx.amount, fx.damageType, who);
      } else if (t) dealDamage(state, rx, tick, t, fx.amount, fx.damageType, who);
      return;
    }
    case 'heal': {
      const v = t ?? caster;
      if (v.hp > 0) v.hp = Math.min(v.maxHp, v.hp + fx.amount);
      return;
    }
    case 'buff': {
      const harmful = fx.add < 0;
      const give = (v: Entity): void => {
        if (v.kind !== 'unit' || v.hp <= 0) return;
        applyStatus(state, rx, v, { id: `buff:${spell.id}`, expires: tick + fx.durationTicks, source: caster.id, data: { stat: fx.stat, add: fx.add } });
      };
      if (fx.radiusTiles > 0) {
        for (const v of entitiesWithin(ctx, px, py, fx.radiusTiles * TILE)) if (harmful ? hurts(state, rx, caster.owner, v, 'spells') : sameTeam(state, caster.owner, v.owner)) give(v);
      } else give(t ?? caster);
      return;
    }
    case 'summon': {
      const unit = rx.units.get(fx.unit);
      if (!unit) return;
      const taken = new Set<number>();
      for (const [sx, sy] of freeTilesNear(state, rx, unit.layer, fdiv(px, TILE), fdiv(py, TILE), fx.count, taken)) {
        const u = spawnUnit(state, rx, unit, caster.owner, sx * TILE + 500, sy * TILE + 500);
        u.data.summoned = 1;
        u.data.life = tick + fx.lifetimeTicks;
        recomputeStats(state, rx, u, true);
      }
      recomputeSupply(state, rx);
      return;
    }
    case 'reveal': {
      const r: Reveal = { p: caster.owner, x: fdiv(px, TILE), y: fdiv(py, TILE), r: fx.radiusTiles, until: tick + fx.durationTicks };
      applyCircle(state, r.p, r.x, r.y, r.r, 1);
      setExt(state, 'reveals', [...revealsOf(state), r]);
      return;
    }
    case 'invisibility': {
      const v = t ?? caster;
      if (v.kind === 'unit' && v.hp > 0) applyStatus(state, rx, v, { id: 'invisible', expires: tick + fx.durationTicks, source: caster.id, data: {} });
      return;
    }
    case 'detection': {
      const r: Reveal = { p: caster.owner, x: fdiv(px, TILE), y: fdiv(py, TILE), r: fx.radiusTiles, until: tick + fx.durationTicks };
      setExt(state, 'detects', [...detectsOf(state), r]);
    }
  }
}

function castStep(ctx: SystemContext, e: Entity, o: Extract<Entity['orders'][number], { type: 'cast' }>): void {
  const { state, rx, tick } = ctx;
  const spell = spellOf(rx, o.spell);
  if (!spell) return popOrder(e);
  const t = o.target > 0 ? state.entities[o.target] : undefined;
  if (spell.target === 'unit' && (!t || t.hp <= 0)) {
    delete e.data.cs;
    return popOrder(e);
  }
  const px = spell.target === 'self' ? e.x : spell.target === 'unit' ? (t as Entity).x : o.x;
  const py = spell.target === 'self' ? e.y : spell.target === 'unit' ? (t as Entity).y : o.y;
  const range = spell.rangeTiles * TILE;
  if (dist(e.x, e.y, px, py) > range) {
    requestMove(e, px, py, Math.max(0, range - 300), 0);
    return;
  }
  e.nav = null;
  let cs = numData(e, 'cs');
  if (cs === undefined) {
    const why = checkCast(state, rx, e, spell, o.target, o.x, o.y, tick);
    if (why) {
      emit(state, { type: 'rejected', tick, player: e.owner, command: 'cast', reason: why });
      return popOrder(e);
    }
    e.data.cs = cs = tick;
  }
  if (tick - cs < spell.castTicks) return;
  delete e.data.cs;
  popOrder(e);
  if (checkCast(state, rx, e, spell, o.target, o.x, o.y, tick) !== null) return; // energy or target changed during the windup
  e.energy -= spell.energyCost * 1000;
  e.cooldowns[spell.id] = tick + spell.cooldownTicks;
  applyEffect(ctx, e, spell, t, px, py);
}

/** An idle caster with auto-cast on looks for something to use each spell on. */
function autoCast(ctx: SystemContext, e: Entity): void {
  const { state, rx, tick } = ctx;
  const auto = e.data.auto;
  if (!Array.isArray(auto) || e.orders.length > 0 || (tick + e.id) % 5 !== 0) return;
  for (const id of auto) {
    const spell = typeof id === 'string' ? spellOf(rx, id) : undefined;
    if (!spell || spell.target !== 'unit' || (spell.effect.kind !== 'heal' && spell.effect.kind !== 'damage')) continue;
    if ((e.cooldowns[spell.id] ?? 0) > tick || e.energy < spell.energyCost * 1000) continue;
    const range = spell.rangeTiles * TILE;
    let best: Entity | undefined;
    let bd = 0;
    targetGrid(ctx).forEachNear(fdiv(e.x, TILE), fdiv(e.y, TILE), spell.rangeTiles + 1, (t) => {
      if (t.kind !== 'unit' || t.id === e.id && spell.effect.kind === 'damage') return;
      const d = dist(e.x, e.y, t.x, t.y);
      if (d > range || (best !== undefined && (d > bd || (d === bd && t.id > best.id)))) return;
      if (checkCast(state, rx, e, spell, t.id, 0, 0, tick) === null) {
        best = t;
        bd = d;
      }
    });
    if (best) {
      e.orders.unshift({ type: 'cast', spell: spell.id, target: (best as Entity).id, x: 0, y: 0 });
      return;
    }
  }
}

export function spellsSystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended') return;
  const tps = state.ticksPerSecond;
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.hp <= 0 || (e.kind !== 'unit' && e.kind !== 'building')) continue;
    if (e.status.length > 0) expireStatus(state, rx, e, tick);
    if (e.kind !== 'unit') continue;
    if (e.maxEnergy > 0) {
      if (e.energy < e.maxEnergy) {
        const R = (rx.units.get(e.defId)?.energy?.regenPerSecond ?? 0) * 1000;
        e.energy = Math.min(e.maxEnergy, e.energy + fdiv((tick + 1) * R, tps) - fdiv(tick * R, tps));
      }
      const o = e.orders[0];
      if (e.data.cs !== undefined && o?.type !== 'cast') delete e.data.cs;
      if (o && o.type === 'cast') castStep(ctx, e, o);
      else if (e.data.auto !== undefined) autoCast(ctx, e);
    }
  }
  const dt = detectsOf(state);
  if (dt.length > 0) {
    const keep = dt.filter((r) => r.until > tick);
    if (keep.length !== dt.length) {
      if (keep.length === 0) delete state.ext.detects;
      else setExt(state, 'detects', keep);
    }
  }
  const rv = revealsOf(state);
  if (rv.length > 0) {
    const keep: Reveal[] = [];
    for (const r of rv) {
      if (r.until > tick) keep.push(r);
      else applyCircle(state, r.p, r.x, r.y, r.r, -1);
    }
    if (keep.length !== rv.length) {
      if (keep.length === 0) delete state.ext.reveals;
      else setExt(state, 'reveals', keep);
    }
  }
}
