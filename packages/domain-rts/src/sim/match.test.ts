import { describe, expect, it, vi } from 'vitest';
import type { Ruleset } from '../ruleset';
import { findPlacement } from './build';
import { queuedSupply } from './economy';
import { fastForward, hash, restore, runUntil, snapshot, stepInPlace } from './engine';
import { TILE, dist } from './fixed';
import type { CommandsByTick, EngineCommand, EngineState, Entity } from './state';
import { defFor, newGame, rxOf, setStock } from './testkit';

vi.setConfig({ testTimeout: 120_000 });

/**
 * Scripted full matches. Two scripts play each ruleset from the start: a build order (workers harvest, a supply building when the
 * cap is near, a production building, units trained without pause, a wave sent once the army is big enough). The scripts read the
 * state like an AI would and issue ordinary engine commands; the commands are recorded by tick, and the match is then replayed from
 * the log, and again through a snapshot taken in the middle. All of them must end on the same hash and the same result.
 */

interface Plan {
  readonly player: number;
  readonly workers: number;
  readonly army: number;
  readonly attackAt: number;
  readonly produce: boolean;
}

const MAX_TICKS = 14000;

function think(s: EngineState, plan: Plan, out: EngineCommand[]): void {
  const rx = rxOf(s);
  const me = plan.player;
  const mine = Object.values(s.entities).filter((e) => e.owner === me && e.hp > 0);
  const hall = mine.find((e) => e.role === 'town-hall' && e.construction === null);
  if (!hall) return;
  const pl = s.players[me]!;
  const base = { tick: s.tick, player: me };
  const workers = mine.filter((e) => e.role === 'worker');
  const blds = mine.filter((e) => e.kind === 'building');
  const queued = queuedSupply(s, rx, me);

  // economy: idle workers go to the node of the resource the player has least of
  const harvestable = rx.ruleset.resources.filter((r) => r.nodeRole !== 'node-vent' && r.id !== undefined);
  const idle = workers.filter((w) => w.orders.length === 0);
  for (const w of idle) {
    const res = [...harvestable].sort((a, b) => (pl.resources[a.id] as number) - (pl.resources[b.id] as number) || (a.id < b.id ? -1 : 1))[0]!;
    const node = Object.values(s.entities)
      .filter((n) => n.kind === 'resource' && n.node?.resource === res.id)
      .sort((a, b) => dist(w.x, w.y, a.x, a.y) - dist(w.x, w.y, b.x, b.y) || a.id - b.id)[0];
    if (node) out.push({ ...base, type: 'harvest', ids: [w.id], node: node.id, queue: false });
  }

  // building: supply when close to the cap, then a production building, then a second one
  // a site nobody has worked on for a while is given up (the cost comes back) so the build order can go on elsewhere
  const stale = blds.find((b) => b.construction !== null && b.data.auto !== 1 && s.tick - ((b.data.bt as number | undefined) ?? b.bornTick) > 200);
  if (stale) out.push({ ...base, type: 'cancel-build', site: stale.id });
  const buildingNow = blds.some((b) => b.construction !== null);
  const builders = workers.filter((w) => w.orders[0]?.type !== 'build' && w.orders[0]?.type !== 'repair');
  const want = (role: 'supply' | 'production'): string | undefined => {
    const def = defFor(s, me, role);
    const d = rx.buildings.get(def)!;
    return Object.keys(d.cost).every((r) => (pl.resources[r] as number) >= (d.cost[r] as number)) ? def : undefined;
  };
  if (builders.length > 0 && !buildingNow) {
    const supplyDef = defFor(s, me, 'supply');
    const prodDef = defFor(s, me, 'production');
    const prods = blds.filter((b) => b.defId === prodDef);
    const needSupply = pl.supply.used + queued + 3 >= pl.supply.cap;
    const def = needSupply ? want('supply') : prods.length < (plan.produce ? 2 : 0) && blds.some((b) => b.defId === supplyDef && b.construction === null) ? want('production') : undefined;
    if (def) {
      // a worker that is walled in by buildings cannot go anywhere: try the next one
      // sites are spread round the hall on a ring, so the script never packs buildings into a block that walls units in
      const ring: Array<[number, number]> = [[6, 0], [-6, 0], [0, 6], [0, -6], [6, 6], [-6, -6], [6, -6], [-6, 6], [10, 0], [0, 10], [-10, 0], [0, -10]];
      search: for (const builder of builders) {
        for (let k = 0; k < ring.length; k++) {
          const [ox, oy] = ring[(blds.length + k) % ring.length] as [number, number];
          const spot = findPlacement(s, rx, me, def, Math.floor(hall.x / TILE) + ox, Math.floor(hall.y / TILE) + oy, 3, { builder: builder.id });
          if (spot) {
            out.push({ ...base, type: 'build', ids: [builder.id], def, tx: spot.tx, ty: spot.ty, queue: false });
            break search;
          }
        }
      }
    }
  }

  // production: workers at the hall, fighters at production buildings
  const workerDef = defFor(s, me, 'worker');
  if (workers.length + hall.queue.length < plan.workers) out.push({ ...base, type: 'train', building: hall.id, def: workerDef });
  const prodDef = defFor(s, me, 'production');
  const army = mine.filter((e) => e.kind === 'unit' && e.role !== 'worker');
  for (const b of blds.filter((x) => x.defId === prodDef && x.construction === null)) {
    if (b.queue.length < 2) out.push({ ...base, type: 'train', building: b.id, def: defFor(s, me, (army.length + b.id) % 3 === 0 ? 'ranged' : 'melee') });
    if (!b.rally) out.push({ ...base, type: 'rally', building: b.id, x: hall.x + 5000, y: hall.y + 5000, target: 0 });
  }

  // attack: once the army is big enough and the time has come, keep sending idle fighters at the nearest enemy building
  if (s.tick >= plan.attackAt && army.length >= plan.army) {
    const foes = Object.values(s.entities).filter((e) => e.kind === 'building' && e.owner >= 0 && s.players[e.owner]!.team !== s.players[me]!.team && e.hp > 0);
    const target = foes.sort((a, b) => dist(hall.x, hall.y, a.x, a.y) - dist(hall.x, hall.y, b.x, b.y) || a.id - b.id)[0];
    const free = army.filter((u) => u.orders.length === 0);
    if (target && free.length > 0) out.push({ ...base, type: 'attack-move', ids: free.map((u) => u.id).slice(0, 80), x: target.x, y: target.y, queue: false, formation: true });
  }
}

interface Played {
  state: EngineState;
  log: Record<number, EngineCommand[]>;
  snap: ReturnType<typeof snapshot>;
  snapTick: number;
  ticks: number;
}

function play(rs: 'rts-fantasy' | 'rts-scifi' | Ruleset, seed: number, plans: Plan[], snapAt: number): Played {
  const s = newGame(rs, seed, 64, 2);
  for (const p of plans) setStock(s, p.player, Object.fromEntries(rxOf(s).ruleset.resources.map((r) => [r.id, (s.players[p.player]!.resources[r.id] as number) + (p.player === 0 ? 600 : 100)])));
  const log: Record<number, EngineCommand[]> = {};
  let snap: ReturnType<typeof snapshot> | undefined;
  let snapTick = 0;
  while (s.tick < MAX_TICKS && s.match.status === 'running') {
    const cmds: EngineCommand[] = [];
    if (s.tick % 10 === 0) for (const plan of plans) think(s, plan, cmds);
    if (cmds.length > 0) log[s.tick] = cmds;
    if (s.tick === snapAt) {
      snap = JSON.parse(JSON.stringify(snapshot(s)));
      snapTick = s.tick;
    }
    stepInPlace(s, cmds);
  }
  return { state: s, log, snap: snap as ReturnType<typeof snapshot>, snapTick, ticks: s.tick };
}

const PLANS: Plan[] = [
  { player: 0, workers: 10, army: 12, attackAt: 1500, produce: true },
  { player: 1, workers: 6, army: 999, attackAt: 99999, produce: true },
];

describe.each(['rts-fantasy', 'rts-scifi'] as const)('scripted full match (%s)', (id) => {
  const seed = id === 'rts-fantasy' ? 4242 : 2424;
  const first = play(id, seed, PLANS, 2500);

  it('plays to a winner: the attacker destroys the defender, with a result in the state', () => {
    const s = first.state;
    expect(s.match.status).toBe('ended');
    expect(s.gameOver).toMatchObject({ winners: [0], winnerTeam: 0, reason: 'elimination' });
    expect(s.gameOver!.tick).toBe(s.match.endedTick);
    expect(first.ticks).toBeLessThan(MAX_TICKS);
    // the match was a real one: both sides built, trained and fought
    const spawns = s.events.length; // outbox was never drained: it holds the whole match unless it overflowed
    expect(spawns + s.eventsDropped).toBeGreaterThan(100);
    const kinds = new Set(s.events.map((e) => e.type));
    for (const k of ['spawn', 'death', 'complete', 'match']) expect(kinds.has(k as 'spawn'), k).toBe(true);
    const deaths = s.events.filter((e) => e.type === 'death');
    expect(deaths.some((e) => e.type === 'death' && e.owner === 1)).toBe(true);
    expect(deaths.some((e) => e.type === 'death' && e.owner === 0)).toBe(true);
    expect(s.players[1]!.alive).toBe(false);
    expect(s.players[0]!.alive).toBe(true);
    console.info(`match ${id}: ended at tick ${first.ticks} (${Math.round(first.ticks / 10)} s of game time), winner p0, ${Object.keys(first.log).length} command ticks, events ${s.events.length + s.eventsDropped}`);
  });

  it('the final hash is the same on three runs: the script again, the recorded log replayed, and a snapshot taken mid-match and resumed', () => {
    const again = play(id, seed, PLANS, 2500);
    expect(again.ticks).toBe(first.ticks);
    expect(hash(again.state)).toBe(hash(first.state));
    expect(again.log).toEqual(first.log);

    // replay from nothing with only the recorded commands
    const replay = newGame(id, seed, 64, 2);
    for (const p of PLANS) setStock(replay, p.player, Object.fromEntries(rxOf(replay).ruleset.resources.map((r) => [r.id, (replay.players[p.player]!.resources[r.id] as number) + (p.player === 0 ? 600 : 100)])));
    runUntil(replay, first.log as CommandsByTick, first.ticks);
    expect(hash(replay)).toBe(hash(first.state));
    expect(replay.gameOver).toEqual(first.state.gameOver);

    // resume from the mid-match snapshot (through JSON) with the commands recorded after it
    expect(first.snapTick).toBe(2500);
    const resumed = restore(JSON.parse(JSON.stringify(first.snap)));
    runUntil(resumed, first.log as CommandsByTick, first.ticks);
    expect(hash(resumed)).toBe(hash(first.state));
    const ff = fastForward(first.snap, first.log as CommandsByTick, first.ticks);
    expect(hash(ff)).toBe(hash(first.state));
    expect(ff.gameOver).toEqual(first.state.gameOver);
  });

  it('after the game is over the engine ignores further commands and the state stays put', () => {
    const s = restore(JSON.parse(JSON.stringify(snapshot(first.state))));
    const h = hash(s);
    const unit = Object.values(s.entities).find((e) => e.kind === 'unit' && e.owner === 0) as Entity;
    const cmds = [{ type: 'move', tick: s.tick, player: 0, ids: [unit.id], x: 1000, y: 1000, queue: false, formation: false }] as EngineCommand[];
    stepInPlace(s, cmds);
    expect(s.events.some((e) => e.type === 'rejected' && e.reason === 'match-ended')).toBe(true);
    for (let i = 0; i < 30; i++) stepInPlace(s, []);
    const twin = restore(JSON.parse(JSON.stringify(snapshot(first.state))));
    for (let i = 0; i < 31; i++) twin.tick++;
    expect(hash(s)).toBe(hash(twin));
    void h;
  });
});
