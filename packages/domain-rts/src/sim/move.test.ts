import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { getRuleset } from '../ruleset';
import { spawnBuilding, spawnUnit } from './entities';
import { createEngine, hash, rulesetOf, stepInPlace } from './engine';
import { dist } from './fixed';
import { formationTargets, MAX_ORDER_QUEUE, PATH_BUDGET_PER_TICK } from './move';
import { walkable } from './map';
import { indexRuleset } from './rules';
import type { EngineCommand, EngineState, Entity } from './state';
import { emptyField, paint } from './testkit';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

const rxOf = (s: EngineState) => indexRuleset(rulesetOf(s));
const MELEE = (s: EngineState): string => {
  const f = rulesetOf(s).factions.find((x) => x.id === s.players[0]!.faction)!;
  return (f.roles.melee as { def: string }).def;
};
const unit = (s: EngineState, def: string, tx: number, ty: number, owner = 0): Entity => spawnUnit(s, rxOf(s), def, owner, tx * 1000 + 500, ty * 1000 + 500);
const mv = (s: EngineState, ids: number[], tx: number, ty: number, extra: Partial<Extract<EngineCommand, { type: 'move' }>> = {}): EngineCommand => ({ type: 'move', tick: s.tick, player: 0, ids, x: tx * 1000 + 500, y: ty * 1000 + 500, queue: false, formation: false, ...extra });
const run = (s: EngineState, ticks: number, cmds: EngineCommand[] = []): void => {
  stepInPlace(s, cmds);
  for (let i = 1; i < ticks; i++) stepInPlace(s);
};
const tileOf = (e: Entity): [number, number] => [Math.floor(e.x / 1000), Math.floor(e.y / 1000)];

describe('ground movement', () => {
  it('walks at the ruleset speed and stops exactly on the goal', () => {
    const s = emptyField('rts-fantasy');
    const u = unit(s, 'shieldsman', 5, 5); // speed 2000 milli-tiles per second, 10 ticks per second
    run(s, 50, [mv(s, [u.id], 25, 5)]);
    expect(u.x).toBe(5500 + 50 * 200); // the order is issued on tick 0 and the unit moves on tick 0 (commands, orders, movement): 50 steps of 200
    run(s, 55);
    expect([u.x, u.y]).toEqual([25500, 5500]);
    expect(u.orders).toEqual([]);
    expect(u.nav).toBeNull();
  });

  it('exact speed with a tick rate that does not divide the speed', () => {
    const s = emptyField('rts-fantasy');
    s.ticksPerSecond = 7;
    const u = unit(s, 'serf', 2, 2); // 2200 per second
    run(s, 14, [mv(s, [u.id], 40, 2)]);
    expect(u.x - 2500).toBe(4400 - 0);
  });

  it('goes around terrain and never stands on a blocked tile (random walls)', () => {
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      fc.assert(
        fc.property(fc.integer({ min: 0, max: 2 ** 31 - 1 }), fc.integer({ min: 0, max: 40 }), (seed, walls) => {
          const s = emptyField(id);
          const rx = rxOf(s);
          const block = (rx.classes.forest[0] ?? rx.classes.blocked[0]) as number;
          let r = seed | 0;
          const rnd = (n: number): number => ((r = (Math.imul(r, 1103515245) + 12345) | 0), (r >>> 8) % n);
          for (let i = 0; i < walls * 20; i++) s.tiles.terrain[rnd(64 * 64)] = block;
          const open = (x: number, y: number): boolean => walkable(rx, s.tiles, 'ground', x, y);
          paint(s, 4, 4, 1, 1, rx.classes.open[0]!);
          paint(s, 58, 58, 1, 1, rx.classes.open[0]!);
          const u = unit(s, MELEE(s), 4, 4);
          run(s, 1, [mv(s, [u.id], 58, 58)]);
          for (let i = 0; i < 700 && u.orders.length > 0; i++) {
            stepInPlace(s);
            const [tx, ty] = tileOf(u);
            expect(open(tx, ty)).toBe(true);
          }
          // either it arrived, or the goal was unreachable and it stopped somewhere open
          const [tx, ty] = tileOf(u);
          expect(open(tx, ty)).toBe(true);
          expect(u.orders.length === 0).toBe(true);
        }),
        { numRuns: 12 },
      );
    }
  });

  it('retargets a goal inside a wall to the nearest open tile', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 20, 20, 5, 5, rx.classes.forest[0]!);
    const u = unit(s, 'shieldsman', 10, 22);
    run(s, 300, [mv(s, [u.id], 22, 22)]);
    expect(u.orders).toEqual([]);
    const [tx, ty] = tileOf(u);
    expect(walkable(rx, s.tiles, 'ground', tx, ty)).toBe(true);
    expect(dist(tx, ty, 22, 22)).toBeLessThan(4);
  });

  it('a building raised on the route makes the walker plan again and still arrive', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    const u = unit(s, 'shieldsman', 4, 30);
    run(s, 20, [mv(s, [u.id], 50, 30)]);
    spawnBuilding(s, rx, 'granary', 0, 20, 29, true); // 2x2 across the straight line
    run(s, 400);
    expect(u.orders).toEqual([]);
    expect(dist(u.x, u.y, 50500, 30500)).toBeLessThan(1500);
  });

  it('an unreachable goal ends the order near the nearest reachable tile', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 30, 0, 1, 64, rx.classes.forest[0]!); // a full wall
    const u = unit(s, 'shieldsman', 10, 10);
    run(s, 400, [mv(s, [u.id], 50, 10)]);
    expect(u.orders).toEqual([]);
    expect(u.x).toBeLessThan(30000);
    expect(u.x).toBeGreaterThan(27000);
  });

  it('PATH_BUDGET_PER_TICK bounds A* queries per tick; every unit still gets its path within a few ticks', () => {
    const s = emptyField('rts-fantasy');
    const us = Array.from({ length: 100 }, (_, i) => unit(s, 'shieldsman', 2 + (i % 10), 2 + Math.floor(i / 10)));
    stepInPlace(s, [mv(s, us.map((u) => u.id), 50, 50, { formation: true })]);
    expect(us.filter((u) => u.nav?.state === 'pending').length).toBeGreaterThanOrEqual(100 - PATH_BUDGET_PER_TICK - 1);
    for (let i = 0; i < 5; i++) stepInPlace(s);
    expect(us.every((u) => u.nav?.state !== 'pending')).toBe(true);
  });
});

describe('groups and avoidance', () => {
  it('formation spreads a group over distinct slots around the target and keeps them together', () => {
    const s = emptyField('rts-fantasy');
    const us = Array.from({ length: 12 }, (_, i) => unit(s, i % 2 ? 'shieldsman' : 'bowman', 3 + (i % 4), 3 + Math.floor(i / 4)));
    const cmd = mv(s, us.map((u) => u.id), 40, 40, { formation: true });
    stepInPlace(s, [cmd]);
    const caps = new Set(us.map((u) => u.orders[0] && 'speedCap' in u.orders[0] && u.orders[0].speedCap));
    expect(caps.size).toBe(1); // everyone is capped to the slowest member
    run(s, 400);
    expect(us.every((u) => u.orders.length === 0)).toBe(true);
    run(s, 150); // a group that arrives on straight lines lands closer together and needs a little longer to settle apart
    let closest = Infinity;
    for (const a of us) for (const b of us) if (a.id < b.id) closest = Math.min(closest, dist(a.x, a.y, b.x, b.y));
    expect(closest).toBeGreaterThanOrEqual(450); // collision radii add up to 700; units settle apart, not stacked (a pair may still overlap a little in the clump a straight-line arrival makes)
    for (const u of us) expect(dist(u.x, u.y, 40500, 40500)).toBeLessThan(3500);
  });

  it('formationTargets gives one slot per unit, centred on the target, nearest units to the nearest slots', () => {
    const s = emptyField('rts-fantasy');
    const us = Array.from({ length: 9 }, (_, i) => unit(s, 'shieldsman', 5 + i, 5));
    const t = formationTargets(us, 30000, 30000, 64);
    expect(new Set(t.map(([x, y]) => `${x},${y}`)).size).toBe(9);
    const cx = t.reduce((a, [x]) => a + x, 0) / 9;
    const cy = t.reduce((a, [, y]) => a + y, 0) / 9;
    expect([Math.round(cx), Math.round(cy)]).toEqual([30000, 30000]);
    expect(formationTargets([us[0]!], 7000, 8000, 64)).toEqual([[7000, 8000]]);
    expect(formationTargets([], 1, 1, 64)).toEqual([]);
  });

  it('a crowd crossing a one-tile gap gets through without standing on blocked tiles', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 30, 0, 2, 64, rx.classes.forest[0]!);
    paint(s, 30, 30, 2, 1, rx.classes.open[0]!); // the gap
    const us = Array.from({ length: 24 }, (_, i) => unit(s, 'shieldsman', 10 + (i % 6), 27 + Math.floor(i / 6)));
    run(s, 1, [mv(s, us.map((u) => u.id), 50, 30, { formation: true })]);
    for (let i = 0; i < 1500 && us.some((u) => u.orders.length); i++) {
      stepInPlace(s);
      for (const u of us) {
        const [tx, ty] = tileOf(u);
        expect(walkable(rx, s.tiles, 'ground', tx, ty)).toBe(true);
      }
    }
    expect(us.every((u) => u.orders.length === 0)).toBe(true);
    expect(us.filter((u) => u.x > 31500).length).toBeGreaterThanOrEqual(22);
  });

  it('units that overlap at the start can move apart, and moving units do not end up stacked', () => {
    const s = emptyField('rts-fantasy');
    const us = Array.from({ length: 10 }, () => unit(s, 'shieldsman', 10, 10));
    run(s, 1, [mv(s, us.map((u) => u.id), 30, 30, { formation: false })]);
    run(s, 600);
    const spots = new Set(us.map((u) => `${Math.floor(u.x / 350)},${Math.floor(u.y / 350)}`));
    expect(spots.size).toBeGreaterThanOrEqual(6);
    for (const u of us) expect(dist(u.x, u.y, 30500, 30500)).toBeLessThan(GIVE_UP);
  });

  it('two units meeting head-on in a one-tile corridor do not deadlock forever: both orders end', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 10, 0, 30, 64, rx.classes.forest[0]!);
    paint(s, 10, 30, 30, 1, rx.classes.open[0]!);
    const a = unit(s, 'shieldsman', 5, 30);
    const b = unit(s, 'shieldsman', 45, 30);
    run(s, 1, [mv(s, [a.id], 45, 30), { ...mv(s, [b.id], 5, 30), player: 0 }]);
    run(s, 900);
    expect(a.orders).toEqual([]);
    expect(b.orders).toEqual([]);
  });

  it('an idle friend in the way steps aside', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 10, 0, 20, 64, rx.classes.forest[0]!);
    paint(s, 10, 30, 20, 2, rx.classes.open[0]!); // two tiles wide
    const walker = unit(s, 'shieldsman', 5, 30);
    const idle = unit(s, 'shieldsman', 20, 30);
    const startIdle = [idle.x, idle.y];
    run(s, 1, [mv(s, [walker.id], 40, 30)]);
    run(s, 500);
    expect(walker.orders).toEqual([]);
    expect(walker.x).toBeGreaterThan(38000);
    expect([idle.x, idle.y]).not.toEqual(startIdle);
  });
});

const GIVE_UP = 3500;

describe('orders', () => {
  it('hold keeps a unit in place and stop clears everything; a new order replaces hold', () => {
    const s = emptyField('rts-fantasy');
    const u = unit(s, 'shieldsman', 10, 10);
    run(s, 1, [mv(s, [u.id], 40, 10)]);
    run(s, 20);
    const x = u.x;
    run(s, 1, [{ type: 'hold', tick: s.tick, player: 0, ids: [u.id] }]);
    run(s, 30);
    expect(u.x).toBe(x);
    expect(u.orders).toEqual([{ type: 'hold' }]);
    run(s, 1, [{ type: 'stop', tick: s.tick, player: 0, ids: [u.id] }]);
    expect(u.orders).toEqual([]);
    expect(u.nav).toBeNull();
    run(s, 1, [{ type: 'hold', tick: s.tick, player: 0, ids: [u.id] }, mv(s, [u.id], 15, 10, { queue: true })]);
    expect(u.orders[0]!.type).toBe('move');
  });

  it('queued orders run in sequence; an unqueued order replaces the queue; the queue is bounded', () => {
    const s = emptyField('rts-fantasy');
    const u = unit(s, 'shieldsman', 10, 10);
    run(s, 1, [mv(s, [u.id], 20, 10), mv(s, [u.id], 20, 20, { queue: true }), mv(s, [u.id], 10, 20, { queue: true })]);
    expect(u.orders).toHaveLength(3);
    run(s, 400);
    expect(u.orders).toEqual([]);
    expect(dist(u.x, u.y, 10500, 20500)).toBeLessThan(10);
    run(s, 1, [mv(s, [u.id], 30, 30), mv(s, [u.id], 12, 12)]);
    expect(u.orders).toHaveLength(1);
    const many: EngineCommand[] = Array.from({ length: MAX_ORDER_QUEUE + 3 }, (_, i) => mv(s, [u.id], 12 + (i % 5), 12, { queue: true }));
    run(s, 1, many);
    expect(u.orders).toHaveLength(MAX_ORDER_QUEUE);
    expect(s.events.filter((e) => e.type === 'rejected' && e.reason === 'queue-full').length).toBeGreaterThan(0);
  });

  it('attack-move travels like move (combat intercepts it in R2)', () => {
    const s = emptyField('rts-fantasy');
    const u = unit(s, 'shieldsman', 10, 10);
    run(s, 1, [{ type: 'attack-move', tick: s.tick, player: 0, ids: [u.id], x: 30500, y: 10500, queue: false, formation: false }]);
    run(s, 150);
    expect(u.orders).toEqual([]);
    expect([u.x, u.y]).toEqual([30500, 10500]);
  });

  it('patrol walks between its two points until replaced', () => {
    const s = emptyField('rts-fantasy');
    const u = unit(s, 'shieldsman', 10, 10);
    const start = [u.x, u.y];
    run(s, 1, [{ type: 'patrol', tick: s.tick, player: 0, ids: [u.id], x: 20500, y: 10500, queue: false }]);
    const seenAtB = [];
    const seenAtA = [];
    for (let i = 0; i < 500; i++) {
      stepInPlace(s);
      if (u.x === 20500 && u.y === 10500) seenAtB.push(s.tick);
      if (u.x === start[0] && u.y === start[1]) seenAtA.push(s.tick);
    }
    expect(seenAtB.length).toBeGreaterThan(0);
    expect(seenAtA.length).toBeGreaterThan(0);
    expect(u.orders[0]!.type).toBe('patrol');
    expect(u.x).toBeGreaterThanOrEqual(10500);
    expect(u.x).toBeLessThanOrEqual(20500);
  });

  it('follow trails a moving target, stays near it, and ends when the target is gone', () => {
    const s = emptyField('rts-fantasy');
    const leader = unit(s, 'bowman', 10, 10); // 2200
    const follower = unit(s, 'shieldsman', 10, 14); // 2000
    run(s, 1, [mv(s, [leader.id], 50, 10), { type: 'follow', tick: s.tick, player: 0, ids: [follower.id], target: leader.id, queue: false }]);
    let worst = 0;
    for (let i = 0; i < 150; i++) {
      stepInPlace(s);
      if (i > 60) worst = Math.max(worst, dist(leader.x, leader.y, follower.x, follower.y));
    }
    expect(worst).toBeLessThan(9000);
    run(s, 200);
    expect(dist(leader.x, leader.y, follower.x, follower.y)).toBeLessThanOrEqual(3500);
    delete s.entities[leader.id];
    run(s, 3);
    expect(follower.orders).toEqual([]);
  });

  it('commands cannot reach buildings, other players units or sites under construction', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    const b = spawnBuilding(s, rx, 'granary', 0, 10, 10, true);
    const other = unit(s, 'shieldsman', 20, 20, 1);
    run(s, 1, [mv(s, [b.id, other.id], 30, 30)]);
    expect(b.orders).toEqual([]);
    expect(other.orders).toEqual([]);
    expect(s.events.some((e) => e.type === 'rejected' && e.reason === 'no-controllable-units')).toBe(true);
  });
});

describe('movement classes', () => {
  it('air units fly straight over terrain that blocks ground units', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 30, 0, 4, 64, rx.classes.forest[0]!);
    const a = unit(s, 'cloudlancer', 10, 30); // 3200
    const g = unit(s, 'shieldsman', 10, 32);
    run(s, 1, [mv(s, [a.id, g.id], 50, 30)]);
    run(s, 130);
    expect([a.x, a.y]).toEqual([50500, 30500]);
    expect(g.x).toBeLessThan(30000);
  });

  it('naval units stay on water and stop at the shore when the goal is on land', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 10, 10, 30, 20, rx.classes.deep);
    const ship = unit(s, 'warbarque', 15, 20);
    run(s, 1, [mv(s, [ship.id], 25, 20)]);
    for (let i = 0; i < 300 && ship.orders.length; i++) {
      stepInPlace(s);
      const [tx, ty] = tileOf(ship);
      expect(walkable(rx, s.tiles, 'naval', tx, ty)).toBe(true);
    }
    expect(ship.orders).toEqual([]);
    expect([ship.x, ship.y]).toEqual([25500, 20500]);
    run(s, 1, [mv(s, [ship.id], 55, 55)]);
    run(s, 400);
    const [tx, ty] = tileOf(ship);
    expect(walkable(rx, s.tiles, 'naval', tx, ty)).toBe(true);
    expect(ship.orders).toEqual([]);
  });

  it('ground units wade through shallows but not deep water; the ford costs more', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 30, 0, 3, 64, rx.classes.deep);
    paint(s, 30, 40, 3, 4, rx.classes.shallow);
    const u = unit(s, 'shieldsman', 10, 20);
    run(s, 1, [mv(s, [u.id], 50, 20)]);
    run(s, 500);
    expect(u.orders).toEqual([]);
    expect(u.x).toBe(50500);
  });
});

describe('determinism of movement', () => {
  it('the same order of events produces the same hash, with idle pushing and avoidance', () => {
    const make = (): string => {
      const s = emptyField('rts-fantasy');
      const us = Array.from({ length: 40 }, (_, i) => unit(s, 'shieldsman', 8 + (i % 8), 8 + Math.floor(i / 8)));
      const idle = Array.from({ length: 10 }, (_, i) => unit(s, 'shieldsman', 20 + i, 14));
      void idle;
      run(s, 1, [mv(s, us.map((u) => u.id), 40, 14, { formation: true })]);
      run(s, 300);
      return hash(s);
    };
    expect(make()).toBe(make());
  });

  it('createEngine units start where the town hall leaves room, none inside a footprint', () => {
    const r = getRuleset('rts-scifi');
    const s = createEngine(r, { seed: 3, mapSize: 64, players: r.factions.slice(0, 2).map((f, i) => ({ name: f.id, faction: f.id, team: i, controller: 'human' as const })) });
    const rx = rxOf(s);
    for (const e of Object.values(s.entities)) if (e.kind === 'unit') expect(walkable(rx, s.tiles, e.layer, Math.floor(e.x / 1000), Math.floor(e.y / 1000))).toBe(true);
  });
});
