import type { Attack } from '../ruleset';
import { attackDamage, attackOf, attackRange, canTarget, hitsLayer, targetClass, targetGrid } from './combat-damage';
import type { SystemContext } from './context';
import { TILE, dist, facingOf, fdiv } from './fixed';
import { isUnpowered } from './hooks';
import { requestMove } from './move';
import { ruleParams, type RuleParams } from './params';
import { edgeDist, isAirborne, isEnemy, numData, popOrder } from './production-util';
import { impact, spawnProjectile } from './projectiles';
import type { Entity, Stance } from './state';

/**
 * Combat: target acquisition, attack orders, cooldowns, stances and tower fire. Damage arithmetic is in combat-damage.ts,
 * flight in projectiles.ts, removal of the dead in combat-deaths.ts.
 *
 * Units act on the first order only. `attack` is executed here; `attack-move`, `patrol`, `hold` and no order make the unit look
 * for an enemy and put an `attack` order in front (R1 resumes the travel when it ends). Move, follow, gather, build and the
 * other orders are never interrupted by the scan.
 *
 * Entity `data` keys used here: `st` stance, `au` 1 while the attack order was auto-acquired, `hx` and `hy` where an idle unit
 * stood when it acquired (the leash anchor), `tt` a tower's target, `ru` tick until which the entity can be targeted through fog.
 */

export function stanceOf(e: Entity, params: RuleParams): Stance {
  const s = e.data.st;
  if (s === 'aggressive' || s === 'defensive' || s === 'hold' || s === 'passive') return s;
  return e.role === 'worker' ? params.workerStance : 'aggressive';
}

const clearAuto = (e: Entity): void => {
  delete e.data.au;
  delete e.data.hx;
  delete e.data.hy;
};

/** Ends the attack order. An idle unit that wandered from its post walks back. */
function endAttack(e: Entity): void {
  const hx = numData(e, 'hx');
  const hy = numData(e, 'hy');
  popOrder(e);
  clearAuto(e);
  if (hx !== undefined && hy !== undefined && e.orders.length === 0 && dist(e.x, e.y, hx, hy) > 1500) e.orders.push({ type: 'move', x: hx, y: hy, speedCap: 0 });
}

/** Distance from `e` to the part of `t` it has to reach: the edge of a footprint, or the centre of a unit less its radius. */
const reachDist = (e: Entity, t: Entity): number => (t.fw > 0 ? edgeDist(e.x, e.y, t) : Math.max(0, dist(e.x, e.y, t.x, t.y) - t.radius));

/** The best enemy for `e` within `radiusMilli` that it can hit. Class first (see targetClass), then distance, then id. */
export function findTarget(ctx: SystemContext, e: Entity, atk: Attack, radiusMilli: number): Entity | undefined {
  const { state, rx, tick } = ctx;
  const minR = atk.minRangeTiles * TILE;
  let best: Entity | undefined;
  let bestKey = 0;
  targetGrid(ctx).forEachNear(fdiv(e.x, TILE), fdiv(e.y, TILE), fdiv(radiusMilli, TILE) + 1, (t) => {
    if (t.id === e.id || !isEnemy(state, e.owner, t.owner) || !hitsLayer(atk, t)) return;
    const d = reachDist(e, t);
    if (d > radiusMilli || d < minR) return;
    const key = targetClass(rx, t) * 1_000_000 + d;
    if (best === undefined || key < bestKey || (key === bestKey && t.id < best.id)) {
      if (!canTarget(state, e.owner, t, tick)) return;
      best = t;
      bestKey = key;
    }
  });
  return best;
}

/** Fires one attack at `t`: starts the cooldown, reveals the attacker for a moment, then launches a projectile or lands the hit. */
export function fire(ctx: SystemContext, e: Entity, atk: Attack, t: Entity): void {
  const { state, rx, tick } = ctx;
  e.cooldowns.attack = tick + atk.cooldownTicks;
  e.data.ru = tick + ruleParams(rx.ruleset).revealOnAttackTicks;
  if (e.kind === 'unit') e.facing = facingOf(t.x - e.x, t.y - e.y, e.facing);
  const damage = attackDamage(state, rx, e, atk);
  const splash = atk.splashRadiusTiles * TILE;
  if (atk.projectileSpeed > 0) spawnProjectile(state, { source: e, target: t, speed: atk.projectileSpeed, damage, damageType: atk.damageType, splash });
  else impact(ctx, t.x, t.y, t, damage, atk.damageType, splash, e, e.owner);
}

function attackStep(ctx: SystemContext, e: Entity, atk: Attack, target: number, params: RuleParams): void {
  const { state, rx, tick } = ctx;
  const t = state.entities[target];
  if (!t || !isEnemy(state, e.owner, t.owner) || !hitsLayer(atk, t) || !canTarget(state, e.owner, t, tick)) return endAttack(e);
  const range = attackRange(state, rx, e, atk);
  const d = reachDist(e, t);
  const auto = e.data.au === 1;
  const stance = stanceOf(e, params);
  if (d <= range) {
    e.nav = null;
    if (d < atk.minRangeTiles * TILE) return auto ? endAttack(e) : undefined;
    if (tick >= (e.cooldowns.attack ?? 0)) fire(ctx, e, atk, t);
    else e.facing = facingOf(t.x - e.x, t.y - e.y, e.facing);
    return;
  }
  if (auto && (stance === 'hold' || e.orders[1]?.type === 'hold')) return endAttack(e);
  const hx = numData(e, 'hx');
  const hy = numData(e, 'hy');
  if (auto && hx !== undefined && hy !== undefined && dist(e.x, e.y, hx, hy) > (stance === 'defensive' ? 3 : params.leashTiles) * TILE) return endAttack(e);
  if (e.nav && e.nav.state === 'failed') return endAttack(e);
  const half = t.fw > 0 ? Math.min(t.fw, t.fh) * 500 : 0;
  requestMove(e, t.x, t.y, Math.max(0, range + half - 200), 0);
}

function acquireRadius(e: Entity, atk: Attack, range: number, stance: Stance, params: RuleParams): number {
  if (stance === 'hold') return range;
  if (stance === 'defensive') return range + TILE;
  return Math.max(range, Math.min(params.acquireTiles, e.sight) * TILE);
}

export function combatSystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended') return;
  const params = ruleParams(rx.ruleset);
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.hp <= 0 || (e.kind !== 'unit' && e.kind !== 'building')) continue;
    const atk = attackOf(rx, e);
    if (!atk) continue;
    if (e.kind === 'building') {
      if (isAirborne(e) || isUnpowered(ctx, e)) continue;
      towerStep(ctx, e, atk, params);
      continue;
    }
    const o = e.orders[0];
    if (o && o.type !== 'attack' && o.type !== 'attack-move' && o.type !== 'patrol' && o.type !== 'hold') continue;
    if (o && o.type === 'attack') {
      attackStep(ctx, e, atk, o.target, params);
      continue;
    }
    const stance = o?.type === 'hold' ? 'hold' : stanceOf(e, params); // the hold order is the hold stance
    if (stance === 'passive' || (tick + e.id) % params.retargetTicks !== 0) continue;
    const range = attackRange(state, rx, e, atk);
    const t = findTarget(ctx, e, atk, acquireRadius(e, atk, range, stance, params));
    if (!t) continue;
    if (o === undefined || o.type === 'hold') {
      e.data.hx = e.x;
      e.data.hy = e.y;
    }
    e.data.au = 1;
    e.orders.unshift({ type: 'attack', target: t.id });
    e.nav = null;
    attackStep(ctx, e, atk, t.id, params);
  }
}

function towerStep(ctx: SystemContext, e: Entity, atk: Attack, params: RuleParams): void {
  const { state, rx, tick } = ctx;
  const range = attackRange(state, rx, e, atk);
  let t = state.entities[numData(e, 'tt') ?? 0];
  if (t && (!isEnemy(state, e.owner, t.owner) || !hitsLayer(atk, t) || !canTarget(state, e.owner, t, tick) || reachDist(e, t) > range)) t = undefined;
  if (!t) {
    delete e.data.tt;
    if ((tick + e.id) % params.retargetTicks !== 0) return;
    t = findTarget(ctx, e, atk, range);
    if (!t) return;
    e.data.tt = t.id;
  }
  if (tick >= (e.cooldowns.attack ?? 0)) fire(ctx, e, atk, t);
}
