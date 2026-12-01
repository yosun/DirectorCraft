import type { SystemContext } from './context';
import { dealDamage, entitiesWithin, hurts } from './combat-damage';
import { removeEntity } from './entities';
import { TILE, approach, dist, stepLength } from './fixed';
import { blankEntity, type EngineState, type Entity } from './state';
import { numData } from './production-util';

/**
 * Projectiles with travel time. A projectile is an entity of kind `projectile`: it flies toward the current position of its
 * target (homing) at `speed` milli-tiles per second, and lands when it is within one step. A direct hit damages the target if it
 * is still alive; a splash hit damages everything within the radius of the impact point (friends too when the ruleset says so).
 * It has no core entity: it never appears in a `spawn` event, the renderer reads it from engine state.
 */

export interface LaunchArgs {
  readonly source: Entity;
  readonly target: Entity;
  readonly speed: number;
  readonly damage: number;
  readonly damageType: string;
  /** Splash radius in milli-tiles; 0 = single target. */
  readonly splash: number;
}

export function spawnProjectile(state: EngineState, a: LaunchArgs): Entity {
  const e = blankEntity({
    id: state.nextId++,
    kind: 'projectile',
    defId: a.source.defId,
    role: '',
    faction: a.source.faction,
    owner: a.source.owner,
    layer: 'air',
    x: a.source.x,
    y: a.source.y,
    hp: 1,
    maxHp: 1,
    sight: 0,
    bornTick: state.tick,
  });
  e.projectile = { source: a.source.id, target: a.target.id, tx: a.target.x, ty: a.target.y, speed: a.speed, damage: a.damage, damageType: a.damageType, splash: a.splash, sourceOwner: a.source.owner };
  state.entities[e.id] = e;
  return e;
}

/** Damage at a point: the direct target, or every entity in the splash radius. Used by projectiles and by instant splash attacks. */
export function impact(ctx: SystemContext, x: number, y: number, target: Entity | undefined, damage: number, damageType: string, splash: number, source: Entity | undefined, sourceOwner: number): void {
  const { state, rx, tick } = ctx;
  const attacker = source ? { id: source.id, owner: sourceOwner } : { id: 0, owner: sourceOwner };
  if (splash > 0) {
    for (const t of entitiesWithin(ctx, x, y, splash)) if (hurts(state, rx, sourceOwner, t, 'splash')) dealDamage(state, rx, tick, t, damage, damageType, attacker);
  } else if (target) dealDamage(state, rx, tick, target, damage, damageType, attacker);
}

export function projectilesSystem(ctx: SystemContext): void {
  const { state } = ctx;
  if (state.match.status === 'ended') return;
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.kind !== 'projectile' || !e.projectile) continue;
    const p = e.projectile;
    const target = state.entities[p.target];
    const alive = target !== undefined && target.hp > 0 && (target.kind === 'unit' || target.kind === 'building');
    if (alive) {
      p.tx = target.x;
      p.ty = target.y;
    }
    const sl = stepLength(p.speed, state.ticksPerSecond, numData(e, 'rem') ?? 0);
    e.data.rem = sl.rem;
    const left = dist(e.x, e.y, p.tx, p.ty);
    if (left <= sl.step || left <= TILE / 4) {
      const source = state.entities[p.source];
      impact(ctx, p.tx, p.ty, alive ? target : undefined, p.damage, p.damageType, p.splash, source, p.sourceOwner);
      removeEntity(state, e.id);
      continue;
    }
    const [nx, ny] = approach(e.x, e.y, p.tx, p.ty, sl.step);
    e.x = nx;
    e.y = ny;
  }
}
