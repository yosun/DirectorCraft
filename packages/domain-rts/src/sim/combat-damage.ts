import { damagePercent, type Attack } from '../ruleset';
import type { SystemContext } from './context';
import { TILE, fdiv, idiv } from './fixed';
import { isEntityVisibleTo, revealsOf, type Reveal } from './fog';
import { ruleParams } from './params';
import { isEnemy, numData, sameTeam } from './production-util';
import type { RulesetIndex } from './rules';
import { statBonus, hasStatus } from './tech';
import type { EngineState, Entity } from './state';

/**
 * Damage arithmetic and the target rules shared by combat, projectiles and spells.
 *
 * damage landed = max(1, damage * matrix% / 100 - armour) when the matrix gives more than 0%, else 0. One formula for every
 * target; the landed amount goes to the shield first and the rest to hit points.
 */

/** The attack of a unit or a finished building, or null. */
export function attackOf(rx: RulesetIndex, e: Entity): Attack | null {
  if (e.kind === 'unit') return rx.units.get(e.defId)?.attack ?? null;
  if (e.kind === 'building' && e.construction === null) return rx.buildings.get(e.defId)?.attack ?? null;
  return null;
}

/** Armour type and value (definition plus upgrades and effects) of a unit or building. */
export function armourOf(state: EngineState, rx: RulesetIndex, e: Entity): { type: string; value: number } {
  const def = e.kind === 'unit' ? rx.units.get(e.defId) : e.kind === 'building' ? rx.buildings.get(e.defId) : undefined;
  if (!def) return { type: rx.ruleset.armourTypes[0] as string, value: 0 };
  return { type: def.armour.armourType, value: Math.max(0, def.armour.value + statBonus(state, rx, e, 'armour')) };
}

/** Damage of one hit of `atk` fired by `e`, with upgrades and effects. */
export const attackDamage = (state: EngineState, rx: RulesetIndex, e: Entity, atk: Attack): number => Math.max(0, atk.damage + statBonus(state, rx, e, 'damage'));

/** Attack range in milli-tiles, with upgrades and effects. */
export const attackRange = (state: EngineState, rx: RulesetIndex, e: Entity, atk: Attack): number => Math.max(TILE, (atk.rangeTiles + statBonus(state, rx, e, 'range')) * TILE);

/** What `amount` of `damageType` does to the armour of `target`, before shields. */
export function landedDamage(state: EngineState, rx: RulesetIndex, target: Entity, amount: number, damageType: string): number {
  const a = armourOf(state, rx, target);
  const pct = damagePercent(rx.ruleset, damageType, a.type);
  if (pct <= 0 || amount <= 0) return 0;
  return Math.max(1, idiv(amount * pct, 100) - a.value);
}

/**
 * Applies damage: shield first, then hit points. Marks the kill credit the first time hit points reach 0 (the entity stays in
 * the table until the deaths system removes it). Returns the damage that landed.
 */
export function dealDamage(state: EngineState, rx: RulesetIndex, tick: number, target: Entity, amount: number, damageType: string, attacker: Pick<Entity, 'id' | 'owner'> | null): number {
  if (target.hp <= 0) return 0;
  const dmg = landedDamage(state, rx, target, amount, damageType);
  if (dmg <= 0) return 0;
  let left = dmg;
  if (target.shield > 0) {
    const absorbed = Math.min(target.shield, left);
    target.shield -= absorbed;
    left -= absorbed;
  }
  target.hp = Math.max(0, target.hp - left);
  if (target.maxShield > 0) target.data.lh = tick;
  if (target.hp === 0 && target.data.kb === undefined) {
    target.data.kb = attacker ? attacker.owner : -1;
    target.data.ku = attacker ? attacker.id : 0;
  }
  return dmg;
}

/** Detection circles (the `detection` spell effect): like reveals they expose invisible units, but they show no map. */
export const detectsOf = (state: Pick<EngineState, 'ext'>): Reveal[] => (Array.isArray(state.ext.detects) ? (state.ext.detects as unknown as Reveal[]) : []);

/** Is a reveal or a detection circle of `viewer`'s team covering the tile of `e`. Both expose invisible units. */
export function isDetected(state: EngineState, viewer: number, e: Entity): boolean {
  const tx = fdiv(e.x, TILE);
  const ty = fdiv(e.y, TILE);
  for (const r of [...revealsOf(state), ...detectsOf(state)]) if (sameTeam(state, viewer, r.p) && (tx - r.x) * (tx - r.x) + (ty - r.y) * (ty - r.y) <= r.r * r.r + r.r) return true;
  return false;
}

/**
 * May `viewer` pick `t` as a target right now: alive, a unit or building, seen (tile in sight, or it fired within the reveal
 * window) and, when invisible, detected.
 */
export function canTarget(state: EngineState, viewer: number, t: Entity, tick: number): boolean {
  if (t.hp <= 0 || (t.kind !== 'unit' && t.kind !== 'building')) return false;
  if (sameTeam(state, viewer, t.owner)) return true;
  const seen = isEntityVisibleTo(state, viewer, t) || (numData(t, 'ru') ?? 0) > tick;
  if (!seen) return false;
  return !hasStatus(t, 'invisible') || isDetected(state, viewer, t);
}

/** Target priority class, lower is better: fighting units, other armed units and towers, workers and unarmed, buildings, sites. */
export function targetClass(rx: RulesetIndex, t: Entity): number {
  if (t.kind === 'unit') {
    if (t.orders[0]?.type === 'attack') return 0;
    return t.role === 'worker' || !rx.units.get(t.defId)?.attack ? 2 : 1;
  }
  if (t.construction !== null) return 4;
  return rx.buildings.get(t.defId)?.attack ? 1 : 3;
}

/** Can an attack of these target layers hit `t`. */
export const hitsLayer = (atk: Attack, t: Entity): boolean => (atk.targets as readonly string[]).includes(t.layer);

// ------------------------------------------------------------------------------------------------------------ spatial grid

/** Targetable entities bucketed by tile. Built once per step on first use. Iteration order inside a cell is id order. */
export class TargetGrid {
  private readonly cells = new Map<number, Entity[]>();
  constructor(readonly w: number, readonly h: number) {}
  add(e: Entity): void {
    if (e.fw > 0 && e.fh > 0) {
      const ox = fdiv(e.x - e.fw * 500, TILE);
      const oy = fdiv(e.y - e.fh * 500, TILE);
      for (let y = oy; y < oy + e.fh; y++) for (let x = ox; x < ox + e.fw; x++) this.put(x, y, e);
    } else this.put(fdiv(e.x, TILE), fdiv(e.y, TILE), e);
  }
  private put(x: number, y: number, e: Entity): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const k = y * this.w + x;
    const c = this.cells.get(k);
    if (c) c.push(e);
    else this.cells.set(k, [e]);
  }
  /** Calls `fn` for every entity in tiles within `r` tiles of tile (cx, cy) (square window). An entity spanning cells is visited once per cell. */
  forEachNear(cx: number, cy: number, r: number, fn: (e: Entity) => void): void {
    const x0 = Math.max(0, cx - r);
    const x1 = Math.min(this.w - 1, cx + r);
    const y0 = Math.max(0, cy - r);
    const y1 = Math.min(this.h - 1, cy + r);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const c = this.cells.get(y * this.w + x);
        if (c) for (const e of c) fn(e);
      }
  }
}

export function targetGrid(ctx: SystemContext): TargetGrid {
  let g = ctx.scratch.get('target-grid') as TargetGrid | undefined;
  if (!g) {
    g = new TargetGrid(ctx.state.tiles.w, ctx.state.tiles.h);
    for (const k in ctx.state.entities) {
      const e = ctx.state.entities[k] as Entity;
      if ((e.kind === 'unit' || e.kind === 'building') && e.hp > 0 && e.owner >= 0) g.add(e);
    }
    ctx.scratch.set('target-grid', g);
  }
  return g;
}

/** Units and buildings of every owner whose centre lies within `radius` milli-tiles of (x, y), ascending id, each once. */
export function entitiesWithin(ctx: SystemContext, x: number, y: number, radius: number): Entity[] {
  const g = targetGrid(ctx);
  const seen = new Set<number>();
  const out: Entity[] = [];
  const r2 = radius * radius;
  g.forEachNear(fdiv(x, TILE), fdiv(y, TILE), fdiv(radius, TILE) + 2, (e) => {
    if (seen.has(e.id) || e.hp <= 0) return;
    seen.add(e.id);
    if ((e.x - x) * (e.x - x) + (e.y - y) * (e.y - y) <= r2) out.push(e);
  });
  return out.sort((a, b) => a.id - b.id);
}

/** Does damage from `ownerOfDamage` hurt `t`: enemies always, its own side only where the ruleset has friendly fire for this kind of damage. */
export function hurts(state: EngineState, rx: RulesetIndex, ownerOfDamage: number, t: Entity, ff: 'splash' | 'spells'): boolean {
  if (t.owner < 0) return false;
  if (isEnemy(state, ownerOfDamage, t.owner)) return true;
  const p = ruleParams(rx.ruleset);
  return ff === 'splash' ? p.friendlyFireSplash : p.friendlyFireSpells;
}
