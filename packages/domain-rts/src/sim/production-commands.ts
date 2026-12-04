import { validatePlacement } from './build';
import { attackOf, canTarget, hitsLayer } from './combat-damage';
import type { SystemContext } from './context';
import { canAfford, extractorOn, isLiveNode, pay, refund, restoreStructure } from './economy';
import { emit, removeEntity, spawnBuilding } from './entities';
import { TILE, dist2, fdiv } from './fixed';
import { footprintCentre, footprintOrigin, inBounds } from './map';
import { MAX_ORDER_QUEUE } from './move';
import { cancelQueued, enqueueResearch, enqueueTrain, enqueueUpgrade, queueTarget } from './production';
import { loadCommand, unloadCommand } from './transport';
import { giveOrder, isEnemy, isUnlocked, liftOf, requirementsMet, sameTeam } from './production-util';
import { landTarget, liftoffTarget, startLiftoff } from './hooks-liftoff';
import type { ReasonCode } from './reasons';
import { checkCast, spellOf } from './spells';
import type { EngineCommand, Entity } from './state';

/**
 * Handlers of the rules commands. Each validates everything before it changes anything and returns a machine reason code, or
 * null when the command took effect. A handler never throws on well-typed input; `commands.ts` also parses the command first,
 * so malformed input is rejected as `invalid-command` before it gets here.
 */

export type RulesCommand = Extract<
  EngineCommand,
  { type: 'build' | 'train' | 'cancel-train' | 'cancel-build' | 'research' | 'rally' | 'repair' | 'harvest' | 'return-cargo' | 'attack' | 'cast' | 'liftoff' | 'land' | 'set-stance' | 'self-destruct' | 'upgrade' | 'load' | 'unload' }
>;

export const RULES_COMMAND_TYPES: ReadonlySet<string> = new Set(['build', 'train', 'cancel-train', 'cancel-build', 'research', 'rally', 'repair', 'harvest', 'return-cargo', 'attack', 'cast', 'liftoff', 'land', 'set-stance', 'self-destruct', 'upgrade', 'load', 'unload']);

/** Units of `player` named by `ids`: existing, finished, alive, each once, in the order of `ids`. */
function unitsOf(ctx: SystemContext, player: number, ids: readonly number[]): Entity[] {
  const out: Entity[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = ctx.state.entities[id];
    if (e && e.kind === 'unit' && e.owner === player && e.hp > 0) out.push(e);
  }
  return out;
}

function build(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'build' }>): ReasonCode | null {
  const { state, rx } = ctx;
  const def = rx.buildings.get(cmd.def);
  if (!def) return 'unknown-building';
  const p = state.players[cmd.player] as NonNullable<(typeof state.players)[number]>;
  if (def.faction !== p.faction) return 'wrong-faction';
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const capable = units.filter((u) => rx.units.get(u.defId)?.builds.includes(def.id));
  if (capable.length === 0) return 'cannot-build';
  if (!requirementsMet(state, rx, cmd.player, def.requires) || !isUnlocked(state, rx, cmd.player, def.id)) return 'requirements-not-met';
  if (!canAfford(p, def.cost)) return 'cannot-afford';
  const c = footprintCentre(cmd.tx, cmd.ty, def.footprint.w, def.footprint.h);
  let builder = capable[0] as Entity;
  for (const u of capable) if (dist2(u.x, u.y, c.x, c.y) < dist2(builder.x, builder.y, c.x, c.y)) builder = u;
  const why = validatePlacement(state, rx, cmd.player, def, cmd.tx, cmd.ty, { builder: builder.id });
  if (why) return why;
  if (cmd.queue && builder.orders.length >= MAX_ORDER_QUEUE) return 'queue-full';
  pay(p, def.cost);
  const site = spawnBuilding(state, rx, def, cmd.player, cmd.tx, cmd.ty, false);
  site.data.paid = { ...def.cost };
  giveOrder(builder, { type: 'build', def: def.id, x: site.x, y: site.y, site: site.id }, cmd.queue);
  return null;
}

function cancelBuild(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'cancel-build' }>): ReasonCode | null {
  const { state, rx, tick } = ctx;
  const site = state.entities[cmd.site];
  if (!site) return 'target-missing';
  if (site.kind !== 'building') return 'not-a-building';
  if (site.owner !== cmd.player) return 'not-yours';
  if (site.construction === null) return 'not-under-construction';
  const p = state.players[cmd.player] as NonNullable<(typeof state.players)[number]>;
  const paid = site.data.paid;
  const def = rx.buildings.get(site.defId);
  refund(p, paid && typeof paid === 'object' && !Array.isArray(paid) ? (paid as Record<string, number>) : (def?.cost ?? {}));
  const o = footprintOrigin(site);
  emit(state, { type: 'death', tick, id: site.id, defId: site.defId, owner: site.owner, killer: -1 });
  removeEntity(state, site.id);
  restoreStructure(state, o.tx, o.ty);
  return null;
}

function rally(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'rally' }>): ReasonCode | null {
  const { state, rx } = ctx;
  const b = queueTarget(state, rx, cmd.player, cmd.building);
  // a rally point does not need power or a finished queue; only ownership and a finished building
  if (typeof b === 'string' && b !== 'unpowered') return b;
  const bld = typeof b === 'string' ? (state.entities[cmd.building] as Entity) : b;
  let x = cmd.x;
  let y = cmd.y;
  if (cmd.target > 0) {
    const t = state.entities[cmd.target];
    if (!t || t.id === bld.id) return 'bad-rally-target';
    const ok = (t.kind === 'resource' && isLiveNode(t)) || ((t.kind === 'unit' || t.kind === 'building') && sameTeam(state, cmd.player, t.owner));
    if (!ok) return 'bad-rally-target';
    x = t.x;
    y = t.y;
  }
  if (!inBounds(state.tiles, fdiv(x, TILE), fdiv(y, TILE))) return 'out-of-bounds';
  bld.rally = { x, y, target: cmd.target };
  return null;
}

function repair(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'repair' }>): ReasonCode | null {
  const { state, rx } = ctx;
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const t = state.entities[cmd.target];
  if (!t) return 'target-missing';
  if (t.kind !== 'building') return 'not-a-building';
  if (t.owner !== cmd.player) return 'not-yours';
  if (t.construction === null && t.hp >= t.maxHp) return 'nothing-to-repair';
  const workers = units.filter((u) => (rx.units.get(u.defId)?.builds.length ?? 0) > 0);
  if (workers.length === 0) return 'cannot-repair';
  if (cmd.queue && workers.every((u) => u.orders.length >= MAX_ORDER_QUEUE)) return 'queue-full';
  for (const u of workers) giveOrder(u, { type: 'repair', target: t.id }, cmd.queue);
  return null;
}

function harvest(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'harvest' }>): ReasonCode | null {
  const { state, rx } = ctx;
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const node = state.entities[cmd.node];
  if (!node) return 'target-missing';
  if (node.kind !== 'resource' || !node.node) return 'cannot-harvest-that';
  if (node.node.amount <= 0) return 'node-empty';
  const workers = units.filter((u) => !!rx.units.get(u.defId)?.harvest);
  if (workers.length === 0) return 'not-a-worker';
  const res = node.node.resource;
  const able = workers.filter((u) => rx.units.get(u.defId)?.harvest?.resources.includes(res));
  if (able.length === 0) return 'cannot-harvest-that';
  if (node.role === 'node-vent' && !extractorOn(state, rx, node, cmd.player)) return 'needs-extractor';
  if (cmd.queue && able.every((u) => u.orders.length >= MAX_ORDER_QUEUE)) return 'queue-full';
  for (const u of able) {
    const h = rx.units.get(u.defId)?.harvest;
    if (!giveOrder(u, { type: 'gather', node: node.id, phase: 'go', timer: 0 }, cmd.queue)) continue;
    u.data.gr = res;
    u.data.gx = node.x;
    u.data.gy = node.y;
    if (u.carry && u.carry.resource !== res) u.carry = null; // a different cargo is lost
    const first = u.orders[0];
    if (first && first.type === 'gather' && first.node === node.id && u.carry && h && u.carry.amount >= h.carry) first.phase = 'back';
  }
  return null;
}

function returnCargo(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'return-cargo' }>): ReasonCode | null {
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const loaded = units.filter((u) => u.carry !== null);
  if (loaded.length === 0) return 'no-cargo';
  for (const u of loaded) {
    const o = u.orders[0];
    if (o && o.type === 'gather') u.data.resume = o.node;
    else delete u.data.resume;
    u.orders = [{ type: 'return', dropOff: 0 }];
    u.nav = null;
  }
  return null;
}

function attack(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'attack' }>): ReasonCode | null {
  const { state, rx, tick } = ctx;
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const armed = units.filter((u) => attackOf(rx, u) !== null);
  if (armed.length === 0) return 'no-weapon';
  const t = state.entities[cmd.target];
  if (!t || t.hp <= 0) return 'target-missing';
  if ((t.kind !== 'unit' && t.kind !== 'building') || !isEnemy(state, cmd.player, t.owner) || !canTarget(state, cmd.player, t, tick)) return 'invalid-target';
  const able = armed.filter((u) => hitsLayer(attackOf(rx, u) as NonNullable<ReturnType<typeof attackOf>>, t));
  if (able.length === 0) return 'cannot-attack-that';
  if (cmd.queue && able.every((u) => u.orders.length >= MAX_ORDER_QUEUE)) return 'queue-full';
  for (const u of able) {
    if (!giveOrder(u, { type: 'attack', target: t.id }, cmd.queue)) continue;
    delete u.data.au;
    delete u.data.hx;
    delete u.data.hy;
  }
  return null;
}

function cast(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'cast' }>): ReasonCode | null {
  const { state, rx, tick } = ctx;
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const spell = spellOf(rx, cmd.spell);
  if (!spell) return 'unknown-spell';
  const casters = units.filter((u) => rx.units.get(u.defId)?.spells.includes(spell.id));
  if (casters.length === 0) return 'unknown-spell';
  if (cmd.auto !== undefined) {
    for (const u of casters) {
      const list = Array.isArray(u.data.auto) ? (u.data.auto as unknown[]).filter((x): x is string => typeof x === 'string') : [];
      const next = cmd.auto ? (list.includes(spell.id) ? list : [...list, spell.id]) : list.filter((x) => x !== spell.id);
      if (next.length === 0) delete u.data.auto;
      else u.data.auto = next;
    }
    return null;
  }
  let first: ReasonCode | null = null;
  let given = 0;
  for (const u of casters) {
    const why = checkCast(state, rx, u, spell, cmd.target, cmd.x, cmd.y, tick);
    if (why) {
      first ??= why;
      continue;
    }
    if (giveOrder(u, { type: 'cast', spell: spell.id, target: cmd.target, x: cmd.x, y: cmd.y }, cmd.queue)) given++;
    else first ??= 'queue-full';
  }
  return given > 0 ? null : (first ?? 'queue-full');
}

function stance(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'set-stance' }>): ReasonCode | null {
  const units = unitsOf(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  for (const u of units) u.data.st = cmd.stance;
  return null;
}

function selfDestruct(ctx: SystemContext, cmd: Extract<RulesCommand, { type: 'self-destruct' }>): ReasonCode | null {
  const { state } = ctx;
  let n = 0;
  const seen = new Set<number>();
  for (const id of cmd.ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = state.entities[id];
    if (!e || (e.kind !== 'unit' && e.kind !== 'building') || e.owner !== cmd.player || e.hp <= 0) continue;
    e.hp = 0;
    e.data.kb = -1;
    n++;
  }
  return n > 0 ? null : 'no-controllable-units';
}

/** Applies one rules command. Null = it took effect; otherwise the machine reason it was refused (state unchanged). */
export function rulesCommand(ctx: SystemContext, cmd: RulesCommand): ReasonCode | null {
  const { state, rx } = ctx;
  switch (cmd.type) {
    case 'build':
      return build(ctx, cmd);
    case 'train':
      return enqueueTrain(state, rx, cmd.player, cmd.building, cmd.def);
    case 'cancel-train':
      return cancelQueued(state, rx, cmd.player, cmd.building, cmd.index);
    case 'cancel-build':
      return cancelBuild(ctx, cmd);
    case 'research':
      return enqueueResearch(state, rx, cmd.player, cmd.building, cmd.upgrade);
    case 'rally':
      return rally(ctx, cmd);
    case 'repair':
      return repair(ctx, cmd);
    case 'harvest':
      return harvest(ctx, cmd);
    case 'return-cargo':
      return returnCargo(ctx, cmd);
    case 'attack':
      return attack(ctx, cmd);
    case 'cast':
      return cast(ctx, cmd);
    case 'liftoff': {
      const b = liftoffTarget(state, rx, cmd.player, cmd.building);
      if (typeof b === 'string') return b;
      startLiftoff(rx, b);
      return null;
    }
    case 'land': {
      const r = landTarget(state, rx, cmd.player, cmd.building, cmd.tx, cmd.ty);
      if (typeof r === 'string') return r;
      const lift = liftOf(r.b);
      if (lift) {
        lift.dx = r.x;
        lift.dy = r.y;
      }
      return null;
    }
    case 'set-stance':
      return stance(ctx, cmd);
    case 'self-destruct':
      return selfDestruct(ctx, cmd);
    case 'upgrade':
      return enqueueUpgrade(state, rx, cmd.player, cmd.building);
    case 'load':
      return loadCommand(ctx, cmd);
    case 'unload':
      return unloadCommand(ctx, cmd);
  }
}

