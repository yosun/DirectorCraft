import type { SystemContext } from './context';
import { emit, removeEntity } from './entities';
import { TILE } from './fixed';
import { footprintOrigin, setStructure } from './map';
import { requestMove } from './move';
import { ruleParams } from './params';
import { edgeDist, isAirborne, numData, popOrder, strData } from './production-util';
import type { RulesetIndex } from './rules';
import type { EngineState, Entity, Player } from './state';

/**
 * Economy: costs and refunds, the supply (food) cap, and the harvest loop.
 *
 * Harvest loop of a worker with a `gather` order: go (walk to the node) -> wait (the node already has its limit of workers) ->
 * mine (`gatherTicks`) -> back (walk to the nearest drop-off that accepts the load) -> deposit -> go again. A node that runs out
 * is removed and its workers look for another of the same resource within `nodeSearchTiles`. `gather.phase` holds the phase and
 * `gather.timer` counts mining ticks left, waiting ticks or failed approaches.
 *
 * Worker `data` keys: `gr` resource being harvested, `gx` and `gy` where the node was (to find a replacement), `resume` node id
 * to go back to after an explicit `return-cargo`.
 */

// ---------------------------------------------------------------------------------------------------------- costs and supply

export type Cost = Readonly<Record<string, number>>;

export function canAfford(p: Pick<Player, 'resources'>, cost: Cost): boolean {
  for (const r of Object.keys(cost)) if ((p.resources[r] ?? 0) < (cost[r] as number)) return false;
  return true;
}

/** Deducts `cost`. The caller has checked `canAfford`; a stock never goes below 0. */
export function pay(p: Pick<Player, 'resources'>, cost: Cost): void {
  for (const r of Object.keys(cost)) p.resources[r] = Math.max(0, (p.resources[r] ?? 0) - (cost[r] as number));
}

/** Gives back exactly what was paid. */
export function refund(p: Pick<Player, 'resources'>, paid: Cost): void {
  for (const r of Object.keys(paid)) p.resources[r] = (p.resources[r] ?? 0) + (paid[r] as number);
}

/** Supply of the units waiting in the production queues of `owner`. */
export function queuedSupply(state: EngineState, rx: RulesetIndex, owner: number): number {
  let n = 0;
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind !== 'building' || e.owner !== owner) continue;
    for (const q of e.queue) if (q.kind === 'train') n += rx.units.get(q.def)?.supply ?? 0;
  }
  return n;
}

/** Is there room under the supply cap for `need` more, counting what is already queued. */
export function hasSupplyRoom(state: EngineState, rx: RulesetIndex, owner: number, need: number): boolean {
  const p = state.players[owner];
  return !!p && p.supply.used + queuedSupply(state, rx, owner) + need <= p.supply.cap;
}

// ------------------------------------------------------------------------------------------------------------------ nodes

/** The finished extractor of `owner` standing on this vent node, if any. */
export function extractorOn(state: EngineState, rx: RulesetIndex, node: Entity, owner: number): Entity | undefined {
  const o = footprintOrigin(node);
  for (const k in state.entities) {
    const b = state.entities[k] as Entity;
    if (b.kind === 'building' && b.owner === owner && b.role === 'extractor' && b.construction === null && b.hp > 0) {
      const bo = footprintOrigin(b);
      if (bo.tx === o.tx && bo.ty === o.ty) return b;
    }
  }
  return undefined;
}

/** The vent node a finished extractor stands on: what a click on the extractor means for gatherers (G-RTS-174). The inverse of `extractorOn`. */
export function nodeUnder(state: EngineState, extractor: Entity): Entity | undefined {
  if (extractor.kind !== 'building' || extractor.role !== 'extractor' || extractor.construction !== null || extractor.hp <= 0) return undefined;
  const o = footprintOrigin(extractor);
  for (const k in state.entities) {
    const n = state.entities[k] as Entity;
    if (n.kind !== 'resource' || n.role !== 'node-vent' || !n.node) continue;
    const no = footprintOrigin(n);
    if (no.tx === o.tx && no.ty === o.ty) return n;
  }
  return undefined;
}

/** A node worth gathering: a resource entity with something left. */
export const isLiveNode = (n: Entity | undefined): n is Entity => !!n && n.kind === 'resource' && !!n.node && n.node.amount > 0;

/** Removes a used-up node. An extractor standing on it keeps its tiles blocked. */
export function depleteNode(ctx: SystemContext, node: Entity): void {
  const { state } = ctx;
  const o = footprintOrigin(node);
  emit(state, { type: 'death', tick: ctx.tick, id: node.id, defId: node.defId, owner: -1, killer: -1 });
  removeEntity(state, node.id);
  restoreStructure(state, o.tx, o.ty);
}

/** Re-marks the tiles of any building whose footprint origin is (tx, ty). Used after removing a node under an extractor and the other way round. */
export function restoreStructure(state: EngineState, tx: number, ty: number): void {
  for (const k in state.entities) {
    const b = state.entities[k] as Entity;
    if ((b.kind === 'building' || b.kind === 'resource') && b.fw > 0 && !isAirborne(b)) {
      const o = footprintOrigin(b);
      if (o.tx === tx && o.ty === ty) setStructure(state.tiles, o.tx, o.ty, b.fw, b.fh, 1);
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ harvest loop

const ADJ = 1500;
const ADJ_NEAR = 2600;
const GIVE_UP = 6;

const nearBy = (e: Entity, t: Entity): boolean => {
  const d = edgeDist(e.x, e.y, t);
  return d <= ADJ || (e.nav !== null && e.nav.state === 'arrived' && d <= ADJ_NEAR);
};

interface EcoMemo {
  occ: Map<number, number>;
  drops: Map<number, Entity[]>;
}

function memo(ctx: SystemContext): EcoMemo {
  let m = ctx.scratch.get('eco') as EcoMemo | undefined;
  if (!m) {
    m = { occ: new Map(), drops: new Map() };
    for (const k in ctx.state.entities) {
      const e = ctx.state.entities[k] as Entity;
      if (e.kind === 'unit') {
        const o = e.orders[0];
        if (o && o.type === 'gather' && o.phase === 'mine') m.occ.set(o.node, (m.occ.get(o.node) ?? 0) + 1);
      } else if (e.kind === 'building' && e.construction === null && e.hp > 0 && !isAirborne(e) && (ctx.rx.buildings.get(e.defId)?.dropOff.length ?? 0) > 0) {
        const l = m.drops.get(e.owner);
        if (l) l.push(e);
        else m.drops.set(e.owner, [e]);
      }
    }
    ctx.scratch.set('eco', m);
  }
  return m;
}

/** The nearest finished building of `e`'s owner that takes `resource`; ties go to the lower id. */
export function nearestDropOff(ctx: SystemContext, e: Entity, resource: string): Entity | undefined {
  let best: Entity | undefined;
  let bd = 0;
  for (const b of memo(ctx).drops.get(e.owner) ?? []) {
    if (!ctx.rx.buildings.get(b.defId)?.dropOff.includes(resource)) continue;
    const d = edgeDist(e.x, e.y, b);
    if (best === undefined || d < bd) {
      best = b;
      bd = d;
    }
  }
  return best;
}

/** A live node of `resource` within `radius` of (x, y), nearest first, lower id on ties. Vents need an extractor of the unit's owner. */
export function findNode(ctx: SystemContext, e: Entity, resource: string, x: number, y: number, radius: number, exclude: number, needFree: boolean): Entity | undefined {
  const { state, rx } = ctx;
  const params = ruleParams(rx.ruleset);
  const m = memo(ctx);
  const vent = rx.ruleset.resources.find((r) => r.id === resource)?.nodeRole === 'node-vent';
  let best: Entity | undefined;
  let bd = 0;
  for (const k in state.entities) {
    const n = state.entities[k] as Entity;
    if (n.kind !== 'resource' || n.id === exclude || !isLiveNode(n) || n.node?.resource !== resource) continue;
    const d = Math.max(Math.abs(n.x - x), Math.abs(n.y - y));
    if (d > radius) continue;
    if (needFree && (m.occ.get(n.id) ?? 0) >= params.gatherersPerNode) continue;
    if (vent && !extractorOn(state, rx, n, e.owner)) continue;
    const dd = (n.x - x) * (n.x - x) + (n.y - y) * (n.y - y);
    if (best === undefined || dd < bd) {
      best = n;
      bd = dd;
    }
  }
  return best;
}

function workerOf(ctx: SystemContext, e: Entity): { carry: number; gatherTicks: number; load: number } | undefined {
  const h = ctx.rx.units.get(e.defId)?.harvest;
  if (!h) return undefined;
  return { carry: h.carry, gatherTicks: h.gatherTicks, load: h.carry };
}

/** Walks `e` toward `t`, counting a failed or finished approach that did not get adjacent. False when it has given up. */
function approachOrGiveUp(e: Entity, t: Entity, o: { timer: number }): boolean {
  const nv = e.nav;
  if (!nv || nv.state === 'arrived' || nv.state === 'failed') {
    if (++o.timer > GIVE_UP) return false;
    requestMove(e, t.x, t.y, 0, 0);
  } else requestMove(e, t.x, t.y, 0, 0);
  return true;
}

function gatherStep(ctx: SystemContext, e: Entity, o: Extract<Entity['orders'][number], { type: 'gather' }>): void {
  const { state, rx, tick } = ctx;
  const params = ruleParams(rx.ruleset);
  const w = workerOf(ctx, e);
  if (!w) return popOrder(e);
  const m = memo(ctx);

  if (o.phase === 'back') {
    if (!e.carry) {
      o.phase = 'go';
      o.timer = 0;
      return;
    }
    const drop = nearestDropOff(ctx, e, e.carry.resource);
    if (!drop) {
      e.nav = null;
      return;
    }
    if (nearBy(e, drop)) {
      const p = state.players[e.owner];
      if (p) p.resources[e.carry.resource] = (p.resources[e.carry.resource] ?? 0) + e.carry.amount;
      e.carry = null;
      e.nav = null;
      o.phase = 'go';
      o.timer = 0;
      return;
    }
    if (!approachOrGiveUp(e, drop, o)) popOrder(e);
    return;
  }

  let node = state.entities[o.node];
  if (!isLiveNode(node)) {
    // used up (or never was): look for a replacement of the same resource near the old node
    if (o.phase === 'mine') m.occ.set(o.node, Math.max(0, (m.occ.get(o.node) ?? 1) - 1));
    const res = strData(e, 'gr');
    const alt = res ? findNode(ctx, e, res, numData(e, 'gx') ?? e.x, numData(e, 'gy') ?? e.y, params.nodeSearchTiles * TILE, o.node, false) : undefined;
    if (alt) {
      o.node = alt.id;
      o.phase = 'go';
      o.timer = 0;
      e.nav = null;
      e.data.gx = alt.x;
      e.data.gy = alt.y;
    } else if (e.carry) {
      o.phase = 'back';
      o.timer = 0;
      e.nav = null;
    } else {
      emit(state, { type: 'alert', tick, owner: e.owner, alert: 'resource-exhausted', x: e.x, y: e.y });
      popOrder(e);
    }
    return;
  }
  node = node as Entity;

  const startMine = (): void => {
    o.phase = 'mine';
    o.timer = w.gatherTicks;
    m.occ.set(node.id, (m.occ.get(node.id) ?? 0) + 1);
    e.nav = null;
  };

  switch (o.phase) {
    case 'go': {
      if (!nearBy(e, node)) {
        if (!approachOrGiveUp(e, node, o)) popOrder(e);
        return;
      }
      if (rx.ruleset.resources.find((r) => r.id === node.node?.resource)?.nodeRole === 'node-vent' && !extractorOn(state, rx, node, e.owner)) {
        emit(state, { type: 'alert', tick, owner: e.owner, alert: 'needs-extractor', x: e.x, y: e.y });
        return popOrder(e);
      }
      if ((m.occ.get(node.id) ?? 0) < params.gatherersPerNode) startMine();
      else {
        o.phase = 'wait';
        o.timer = 0;
        e.nav = null;
      }
      return;
    }
    case 'wait': {
      if ((m.occ.get(node.id) ?? 0) < params.gatherersPerNode) return startMine();
      if (++o.timer >= params.gatherWaitTicks) {
        o.timer = 0;
        const alt = findNode(ctx, e, node.node?.resource ?? '', node.x, node.y, params.nodeSearchTiles * TILE, node.id, true);
        if (alt) {
          o.node = alt.id;
          o.phase = 'go';
          e.nav = null;
          e.data.gx = alt.x;
          e.data.gy = alt.y;
        }
      }
      return;
    }
    case 'mine': {
      if (--o.timer > 0) return;
      const res = rx.ruleset.resources.find((r) => r.id === node.node?.resource);
      const load = Math.min(w.load, res?.gatherAmount ?? w.load);
      const have = e.carry && e.carry.resource === node.node?.resource ? e.carry.amount : 0;
      const take = Math.min(Math.max(0, w.carry - have), load, node.node?.amount ?? 0);
      if (node.node) {
        node.node.amount -= take;
        e.carry = { resource: node.node.resource, amount: have + take };
      }
      m.occ.set(node.id, Math.max(0, (m.occ.get(node.id) ?? 1) - 1));
      if (node.node && node.node.amount === 0) depleteNode(ctx, node);
      o.phase = 'back';
      o.timer = 0;
      e.nav = null;
      return;
    }
    default: {
      o.phase = 'go';
      o.timer = 0;
    }
  }
}

function returnStep(ctx: SystemContext, e: Entity, o: Extract<Entity['orders'][number], { type: 'return' }>): void {
  const { state } = ctx;
  const finish = (): void => {
    const rn = numData(e, 'resume');
    delete e.data.resume;
    popOrder(e);
    const node = rn !== undefined ? state.entities[rn] : undefined;
    if (isLiveNode(node)) e.orders.unshift({ type: 'gather', node: node.id, phase: 'go', timer: 0 });
  };
  if (!e.carry) return finish();
  const pref = state.entities[o.dropOff];
  const drop = pref && pref.kind === 'building' && pref.owner === e.owner && pref.construction === null && !isAirborne(pref) && (ctx.rx.buildings.get(pref.defId)?.dropOff.includes(e.carry.resource) ?? false) ? pref : nearestDropOff(ctx, e, e.carry.resource);
  if (!drop) {
    e.nav = null;
    return;
  }
  if (nearBy(e, drop)) {
    const p = state.players[e.owner];
    if (p) p.resources[e.carry.resource] = (p.resources[e.carry.resource] ?? 0) + e.carry.amount;
    e.carry = null;
    return finish();
  }
  const timer = { timer: numData(e, 'rt') ?? 0 };
  const ok = approachOrGiveUp(e, drop, timer);
  e.data.rt = timer.timer;
  if (!ok) {
    delete e.data.rt;
    popOrder(e);
  }
}

export function economySystem(ctx: SystemContext): void {
  const { state } = ctx;
  if (state.match.status === 'ended') return;
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.kind !== 'unit' || e.hp <= 0) continue;
    const o = e.orders[0];
    if (!o) continue;
    if (o.type === 'gather') gatherStep(ctx, e, o);
    else if (o.type === 'return') returnStep(ctx, e, o);
  }
}
