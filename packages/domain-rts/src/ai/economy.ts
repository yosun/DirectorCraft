import { canAfford } from '../sim/economy';
import { TILE, dist2, fdiv } from '../sim/fixed';
import { larvaeOf } from '../sim/hooks';
import { footprintOrigin } from '../sim/map';
import { ruleParams } from '../sim/params';
import type { Entity } from '../sim/state';
import { held, hold, issue, issueIds, type Mind } from './mind';
import { place } from './placement';
import { SPOT_DEFAULT } from './placement';

/**
 * Economy manager: the income ledger, worker production, harvest assignment and balance between resource types, the rally of the
 * town halls, and supply buildings ahead of the cap.
 */

/** Credits the income since the last decision to the ledger and adds the cheat income, when that flag is on. */
export function trackIncome(m: Mind): void {
  const p = m.state.players[m.me];
  if (!p) return;
  const e = m.ai.econ;
  for (const r in p.resources) {
    const now = p.resources[r] as number;
    const gained = Math.max(0, now - (e.last[r] ?? now));
    e.gathered[r] = (e.gathered[r] ?? 0) + gained;
    if (gained > 0) e.incomeAt = m.tick;
    const pct = m.ai.cheat.incomePct;
    if (pct > 0 && gained > 0) {
      const total = gained * pct + (e.rem[r] ?? 0);
      const bonus = Math.trunc(total / 100);
      e.rem[r] = total - bonus * 100;
      p.resources[r] = now + bonus;
    }
  }
}

/** Remembers the stock after this decision's spending, so the next decision measures income only. */
export function closeLedger(m: Mind): void {
  const p = m.state.players[m.me];
  if (!p) return;
  for (const r in p.resources) m.ai.econ.last[r] = p.resources[r] as number;
}

/** Nodes of a resource within `reach` tiles of a finished town hall (or an own extractor for vents) that still have something. */
interface NodeInfo {
  node: Entity;
  /** Workers the engine lets mine it at once, plus one in line. */
  cap: number;
}

const REACH = 18;
/** Stock of an extractor resource above which its workers are moved to the mines. */
const PILED_VENT = 600;

function reachableNodes(m: Mind): Map<string, NodeInfo[]> {
  const out = new Map<string, NodeInfo[]>();
  const perNode = ruleParams(m.rx.ruleset).gatherersPerNode;
  const extractors = new Set<number>();
  for (const b of m.view.buildings) if (b.role === 'extractor' && b.construction === null) extractors.add(footprintOrigin(b).ty * 4096 + footprintOrigin(b).tx);
  for (const n of m.view.nodes) {
    if (!n.node || n.node.amount <= 0) continue;
    const res = n.node.resource;
    if (n.role === 'node-vent') {
      const o = footprintOrigin(n);
      if (!extractors.has(o.ty * 4096 + o.tx)) continue;
    } else if (!m.view.halls.some((h) => Math.abs(fdiv(h.x - n.x, TILE)) <= REACH && Math.abs(fdiv(h.y - n.y, TILE)) <= REACH)) continue;
    const list = out.get(res) ?? [];
    list.push({ node: n, cap: n.role === 'node-mined' || n.role === 'node-vent' ? perNode + 1 : perNode });
    out.set(res, list);
  }
  return out;
}

/** Oil workers per extractor once a shipyard stands (warships cost oil); 0 for a faction without one. */
const navalOil = (m: Mind): number => {
  const yard = m.roles['shipyard'];
  return m.prm.naval === 1 && yard !== undefined && (m.view.done.get(yard) ?? 0) > 0 ? 2 : 0;
};

/** Desired workers per resource id and the total (builders included). */
function plan(m: Mind, nodes: Map<string, NodeInfo[]>): { want: Map<string, number>; total: number } {
  const want = new Map<string, number>();
  const bases = Math.max(1, m.view.halls.length);
  let total = 2;
  for (const r of m.rx.ruleset.resources) {
    const list = nodes.get(r.id) ?? [];
    const capacity = list.reduce((s, n) => s + n.cap, 0);
    const vent = r.nodeRole === 'node-vent';
    const perBase = vent ? 0 : (m.order.workers[r.id] ?? 3);
    // a vent resource piled up past the point of use is left alone: its workers go back to the mines
    const piled = vent && (m.state.players[m.me]?.resources[r.id] ?? 0) >= PILED_VENT;
    const desired = vent ? (piled ? 0 : Math.min(capacity, list.length * Math.max(m.order.extractorWorkers, navalOil(m)))) : Math.min(capacity, perBase * bases);
    want.set(r.id, desired);
    total += desired;
  }
  return { want, total: Math.min(m.prm.workerCap, total) };
}

/** Workers on each node, from their orders. */
function load(m: Mind): Map<number, number> {
  const n = new Map<number, number>();
  for (const w of m.view.workers) {
    const o = w.orders[0];
    if (o && o.type === 'gather') n.set(o.node, (n.get(o.node) ?? 0) + 1);
  }
  return n;
}

const nodeLoad = (l: Map<number, number>, n: Entity): number => l.get(n.id) ?? 0;

/** The node of a resource a worker at (x, y) should go to: the least crowded below capacity, then the nearest. */
function pickNode(list: readonly NodeInfo[], l: Map<number, number>, x: number, y: number): Entity | undefined {
  let best: Entity | undefined;
  let score = Infinity;
  for (const c of list) {
    const over = Math.max(0, nodeLoad(l, c.node) + 1 - c.cap);
    const s = over * 4_000_000_000 + dist2(x, y, c.node.x, c.node.y);
    if (s < score) {
      score = s;
      best = c.node;
    }
  }
  return best;
}

/** Sends idle workers to work, moves one worker from an over-staffed resource to a short one, and sets the town hall rally. */
export function manageWorkers(m: Mind): void {
  const nodes = reachableNodes(m);
  const { want, total } = plan(m, nodes);
  const l = load(m);
  const have = new Map<string, number>();
  const nodeRes = new Map<number, string>();
  for (const [res, list] of nodes) for (const c of list) nodeRes.set(c.node.id, res);
  for (const [id, n] of l) {
    const res = nodeRes.get(id);
    if (res) have.set(res, (have.get(res) ?? 0) + n);
  }
  const deficit = (res: string): number => (want.get(res) ?? 0) - (have.get(res) ?? 0);
  const order = m.rx.ruleset.resources.map((r) => r.id).filter((r) => (nodes.get(r)?.length ?? 0) > 0);
  const neediest = (): string | undefined => order.slice().sort((a, b) => deficit(b) - deficit(a) || (a < b ? -1 : 1))[0];

  const batches = new Map<number, number[]>();
  for (const w of m.view.workers) {
    if (w.orders.length > 0 || w.construction !== null || w.id === m.ai.scout.id) continue;
    const res = neediest();
    const node = res ? pickNode(nodes.get(res) ?? [], l, w.x, w.y) : undefined;
    if (!res || !node) continue;
    const ids = batches.get(node.id) ?? [];
    ids.push(w.id);
    batches.set(node.id, ids);
    l.set(node.id, nodeLoad(l, node) + 1);
    have.set(res, (have.get(res) ?? 0) + 1);
  }
  for (const [nodeId, ids] of batches) {
    if (m.budget <= 0) break;
    const why = issueIds(m, ids, (slice) => ({ type: 'harvest', ids: slice, node: nodeId, queue: false }));
    if (why !== null) hold(m, `hv:${nodeId}`, 60);
  }

  // one worker per decision from the most over-staffed resource to the neediest
  const need = neediest();
  if (need && deficit(need) > 0 && m.budget > 0 && batches.size === 0) {
    const surplus = order.filter((r) => r !== need && deficit(r) < 0).sort((a, b) => deficit(a) - deficit(b))[0];
    if (surplus) {
      const from = new Set((nodes.get(surplus) ?? []).map((c) => c.node.id));
      const w = m.view.workers.find((x) => !x.carry && x.orders[0]?.type === 'gather' && from.has((x.orders[0] as { node: number }).node));
      const node = w ? pickNode(nodes.get(need) ?? [], l, w.x, w.y) : undefined;
      if (w && node) issue(m, { type: 'harvest', ids: [w.id], node: node.id, queue: false });
    }
  }

  // town halls send new workers to the resource that is short
  const node = need ? pickNode(nodes.get(need) ?? [], l, m.view.home.x, m.view.home.y) : undefined;
  if (node) {
    for (const h of m.view.halls) {
      if (m.budget <= 0) break;
      if (h.rally?.target === node.id) continue;
      issue(m, { type: 'rally', building: h.id, x: node.x, y: node.y, target: node.id });
    }
  }
  m.workerWant = total;
}

/** Trains workers at town halls up to the target. */
export function trainWorkers(m: Mind): void {
  const def = m.roles['worker'];
  if (!def) return;
  const unit = m.rx.units.get(def);
  const p = m.state.players[m.me];
  if (!unit || !p) return;
  let count = m.view.workers.length + m.view.queuedWorkers;
  const target = m.workerWant;
  for (const h of m.view.halls) {
    if (m.budget <= 0 || count >= target) return;
    if (h.queue.length >= m.prm.queueDepth || !canAfford(p, unit.cost) || h.data.stall !== undefined) continue;
    if (larvaeOf(h) < 1 && m.rx.buildings.get(h.defId)?.produces.includes(def) && usesLarva(m, h)) continue;
    if (p.supply.used + queued(m) + unit.supply > p.supply.cap) return;
    if (issue(m, { type: 'train', building: h.id, def }) === null) {
      count++;
      m.view.queuedWorkers++;
    }
  }
}

const usesLarva = (m: Mind, b: Entity): boolean => {
  const hook = m.rx.ruleset.hooks.find((x) => x.kind === 'larva-creep');
  return !!hook && hook.factions.includes(b.faction) && b.defId === hook.spawner;
};

/** Supply of the units waiting in the queues of the AI's own buildings. */
export function queued(m: Mind): number {
  let n = 0;
  for (const b of m.view.buildings) for (const q of b.queue) if (q.kind === 'train') n += m.rx.units.get(q.def)?.supply ?? 0;
  return n;
}

/** Builds a supply building when the free supply, counting what is under construction, falls under the buffer. */
export function manageSupply(m: Mind): void {
  const def = m.roles['supply'];
  const p = m.state.players[m.me];
  if (!def || !p) return;
  const bd = m.rx.buildings.get(def);
  if (!bd) return;
  let incoming = 0;
  let sites = 0;
  for (const s of m.view.sites) {
    incoming += m.rx.buildings.get(s.defId)?.supplyProvided ?? 0;
    if (s.role === 'supply' || s.role === 'town-hall') sites++;
  }
  const cap = m.rx.ruleset.supply.cap;
  if (p.supply.cap + incoming >= cap) return;
  const producers = m.view.buildings.filter((b) => b.construction === null && (m.rx.buildings.get(b.defId)?.produces.length ?? 0) > 0).length;
  const buffer = 3 + 2 * producers;
  const free = p.supply.cap + incoming - p.supply.used - queued(m);
  if (free >= buffer || sites >= (free < 0 ? 2 : 1) || held(m, 'supply')) return;
  const anchor = anchorOf(m);
  const r = place(m, def, anchor.x, anchor.y, { ...SPOT_DEFAULT, minRing: 4, maxRing: 16 });
  if (r === 'afford') {
    m.reserve = addCost(m.reserve, bd.cost);
    hold(m, 'supply', 10);
  } else if (r !== 'ok') hold(m, 'supply', 40);
}

/** Tile the base grows around: the first finished town hall. */
export function anchorOf(m: Mind): { x: number; y: number } {
  return { x: fdiv(m.view.home.x, TILE), y: fdiv(m.view.home.y, TILE) };
}

export const addCost = (res: Record<string, number>, cost: Readonly<Record<string, number>>): Record<string, number> => {
  const out = { ...res };
  for (const k in cost) out[k] = (out[k] ?? 0) + (cost[k] as number);
  return out;
};
