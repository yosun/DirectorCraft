import type { UnitDef } from '../ruleset';
import { TILE, dist2, fdiv } from '../sim/fixed';
import { inPowerField, needsPower } from '../sim/hooks';
import { footprintOrigin } from '../sim/map';
import type { Entity } from '../sim/state';
import { addCost, anchorOf } from './economy';
import type { Gate, MixEntry, Step } from './buildorders';
import { held, hold, issue, type Mind } from './mind';
import { findSpot, noteBuilt, pickBuilder, place, type PlaceResult } from './placement';
import { SPOT_DEFAULT } from './placement';

/**
 * Production manager: walks the build order, trains the army by composition, researches upgrades and gets abandoned
 * construction sites finished. Spending order inside a decision is plan step first (its cost is held back when it cannot be paid
 * yet), then the army with what is left.
 */

/** Are the prerequisites (finished buildings and upgrades of the AI) met. */
export function meets(m: Mind, requires: readonly string[]): boolean {
  const p = m.state.players[m.me];
  for (const r of requires) {
    if (m.rx.buildings.has(r)) {
      if ((m.view.done.get(r) ?? 0) === 0) return false;
    } else if (!p || !p.upgrades.includes(r)) return false;
  }
  return true;
}

export const armyCount = (m: Mind): number => m.view.army.length + m.view.queuedArmy;

function gateOpen(m: Mind, g: Gate | undefined): boolean {
  if (!g) return true;
  if (g.w !== undefined && m.view.workers.length < g.w) return false;
  if (g.a !== undefined && armyCount(m) < g.a) return false;
  if (g.b !== undefined && m.view.halls.length < g.b) return false;
  if (g.r !== undefined && (m.state.players[m.me]?.resources[m.rx.ruleset.resources[0]?.id ?? ''] ?? 0) < g.r) return false;
  if (g.t !== undefined && m.tick < Math.trunc((g.t * m.state.ticksPerSecond * m.prm.planDelayPct) / 100)) return false;
  return true;
}

/** The tile a tower of a town hall stands near: a few tiles toward the middle of the map, where an attack comes from. */
function towerAnchor(m: Mind, hall: Entity): { x: number; y: number } {
  const hx = fdiv(hall.x, TILE);
  const hy = fdiv(hall.y, TILE);
  const mid = fdiv(m.state.tiles.w, 2);
  return { x: hx + Math.sign(mid - hx) * 6, y: hy + Math.sign(mid - hy) * 6 };
}

/** Anchor for a building of this definition: near a power source when it needs power, else near the town hall. */
function anchorFor(m: Mind, defId: string): { x: number; y: number; ring: number } {
  const base = anchorOf(m);
  if (needsPower(m.rx, defId)) {
    const hook = m.rx.ruleset.hooks.find((h) => h.kind === 'power-shields');
    const src = hook && hook.kind === 'power-shields' ? m.view.buildings.filter((b) => b.defId === hook.powerSource && b.construction === null) : [];
    const near = src.sort((a, b) => dist2(a.x, a.y, m.view.home.x, m.view.home.y) - dist2(b.x, b.y, m.view.home.x, m.view.home.y) || a.id - b.id)[0];
    if (near) return { x: fdiv(near.x, TILE), y: fdiv(near.y, TILE), ring: 7 };
  }
  return { ...base, ring: 16 };
}

type StepResult = 'done' | 'ok' | 'blocked' | 'skip';

function fromPlace(m: Mind, r: PlaceResult, cost: Readonly<Record<string, number>>): StepResult {
  if (r === 'ok') return 'ok';
  if (r === 'afford') {
    m.reserve = addCost(m.reserve, cost);
    return 'blocked';
  }
  return 'skip';
}

function buildStep(m: Mind, defId: string, n: number): StepResult {
  const def = m.rx.buildings.get(defId);
  if (!def) return 'skip';
  const want = def.role === 'production' ? Math.min(n, m.prm.prodMax) : n;
  if ((m.view.have.get(defId) ?? 0) >= want) return 'done';
  if (!meets(m, def.requires)) return 'skip';
  const a = anchorFor(m, defId);
  return fromPlace(m, place(m, defId, a.x, a.y, { ...SPOT_DEFAULT, maxRing: a.ring }), def.cost);
}

function towerStep(m: Mind, perBase: number): StepResult {
  const defId = m.roles['defence-tower'];
  const def = defId ? m.rx.buildings.get(defId) : undefined;
  if (!def || !defId) return 'skip';
  const halls = m.view.halls;
  const want = Math.min(perBase, m.prm.towersPerBase) * halls.length;
  const have = m.view.have.get(defId) ?? 0;
  if (have >= want) return 'done';
  if (!meets(m, def.requires)) return 'skip';
  const hall = halls[have % Math.max(1, halls.length)];
  if (!hall) return 'skip';
  const a = towerAnchor(m, hall);
  const power = needsPower(m.rx, defId) ? anchorFor(m, defId) : null;
  return fromPlace(m, place(m, defId, power ? power.x : a.x, power ? power.y : a.y, { ...SPOT_DEFAULT, minRing: 0, maxRing: power ? power.ring : 7 }), def.cost);
}

/** Extractors: one on a free vent near each town hall. The build order's resource has to be one the faction can drop off. */
export function gasStep(m: Mind, perBase: number): StepResult {
  const defId = m.roles['extractor'];
  const def = defId ? m.rx.buildings.get(defId) : undefined;
  if (!def || !defId) return 'skip';
  const want = perBase * m.view.halls.length;
  if ((m.view.have.get(defId) ?? 0) >= want) return 'done';
  if (!meets(m, def.requires) || held(m, 'pl:gas')) return 'skip';
  const taken = new Set<number>();
  for (const b of m.view.buildings) if (b.role === 'extractor') taken.add(footprintOrigin(b).ty * 4096 + footprintOrigin(b).tx);
  let best: Entity | undefined;
  let bestD = Infinity;
  for (const n of m.view.nodes) {
    if (n.role !== 'node-vent' || !n.node || n.node.amount <= 0 || !def.dropOff.includes(n.node.resource)) continue;
    const o = footprintOrigin(n);
    if (taken.has(o.ty * 4096 + o.tx)) continue;
    for (const h of m.view.halls) {
      const d = dist2(h.x, h.y, n.x, n.y);
      if (d <= 14 * 14 * TILE * TILE && d < bestD) {
        bestD = d;
        best = n;
      }
    }
  }
  if (!best) return 'skip';
  if (!affordable(m, def.cost)) {
    m.reserve = addCost(m.reserve, def.cost);
    return 'blocked';
  }
  const builder = pickBuilder(m, def, best.x, best.y);
  if (!builder) return 'skip';
  const o = footprintOrigin(best);
  if (issue(m, { type: 'build', ids: [builder.id], def: defId, tx: o.tx, ty: o.ty, queue: false }) !== null) {
    hold(m, 'pl:gas', 100);
    return 'skip';
  }
  noteBuilt(m, defId);
  return 'ok';
}

/** Live mines that no town hall (own, being built, or known to be the enemy's) stands near, nearest to home first. */
export function expansionNodes(m: Mind): Entity[] {
  const claimed: Array<[number, number]> = [];
  for (const b of m.view.buildings) if (b.role === 'town-hall') claimed.push([b.x, b.y]);
  for (const k of m.ai.known) if (m.rx.buildings.get(k.def)?.role === 'town-hall') claimed.push([k.x * TILE + 500, k.y * TILE + 500]);
  for (const e of m.view.seen) if (e.kind === 'building' && e.role === 'town-hall') claimed.push([e.x, e.y]);
  const out: Entity[] = [];
  for (const n of m.view.nodes) {
    if (n.role !== 'node-mined' || !n.node || n.node.amount < 1000) continue;
    if (claimed.some((c) => dist2(c[0], c[1], n.x, n.y) < 14 * 14 * TILE * TILE)) continue;
    out.push(n);
  }
  return out.sort((a, b) => dist2(a.x, a.y, m.view.home.x, m.view.home.y) - dist2(b.x, b.y, m.view.home.x, m.view.home.y) || a.id - b.id);
}

/** Is there a mine to expand to that has not been given up on for now. */
export const expansionNode = (m: Mind): Entity | undefined => expansionNodes(m).find((n) => !held(m, `ex:${n.id}`));

/** The mines near the town halls are almost used up: expanding cannot wait for more workers. */
export function starving(m: Mind): boolean {
  let left = 0;
  for (const n of m.view.nodes) if (n.role === 'node-mined' && n.node && m.view.halls.some((h) => dist2(h.x, h.y, n.x, n.y) <= 18 * 18 * TILE * TILE)) left += n.node.amount;
  return left < 900;
}

function expandStep(m: Mind, total: number): StepResult {
  const defId = m.roles['town-hall'];
  const def = defId ? m.rx.buildings.get(defId) : undefined;
  if (!def || !defId) return 'skip';
  const have = m.view.have.get(defId) ?? 0;
  if (have >= Math.min(total, m.prm.maxBases)) return 'done';
  // running out of ore is fatal whatever the army: save for the hall now, a small army or not
  const urgent = starving(m);
  // the worker target of a one-mine economy can sit under `expandWorkers`; the AI then expands with all the workers it wants
  if ((m.view.workers.length < Math.min(m.prm.expandWorkers, m.workerWant) && !urgent) || held(m, 'pl:expand')) return 'skip';
  const p = m.state.players[m.me];
  if (!p) return 'skip';
  if (!affordable(m, def.cost)) {
    m.reserve = addCost(m.reserve, def.cost);
    return 'blocked';
  }
  for (const node of expansionNodes(m).filter((n) => !held(m, `ex:${n.id}`)).slice(0, 2)) {
    const builder = pickBuilder(m, def, node.x, node.y);
    if (!builder) return 'skip';
    const spot = findSpot(m, def, fdiv(node.x, TILE), fdiv(node.y, TILE), builder, { minRing: 3, maxRing: 9, pad: 0, keepClear: false });
    if (typeof spot === 'string') {
      // the rules want the ground in sight: walk a worker there, try again when it arrives
      if (spot === 'not-visible' && !held(m, 'exmove')) {
        issue(m, { type: 'move', ids: [builder.id], x: node.x, y: node.y, queue: false, formation: false });
        hold(m, 'exmove', 200);
        m.ai.expand = { node: node.id, worker: builder.id, since: m.tick };
        return 'skip';
      }
      hold(m, `ex:${node.id}`, 900);
      continue;
    }
    if (issue(m, { type: 'build', ids: [builder.id], def: defId, tx: spot.tx, ty: spot.ty, queue: false }) !== null) {
      hold(m, `ex:${node.id}`, 300);
      continue;
    }
    m.ai.expand = null;
    noteBuilt(m, defId);
    return 'ok';
  }
  hold(m, 'pl:expand', 30);
  return 'skip';
}

/** Walks the build order. Returns after the first open step that could not be paid for (its cost is reserved). */
export function runPlan(m: Mind): void {
  for (const s of m.order.steps as readonly Step[]) {
    if (m.budget <= 0) return;
    // an expansion also opens when the mines in use are nearly empty
    if (!gateOpen(m, s.g) && !('x' in s && starving(m))) continue;
    let r: StepResult;
    if ('b' in s) r = buildStep(m, s.b, s.n);
    else if ('x' in s) r = expandStep(m, s.x);
    else if ('tw' in s) r = towerStep(m, s.tw);
    else r = gasStep(m, s.gas);
    if (r === 'blocked') break;
  }
  // an economy that has earned nothing for a minute cannot save up: spend on the army instead of waiting for the price
  if (m.tick - m.ai.econ.incomeAt > 600) m.reserve = {};
}

// ---------------------------------------------------------------------------------------------------------------- army

export const affordable = (m: Mind, cost: Readonly<Record<string, number>>): boolean => {
  const p = m.state.players[m.me];
  if (!p) return false;
  for (const r in cost) if ((p.resources[r] ?? 0) - (m.reserve[r] ?? 0) < (cost[r] as number)) return false;
  return true;
};

interface Candidate {
  entry: MixEntry;
  unit: UnitDef;
}

/** Trains army units: for each free production building the role furthest below its share of the target composition. */
export function trainArmy(m: Mind): void {
  const p = m.state.players[m.me];
  if (!p) return;
  const cands: Candidate[] = [];
  for (const entry of m.order.mix) {
    const id = m.roles[entry.role];
    const unit = id ? m.rx.units.get(id) : undefined;
    if (!unit || entry.w <= 0 || !meets(m, unit.requires)) continue;
    if (entry.max !== undefined && (m.view.unitsBy.get(unit.id) ?? 0) >= entry.max) continue;
    cands.push({ entry, unit });
  }
  if (cands.length === 0) return;
  let queuedSup = 0;
  for (const b of m.view.buildings) for (const q of b.queue) if (q.kind === 'train') queuedSup += m.rx.units.get(q.def)?.supply ?? 0;
  for (const b of m.view.buildings) {
    if (m.budget <= 0) return;
    if (b.construction !== null || b.queue.length >= m.prm.queueDepth || b.data.stall !== undefined) continue;
    const bd = m.rx.buildings.get(b.defId);
    if (!bd || bd.role === 'town-hall') continue;
    // a building outside every power field cannot train (its spire fell): wait for the power to come back instead of being refused
    if (needsPower(m.rx, b.defId) && !inPowerField(m.state, m.rx, m.me, b.x, b.y)) continue;
    const here = cands.filter((c) => bd.produces.includes(c.unit.id));
    if (here.length === 0) continue;
    // deficit of a role: its weight share of (units + 1) minus the units it has
    const total = cands.reduce((s, c) => s + (m.view.unitsBy.get(c.unit.id) ?? 0), 0);
    const wsum = cands.reduce((s, c) => s + c.entry.w, 0);
    let pick: Candidate | undefined;
    let pickScore = -Infinity;
    for (const c of here) {
      const score = c.entry.w * (total + 1) - (m.view.unitsBy.get(c.unit.id) ?? 0) * wsum;
      if (score > pickScore && affordable(m, c.unit.cost)) {
        pickScore = score;
        pick = c;
      }
    }
    if (!pick) continue;
    if (p.supply.used + queuedSup + pick.unit.supply > p.supply.cap) return;
    if (issue(m, { type: 'train', building: b.id, def: pick.unit.id }) === null) {
      queuedSup += pick.unit.supply;
      m.view.unitsBy.set(pick.unit.id, (m.view.unitsBy.get(pick.unit.id) ?? 0) + 1);
      m.view.queuedArmy++;
    }
  }
}

/** Researches the next upgrade of the build order at an idle tech building. */
export function research(m: Mind): void {
  if (m.prm.research === 0) return;
  const p = m.state.players[m.me];
  if (!p) return;
  const queuedUps = new Set<string>();
  for (const b of m.view.buildings) for (const q of b.queue) if (q.kind === 'research') queuedUps.add(q.def);
  for (const up of m.order.upgrades) {
    if (m.budget <= 0) return;
    if (p.upgrades.includes(up) || queuedUps.has(up)) continue;
    const def = m.rx.ruleset.upgrades.find((u) => u.id === up);
    if (!def || !meets(m, def.requires)) continue;
    const lab = m.view.buildings.find((b) => b.defId === def.researchedAt && b.construction === null && b.queue.length === 0 && b.data.stall === undefined);
    if (!lab) continue;
    if (!affordable(m, def.cost)) {
      if (armyCount(m) >= 8) m.reserve = addCost(m.reserve, def.cost);
      return;
    }
    if (armyCount(m) < 8) return;
    // leave the price of one more supply building in the stock: supply is what an exhausted resource starves first
    const sup = m.rx.buildings.get(m.roles['supply'] ?? '');
    if (sup) for (const r in sup.cost) if ((p.resources[r] ?? 0) - (def.cost[r] ?? 0) < (sup.cost[r] as number)) return;
    issue(m, { type: 'research', building: lab.id, upgrade: up });
    return;
  }
}

/** A construction site whose builder died or left is handed to a worker again. */
export function rescueSites(m: Mind): void {
  for (const s of m.view.sites) {
    if (m.budget <= 0) return;
    if (s.data.auto === 1) continue;
    const last = typeof s.data.bt === 'number' ? s.data.bt : s.bornTick;
    if (m.tick - last < 150 || held(m, `rs:${s.id}`)) continue;
    const def = m.rx.buildings.get(s.defId);
    if (!def) continue;
    const w = pickBuilder(m, def, s.x, s.y);
    hold(m, `rs:${s.id}`, 200);
    if (w) issue(m, { type: 'repair', ids: [w.id], target: s.id, queue: false });
  }
}
