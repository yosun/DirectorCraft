import type { UnitDef } from '../ruleset';
import type { SystemContext } from './context';
import { canAfford, extractorOn, hasSupplyRoom, pay, refund } from './economy';
import { emit, freeTilesNear, recomputeSupply, spawnUnit } from './entities';
import { TILE, fdiv } from './fixed';
import { inPowerField, isUnpowered, larvaeOf, needsPower } from './hooks';
import { ruleParams } from './params';
import { extraOf, hookOf, isAirborne, isUnlocked, requirementsMet, strData } from './production-util';
import type { ReasonCode } from './reasons';
import type { RulesetIndex } from './rules';
import type { EngineState, Entity } from './state';
import { completeUpgrade, recomputeStats } from './tech';

/**
 * Production queues and rally points. A queue holds up to `maxQueue` items (trains and research together); only the first
 * progresses. The cost of an item is paid when it is queued and is what a cancel refunds, exactly. Supply is checked when
 * queued (used + queued + new <= cap) and again when the unit is about to appear; if the cap dropped meanwhile the finished
 * item waits and the building reports `data.stall = 'supply-capped'`. Other stall codes: `unpowered`.
 */

const ownBuilding = (state: EngineState, owner: number, id: number): Entity | ReasonCode => {
  const b = state.entities[id];
  if (!b) return 'target-missing';
  if (b.kind !== 'building') return 'not-a-building';
  if (b.owner !== owner) return 'not-yours';
  return b;
};

/** The building if `owner` may queue at it now, else the reason. */
export function queueTarget(state: EngineState, rx: RulesetIndex, owner: number, id: number): Entity | ReasonCode {
  const b = ownBuilding(state, owner, id);
  if (typeof b === 'string') return b;
  if (b.construction !== null) return 'under-construction';
  if (isAirborne(b)) return 'is-lifted';
  if (needsPower(rx, b.defId) && !inPowerField(state, rx, b.owner, b.x, b.y)) return 'unpowered';
  return b;
}

/** Queues a unit. Pays now. Returns the reason when it cannot. */
export function enqueueTrain(state: EngineState, rx: RulesetIndex, owner: number, buildingId: number, defId: string): ReasonCode | null {
  const b = queueTarget(state, rx, owner, buildingId);
  if (typeof b === 'string') return b;
  const unit = rx.units.get(defId);
  if (!unit) return 'unknown-unit';
  const bdef = rx.buildings.get(b.defId);
  if (!bdef || !bdef.produces.includes(defId)) return 'cannot-train-here';
  if (!requirementsMet(state, rx, owner, unit.requires) || !isUnlocked(state, rx, owner, defId)) return 'requirements-not-met';
  const params = ruleParams(rx.ruleset);
  if (b.queue.length >= params.maxQueue) return 'production-queue-full';
  const larva = hookOf(rx.ruleset, 'larva-creep');
  const usesLarva = !!larva && larva.factions.includes(b.faction) && b.defId === larva.spawner;
  if (usesLarva && larvaeOf(b) < 1) return 'no-larva';
  if (unit.supply > 0 && !hasSupplyRoom(state, rx, owner, unit.supply)) return 'supply-capped';
  const p = state.players[owner] as NonNullable<EngineState['players'][number]>;
  if (!canAfford(p, unit.cost)) return 'cannot-afford';
  pay(p, unit.cost);
  if (usesLarva) b.data.lv = larvaeOf(b) - 1;
  b.queue.push({ kind: 'train', def: defId, progress: 0, total: unit.buildTicks, paid: { ...unit.cost } });
  return null;
}

/** Queues a research item. Pays now. */
export function enqueueResearch(state: EngineState, rx: RulesetIndex, owner: number, buildingId: number, upgradeId: string): ReasonCode | null {
  const b = queueTarget(state, rx, owner, buildingId);
  if (typeof b === 'string') return b;
  const up = extraOf(rx.ruleset).upgrades.get(upgradeId);
  if (!up) return 'unknown-upgrade';
  const bdef = rx.buildings.get(b.defId);
  if (!bdef || !bdef.researches.includes(upgradeId)) return 'cannot-research-here';
  const p = state.players[owner] as NonNullable<EngineState['players'][number]>;
  if (p.upgrades.includes(upgradeId)) return 'already-researched';
  for (const k in state.entities) {
    const o = state.entities[k] as Entity;
    if (o.kind === 'building' && o.owner === owner && o.queue.some((q) => q.kind === 'research' && q.def === upgradeId)) return 'already-queued';
  }
  if (!requirementsMet(state, rx, owner, up.requires)) return 'requirements-not-met';
  if (b.queue.length >= ruleParams(rx.ruleset).maxQueue) return 'production-queue-full';
  if (!canAfford(p, up.cost)) return 'cannot-afford';
  pay(p, up.cost);
  b.queue.push({ kind: 'research', def: upgradeId, progress: 0, total: up.researchTicks, paid: { ...up.cost } });
  return null;
}

/**
 * Queues the in-place upgrade of a building to `BuildingDef.upgradesTo`. Pays now (the target's cost). Queue rules: the upgrade is
 * one item of the ordinary queue, so it takes a slot, waits behind what is queued before it, and while it is the front item
 * nothing else in that queue progresses (the building keeps its place, hit points and rally point). Only one upgrade at a time
 * per building. A cancel on its queue index refunds exactly what was paid.
 */
export function enqueueUpgrade(state: EngineState, rx: RulesetIndex, owner: number, buildingId: number): ReasonCode | null {
  const b = queueTarget(state, rx, owner, buildingId);
  if (typeof b === 'string') return b;
  const target = rx.buildings.get(rx.buildings.get(b.defId)?.upgradesTo ?? '');
  if (!target) return 'no-upgrade';
  if (b.queue.some((q) => q.kind === 'upgrade')) return 'already-upgrading';
  if (!requirementsMet(state, rx, owner, target.requires)) return 'requirements-not-met';
  if (b.queue.length >= ruleParams(rx.ruleset).maxQueue) return 'production-queue-full';
  const p = state.players[owner] as NonNullable<EngineState['players'][number]>;
  if (!canAfford(p, target.cost)) return 'cannot-afford';
  pay(p, target.cost);
  b.queue.push({ kind: 'upgrade', def: target.id, progress: 0, total: target.buildTicks, paid: { ...target.cost } });
  return null;
}

/** The building becomes its upgrade target: same entity, same place, new definition. It gains the extra hit points. */
function finishUpgrade(ctx: SystemContext, b: Entity, targetId: string): void {
  const { state, rx } = ctx;
  const target = rx.buildings.get(targetId);
  if (!target) return;
  b.defId = target.id;
  recomputeStats(state, rx, b);
  recomputeSupply(state, rx);
  emit(state, { type: 'complete', tick: ctx.tick, id: b.id, defId: target.id, owner: b.owner });
  // The thin core entity carries the archetype, so the host swaps it for one of the new definition (runtime-state.ts).
  emit(state, { type: 'custom', tick: ctx.tick, name: 'morph', data: { id: b.id, defId: target.id } });
}

/** Larva an item used comes back when it is cancelled. */
function returnLarva(rx: RulesetIndex, b: Entity, kind: string): void {
  const larva = hookOf(rx.ruleset, 'larva-creep');
  if (kind === 'train' && larva && larva.factions.includes(b.faction) && b.defId === larva.spawner) b.data.lv = Math.min(larva.larvaCap, larvaeOf(b) + 1);
}

/** Removes queue item `index` (-1 = last) and refunds its cost exactly. Cancelling again with nothing left refunds nothing. */
export function cancelQueued(state: EngineState, rx: RulesetIndex, owner: number, buildingId: number, index: number): ReasonCode | null {
  const b = ownBuilding(state, owner, buildingId);
  if (typeof b === 'string') return b;
  if (b.queue.length === 0) return 'queue-empty';
  const i = index < 0 ? b.queue.length + index : index;
  if (i < 0 || i >= b.queue.length) return 'bad-queue-index';
  const [item] = b.queue.splice(i, 1);
  const p = state.players[owner];
  if (item && p) {
    refund(p, item.paid);
    returnLarva(rx, b, item.kind);
  }
  if (b.queue.length === 0) delete b.data.stall;
  return null;
}

/** A building is going away: give back everything still queued. */
export function refundQueue(state: EngineState, b: Entity): void {
  const p = state.players[b.owner];
  if (p) for (const q of b.queue) refund(p, q.paid);
  b.queue = [];
}

// ---------------------------------------------------------------------------------------------------------------- rally

/** Orders a freshly trained unit according to its building's rally point. */
export function applyRally(ctx: SystemContext, b: Entity, u: Entity): void {
  const r = b.rally;
  if (!r) return;
  const { state } = ctx;
  const t = r.target > 0 ? state.entities[r.target] : undefined;
  if (t && t.kind === 'resource' && t.node && t.node.amount > 0) {
    const h = ctx.rx.units.get(u.defId)?.harvest;
    if (h && h.resources.includes(t.node.resource) && (t.role !== 'node-vent' || extractorOn(state, ctx.rx, t, u.owner))) {
      u.orders = [{ type: 'gather', node: t.id, phase: 'go', timer: 0 }];
      u.data.gr = t.node.resource;
      u.data.gx = t.x;
      u.data.gy = t.y;
      return;
    }
  } else if (t && (t.kind === 'unit' || t.kind === 'building') && t.id !== u.id) {
    u.orders = [{ type: 'follow', target: t.id, dist: 2000, speedCap: 0 }];
    return;
  }
  u.orders = [{ type: 'move', x: r.x, y: r.y, speedCap: 0 }];
}

// ---------------------------------------------------------------------------------------------------------------- system

const stall = (ctx: SystemContext, b: Entity, code: ReasonCode): void => {
  if (strData(b, 'stall') === code) return;
  b.data.stall = code;
  emit(ctx.state, { type: 'alert', tick: ctx.tick, owner: b.owner, alert: code, x: b.x, y: b.y });
};

function spawnTrained(ctx: SystemContext, b: Entity, unit: UnitDef): Entity | undefined {
  const { state, rx } = ctx;
  const layer = unit.layer;
  const [spot] = freeTilesNear(state, rx, layer, fdiv(b.x, TILE), fdiv(b.y, TILE), 1);
  if (!spot) return undefined;
  const u = spawnUnit(state, rx, unit, b.owner, spot[0] * TILE + 500, spot[1] * TILE + 500);
  recomputeStats(state, rx, u, true);
  return u;
}

export function productionSystem(ctx: SystemContext): void {
  const { state, rx } = ctx;
  if (state.match.status === 'ended') return;
  for (const k of Object.keys(state.entities)) {
    const b = state.entities[k] as Entity | undefined;
    if (!b || b.kind !== 'building' || b.queue.length === 0 || b.construction !== null || b.hp <= 0 || isAirborne(b)) continue;
    const item = b.queue[0] as Entity['queue'][number];
    if (isUnpowered(ctx, b)) {
      stall(ctx, b, 'unpowered');
      continue;
    }
    if (item.progress < item.total) item.progress++;
    if (item.progress < item.total) {
      delete b.data.stall;
      continue;
    }
    const p = state.players[b.owner];
    if (!p) continue;
    if (item.kind === 'train') {
      const unit = rx.units.get(item.def);
      if (unit) {
        if (unit.supply > 0 && p.supply.used + unit.supply > p.supply.cap) {
          stall(ctx, b, 'supply-capped');
          continue;
        }
        const u = spawnTrained(ctx, b, unit);
        if (!u) continue; // no free tile around the building yet; try next tick
        recomputeSupply(state, rx);
        applyRally(ctx, b, u);
      }
    } else if (item.kind === 'research') completeUpgrade(state, rx, b.owner, item.def, ctx.tick);
    else if (item.kind === 'upgrade') finishUpgrade(ctx, b, item.def);
    b.queue.shift();
    delete b.data.stall;
  }
}
