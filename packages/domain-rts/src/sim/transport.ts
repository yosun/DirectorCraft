import type { SystemContext } from './context';
import { emit, freeTilesNear, removeEntity } from './entities';
import { TILE, dist, fdiv } from './fixed';
import { requestMove } from './move';
import { giveOrder, numData, popOrder } from './production-util';
import type { ReasonCode } from './reasons';
import type { RulesetIndex } from './rules';
import { cloneEntity, type EngineCommand, type Entity, type Order } from './state';

/**
 * Transports. Units inside a transport leave the entity table: they are not on the map, cannot be targeted, see nothing and take no
 * orders. Their whole entity (JSON) is kept in the transport's `data.cargo`, in boarding order, so an unload brings back the same
 * id with the same hit points and energy, and a snapshot, a hash and a replay see the cargo.
 *
 * Rules (the numbers are the ruleset's `carryCapacity` and the constants below):
 *  - One slot per unit. Only ground units are carried; a transport is never cargo.
 *  - `load`: the units walk to the transport and board when within BOARD_RANGE. Units beyond the free room (cargo plus units
 *    already on their way) are not given the order. A unit that cannot get to the transport (a ship far from the shore) stops
 *    with `cannot-reach-transport`.
 *  - `unload`: the transport goes within UNLOAD_REACH of the spot and puts the passengers on the nearest free ground tiles it can
 *    walk on (at most UNLOAD_RADIUS tiles from the spot). The spot itself must be ground the passengers can walk on; the one
 *    exception is "here" (the spot is the transport's own position, for example a ship at the shore): then any ground within
 *    UNLOAD_RADIUS tiles will do. Passengers that find no free tile stay inside.
 *  - When a transport dies, every passenger dies with it, with no corpse (a sunk ship or a crashed flier loses its cargo).
 *  - Passengers still count for supply. They leave the unit totals shown in the sync (they are not on the map).
 *  - The thin core entity of a passenger is removed on boarding (`cargo-in` event) and made again on unloading (`spawn`).
 */

export const BOARD_RANGE = 2500;
export const UNLOAD_REACH = 3000;
export const UNLOAD_RADIUS = 3;
/** Order lane: after `orders` (100), before the movement that carries out the walking the handlers ask for. */
export const TRANSPORT_ORDER = 110;

export const capacityOf = (rx: RulesetIndex, t: Entity): number => (t.kind === 'unit' ? (rx.units.get(t.defId)?.carryCapacity ?? 0) : 0);

/** The passengers of a transport, in boarding order. */
export function cargoOf(t: Pick<Entity, 'data'>): Entity[] {
  const c = t.data.cargo;
  return Array.isArray(c) ? (c as unknown as Entity[]).filter((x) => typeof x === 'object' && x !== null && typeof x.id === 'number') : [];
}

const setCargo = (t: Entity, list: Entity[]): void => {
  if (list.length === 0) delete t.data.cargo;
  else t.data.cargo = list as unknown as Entity['data'][string];
};

const reject = (ctx: SystemContext, owner: number, command: string, reason: ReasonCode): void => emit(ctx.state, { type: 'rejected', tick: ctx.tick, player: owner, command, reason });

/** Units of `player` named by `ids`: alive, each once, in the order of `ids`. */
function mine(ctx: SystemContext, player: number, ids: readonly number[]): Entity[] {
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

// ---------------------------------------------------------------------------------------------------------------- commands

type LoadCmd = Extract<EngineCommand, { type: 'load' }>;
type UnloadCmd = Extract<EngineCommand, { type: 'unload' }>;

export function loadCommand(ctx: SystemContext, cmd: LoadCmd): ReasonCode | null {
  const { state, rx } = ctx;
  const t = state.entities[cmd.target];
  if (!t || t.hp <= 0) return 'target-missing';
  const cap = capacityOf(rx, t);
  if (cap <= 0) return 'not-a-transport';
  if (t.owner !== cmd.player) return 'not-yours';
  const units = mine(ctx, cmd.player, cmd.ids).filter((u) => u.id !== t.id);
  if (units.length === 0) return 'no-controllable-units';
  const able = units.filter((u) => u.layer === 'ground' && capacityOf(rx, u) === 0);
  if (able.length === 0) return 'cannot-be-carried';
  // units already on their way count against the room, except the ones this command re-orders
  const again = new Set(able.map((u) => u.id));
  let onTheWay = 0;
  for (const k in state.entities) {
    const u = state.entities[k] as Entity;
    const o = u.orders[0];
    if (u.kind === 'unit' && o && o.type === 'load' && o.target === t.id && !again.has(u.id)) onTheWay++;
  }
  const free = cap - cargoOf(t).length - onTheWay;
  if (free <= 0) return 'transport-full';
  const nearest = able.slice().sort((a, b) => dist(a.x, a.y, t.x, t.y) - dist(b.x, b.y, t.x, t.y) || a.id - b.id);
  for (const u of nearest.slice(0, free)) giveOrder(u, { type: 'load', target: t.id }, false);
  return null;
}

export function unloadCommand(ctx: SystemContext, cmd: UnloadCmd): ReasonCode | null {
  const { state, rx } = ctx;
  const units = mine(ctx, cmd.player, cmd.ids);
  if (units.length === 0) return 'no-controllable-units';
  const ships = units.filter((u) => capacityOf(rx, u) > 0);
  if (ships.length === 0) return 'not-a-transport';
  const loaded = ships.filter((u) => (cmd.unit > 0 ? cargoOf(u).some((c) => c.id === cmd.unit) : cargoOf(u).length > 0));
  if (loaded.length === 0) return cmd.unit > 0 ? 'not-in-transport' : 'transport-empty';
  const tx = fdiv(cmd.x, TILE);
  const ty = fdiv(cmd.y, TILE);
  const here = loaded.some((u) => dist(u.x, u.y, cmd.x, cmd.y) < TILE / 2);
  const spot = here ? landingTiles(ctx, tx, ty, 1) : landingTiles(ctx, tx, ty, 1, true);
  if (spot.length === 0) return 'cannot-unload-there';
  for (const u of loaded) giveOrder(u, { type: 'unload', x: cmd.x, y: cmd.y, unit: cmd.unit }, false);
  return null;
}

/** Free ground tiles for passengers near (tx, ty), nearest first. `exact`: the tile itself must be one of them. */
function landingTiles(ctx: SystemContext, tx: number, ty: number, count: number, exact = false, taken: Set<number> = new Set()): Array<[number, number]> {
  const { state, rx } = ctx;
  if (exact) {
    const [first] = freeTilesNear(state, rx, 'ground', tx, ty, 1);
    if (!first || first[0] !== tx || first[1] !== ty) return [];
  }
  return freeTilesNear(state, rx, 'ground', tx, ty, count, taken).filter(([x, y]) => Math.max(Math.abs(x - tx), Math.abs(y - ty)) <= UNLOAD_RADIUS);
}

// ------------------------------------------------------------------------------------------------------------------ system

function board(ctx: SystemContext, e: Entity, t: Entity): void {
  const { state } = ctx;
  const list = cargoOf(t);
  e.orders = [];
  e.nav = null;
  delete e.data.cs;
  removeEntity(state, e.id);
  list.push(cloneEntity(e));
  setCargo(t, list);
  emit(state, { type: 'custom', tick: ctx.tick, name: 'cargo-in', data: { id: e.id, transport: t.id } });
}

function loadStep(ctx: SystemContext, e: Entity, o: Extract<Order, { type: 'load' }>): void {
  const { state, rx } = ctx;
  const t = state.entities[o.target];
  if (!t || t.hp <= 0 || capacityOf(rx, t) <= 0) return popOrder(e);
  if (cargoOf(t).length >= capacityOf(rx, t)) {
    reject(ctx, e.owner, 'load', 'transport-full');
    return popOrder(e);
  }
  const d = dist(e.x, e.y, t.x, t.y);
  if (d <= BOARD_RANGE) return board(ctx, e, t);
  const n = e.nav;
  const goalIsNow = !!n && dist(n.gx, n.gy, t.x, t.y) <= 1500;
  if (n && goalIsNow && (n.state === 'failed' || n.state === 'arrived')) {
    // the walk ended and the transport is still out of reach: nothing closer can be walked to
    reject(ctx, e.owner, 'load', 'cannot-reach-transport');
    return popOrder(e);
  }
  if (!n || !goalIsNow) requestMove(e, t.x, t.y, BOARD_RANGE - 500, 0);
}

function unloadStep(ctx: SystemContext, t: Entity, o: Extract<Order, { type: 'unload' }>): void {
  const { state, tick } = ctx;
  const cargo = cargoOf(t);
  const want = o.unit > 0 ? cargo.filter((c) => c.id === o.unit) : cargo;
  if (want.length === 0) return popOrder(t);
  const d = dist(t.x, t.y, o.x, o.y);
  if (d > UNLOAD_REACH) {
    const n = t.nav;
    if (n && n.gx === o.x && n.gy === o.y && (n.state === 'failed' || n.state === 'arrived')) {
      reject(ctx, t.owner, 'unload', 'cannot-reach-spot');
      return popOrder(t);
    }
    requestMove(t, o.x, o.y, UNLOAD_REACH - 500, 0);
    return;
  }
  t.nav = null;
  const tx = fdiv(o.x, TILE);
  const ty = fdiv(o.y, TILE);
  const here = d < TILE / 2;
  const spots = landingTiles(ctx, tx, ty, want.length, false);
  const usable = here || spots.some(([x, y]) => x === tx && y === ty) ? spots : [];
  if (usable.length === 0) {
    reject(ctx, t.owner, 'unload', 'cannot-unload-there');
    return popOrder(t);
  }
  const out = new Set<number>();
  want.slice(0, usable.length).forEach((c, i) => {
    const [sx, sy] = usable[i] as [number, number];
    const u = cloneEntity(c);
    u.x = sx * TILE + TILE / 2;
    u.y = sy * TILE + TILE / 2;
    u.orders = [];
    u.nav = null;
    u.vis = { x: -1, y: -1, r: 0 };
    state.entities[u.id] = u;
    out.add(u.id);
    emit(state, { type: 'spawn', tick, id: u.id, kind: 'unit', defId: u.defId, owner: u.owner, x: u.x, y: u.y });
  });
  setCargo(t, cargo.filter((c) => !out.has(c.id)));
  popOrder(t);
}

export function transportSystem(ctx: SystemContext): void {
  const { state } = ctx;
  if (state.match.status === 'ended') return;
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.kind !== 'unit') continue;
    const o = e.orders[0];
    if (!o) continue;
    if (o.type === 'load') loadStep(ctx, e, o);
    else if (o.type === 'unload') unloadStep(ctx, e, o);
  }
}

/** A transport is being removed: everyone inside dies with it, with no corpse. Called by `killEntity`. */
export function killCargo(ctx: SystemContext, t: Entity): void {
  const list = cargoOf(t);
  if (list.length === 0) return;
  const killer = numData(t, 'kb') ?? -1;
  for (const c of list) emit(ctx.state, { type: 'death', tick: ctx.tick, id: c.id, defId: c.defId, owner: c.owner, killer });
  delete t.data.cargo;
}
