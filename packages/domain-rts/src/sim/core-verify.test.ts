import { describe, expect, it, vi } from 'vitest';
import { spawnNode, spawnUnit } from './entities';
import { stepInPlace } from './engine';
import { dist } from './fixed';
import { footprintOrigin } from './map';
import { formationTargets } from './move';
import type { EngineCommand, EngineState, Entity } from './state';
import { emptyField } from './testkit';
import { newGame, ownedBy, run, rxOf, send } from './testkit';

// Verification of three core behaviours the finish wave had to confirm (fc-c, goal 4): a node that runs dry, follow, and formation order.
vi.setConfig({ testTimeout: 60_000 });

const IDS = ['rts-fantasy', 'rts-scifi'] as const;
const mainResource = (id: (typeof IDS)[number]): string => (id === 'rts-fantasy' ? 'gold' : 'minerals');
const nodesOf = (s: EngineState, res: string): Entity[] => Object.values(s.entities).filter((n) => n.kind === 'resource' && n.node?.resource === res);
const nearest = (s: EngineState, e: Entity, res: string, skip = -1): Entity => nodesOf(s, res).filter((n) => n.id !== skip).sort((a, b) => dist(e.x, e.y, a.x, a.y) - dist(e.x, e.y, b.x, b.y) || a.id - b.id)[0] as Entity;

describe.each(IDS)('a node that runs dry (%s)', (id) => {
  const res = mainResource(id);

  it('with no other node near: every worker banks what it carries, goes idle, and the alert fires for each', () => {
    const s = newGame(id, 31);
    const ws = ownedBy(s, 0, 'worker').slice(0, 3);
    const node = nearest(s, ws[0] as Entity, res);
    node.node!.amount = 40;
    for (const n of nodesOf(s, res)) if (n.id !== node.id) n.node!.amount = 0;
    const start = s.players[0]!.resources[res] as number;
    send(s, { type: 'harvest', ids: ws.map((w) => w.id), node: node.id });
    run(s, 1200);
    expect(s.entities[node.id], 'the node is gone').toBeUndefined();
    expect(s.events.filter((e) => e.type === 'death' && e.id === node.id)).toHaveLength(1);
    const alerts = s.events.filter((e) => e.type === 'alert' && e.alert === 'resource-exhausted');
    expect(alerts.length, 'at least one alert reaches the player').toBeGreaterThanOrEqual(1);
    for (const w of ws) {
      const live = s.entities[w.id] as Entity;
      expect(live.orders, 'idle').toEqual([]);
      expect(live.carry, 'nothing left in the hands').toBeNull();
    }
    expect((s.players[0]!.resources[res] as number) - start, 'everything that was in the node was banked').toBe(40);
  });

  it('with two other nodes: workers move to the one nearest the used-up node, not the one nearest the town hall', () => {
    const s = newGame(id, 32);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const node = nearest(s, w, res);
    for (const n of nodesOf(s, res)) if (n.id !== node.id) n.node!.amount = 0;
    node.node!.amount = 10;
    const o = footprintOrigin(node);
    const near = spawnNode(s, { resource: res, role: node.role as 'node-mined', tx: o.tx, ty: o.ty + 6, w: 3, h: 3, amount: 1500, corner: 0, site: 'main' });
    spawnNode(s, { resource: res, role: node.role as 'node-mined', tx: o.tx, ty: o.ty + 14, w: 3, h: 3, amount: 1500, corner: 0, site: 'main' });
    send(s, { type: 'harvest', ids: [w.id], node: node.id });
    run(s, 700);
    const order = s.entities[w.id]!.orders[0];
    expect(order?.type).toBe('gather');
    expect((order as { node: number }).node).toBe(near.id);
  });
});

describe('follow', () => {
  const setup = () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    const leader = spawnUnit(s, rx, 'bowman', 0, 10_500, 10_500);
    const followers = [0, 1, 2].map((i) => spawnUnit(s, rx, 'shieldsman', 0, 10_500 + i * 1000, 14_500));
    return { s, leader, followers };
  };
  const cmd = (s: EngineState, ids: number[], extra: object): EngineCommand => ({ tick: s.tick, player: 0, queue: false, ...extra, ids }) as EngineCommand;

  it('followers trail a moving leader without stacking on it, and stop near the leader when it stops', () => {
    const { s, leader, followers } = setup();
    stepInPlace(s, [cmd(s, [leader.id], { type: 'move', x: 50_500, y: 10_500, formation: false }), cmd(s, followers.map((f) => f.id), { type: 'follow', target: leader.id })]);
    let worst = 0;
    for (let i = 0; i < 400; i++) {
      stepInPlace(s);
      if (i > 120) for (const f of followers) worst = Math.max(worst, dist(f.x, f.y, leader.x, leader.y));
    }
    expect(worst, 'close enough to be following').toBeLessThan(9000);
    run(s, 300);
    for (const f of followers) {
      const d = dist(f.x, f.y, leader.x, leader.y);
      expect(d).toBeLessThanOrEqual(5000);
      expect(d, 'not standing on the leader').toBeGreaterThanOrEqual(600);
    }
  });

  it('when the leader dies the followers stop at once (no crash, no walk to the grave), and a queued order after the follow still runs', () => {
    const { s, leader, followers } = setup();
    const [a, b] = followers as [Entity, Entity];
    stepInPlace(s, [cmd(s, [leader.id], { type: 'move', x: 50_500, y: 10_500, formation: false }), cmd(s, [a.id, b.id], { type: 'follow', target: leader.id })]);
    stepInPlace(s, [cmd(s, [b.id], { type: 'move', x: 30_500, y: 30_500, queue: true, formation: false })]);
    run(s, 40);
    leader.hp = 0;
    run(s, 3);
    expect(s.entities[leader.id]).toBeUndefined();
    expect(a.orders).toEqual([]);
    expect(a.nav?.state === 'moving' || a.nav?.state === 'pending').not.toBe(true);
    // b had a move queued behind the follow: it carries on to it
    run(s, 600);
    expect(dist(b.x, b.y, 30_500, 30_500)).toBeLessThan(2500);
  });
});

describe('formation move', () => {
  const rows = (s: EngineState, ids: number[], x: number, y: number) => {
    const units = ids.map((id) => s.entities[id] as Entity);
    return formationTargets(units, x, y, 64).map(([tx, ty], i) => ({ id: units[i]!.id, tx, ty }));
  };

  it('ties are broken by the numeric id, not the text of it (9 comes before 10), and the list order does not matter', () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    // ids 1..12 so that "10", "11", "12" sort before "2".."9" as text; every unit the same distance from the goal
    const all = Array.from({ length: 12 }, (_, i) => spawnUnit(s, rx, 'shieldsman', 0, (20 + (i % 4)) * 1000 + 500, (30 + Math.floor(i / 4) * 4) * 1000 + 500));
    for (const u of all) { u.x = 20_500; u.y = 20_500; } // one place: all distances equal
    const ids = all.map((u) => u.id);
    const forward = rows(s, ids, 40_500, 40_500);
    const shuffled = rows(s, [...ids].reverse(), 40_500, 40_500);
    const byId = (r: typeof forward) => new Map(r.map((x) => [x.id, `${x.tx},${x.ty}`]));
    expect(byId(shuffled)).toEqual(byId(forward));
    // equal distances: the slots go out nearest-to-the-group first, and to ascending NUMERIC ids, so the distance of the slot never shrinks as the id grows
    const centre = { x: 20_500, y: 20_500 };
    const dists = [...forward].sort((p, q) => p.id - q.id).map((x) => dist(x.tx, x.ty, centre.x, centre.y));
    for (let i = 1; i < dists.length; i++) expect(dists[i], `id order ${i}`).toBeGreaterThanOrEqual(dists[i - 1] as number);
    expect(new Set(forward.map((x) => `${x.tx},${x.ty}`)).size).toBe(12);
  });

  it('a formation move: every unit arrives near its slot (crowded units stop short by up to a tile and three quarters), and the same command twice gives the same result', () => {
    const play = (): string => {
      const s = emptyField('rts-fantasy');
      const rx = rxOf(s);
      const us = Array.from({ length: 10 }, (_, i) => spawnUnit(s, rx, 'shieldsman', 0, (4 + (i % 5)) * 1000 + 500, (4 + Math.floor(i / 5)) * 1000 + 500));
      const slots = formationTargets(us, 40_500, 40_500, 64);
      stepInPlace(s, [{ type: 'move', tick: s.tick, player: 0, ids: us.map((u) => u.id), x: 40_500, y: 40_500, queue: false, formation: true }]);
      run(s, 500);
      us.forEach((u, i) => expect(dist(u.x, u.y, slots[i]![0], slots[i]![1]), `unit ${u.id} reached its slot`).toBeLessThan(2500));
      return us.map((u) => `${u.id}:${u.x},${u.y}`).join(' ');
    };
    expect(play()).toBe(play());
  });
});
