import { DIRS, TILE, dist2, fdiv } from '../sim/fixed';
import { isTileExplored, isTileVisible } from '../sim/fog';
import { isEnemy } from '../sim/production-util';
import type { Entity } from '../sim/state';
import { issue, type Mind } from './mind';
import { armyCount, expansionNode, starving } from './production';
import { gridPoint } from './util';

/**
 * Scouting and exploring. The AI learns where the enemy is only by sending a unit to the enemy start positions (the lobby shows
 * them; what stands there is hidden until seen), and it learns where its expansions can go only by exploring. The search grid
 * records when each point was last in sight; the army uses it to look for what is left of the enemy.
 */

/** Marks the search grid points that are in sight now (or have been explored). Every third decision is enough. */
export function updateSweep(m: Mind): void {
  if (m.ai.stats.decisions % 3 !== 0) return;
  const size = m.state.tiles.w;
  for (let i = 0; i < m.ai.sweep.length; i++) {
    const p = gridPoint(i, size);
    const tx = fdiv(p.x, TILE);
    const ty = fdiv(p.y, TILE);
    if (m.ai.cheat.fog || isTileVisible(m.state, m.me, tx, ty)) m.ai.sweep[i] = m.tick;
    else if ((m.ai.sweep[i] as number) < 0 && isTileExplored(m.state, m.me, tx, ty)) m.ai.sweep[i] = 0;
  }
}

const aliveUnit = (m: Mind, id: number): Entity | undefined => {
  const e = id > 0 ? m.state.entities[id] : undefined;
  return e && e.kind === 'unit' && e.owner === m.me && e.hp > 0 ? e : undefined;
};

/** The unit to send: an army unit that is not in a squad (fastest first), else a worker that carries nothing. */
function pickScout(m: Mind): Entity | undefined {
  const squad = new Set([...m.ai.army.ids, ...m.ai.harass.ids]);
  let best: Entity | undefined;
  for (const u of m.view.army) if (!squad.has(u.id) && u.orders[0]?.type !== 'cast' && (!best || u.speed > best.speed)) best = u;
  if (best) return best;
  const mid = fdiv(m.state.tiles.w, 2) * TILE;
  let bd = Infinity;
  for (const w of m.view.workers) {
    if (w.carry || w.orders[0]?.type === 'build' || w.orders[0]?.type === 'repair') continue;
    const d = dist2(w.x, w.y, mid, mid);
    if (d < bd) {
      bd = d;
      best = w;
    }
  }
  return best;
}

/** Points worth exploring near the base: eight compass points around the town hall, then the search grid. */
function explorePoints(m: Mind): Array<{ x: number; y: number }> {
  const size = m.state.tiles.w;
  const out: Array<{ x: number; y: number }> = [];
  const hx = fdiv(m.view.home.x, TILE);
  const hy = fdiv(m.view.home.y, TILE);
  for (const [dx, dy] of DIRS) out.push({ x: Math.min(size - 2, Math.max(1, hx + dx * 11)) * TILE + 500, y: Math.min(size - 2, Math.max(1, hy + dy * 11)) * TILE + 500 });
  for (let i = 0; i < m.ai.sweep.length; i++) if ((m.ai.sweep[i] as number) < 0) out.push(gridPoint(i, size));
  return out;
}

/** The nearest unexplored point within reach of the base, or null. */
function exploreTarget(m: Mind): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bd = Infinity;
  for (const p of explorePoints(m)) {
    if (isTileExplored(m.state, m.me, fdiv(p.x, TILE), fdiv(p.y, TILE))) continue;
    const d = dist2(p.x, p.y, m.view.home.x, m.view.home.y);
    if (d < bd && d < 45 * 45 * TILE * TILE) {
      bd = d;
      best = p;
    }
  }
  return best;
}

/** Does the AI lack nodes of a resource it needs, or a place to expand to, because the ground is unexplored? */
function needExplore(m: Mind): boolean {
  for (const r of m.rx.ruleset.resources) if (r.nodeRole !== 'node-vent' && !m.view.nodes.some((n) => n.node?.resource === r.id)) return true;
  // exploring for an expansion only when one is about to be wanted: the army has started, or the mines are running out
  const hallWanted = m.view.halls.length + m.view.sites.filter((x) => x.role === 'town-hall').length < m.prm.maxBases && (armyCount(m) >= 12 || starving(m));
  return hallWanted && !expansionNode(m);
}

export function runScout(m: Mind): void {
  if (m.prm.scout !== 1 || m.ai.cheat.fog) return;
  const s = m.ai.scout;
  let unit = aliveUnit(m, s.id);
  if (!unit && s.id > 0) {
    s.id = 0;
    m.ai.wait['scout'] = m.tick + 600;
  }
  const wantEnemy = m.ai.contact < 0 && m.tick >= m.prm.scoutAtSec * m.state.ticksPerSecond;
  const wantExplore = needExplore(m) && exploreTarget(m) !== null;
  let fresh = false;
  if (!unit) {
    if ((!wantEnemy && !wantExplore) || (m.ai.wait['scout'] ?? 0) > m.tick || m.budget <= 0) return;
    unit = pickScout(m);
    if (!unit) return;
    s.id = unit.id;
    s.leg = 0;
    fresh = true;
  }
  if (!fresh && unit.orders.length > 0) {
    // a scout that has been walking for 1,500 ticks is stuck (a blocked point, a far corner): send it home and free the job
    if (m.tick > (m.ai.wait['scout:until'] ?? 0) && m.budget > 0) {
      issue(m, { type: 'move', ids: [unit.id], x: m.view.home.x, y: m.view.home.y, queue: false, formation: false });
      s.id = 0;
      m.ai.wait['scout'] = m.tick + 300;
    }
    return;
  }
  m.ai.wait['scout:until'] = m.tick + 1500;
  // the unit is idle: give it the next job
  if (wantEnemy) {
    const starts: Array<[number, number]> = [];
    for (const p of m.state.players) if (p.id !== m.me && isEnemy(m.state, m.me, p.id)) {
      const st = m.state.map.starts[p.id];
      if (st) starts.push([st.x * TILE + 500, st.y * TILE + 500]);
    }
    starts.sort((a, b) => dist2(a[0], a[1], m.view.home.x, m.view.home.y) - dist2(b[0], b[1], m.view.home.x, m.view.home.y));
    starts.slice(0, 3).forEach((p, i) => {
      if (m.budget > 0) issue(m, { type: 'move', ids: [unit.id], x: p[0], y: p[1], queue: i > 0, formation: false });
    });
    s.done++;
    return;
  }
  const t = wantExplore ? exploreTarget(m) : null;
  if (t) {
    issue(m, { type: 'move', ids: [unit.id], x: t.x, y: t.y, queue: false, formation: false });
    return;
  }
  // nothing left to do: release the unit (workers go back to work through the economy manager)
  s.id = 0;
  m.ai.wait['scout'] = m.tick + 900;
}
