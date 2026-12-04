import { describe, expect, it, vi } from 'vitest';
import { TILE } from './fixed';
import { spawnNode } from './entities';
import { footprintOrigin } from './map';
import { ruleParams } from './params';
import { dist } from './fixed';
import type { EngineState, Entity } from './state';
import { addSupply, built, defFor, newGame, ownedBy, rejections, revealAll, rxOf, run, send, setStock } from './testkit';
import { hasSupplyRoom, queuedSupply } from './economy';

vi.setConfig({ testTimeout: 60_000 });

const IDS = ['rts-fantasy', 'rts-scifi'] as const;
const mainResource = (id: (typeof IDS)[number]): string => (id === 'rts-fantasy' ? 'gold' : 'minerals');

function nearestNode(s: EngineState, e: Entity, resource: string): Entity {
  const nodes = Object.values(s.entities).filter((n) => n.kind === 'resource' && n.node?.resource === resource);
  nodes.sort((a, b) => dist(e.x, e.y, a.x, a.y) - dist(e.x, e.y, b.x, b.y) || a.id - b.id);
  return nodes[0] as Entity;
}

describe.each(IDS)('economy (%s)', (id) => {
  const res = mainResource(id);

  it('a worker harvests, carries, returns to the drop-off and repeats; stock plus cargo equals what the node lost', () => {
    const s = newGame(id, 11);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const node = nearestNode(s, w, res);
    const start = s.players[0]!.resources[res] as number;
    const before = node.node!.amount;
    expect(send(s, { type: 'harvest', ids: [w.id], node: node.id })).toEqual([]);
    run(s, 900);
    const gained = (s.players[0]!.resources[res] as number) - start;
    const mined = before - (s.entities[node.id]?.node?.amount ?? 0);
    const trips = gained / rxOf(s).ruleset.resources.find((r) => r.id === res)!.gatherAmount;
    expect(gained).toBeGreaterThan(0);
    expect(Number.isInteger(trips)).toBe(true);
    expect(trips).toBeGreaterThanOrEqual(2); // it looped, not just one trip
    expect(mined).toBe(gained + (s.entities[w.id]?.carry?.amount ?? 0));
  });

  it('only the ruleset limit of workers mines one node at a time; the others wait beside it', () => {
    const s = newGame(id, 12, 64, 2, 6);
    const ws = ownedBy(s, 0, 'worker');
    const node = nearestNode(s, ws[0] as Entity, res);
    send(s, { type: 'harvest', ids: ws.map((w) => w.id), node: node.id });
    const limit = ruleParams(rxOf(s).ruleset).gatherersPerNode;
    let peak = 0;
    for (let t = 0; t < 400; t++) {
      run(s, 1);
      const mining = ws.filter((w) => {
        const o = s.entities[w.id]?.orders[0];
        return o?.type === 'gather' && o.phase === 'mine' && o.node === node.id;
      }).length;
      peak = Math.max(peak, mining);
      expect(mining).toBeLessThanOrEqual(limit);
    }
    expect(peak).toBe(limit);
  });

  it('a used-up node is removed with a death event; the worker looks for another node, and stops with an alert when none is near', () => {
    const s = newGame(id, 13);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const node = nearestNode(s, w, res);
    node.node!.amount = 25;
    const all = Object.values(s.entities).filter((n) => n.kind === 'resource' && n.node?.resource === res && n.id !== node.id);
    for (const n of all) n.node!.amount = 0; // no other node of this resource: the worker must stop
    send(s, { type: 'harvest', ids: [w.id], node: node.id });
    run(s, 900);
    expect(s.entities[node.id]).toBeUndefined();
    expect(s.events.some((e) => e.type === 'death' && e.id === node.id)).toBe(true);
    expect(s.events.some((e) => e.type === 'alert' && e.alert === 'resource-exhausted')).toBe(true);
    expect(s.entities[w.id]?.orders.length).toBe(0);
    expect(s.tiles.structure[Math.floor(node.y / TILE) * s.tiles.w + Math.floor(node.x / TILE)]).toBe(0);
  });

  it('after a node runs out the worker moves on to the nearest node of the same resource by itself', () => {
    const s = newGame(id, 14);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const node = nearestNode(s, w, res);
    node.node!.amount = 10;
    const o0 = footprintOrigin(node);
    const second = spawnNode(s, { resource: res, role: node.role as 'node-mined', tx: o0.tx, ty: o0.ty + 5, w: 3, h: 3, amount: 1500, corner: 0, site: 'main' });
    send(s, { type: 'harvest', ids: [w.id], node: node.id });
    const start = s.players[0]!.resources[res] as number;
    run(s, 600);
    expect(s.entities[node.id]).toBeUndefined();
    const o = s.entities[w.id]?.orders[0];
    expect(o?.type).toBe('gather');
    expect((o as { node: number }).node).toBe(second.id);
    expect((s.players[0]!.resources[res] as number) - start).toBeGreaterThan(10);
  });

  it('return-cargo drops the load at the nearest drop-off and the worker goes back to the same node', () => {
    const s = newGame(id, 15);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const node = nearestNode(s, w, res);
    send(s, { type: 'harvest', ids: [w.id], node: node.id });
    for (let t = 0; t < 400 && !s.entities[w.id]?.carry; t++) run(s, 1);
    expect(s.entities[w.id]?.carry).not.toBeNull();
    const before = s.players[0]!.resources[res] as number;
    expect(send(s, { type: 'return-cargo', ids: [w.id] })).toEqual([]);
    run(s, 300);
    expect(s.players[0]!.resources[res]).toBeGreaterThan(before);
    const o = s.entities[w.id]?.orders[0];
    expect(o?.type === 'gather' && o.node === node.id).toBe(true);
  });

  it('return-cargo with nothing carried is refused with a reason', () => {
    const s = newGame(id, 16);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    expect(send(s, { type: 'return-cargo', ids: [w.id] })).toEqual(['no-cargo']);
  });

  it('a worker will not harvest what its kind cannot, a node that is gone, or another unit', () => {
    const s = newGame(id, 17);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    expect(send(s, { type: 'harvest', ids: [w.id], node: 99999 })).toEqual(['target-missing']);
    expect(send(s, { type: 'harvest', ids: [w.id], node: w.id })).toEqual(['cannot-harvest-that']);
    const vent = Object.values(s.entities).find((n) => n.role === 'node-vent') as Entity;
    expect(send(s, { type: 'harvest', ids: [w.id], node: vent.id })).toEqual(['needs-extractor']);
  });

  it('costs are paid at order time and supply is checked against the cap including what is queued', () => {
    const s = newGame(id, 18);
    revealAll(s, 0);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const worker = defFor(s, 0, 'worker');
    const rx = rxOf(s);
    setStock(s, 0, Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 10000])));
    const cap = s.players[0]!.supply.cap;
    const used = s.players[0]!.supply.used;
    let queued = 0;
    for (let i = 0; i < 5; i++) {
      const stockBefore = s.players[0]!.resources[res] as number;
      const room = used + queuedSupply(s, rx, 0) + 1 <= cap;
      const why = send(s, { type: 'train', building: hall.id, def: worker });
      if (room) {
        expect(why).toEqual([]);
        queued++;
        expect(s.players[0]!.resources[res]).toBe(stockBefore - rx.units.get(worker)!.cost[res]!);
      } else expect(why).toEqual(['supply-capped']);
    }
    expect(hall.queue.length).toBe(queued);
    expect(hasSupplyRoom(s, rx, 0, 1)).toBe(used + queued + 1 <= cap);
  });

  it('cancelling the last queued item refunds exactly its cost, and a second cancel on an empty queue refunds nothing', () => {
    const s = newGame(id, 19);
    addSupply(s, 0);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const worker = defFor(s, 0, 'worker');
    const before = { ...s.players[0]!.resources };
    expect(send(s, { type: 'train', building: hall.id, def: worker })).toEqual([]);
    expect(s.players[0]!.resources).not.toEqual(before);
    expect(send(s, { type: 'cancel-train', building: hall.id })).toEqual([]);
    expect(s.players[0]!.resources).toEqual(before);
    expect(send(s, { type: 'cancel-train', building: hall.id })).toEqual(['queue-empty']);
    expect(s.players[0]!.resources).toEqual(before);
  });
});

describe('vent harvesting (extractor needed)', () => {
  it.each(IDS)('%s: workers harvest a vent once an extractor of theirs stands on it, and drop the load at the extractor or hall', (id) => {
    const s = newGame(id, 21);
    revealAll(s, 0);
    const rx = rxOf(s);
    const gas = rx.ruleset.resources.find((r) => r.nodeRole === 'node-vent')!.id;
    const vent = Object.values(s.entities).filter((n) => n.role === 'node-vent').sort((a, b) => dist(a.x, a.y, s.players[0]!.startTile.x * TILE, s.players[0]!.startTile.y * TILE) - dist(b.x, b.y, s.players[0]!.startTile.x * TILE, s.players[0]!.startTile.y * TILE))[0] as Entity;
    const ext = defFor(s, 0, 'extractor');
    built(s, 0, ext, Math.floor((vent.x - 1500) / TILE), Math.floor((vent.y - 1500) / TILE));
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    expect(send(s, { type: 'harvest', ids: [w.id], node: vent.id })).toEqual([]);
    run(s, 900);
    expect(s.players[0]!.resources[gas]).toBeGreaterThan(0);
    expect(rejections(s)).toEqual([]);
  });
});
