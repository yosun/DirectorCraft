import type { Ruleset } from '../ruleset/schema';
import type { SystemContext } from './context';
import { TILE, fdiv, idiv } from './fixed';
import { ruleParams } from './params';
import { hookOf, isAirborne, numData } from './production-util';
import type { RulesetIndex } from './rules';
import { recomputeStats } from './tech';
import type { EngineState, Entity } from './state';

/**
 * Mechanic hooks a ruleset opts in to (`ruleset.hooks`). A ruleset without a hook gets no behaviour from it: `rts-fantasy`
 * lists none, so none of this code touches its state.
 *
 *  - larva-creep: the spawner building accumulates larvae (`data.lv`, timer `data.lt`); training at the spawner uses one. Creep
 *    patches (`state.ext.creep`) grow around creep-source buildings and retreat when the source is gone. Buildings of the hook
 *    factions (except the town hall) need creep under them; ground units of those factions are faster on their own creep.
 *  - power-shields: buildings in `needsPower` only work within `radiusTiles` of a finished power source of the same owner.
 *    Units and buildings of the hook factions get a shield of `shieldPct` of their hit points that recharges after a delay.
 *  - liftoff: see hooks-liftoff.ts.
 */

// ------------------------------------------------------------------------------------------------------------------ creep

/** A patch of creep: owner, centre tile, radius now, target radius, source building id, ticks since the radius last changed. */
export interface CreepPatch {
  o: number;
  x: number;
  y: number;
  r: number;
  t: number;
  s: number;
  n: number;
}
export const creepPatches = (state: Pick<EngineState, 'ext'>): CreepPatch[] => (Array.isArray(state.ext.creep) ? (state.ext.creep as unknown as CreepPatch[]) : []);

/** Is tile (tx, ty) covered by creep of `owner`. */
export function onCreep(state: Pick<EngineState, 'ext'>, tx: number, ty: number, owner: number): boolean {
  for (const p of creepPatches(state)) if (p.o === owner && (tx - p.x) * (tx - p.x) + (ty - p.y) * (ty - p.y) <= p.r * p.r + p.r) return true;
  return false;
}

/** Writes a JSON-shaped value into the free `ext` slot. */
export const setExt = (state: Pick<EngineState, 'ext'>, key: string, value: unknown): void => {
  (state.ext as Record<string, unknown>)[key] = value;
};

/** Larvae a spawner building holds now. */
export const larvaeOf = (e: Entity): number => numData(e, 'lv') ?? 0;

/**
 * What a player may be told about a larva spawner: larvae held, the cap, and the ticks until the next one (null when full).
 * Null for any other building. Reads only.
 */
export function larvaInfo(ruleset: Ruleset, e: Entity): { count: number; cap: number; nextInTicks: number | null } | null {
  const hook = hookOf(ruleset, 'larva-creep');
  if (!hook || e.kind !== 'building' || e.defId !== hook.spawner || !hook.factions.includes(e.faction) || e.construction !== null) return null;
  const count = larvaeOf(e);
  return { count, cap: hook.larvaCap, nextInTicks: count >= hook.larvaCap ? null : Math.max(1, hook.larvaTicks - (numData(e, 'lt') ?? 0)) };
}

// ------------------------------------------------------------------------------------------------------------------ power

/** Is (x, y) in milli-tiles inside the power field of a finished power source of `owner`. */
export function inPowerField(state: EngineState, rx: RulesetIndex, owner: number, x: number, y: number): boolean {
  const hook = hookOf(rx.ruleset, 'power-shields');
  if (!hook) return true;
  const r = hook.radiusTiles * TILE;
  for (const k in state.entities) {
    const s = state.entities[k] as Entity;
    if (s.kind === 'building' && s.owner === owner && s.defId === hook.powerSource && s.construction === null && s.hp > 0 && (s.x - x) * (s.x - x) + (s.y - y) * (s.y - y) <= r * r) return true;
  }
  return false;
}

/** Does this definition need power under the ruleset's power hook. */
export function needsPower(rx: RulesetIndex, defId: string): boolean {
  const hook = hookOf(rx.ruleset, 'power-shields');
  const b = rx.buildings.get(defId);
  return !!hook && !!b && hook.factions.includes(b.faction) && hook.needsPower.includes(defId);
}

/** A finished building that needs power and has none. Memoised per step. */
export function isUnpowered(ctx: SystemContext, e: Entity): boolean {
  if (e.kind !== 'building' || !needsPower(ctx.rx, e.defId)) return false;
  let memo = ctx.scratch.get('powered') as Map<number, boolean> | undefined;
  if (!memo) ctx.scratch.set('powered', (memo = new Map()));
  let ok = memo.get(e.id);
  if (ok === undefined) memo.set(e.id, (ok = inPowerField(ctx.state, ctx.rx, e.owner, e.x, e.y)));
  return !ok;
}

// ---------------------------------------------------------------------------------------------------------------- system

export function hooksSystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended' || rx.ruleset.hooks.length === 0) return;
  const larva = hookOf(rx.ruleset, 'larva-creep');
  const shields = hookOf(rx.ruleset, 'power-shields');
  const params = ruleParams(rx.ruleset);
  const patches = creepPatches(state);
  const live = new Set<number>();

  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.hp <= 0) continue;
    if (larva && larva.factions.includes(e.faction)) {
      if (e.kind === 'building' && e.construction === null) {
        if (e.defId === larva.spawner) {
          let lv = numData(e, 'lv');
          if (lv === undefined) {
            e.data.lv = lv = 1;
            e.data.lt = 0;
          }
          if (lv < larva.larvaCap) {
            const lt = (numData(e, 'lt') ?? 0) + 1;
            if (lt >= larva.larvaTicks) {
              e.data.lv = lv + 1;
              e.data.lt = 0;
            } else e.data.lt = lt;
          }
        }
        if (larva.creepSources.includes(e.defId) && !isAirborne(e)) {
          live.add(e.id);
          if (!patches.some((p) => p.s === e.id)) {
            patches.push({ o: e.owner, x: fdiv(e.x, TILE), y: fdiv(e.y, TILE), r: 1, t: larva.creepRadiusTiles, s: e.id, n: 0 });
            setExt(state, 'creep', patches);
          }
        }
      } else if (e.kind === 'unit' && e.layer === 'ground') {
        const on = onCreep(state, fdiv(e.x, TILE), fdiv(e.y, TILE), e.owner);
        if (on !== (e.data.creep === 1)) {
          if (on) e.data.creep = 1;
          else delete e.data.creep;
          recomputeStats(state, rx, e);
        }
      }
    }
    if (shields && shields.factions.includes(e.faction) && (e.kind === 'unit' || (e.kind === 'building' && e.construction === null))) {
      if (e.maxShield === 0) {
        const ms = idiv(e.maxHp * shields.shieldPct, 100);
        if (ms > 0) {
          e.maxShield = ms;
          e.shield = ms;
        }
      } else if (e.shield < e.maxShield && shields.shieldRegenPerSecond > 0) {
        const t0 = (numData(e, 'lh') ?? -params.shieldDelayTicks) + params.shieldDelayTicks;
        if (tick >= t0) {
          const R = shields.shieldRegenPerSecond;
          const gain = fdiv((tick - t0 + 1) * R, state.ticksPerSecond) - fdiv((tick - t0) * R, state.ticksPerSecond);
          if (gain > 0) e.shield = Math.min(e.maxShield, e.shield + gain);
        }
      }
    }
  }

  if (larva && patches.length > 0) {
    const keep: CreepPatch[] = [];
    for (const p of patches) {
      const target = live.has(p.s) ? larva.creepRadiusTiles : 0;
      p.t = target;
      if (p.r < target) {
        if (++p.n >= params.creepGrowTicks) {
          p.r++;
          p.n = 0;
        }
      } else if (p.r > target) {
        if (++p.n >= params.creepRetractTicks) {
          p.r--;
          p.n = 0;
        }
      } else p.n = 0;
      if (p.r > 0 || p.t > 0) keep.push(p);
    }
    if (keep.length !== patches.length) setExt(state, 'creep', keep);
  }
}
