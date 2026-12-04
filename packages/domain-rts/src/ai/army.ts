import { hitsLayer, attackOf, canTarget } from '../sim/combat-damage';
import { TILE, dist2, fdiv } from '../sim/fixed';
import { freeTilesNear } from '../sim/entities';
import type { Entity } from '../sim/state';
import { issue, issueIds, type Mind } from './mind';
import type { Group, Known } from './schema';
import { around, centroid, engaged, gridPoint, marching, sumValue, within } from './util';
import { enemyEstimate, fightValue, isThreat } from './view';

/**
 * Army manager: rally and gather point, defence of the base, attack waves with a strength comparison, retreat, reinforcements,
 * focus fire, the harassing squad. Everything it knows about the enemy comes from the `View` (what the AI can see) and from the
 * AI's own memory of enemy buildings.
 */

const DEFEND_R = 13;
const FRONT_R = 12;
const MARCH_TOL = 14;
/** No wave is smaller than this value (about four basic units). */
const MIN_WAVE = 180;

const alive = (m: Mind, ids: readonly number[]): Entity[] => {
  const out: Entity[] = [];
  for (const id of ids) {
    const e = m.state.entities[id];
    if (e && e.kind === 'unit' && e.owner === m.me && e.hp > 0) out.push(e);
  }
  return out;
};

/** Where the army gathers: a walkable tile a few tiles from the town hall toward the middle of the map. Fixed at the first decision. */
function gatherPoint(m: Mind): { x: number; y: number } {
  if (m.ai.gather) return m.ai.gather;
  const hx = fdiv(m.view.home.x, TILE);
  const hy = fdiv(m.view.home.y, TILE);
  const mid = fdiv(m.state.tiles.w, 2);
  const tx = hx + Math.sign(mid - hx) * 9;
  const ty = hy + Math.sign(mid - hy) * 9;
  const [spot] = freeTilesNear(m.state, m.rx, 'ground', tx, ty, 1);
  const g = { x: (spot ? spot[0] : tx) * TILE + 500, y: (spot ? spot[1] : ty) * TILE + 500 };
  m.ai.gather = g;
  return g;
}

/** Production buildings send what they train to the gather point. */
function setRally(m: Mind, g: { x: number; y: number }): void {
  for (const b of m.view.buildings) {
    if (m.budget <= 0) return;
    if (b.construction !== null) continue;
    const d = m.rx.buildings.get(b.defId);
    if (!d || d.role === 'town-hall' || d.role === 'shipyard' || d.produces.length === 0) continue;
    if (b.rally && b.rally.target === 0 && within(b.rally, g, 2)) continue;
    issue(m, { type: 'rally', building: b.id, x: g.x, y: g.y, target: 0 });
  }
}

/** Units of the army that are free to be ordered by the main wave logic. */
function freeUnits(m: Mind): Entity[] {
  const skip = new Set<number>([...m.ai.harass.ids, ...(m.ai.ferry?.ids ?? [])]);
  if (m.ai.scout.id > 0) skip.add(m.ai.scout.id);
  return m.view.army.filter((u) => !skip.has(u.id) && u.construction === null);
}

// ---------------------------------------------------------------------------------------------------------------- targets

/** Next place to send a wave: the nearest known enemy building, else the nearest enemy unit in sight, else the stalest search point. */
function chooseTarget(m: Mind, from: { x: number; y: number }, avoid?: number): Group['target'] {
  let best: Known | undefined;
  let bestD = Infinity;
  for (const k of m.ai.known) {
    if (k.id === avoid) continue;
    const d = dist2(k.x * TILE + 500, k.y * TILE + 500, from.x, from.y);
    if (d < bestD || (d === bestD && best && k.id < best.id)) {
      bestD = d;
      best = k;
    }
  }
  if (best) return { x: best.x * TILE + 500, y: best.y * TILE + 500, id: best.id };
  let unit: Entity | undefined;
  bestD = Infinity;
  for (const u of m.view.seenUnits) {
    const d = dist2(u.x, u.y, from.x, from.y);
    if (d < bestD) {
      bestD = d;
      unit = u;
    }
  }
  if (unit) return { x: unit.x, y: unit.y, id: 0 };
  const size = m.state.tiles.w;
  let pick = -1;
  let pickAt = Infinity;
  bestD = Infinity;
  for (let i = 0; i < m.ai.sweep.length; i++) {
    const at = m.ai.sweep[i] as number;
    const p = gridPoint(i, size);
    const d = dist2(p.x, p.y, from.x, from.y);
    if (at < pickAt || (at === pickAt && d < bestD)) {
      pickAt = at;
      bestD = d;
      pick = i;
    }
  }
  if (pick < 0) return null;
  const p = gridPoint(pick, size);
  return { x: p.x, y: p.y, id: 0 };
}

/**
 * Is the target gone: a known building that is no longer remembered; for a search point, as soon as a building is known, or when
 * the point is in sight, a unit stands near it, or the wave has stopped moving (the point may be unreachable). A search point that
 * was given up on is marked as visited so the next search goes elsewhere.
 */
function targetDone(m: Mind, t: NonNullable<Group['target']>, units: readonly Entity[]): boolean {
  if (t.id > 0) return !m.ai.known.some((k) => k.id === t.id);
  if (m.ai.known.length > 0) return true;
  const i = nearestGrid(m, t);
  const seen = m.ai.sweep.length > 0 && m.state.tick - (m.ai.sweep[i] ?? -1) < m.prm.interval * 2;
  // within sight of the point (the smallest sight range is 4 tiles): arriving 'near' it from 8 tiles away left idle workers unseen
  const near = units.some((u) => within(u, t, 4));
  const idle = units.length > 0 && units.every((u) => u.orders.length === 0);
  if (seen || near || idle) {
    if (m.ai.sweep.length > i) m.ai.sweep[i] = m.tick;
    return true;
  }
  return false;
}

function nearestGrid(m: Mind, t: { x: number; y: number }): number {
  const size = m.state.tiles.w;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < m.ai.sweep.length; i++) {
    const p = gridPoint(i, size);
    const d = dist2(p.x, p.y, t.x, t.y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ----------------------------------------------------------------------------------------------------------------- orders

/** Orders the idle or off-course units of `units` to attack-move to the target. Contact is required (the AI has seen an enemy). */
function marchTo(m: Mind, units: readonly Entity[], x: number, y: number, force: boolean): void {
  if (m.ai.contact < 0) return;
  const ids = units.filter((u) => !engaged(u) && (force || !marching(u, x, y, MARCH_TOL))).map((u) => u.id);
  if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'attack-move', ids: slice, x, y, queue: false, formation: true }));
}

function goHome(m: Mind, units: readonly Entity[], g: { x: number; y: number }): void {
  const ids = units
    .filter((u) => {
      const o = u.orders[0];
      return !(o && o.type === 'move' && within(o, g, 6));
    })
    .map((u) => u.id);
  if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'move', ids: slice, x: g.x, y: g.y, queue: false, formation: true }));
}

/** Value of the enemy near a point, as far as the AI can see it: armed units and armed buildings (towers). */
function enemyNear(m: Mind, p: { x: number; y: number }, tiles: number): number {
  let v = 0;
  for (const e of m.view.seen) if (isThreat(m.rx, e) && within(e, p, tiles)) v += fightValue(m.rx, e) * (e.kind === 'building' ? 2 : 1);
  return v;
}

// ----------------------------------------------------------------------------------------------------------------- defence

interface Threat {
  value: number;
  at: { x: number; y: number };
  units: Entity[];
}

/**
 * Hostile units in sight within reach of an own building. A lone enemy worker (a scout) only counts when it is inside the base,
 * so one scout does not pull the whole army out of position.
 */
function homeThreat(m: Mind): Threat | null {
  const near: Entity[] = [];
  for (const e of m.view.seenUnits) {
    const reach = e.role === 'worker' ? 6 : DEFEND_R;
    if (m.view.buildings.some((b) => within(e, b, reach))) near.push(e);
  }
  if (near.length === 0) return null;
  // the point to defend: the enemy unit closest to the town hall
  let first = near[0] as Entity;
  for (const e of near) if (dist2(e.x, e.y, m.view.home.x, m.view.home.y) < dist2(first.x, first.y, m.view.home.x, m.view.home.y)) first = e;
  return { value: sumValue(m, near), at: { x: first.x, y: first.y }, units: near };
}

function defend(m: Mind, t: Threat, home: Entity[]): void {
  const g = m.ai.army;
  let defenders = home.slice();
  // bring the wave back when the base is in real danger (hard)
  if (g.mode === 'attack' && m.prm.recall === 1 && t.value * 2 > sumValue(m, defenders) && alive(m, g.ids).length > 0) {
    const back = alive(m, g.ids);
    defenders = defenders.concat(back);
    g.ids = [];
    g.mode = 'defend';
    g.since = m.tick;
  }
  if (defenders.length > 0) {
    // attack-move needs contact; a threat in sight is contact
    marchTo(m, defenders, t.at.x, t.at.y, false);
    return;
  }
  // no army at home: a small raid is met by the workers (normal and hard); a large one is not
  if (m.prm.pullWorkers === 1 && t.value <= 60 * Math.max(2, m.view.workers.length / 2)) {
    const count = Math.min(8, 2 * t.units.length + 1);
    const pull = m.view.workers
      .filter((w) => w.orders[0]?.type !== 'build' && w.id !== m.ai.scout.id && !engaged(w))
      .sort((a, b) => dist2(a.x, a.y, t.at.x, t.at.y) - dist2(b.x, b.y, t.at.x, t.at.y) || a.id - b.id)
      .slice(0, count);
    const ids = pull.filter((w) => !marching(w, t.at.x, t.at.y, MARCH_TOL)).map((w) => w.id);
    if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'attack-move', ids: slice, x: t.at.x, y: t.at.y, queue: false, formation: false }));
  }
}

// ------------------------------------------------------------------------------------------------------------------ waves

/**
 * Army value a wave needs. It grows with every wave. An AI that has been unable to launch for a long time (its economy is dead, or
 * the enemy sits still) grows bolder: the need shrinks by one percent per 20 ticks after 3,000 ticks, down to 40 percent.
 */
function waveNeeded(m: Mind): number {
  const want = Math.min(m.prm.waveMax, m.prm.waveBase + m.prm.waveStep * m.ai.army.wave);
  const bold = Math.max(40, 100 - Math.max(0, Math.trunc((m.tick - m.ai.army.holdUntil - 3000) / 20)));
  return Math.max(MIN_WAVE, Math.trunc((want * bold) / 100));
}

function launch(m: Mind, home: Entity[], from: { x: number; y: number }): void {
  const g = m.ai.army;
  const target = chooseTarget(m, from);
  if (!target) return;
  // the weakest units stay as the guard of the base
  const sorted = home.slice().sort((a, b) => fightValue(m.rx, a) - fightValue(m.rx, b) || a.id - b.id);
  let guard = Math.trunc((sumValue(m, home) * m.prm.guardPct) / 100);
  const go: Entity[] = [];
  for (const u of sorted) {
    const v = fightValue(m.rx, u);
    if (guard >= v) guard -= v;
    else go.push(u);
  }
  if (go.length === 0) return;
  g.mode = 'attack';
  g.since = m.tick;
  g.wave++;
  g.ids = go.map((u) => u.id).sort((a, b) => a - b);
  g.target = target;
  g.value = sumValue(m, go);
  marchTo(m, go, target.x, target.y, true);
}

function runWave(m: Mind, free: Entity[], gather: { x: number; y: number }): void {
  const g = m.ai.army;
  const attackers = alive(m, g.ids);
  const set = new Set(attackers.map((u) => u.id));
  const home = free.filter((u) => !set.has(u.id));
  if (g.mode === 'attack' || g.mode === 'defend') g.ids = attackers.map((u) => u.id);
  if (g.mode === 'defend' && m.tick - g.since > 20) {
    g.mode = 'gather';
    g.holdUntil = m.tick + 100;
  }

  if (g.mode === 'gather') {
    if (m.ai.contact < 0 || m.tick < g.holdUntil || home.length === 0) return;
    const value = sumValue(m, home);
    const est = enemyEstimate(m.ai, m.tick);
    if (value >= waveNeeded(m) && value * 100 >= est * m.prm.launchPct) launch(m, home, gather);
    return;
  }

  if (g.mode === 'retreat') {
    const left = attackers.filter((u) => !within(u, gather, 8));
    if (left.length === 0 || m.tick - g.since > 500) {
      g.mode = 'gather';
      g.ids = [];
      g.holdUntil = m.tick + 300;
    } else goHome(m, left, gather);
    return;
  }

  if (g.mode !== 'attack') return;
  if (attackers.length === 0) {
    g.mode = 'gather';
    g.holdUntil = m.tick + 300;
    g.target = null;
    return;
  }
  const front = centroid(attackers);
  const ours = sumValue(m, around(attackers, front, FRONT_R));
  const theirs = enemyNear(m, front, FRONT_R);
  if (m.prm.retreatBelowPct > 0 && theirs > 0 && ours * 100 < theirs * m.prm.retreatBelowPct) {
    g.mode = 'retreat';
    g.since = m.tick;
    goHome(m, attackers, gather);
    return;
  }
  // next target when this one is gone
  if (!g.target || targetDone(m, g.target, attackers)) {
    const next = chooseTarget(m, front, g.target?.id);
    if (!next) {
      g.mode = 'gather';
      g.ids = [];
      g.holdUntil = m.tick + 100;
      return;
    }
    g.target = next;
    marchTo(m, attackers, next.x, next.y, true);
  } else marchTo(m, attackers, g.target.x, g.target.y, false);

  // reinforcements: a group at home that is worth a fifth of the wave joins it
  if (home.length > 0 && sumValue(m, home) * 5 >= g.value && g.target) {
    g.ids = g.ids.concat(home.map((u) => u.id)).sort((a, b) => a - b);
    marchTo(m, home, g.target.x, g.target.y, true);
  }
  if (m.prm.focus === 1) focusFire(m, attackers, front);
}

/** Ranged units, siege and casters shoot the most dangerous unit near the front first. */
function focusFire(m: Mind, attackers: readonly Entity[], front: { x: number; y: number }): void {
  const g = m.ai.army;
  if (m.tick - g.focusAt < 30 || m.budget < 2) return;
  const rank = (e: Entity): number => (e.role === 'caster' ? 5 : e.role === 'siege' ? 4 : e.role === 'ranged' ? 3 : e.role === 'melee' ? 2 : e.role === 'air' ? 2 : 1);
  let best: Entity | undefined;
  for (const e of m.view.seenUnits) {
    if (!within(e, front, 9) || !isThreat(m.rx, e) || !canTarget(m.state, m.me, e, m.tick)) continue;
    if (!best || rank(e) > rank(best) || (rank(e) === rank(best) && (e.hp < best.hp || (e.hp === best.hp && e.id < best.id)))) best = e;
  }
  if (!best) return;
  const target = best;
  const shooters = attackers.filter((u) => {
    if (u.role === 'melee' || u.orders[0]?.type === 'cast') return false;
    const a = attackOf(m.rx, u);
    return a !== null && hitsLayer(a, target) && within(u, target, a.rangeTiles + 5) && !(u.orders[0]?.type === 'attack' && u.orders[0].target === target.id);
  });
  if (shooters.length === 0) return;
  g.focusAt = m.tick;
  issueIds(m, shooters.slice(0, 24).map((u) => u.id), (slice) => ({ type: 'attack', ids: slice, target: target.id, queue: false }));
}

// ---------------------------------------------------------------------------------------------------------------- harassment

/** The small fast squad that goes for the enemy workers: it waits for `harassSize` units of the harass role, then raids and falls back when outgunned. */
function runHarass(m: Mind, free: Entity[], gather: { x: number; y: number }): void {
  const h = m.ai.harass;
  const squad = alive(m, h.ids);
  h.ids = squad.map((u) => u.id);
  if (h.mode === 'gather' || h.mode === 'defend') {
    if (m.prm.harass !== 1 || m.ai.contact < 0 || m.tick < h.holdUntil) return;
    const set = new Set(m.ai.army.ids);
    const pool = free.filter((u) => u.role === m.order.harass && !set.has(u.id));
    if (pool.length < m.prm.harassSize) return;
    const hall = m.ai.known.find((k) => m.rx.buildings.get(k.def)?.role === 'town-hall') ?? m.ai.known[0];
    if (!hall) return;
    h.ids = pool.map((u) => u.id).sort((a, b) => a - b);
    h.mode = 'attack';
    h.since = m.tick;
    h.wave++;
    h.target = { x: hall.x * TILE + 500, y: hall.y * TILE + 500, id: hall.id };
    h.value = sumValue(m, pool);
    marchTo(m, pool, h.target.x, h.target.y, true);
    return;
  }
  if (h.mode === 'retreat') {
    const left = squad.filter((u) => !within(u, gather, 8));
    if (left.length === 0 || m.tick - h.since > 500) {
      h.mode = 'gather';
      h.ids = [];
      h.holdUntil = m.tick + 900;
    } else goHome(m, left, gather);
    return;
  }
  if (squad.length === 0) {
    h.mode = 'gather';
    h.holdUntil = m.tick + 900;
    return;
  }
  const at = centroid(squad);
  const ours = sumValue(m, squad);
  const theirs = enemyNear(m, at, 10);
  if (ours * 2 < h.value || (theirs > 0 && ours * 100 < theirs * 110)) {
    h.mode = 'retreat';
    h.since = m.tick;
    goHome(m, squad, gather);
    return;
  }
  const hall = m.ai.known.find((k) => k.id === h.target?.id);
  if (!hall) {
    const next = m.ai.known.find((k) => m.rx.buildings.get(k.def)?.role === 'town-hall');
    if (!next) {
      h.mode = 'retreat';
      h.since = m.tick;
      return;
    }
    h.target = { x: next.x * TILE + 500, y: next.y * TILE + 500, id: next.id };
  }
  const t = h.target as NonNullable<Group['target']>;
  // workers in sight are the targets; otherwise attack-move to the town hall
  const workers = m.view.seenUnits.filter((e) => e.role === 'worker' && within(e, at, 12));
  const w = workers.sort((a, b) => dist2(a.x, a.y, at.x, at.y) - dist2(b.x, b.y, at.x, at.y) || a.id - b.id)[0];
  if (w && m.tick % 20 < m.prm.interval && canTarget(m.state, m.me, w, m.tick)) {
    const ids = squad.filter((u) => !(u.orders[0]?.type === 'attack' && u.orders[0].target === w.id)).map((u) => u.id);
    if (ids.length > 0) issueIds(m, ids, (slice) => ({ type: 'attack', ids: slice, target: w.id, queue: false }));
  } else marchTo(m, squad, t.x, t.y, false);
}

// --------------------------------------------------------------------------------------------------------------------- run

export function runArmy(m: Mind): void {
  const gather = gatherPoint(m);
  setRally(m, gather);
  const free = freeUnits(m);
  const threat = homeThreat(m);
  const set = new Set(m.ai.army.ids);
  const home = free.filter((u) => !set.has(u.id) && !m.ai.harass.ids.includes(u.id));
  if (threat) defend(m, threat, home);
  runWave(m, free, gather);
  runHarass(m, free, gather);
  // units idle away from the gather point and not in a squad walk back
  if (!threat) {
    const squad = new Set([...m.ai.army.ids, ...m.ai.harass.ids, ...(m.ai.ferry?.ids ?? [])]);
    const stray = free.filter((u) => !squad.has(u.id) && u.orders.length === 0 && !within(u, gather, 10));
    if (stray.length > 0) goHome(m, stray.slice(0, 40), gather);
  }
}
