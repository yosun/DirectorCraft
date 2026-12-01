import type { BuildingRole } from '../ruleset';
import type { SystemContext } from './context';
import { emit } from './entities';
import { setExt } from './hooks';
import { ruleParams } from './params';
import type { Entity } from './state';

/**
 * Victory and defeat. A player is eliminated when it has no building of the elimination set (`ELIMINATION_ROLES`, sites
 * included) and, in 'both' mode, no unit either (summons do not count). A player is only judged once it has owned a set
 * building (`ext.vic.armed`), so a test field of loose units is not "defeated" on the first tick.
 *
 * The game ends when everyone still alive is on one team, or nobody is (a draw). It needs at least two teams at the start.
 * The result goes to `state.gameOver` (winners, team, reason, tick) and `state.match`; after that every rules system returns at
 * once and the engine only answers commands with `match-ended`.
 */

export const ELIMINATION_ROLES: readonly BuildingRole[] = ['town-hall', 'supply', 'production', 'tech', 'air-field', 'shipyard'];

export function victorySystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended') return;
  const mode = ruleParams(rx.ruleset).elimination;
  const n = state.players.length;
  const sets = new Array<number>(n).fill(0);
  const units = new Array<number>(n).fill(0);
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.owner < 0 || e.owner >= n || e.hp <= 0) continue;
    if (e.kind === 'unit') {
      if (e.data.summoned !== 1) units[e.owner] = (units[e.owner] as number) + 1;
    } else if (e.kind === 'building' && (ELIMINATION_ROLES as readonly string[]).includes(e.role)) sets[e.owner] = (sets[e.owner] as number) + 1;
  }
  const vic = state.ext.vic as { armed?: number[] } | undefined;
  const armed = vic?.armed ?? [];
  let armedNow = armed;
  for (let p = 0; p < n; p++) if ((sets[p] as number) > 0 && !armedNow.includes(p)) armedNow = [...armedNow, p].sort((a, b) => a - b);
  if (armedNow !== armed) setExt(state, 'vic', { armed: armedNow });

  for (const p of state.players) {
    if (!p.alive || !armedNow.includes(p.id)) continue;
    const out = mode === 'both' ? sets[p.id] === 0 && units[p.id] === 0 : sets[p.id] === 0;
    if (!out) continue;
    p.alive = false;
    const start = state.map.starts[p.id];
    emit(state, { type: 'alert', tick, owner: p.id, alert: 'defeated', x: (start?.x ?? 0) * 1000, y: (start?.y ?? 0) * 1000 });
  }

  if (new Set(state.players.map((p) => p.team)).size < 2) return;
  const alive = state.players.filter((p) => p.alive);
  if (new Set(alive.map((p) => p.team)).size > 1) return;
  const team = alive[0]?.team ?? -1;
  state.gameOver = { winners: alive.map((p) => p.id), winnerTeam: team, reason: alive.length === 0 ? 'draw' : 'elimination', tick };
  state.match = { status: 'ended', winnerTeam: team, endedTick: tick };
  emit(state, { type: 'match', tick, status: 'ended', winnerTeam: team });
}
