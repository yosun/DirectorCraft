import type { BuildingDef, UnitDef } from '../ruleset';
import { validatePlacement } from '../sim/build';
import { canAfford } from '../sim/economy';
import { TILE, dist2, fdiv } from '../sim/fixed';
import { isTileExplored, isTileVisible } from '../sim/fog';
import { canPlaceFootprint } from '../sim/map';
import { RULES_COMMAND_TYPES } from '../sim/production-commands';
import { ruleParams } from '../sim/params';
import { isEnemy } from '../sim/production-util';
import type { Entity } from '../sim/state';
import { addCost, queued } from './economy';
import { hold, held, issue, issueIds, type Mind } from './mind';
import { noteBuilt, pickBuilder, plus } from './placement';
import { affordable, armyCount, gasStep, meets } from './production';
import type { Group } from './schema';
import { centroid, engaged, marching, sumValue, within } from './util';
import { fightValue, isThreat } from './view';

/**
 * Naval AI. On a map where the sea reaches the enemy the AI builds a shipyard on the shore, an extractor for the oil the ships
 * cost, and trains warships. The fleet is commanded here and never by the army manager (`view.ships` is kept apart from
 * `view.army`). It defends the coast, hunts enemy ships and shells enemy buildings that stand within range of the water.
 *
 * What it reads: its own entities, what the fog shows it, its memory of enemy buildings, and terrain (water is not an entity).
 * Terrain facts are a pure function of the map, kept in a WeakMap keyed by the terrain array.
 *
 * Transport: once two warships float, the AI trains one transport and ferries a squad of ground units to the enemy shore (load at
 * the yard, unload on a free ground tile beside the water next to a known enemy building). It uses the engine's `load` and `unload`
 * commands only when the engine has them (`RULES_COMMAND_TYPES`).
 *
 * shortcut: one fleet, one shipyard, one transport, no escort order of its own (the fleet's normal goals sail the same water), and
 * water is connected by its four neighbours. Upgrade with a second yard or a ferry of several boats when maps appear whose
 * bases a sea alone joins.
 */

/** Water bodies smaller than this many tiles are ponds: no yard is built for them. */
const MIN_WATER = 40;
/** A body of water counts as reaching an enemy when one of its tiles lies within this many tiles of the enemy start. */
const ENEMY_REACH = 14;
/** The shipyard is searched for within this many tiles of the first town hall. */
const YARD_RADIUS = 24;
/** Footprint origins validated per search. */
const YARD_TRIES = 6;
const DEFEND_R = 12;
/** Warships the AI saves for before it spends on anything else. */
const FIRST_SHIPS = 2;
/** Ground units a ferry waits for before it leaves. */
const LOAD_MIN = 4;

interface Water {
  readonly comp: Int32Array;
  readonly size: number[];
}

const MEMO = new WeakMap<Uint8Array, Water>();

/** Connected bodies of naval water (4-neighbour), numbered in scan order. */
function waterOf(m: Mind): Water {
  const t = m.state.tiles;
  const hit = MEMO.get(t.terrain);
  if (hit) return hit;
  const pass = m.rx.pass[2];
  const n = t.w * t.h;
  const comp = new Int32Array(n).fill(-1);
  const size: number[] = [];
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (comp[i] !== -1 || !pass[t.terrain[i] as number]) continue;
    const id = size.length;
    let count = 0;
    comp[i] = id;
    stack.push(i);
    while (stack.length > 0) {
      const j = stack.pop() as number;
      count++;
      const x = j % t.w;
      const y = fdiv(j, t.w);
      const next = [x > 0 ? j - 1 : -1, x < t.w - 1 ? j + 1 : -1, y > 0 ? j - t.w : -1, y < t.h - 1 ? j + t.w : -1];
      for (const k of next) {
        if (k < 0 || comp[k] !== -1 || !pass[t.terrain[k] as number]) continue;
        comp[k] = id;
        stack.push(k);
      }
    }
    size.push(count);
  }
  const w: Water = { comp, size };
  MEMO.set(t.terrain, w);
  return w;
}

/** Water bodies of useful size that come within `ENEMY_REACH` of the start of an enemy player. */
function reachingComps(m: Mind, wm: Water): Set<number> {
  const t = m.state.tiles;
  const out = new Set<number>();
  for (const p of m.state.players) {
    if (p.id === m.me || !p.alive || !isEnemy(m.state, m.me, p.id)) continue;
    const st = m.state.map.starts[p.id];
    if (!st) continue;
    for (let y = Math.max(0, st.y - ENEMY_REACH); y <= Math.min(t.h - 1, st.y + ENEMY_REACH); y++)
      for (let x = Math.max(0, st.x - ENEMY_REACH); x <= Math.min(t.w - 1, st.x + ENEMY_REACH); x++) {
        const c = wm.comp[y * t.w + x] as number;
        if (c >= 0 && (wm.size[c] as number) >= MIN_WATER) out.add(c);
      }
  }
  return out;
}

/** The water tile (centre, milli-tiles) of body `c` nearest to (px, py), within `reach` tiles of it; null when there is none. */
function waterNear(m: Mind, wm: Water, c: number, px: number, py: number, reach: number): { x: number; y: number } | null {
  const t = m.state.tiles;
  const cx = fdiv(px, TILE);
  const cy = fdiv(py, TILE);
  let best: { x: number; y: number } | null = null;
  let bd = Infinity;
  for (let y = Math.max(0, cy - reach); y <= Math.min(t.h - 1, cy + reach); y++)
    for (let x = Math.max(0, cx - reach); x <= Math.min(t.w - 1, cx + reach); x++) {
      if (wm.comp[y * t.w + x] !== c || t.structure[y * t.w + x] !== 0) continue;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bd) {
        bd = d;
        best = { x: x * TILE + 500, y: y * TILE + 500 };
      }
    }
  return bd <= reach * reach ? best : null;
}

// ------------------------------------------------------------------------------------------------------------------- shipyard

interface Spot {
  tx: number;
  ty: number;
}

/** A shore footprint for the yard near the town hall that touches a body of water reaching the enemy, nearest first, or null. */
function yardSpot(m: Mind, def: BuildingDef, builder: Entity): Spot | null {
  const t = m.state.tiles;
  const wm = waterOf(m);
  const reaching = reachingComps(m, wm);
  if (reaching.size === 0) return null;
  const params = ruleParams(m.rx.ruleset);
  const { w, h } = def.footprint;
  const hx = fdiv(m.view.home.x, TILE);
  const hy = fdiv(m.view.home.y, TILE);
  const found: Array<{ tx: number; ty: number; d: number }> = [];
  for (let ty = Math.max(1, hy - YARD_RADIUS); ty <= Math.min(t.h - h - 1, hy + YARD_RADIUS); ty++)
    for (let tx = Math.max(1, hx - YARD_RADIUS); tx <= Math.min(t.w - w - 1, hx + YARD_RADIUS); tx++) {
      if (!canPlaceFootprint(m.rx, t, tx, ty, w, h, { shore: true })) continue;
      let wet = false;
      for (let y = ty - 1; y <= ty + h && !wet; y++) for (let x = tx - 1; x <= tx + w; x++) if (reaching.has(wm.comp[y * t.w + x] as number)) wet = true;
      if (!wet) continue;
      const cx = tx + fdiv(w, 2);
      const cy = ty + fdiv(h, 2);
      if (params.placementFog === 'explored' && !isTileExplored(m.state, m.me, cx, cy)) continue;
      if (params.placementFog === 'visible' && !isTileVisible(m.state, m.me, cx, cy)) continue;
      found.push({ tx, ty, d: (cx - hx) * (cx - hx) + (cy - hy) * (cy - hy) });
    }
  found.sort((a, b) => a.d - b.d || a.ty - b.ty || a.tx - b.tx);
  for (const f of found.slice(0, YARD_TRIES)) if (validatePlacement(m.state, m.rx, m.me, def, f.tx, f.ty, { builder: builder.id }) === null) return { tx: f.tx, ty: f.ty };
  return null;
}

/** Builds the shipyard once the land army stands, when the sea reaches the enemy. */
function buildYard(m: Mind, defId: string, def: BuildingDef): void {
  if ((m.view.have.get(defId) ?? 0) > 0 || held(m, 'pl:shipyard') || m.budget <= 0) return;
  if (m.view.halls.length === 0 || m.view.workers.length < 7 || armyCount(m) < 8 || !meets(m, def.requires)) return;
  const p = m.state.players[m.me];
  if (!p) return;
  const builder = pickBuilder(m, def, m.view.home.x, m.view.home.y);
  if (!builder) return hold(m, 'pl:shipyard', 40);
  const spot = yardSpot(m, def, builder);
  // no shore on a sea that reaches the enemy: look again in a while (the ground may be explored by then)
  if (!spot) return hold(m, 'pl:shipyard', 200);
  if (!canAfford(p, plus(def.cost, m.reserve))) {
    m.reserve = addCost(m.reserve, def.cost);
    return;
  }
  if (issue(m, { type: 'build', ids: [builder.id], def: defId, tx: spot.tx, ty: spot.ty, queue: false }) !== null) return hold(m, 'pl:shipyard', 100);
  noteBuilt(m, defId);
}

// --------------------------------------------------------------------------------------------------------------------- fleet

/** Trains warships, one at a time per yard, up to the difficulty's fleet size. */
function trainFleet(m: Mind, yardId: string, ship: UnitDef): void {
  const p = m.state.players[m.me];
  if (!p) return;
  const boat = ferryDef(m);
  const wantBoat = boat !== undefined && m.view.ships.length >= 2 && (m.view.unitsBy.get(boat.id) ?? 0) === 0;
  if (!wantBoat && (m.view.unitsBy.get(ship.id) ?? 0) >= m.prm.fleetMax) return;
  const unit = wantBoat ? (boat as UnitDef) : ship;
  for (const b of m.view.buildings) {
    if (m.budget <= 0) return;
    if (b.defId !== yardId || b.construction !== null || b.queue.length > 0 || b.data.stall !== undefined) continue;
    if (!b.defId || !(m.rx.buildings.get(b.defId)?.produces.includes(unit.id) ?? false)) continue;
    if (!affordable(m, unit.cost)) {
      // the first ships come before more granaries and the army: hold their price back (lumber does not grow back)
      if (m.view.ships.length < Math.min(m.prm.fleetMax, FIRST_SHIPS)) m.reserve = addCost(m.reserve, unit.cost);
      return;
    }
    if (p.supply.used + queued(m) + unit.supply > p.supply.cap) return;
    if (issue(m, { type: 'train', building: b.id, def: unit.id }) === null) m.view.unitsBy.set(unit.id, (m.view.unitsBy.get(unit.id) ?? 0) + 1);
    return;
  }
}

const idleFleet = (): Group => ({ mode: 'gather', since: 0, wave: 0, ids: [], target: null, holdUntil: 0, value: 0, focusAt: 0 });

/** Where the fleet waits: the water beside the first finished yard. */
function anchorOf(m: Mind, wm: Water, comp: number, yardId: string): { x: number; y: number } | null {
  const yard = m.view.buildings.find((b) => b.defId === yardId && b.construction === null);
  return yard ? waterNear(m, wm, comp, yard.x, yard.y, 8) : null;
}

interface Goal {
  /** Water tile to attack-move to. */
  at: { x: number; y: number };
  /** The thing the order is about: an entity id the AI saw, or 0. */
  id: number;
  /** True when an enemy is near an own building (the fleet answers without a strength check). */
  defend: boolean;
}

/**
 * The next target of the fleet, by priority: an enemy near one of the AI's buildings that the water reaches, enemy ships in sight,
 * armed enemies and buildings in sight that the water reaches, and last the remembered enemy buildings it reaches. Nearest first
 * within a class. Only things the AI saw or remembers are candidates.
 */
function chooseGoal(m: Mind, wm: Water, comp: number, from: { x: number; y: number }, reach: number): Goal | null {
  const byDist = (a: { x: number; y: number }, b: { x: number; y: number }): number => dist2(a.x, a.y, from.x, from.y) - dist2(b.x, b.y, from.x, from.y);
  const classes: Array<{ list: Array<{ x: number; y: number; id: number }>; defend: boolean }> = [];
  const seen = m.view.seen.filter((e) => e.hp > 0);
  classes.push({ defend: true, list: seen.filter((e) => e.kind === 'unit' && m.view.buildings.some((b) => within(e, b, DEFEND_R))) });
  classes.push({ defend: false, list: seen.filter((e) => e.kind === 'unit' && e.layer === 'naval') });
  classes.push({ defend: false, list: seen.filter((e) => isThreat(m.rx, e) || e.kind === 'building') });
  classes.push({ defend: false, list: m.ai.known.map((k) => ({ x: k.x * TILE + 500, y: k.y * TILE + 500, id: k.id })) });
  for (const c of classes) {
    for (const e of c.list.slice().sort(byDist).slice(0, 12)) {
      const at = waterNear(m, wm, comp, e.x, e.y, reach);
      if (at) return { at, id: e.id, defend: c.defend };
    }
  }
  return null;
}

/** Enemy value in sight near a point: armed units, armed buildings counted double (they do not retreat). */
function enemyNear(m: Mind, p: { x: number; y: number }, tiles: number): number {
  let v = 0;
  for (const e of m.view.seen) if (e.hp > 0 && isThreat(m.rx, e) && within(e, p, tiles)) v += fightValue(m.rx, e) * (e.kind === 'building' ? 2 : 1);
  return v;
}

/** The fleet's decision: gather at the yard, defend the coast, attack, or fall back. */
function runFleet(m: Mind, yardId: string, ship: UnitDef): void {
  const ships = m.view.ships.filter((u) => u.hp > 0 && u.construction === null);
  if (ships.length === 0) {
    if (m.ai.fleet && m.ai.fleet.mode !== 'gather') m.ai.fleet = idleFleet();
    return;
  }
  const g = (m.ai.fleet ??= idleFleet());
  const wm = waterOf(m);
  const front = centroid(ships);
  const comp = wm.comp[fdiv(front.y, TILE) * m.state.tiles.w + fdiv(front.x, TILE)] as number;
  if (comp < 0) return;
  const anchor = anchorOf(m, wm, comp, yardId);
  const reach = (ship.attack?.rangeTiles ?? 5) + 2;
  const value = sumValue(m, ships);
  g.ids = ships.map((u) => u.id).sort((a, b) => a - b);

  const send = (at: { x: number; y: number }, force: boolean): void => {
    const ids = ships.filter((u) => !engaged(u) && (force || !marching(u, at.x, at.y, 3))).map((u) => u.id);
    if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'attack-move', ids: slice, x: at.x, y: at.y, queue: false, formation: true }));
  };
  const home = (): void => {
    if (!anchor) return;
    const ids = ships.filter((u) => !within(u, anchor, 6) && u.orders[0]?.type !== 'move').map((u) => u.id);
    if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'move', ids: slice, x: anchor.x, y: anchor.y, queue: false, formation: true }));
  };

  // attack-move needs contact, like the land army
  if (m.ai.contact < 0) return home();

  if (g.mode === 'retreat') {
    if (m.tick - g.since > 400 || !anchor || ships.every((u) => within(u, anchor, 6))) {
      g.mode = 'gather';
      g.target = null;
      g.holdUntil = m.tick + 200;
    } else return home();
  }

  const goal = chooseGoal(m, wm, comp, front, reach);
  if (g.mode === 'attack' || g.mode === 'defend') {
    const theirs = enemyNear(m, front, 12);
    if (m.prm.retreatBelowPct > 0 && theirs > 0 && value * 100 < theirs * m.prm.retreatBelowPct) {
      g.mode = 'retreat';
      g.since = m.tick;
      g.holdUntil = m.tick + 600;
      return home();
    }
    if (!goal) {
      g.mode = 'gather';
      g.target = null;
      return home();
    }
    if (goal.defend) g.mode = 'defend';
    else if (g.mode === 'defend') g.mode = 'attack';
    g.target = { x: goal.at.x, y: goal.at.y, id: goal.id };
    return send(goal.at, false);
  }

  // gather: the coast first, then an attack when the fleet is worth sending
  if (goal && goal.defend) {
    g.mode = 'defend';
    g.since = m.tick;
    g.target = { x: goal.at.x, y: goal.at.y, id: goal.id };
    return send(goal.at, true);
  }
  const minFleet = Math.min(m.prm.fleetMax, 2);
  const theirs = goal ? enemyNear(m, goal.at, 10) : 0;
  if (goal && ships.length >= minFleet && m.tick >= g.holdUntil && value * 100 >= theirs * Math.max(100, m.prm.launchPct)) {
    g.mode = 'attack';
    g.since = m.tick;
    g.wave++;
    g.value = value;
    g.target = { x: goal.at.x, y: goal.at.y, id: goal.id };
    return send(goal.at, true);
  }
  home();
}

// -------------------------------------------------------------------------------------------------------------------- ferry

/** The faction's sea transport, when the engine can load and unload it; undefined for a flying transport (sci-fi) or an old engine. */
function ferryDef(m: Mind): UnitDef | undefined {
  const id = m.roles['transport'];
  const def = id ? m.rx.units.get(id) : undefined;
  return def && def.layer === 'naval' && def.carryCapacity > 0 && RULES_COMMAND_TYPES.has('load') && RULES_COMMAND_TYPES.has('unload') ? def : undefined;
}

/** A free land tile (milli-tile centre) within 2 tiles of water body `c`, the nearest one to (px, py) within 9 tiles of it. */
function landingNear(m: Mind, wm: Water, c: number, px: number, py: number): { x: number; y: number } | null {
  const t = m.state.tiles;
  const cx = fdiv(px, TILE);
  const cy = fdiv(py, TILE);
  let best: { x: number; y: number } | null = null;
  let bd = Infinity;
  for (let y = Math.max(2, cy - 9); y <= Math.min(t.h - 3, cy + 9); y++)
    for (let x = Math.max(2, cx - 9); x <= Math.min(t.w - 3, cx + 9); x++) {
      const i = y * t.w + x;
      const terr = t.terrain[i] as number;
      if (!m.rx.pass[0][terr] || m.rx.pass[2][terr] || t.structure[i] !== 0) continue;
      let wet = false;
      for (let dy = -2; dy <= 2 && !wet; dy++) for (let dx = -2; dx <= 2; dx++) if (wm.comp[(y + dy) * t.w + x + dx] === c) wet = true;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (wet && d < bd) {
        bd = d;
        best = { x: x * TILE + 500, y: y * TILE + 500 };
      }
    }
  return best;
}

const cargoCount = (t: Entity): number => (Array.isArray(t.data.cargo) ? t.data.cargo.length : 0);

/**
 * The ferry: idle -> loading (the squad walks to the boat at the yard) -> sailing (the boat unloads on the landing tile) -> landed
 * (the squad attack-moves to the target and stays out of the army manager's hands for a while). Gives up after a timeout.
 */
function runFerry(m: Mind, yardId: string): void {
  const boatDef = ferryDef(m);
  if (!boatDef || m.ai.contact < 0) return;
  const boat = m.view.transports.find((t) => t.hp > 0 && t.construction === null && t.defId === boatDef.id);
  const f = (m.ai.ferry ??= idleFleet());
  if (!boat) {
    if (f.mode !== 'gather') m.ai.ferry = idleFleet();
    return;
  }
  const wm = waterOf(m);
  const comp = wm.comp[fdiv(boat.y, TILE) * m.state.tiles.w + fdiv(boat.x, TILE)] as number;
  if (comp < 0 || m.budget < 3) return;
  const anchor = anchorOf(m, wm, comp, yardId);
  if (f.mode === 'gather') {
    if (m.tick < f.holdUntil || boat.orders.length > 0 || !anchor || m.view.ships.length < 2) return;
    if (!within(boat, anchor, 4)) return void issue(m, { type: 'move', ids: [boat.id], x: anchor.x, y: anchor.y, queue: false, formation: false });
    const target = m.ai.known.slice().sort((a, b) => dist2(a.x * TILE, a.y * TILE, boat.x, boat.y) - dist2(b.x * TILE, b.y * TILE, boat.x, boat.y))[0];
    const land = target ? landingNear(m, wm, comp, target.x * TILE + 500, target.y * TILE + 500) : null;
    const gather = m.ai.gather;
    if (!target || !land || !gather) return;
    const squad = new Set([...m.ai.army.ids, ...m.ai.harass.ids, m.ai.scout.id]);
    const ids = m.view.army
      .filter((u) => u.layer === 'ground' && u.construction === null && u.orders.length === 0 && !squad.has(u.id) && within(u, gather, 12))
      .sort((a, b) => dist2(a.x, a.y, boat.x, boat.y) - dist2(b.x, b.y, boat.x, boat.y) || a.id - b.id)
      .slice(0, Math.min(boatDef.carryCapacity, 6))
      .map((u) => u.id);
    if (ids.length < Math.min(boatDef.carryCapacity, LOAD_MIN)) return;
    if (issue(m, { type: 'load', ids, target: boat.id } as never) !== null) return void (f.holdUntil = m.tick + 300);
    f.mode = 'defend';
    f.since = m.tick;
    f.ids = ids;
    f.target = { x: land.x, y: land.y, id: target.id };
    return;
  }
  const land = f.target;
  if (!land) {
    m.ai.ferry = idleFleet();
    return;
  }
  const carried = cargoCount(boat);
  if (f.mode === 'defend') {
    // loading: leave when the boat is full, or when it has waited long enough with someone aboard
    if (carried >= f.ids.length || (carried > 0 && m.tick - f.since > 500)) {
      if (issue(m, { type: 'unload', ids: [boat.id], x: land.x, y: land.y, unit: 0 } as never) !== null) {
        m.ai.ferry = { ...idleFleet(), holdUntil: m.tick + 600 };
        return;
      }
      f.mode = 'attack';
      f.since = m.tick;
    } else if (m.tick - f.since > 900) m.ai.ferry = { ...idleFleet(), holdUntil: m.tick + 600 };
    return;
  }
  if (f.mode === 'attack') {
    if (carried === 0 && m.tick - f.since > 30) {
      // landed: the squad takes the target building
      const ids = f.ids.filter((id) => m.state.entities[id]?.hp !== undefined && (m.state.entities[id]?.hp ?? 0) > 0);
      if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'attack-move', ids: slice, x: land.x, y: land.y, queue: false, formation: true }));
      f.mode = 'retreat';
      f.since = m.tick;
      f.holdUntil = m.tick + 1500;
    } else if (m.tick - f.since > 1500) m.ai.ferry = { ...idleFleet(), holdUntil: m.tick + 600 };
    return;
  }
  // landed: the squad is left alone for a while, then the army manager may use the survivors again
  if (m.tick >= f.holdUntil) m.ai.ferry = { ...idleFleet(), holdUntil: m.tick + 600 };
}

/**
 * Entry point, called once per decision after the land army has been trained. Does nothing for a ruleset without a shipyard
 * role (sci-fi), for a difficulty that does not play naval, and on a map whose water does not reach the enemy.
 */
export function runNaval(m: Mind): void {
  if (m.prm.naval !== 1) return;
  const yardId = m.roles['shipyard'];
  const shipId = m.roles['naval'];
  const yard = yardId ? m.rx.buildings.get(yardId) : undefined;
  const ship = shipId ? m.rx.units.get(shipId) : undefined;
  if (!yardId || !yard || !ship) return;
  buildYard(m, yardId, yard);
  const yardsDone = m.view.done.get(yardId) ?? 0;
  // the ships cost oil: an extractor goes up beside the yard, and the economy manager staffs it
  if (yardsDone > 0) {
    gasStep(m, 1);
    trainFleet(m, yardId, ship);
  }
  runFleet(m, yardId, ship);
  runFerry(m, yardId);
}
