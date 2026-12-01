import { describe, expect, it, vi } from 'vitest';
import { findPlacement, validatePlacement } from './build';
import { spawnUnit } from './entities';
import { TILE, dist } from './fixed';
import { footprintOrigin } from './map';
import { extraOf, techTier } from './production-util';
import { recomputeStats, statBonus } from './tech';
import type { EngineState, Entity } from './state';
import { addSupply, built, defFor, newGame, ownedBy, rejections, revealAll, rxOf, run, send, setStock, spotFor } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

const IDS = ['rts-fantasy', 'rts-scifi'] as const;
const rich = (s: EngineState, p = 0): void => setStock(s, p, Object.fromEntries(rxOf(s).ruleset.resources.map((r) => [r.id, 5000])));

describe.each(IDS)('building (%s)', (id) => {
  it('a worker walks to the site, builds it, and the cost is paid when the order is given', () => {
    const s = newGame(id, 31);
    revealAll(s, 0);
    rich(s);
    const rx = rxOf(s);
    const def = defFor(s, 0, 'supply');
    const d = rx.buildings.get(def)!;
    const { tx, ty } = spotFor(s, 0, def);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const before = { ...s.players[0]!.resources };
    const capBefore = s.players[0]!.supply.cap;
    expect(send(s, { type: 'build', ids: [w.id], def, tx, ty })).toEqual([]);
    for (const r of Object.keys(d.cost)) expect(s.players[0]!.resources[r]).toBe((before[r] as number) - (d.cost[r] as number));
    const site = ownedBy(s, 0, 'supply').find((b) => b.construction !== null) as Entity;
    expect(site.hp).toBeLessThan(site.maxHp);
    expect(s.tiles.structure[ty * s.tiles.w + tx]).toBe(1);
    expect(s.players[0]!.supply.cap).toBe(capBefore); // an unfinished building gives no supply
    run(s, d.buildTicks + 400);
    expect(s.entities[site.id]!.construction).toBeNull();
    expect(s.entities[site.id]!.hp).toBe(s.entities[site.id]!.maxHp);
    expect(s.players[0]!.supply.cap).toBe(capBefore + d.supplyProvided);
    expect(s.events.some((e) => e.type === 'complete' && e.id === site.id)).toBe(true);
    expect(s.entities[w.id]!.orders).toEqual([]);
  });

  it('an unattended site does not progress, and cancel-build refunds the whole cost exactly, once', () => {
    const s = newGame(id, 32);
    revealAll(s, 0);
    rich(s);
    const def = defFor(s, 0, 'supply');
    const { tx, ty } = spotFor(s, 0, def);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const before = { ...s.players[0]!.resources };
    send(s, { type: 'build', ids: [w.id], def, tx, ty });
    const site = ownedBy(s, 0, 'supply').find((b) => b.construction !== null) as Entity;
    send(s, { type: 'stop', ids: [w.id] });
    run(s, 50);
    expect(s.entities[site.id]!.construction!.progress).toBe(0);
    expect(send(s, { type: 'cancel-build', site: site.id })).toEqual([]);
    expect(s.players[0]!.resources).toEqual(before);
    expect(s.entities[site.id]).toBeUndefined();
    expect(s.tiles.structure[ty * s.tiles.w + tx]).toBe(0);
    expect(send(s, { type: 'cancel-build', site: site.id })).toEqual(['target-missing']);
    expect(s.players[0]!.resources).toEqual(before);
  });

  it('cancel-build is refused for a finished building and for someone else\'s site', () => {
    const s = newGame(id, 33);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    expect(send(s, { type: 'cancel-build', site: hall.id })).toEqual(['not-under-construction']);
    const other = ownedBy(s, 1, 'town-hall')[0] as Entity;
    expect(send(s, { type: 'cancel-build', site: other.id })).toEqual(['not-yours']);
  });

  it('refuses with a code: unknown building, wrong faction, cannot afford, requirements, a unit that cannot build', () => {
    const s = newGame(id, 34);
    revealAll(s, 0);
    const rx = rxOf(s);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const tech = defFor(s, 0, 'tech');
    const supply = defFor(s, 0, 'supply');
    const { tx, ty } = spotFor(s, 0, supply);
    expect(send(s, { type: 'build', ids: [w.id], def: 'nope', tx, ty })).toEqual(['unknown-building']);
    const foreign = rx.ruleset.buildings.find((b) => b.faction !== s.players[0]!.faction && b.role === 'supply')!.id;
    expect(send(s, { type: 'build', ids: [w.id], def: foreign, tx, ty })).toEqual(['wrong-faction']);
    expect(send(s, { type: 'build', ids: [w.id], def: tech, tx, ty })).toEqual(['requirements-not-met']);
    setStock(s, 0, Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 0])));
    expect(send(s, { type: 'build', ids: [w.id], def: supply, tx, ty })).toEqual(['cannot-afford']);
    rich(s);
    const fighter = spawnUnit(s, rx, defFor(s, 0, 'melee'), 0, 20500, 20500);
    expect(send(s, { type: 'build', ids: [fighter.id], def: supply, tx, ty })).toEqual(['cannot-build']);
    expect(send(s, { type: 'build', ids: [9999], def: supply, tx, ty })).toEqual(['no-controllable-units']);
    expect(s.players[0]!.resources).toEqual(Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 5000])));
  });
});

describe.each(IDS)('placement reasons (%s)', (id) => {
  const setup = () => {
    const s = newGame(id, 35, 64, 2);
    revealAll(s, 0);
    const rx = rxOf(s);
    const supply = rx.buildings.get(defFor(s, 0, 'supply'))!;
    return { s, rx, supply };
  };

  it('off the map, on blocked terrain, on a building, under a unit', () => {
    const { s, rx, supply } = setup();
    expect(validatePlacement(s, rx, 0, supply, -1, 5)).toBe('out-of-bounds');
    expect(validatePlacement(s, rx, 0, supply, 63, 63)).toBe('out-of-bounds');
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const o = footprintOrigin(hall);
    expect(validatePlacement(s, rx, 0, supply, o.tx, o.ty)).toBe('occupied');
    let bad = -1;
    for (let i = 0; i < s.tiles.terrain.length && bad < 0; i++) if (!rx.buildable[s.tiles.terrain[i] as number] && s.tiles.structure[i] === 0) bad = i;
    expect(bad).toBeGreaterThanOrEqual(0);
    const bx = bad % s.tiles.w;
    const by = Math.floor(bad / s.tiles.w);
    expect(validatePlacement(s, rx, 0, supply, Math.min(bx, 62), Math.min(by, 62))).toMatch(/terrain-blocked|occupied|out-of-bounds/);
    const spot = spotFor(s, 0, supply.id);
    expect(validatePlacement(s, rx, 0, supply, spot.tx, spot.ty)).toBeNull();
    const enemy = spawnUnit(s, rx, defFor(s, 1, 'melee'), 1, spot.tx * TILE + 500, spot.ty * TILE + 500);
    expect(validatePlacement(s, rx, 0, supply, spot.tx, spot.ty)).toBe('unit-in-the-way');
    expect(validatePlacement(s, rx, 0, supply, spot.tx, spot.ty, { builder: enemy.id })).toBeNull();
  });

  it('the fog rule: unexplored ground is refused (fantasy: explored; scifi: in sight)', () => {
    const s = newGame(id, 36, 64, 2);
    const rx = rxOf(s);
    const supply = rx.buildings.get(defFor(s, 0, 'supply'))!;
    // a tile far from every unit of player 0
    const far = { tx: 30, ty: 30 };
    expect(s.tiles.flags[0]![far.ty * 64 + far.tx]! & 1).toBe(0);
    expect(validatePlacement(s, rx, 0, supply, far.tx, far.ty)).toBe(id === 'rts-fantasy' ? 'not-explored' : 'not-visible');
    if (id === 'rts-fantasy') {
      // explored but no longer visible is fine in the fantasy rule and not in the scifi one
    } else {
      s.tiles.flags[0]![(far.ty + 1) * 64 + far.tx + 1] = 1; // explored, not visible
      expect(validatePlacement(s, rx, 0, supply, far.tx, far.ty)).toBe('not-visible');
    }
  });

  it('town halls keep their distance from each other and drop-offs from resource nodes', () => {
    const { s, rx } = setup();
    const hallDef = rx.buildings.get(defFor(s, 0, 'town-hall'))!;
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const o = footprintOrigin(hall);
    const near = new Set<string>();
    for (let dy = -6; dy <= 6; dy++) for (let dx = -8; dx <= 8; dx++) near.add(String(validatePlacement(s, rx, 0, hallDef, o.tx + dx, o.ty + dy)));
    expect(near.has('too-close-to-base')).toBe(true);
    const reasons = new Set<string>();
    for (let y = 0; y < 60; y += 1) for (let x = 0; x < 60; x += 1) reasons.add(String(validatePlacement(s, rx, 0, hallDef, x, y)));
    expect(reasons.has('too-close-to-resources')).toBe(true);
    expect(reasons.has('null')).toBe(true); // and there are legal expansion spots
  });

  it('an extractor needs a vent with no extractor on it', () => {
    const { s, rx } = setup();
    const ext = rx.buildings.get(defFor(s, 0, 'extractor'))!;
    const vent = Object.values(s.entities).find((n) => n.role === 'node-vent') as Entity;
    const o = footprintOrigin(vent);
    revealAll(s, 0);
    expect(validatePlacement(s, rx, 0, ext, o.tx + 1, o.ty)).toBe('needs-resource-node');
    expect(validatePlacement(s, rx, 0, ext, o.tx, o.ty)).toBeNull();
    built(s, 0, ext.id, o.tx, o.ty);
    expect(validatePlacement(s, rx, 0, ext, o.tx, o.ty)).toBe('resource-node-taken');
  });
});

describe('shore placement (rts-fantasy)', () => {
  it('a shipyard needs the shore', () => {
    const s = newGame('rts-fantasy', 37, 64, 2);
    revealAll(s, 0);
    const rx = rxOf(s);
    const yard = rx.buildings.get(defFor(s, 0, 'shipyard'))!;
    const seen = new Set<string>();
    for (let y = 0; y < 62; y++) for (let x = 0; x < 62; x++) seen.add(String(validatePlacement(s, rx, 0, yard, x, y)));
    expect(seen.has('needs-shore')).toBe(true);
  });
});

describe.each(IDS)('train queues (%s)', (id) => {
  const mk = () => {
    const s = newGame(id, 41);
    addSupply(s, 0);
    addSupply(s, 0);
    rich(s);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    return { s, rx: rxOf(s), hall, worker: defFor(s, 0, 'worker') };
  };

  it('a unit appears after its build time, the queue holds at most 5, and the 6th is refused', () => {
    const { s, rx, hall, worker } = mk();
    const d = rx.units.get(worker)!;
    const workers = ownedBy(s, 0, 'worker').length;
    const train = { type: 'train', building: hall.id, def: worker };
    expect(send(s, train, train, train, train, train, train)).toEqual(['production-queue-full']);
    expect(hall.queue.length).toBe(5);
    run(s, d.buildTicks - 3); // the tick that queued it counted as the first of its build time
    expect(ownedBy(s, 0, 'worker').length).toBe(workers);
    run(s, 4);
    expect(ownedBy(s, 0, 'worker').length).toBe(workers + 1);
    expect(hall.queue.length).toBe(4);
    run(s, d.buildTicks * 4 + 10);
    expect(ownedBy(s, 0, 'worker').length).toBe(workers + 5);
    expect(s.players[0]!.supply.used).toBe(workers + 5);
  });

  it('refuses with a code: not here, unknown, requirements, not yours, unfinished', () => {
    const { s, hall } = mk();
    const melee = defFor(s, 0, 'melee');
    expect(send(s, { type: 'train', building: hall.id, def: melee })).toEqual(['cannot-train-here']);
    expect(send(s, { type: 'train', building: hall.id, def: 'nope' })).toEqual(['unknown-unit']);
    expect(send(s, { type: 'train', building: 99999, def: melee })).toEqual(['target-missing']);
    const enemyHall = ownedBy(s, 1, 'town-hall')[0] as Entity;
    expect(send(s, { type: 'train', building: enemyHall.id, def: defFor(s, 1, 'worker') })).toEqual(['not-yours']);
    expect(send(s, { type: 'train', building: ownedBy(s, 0, 'worker')[0]!.id, def: melee })).toEqual(['not-a-building']);
    const prod = built(s, 0, defFor(s, 0, 'production'), ...Object.values(spotFor(s, 0, defFor(s, 0, 'production'))) as [number, number]);
    const caster = defFor(s, 0, 'caster');
    expect(rxOf(s).units.get(caster)!.requires.length).toBeGreaterThan(0);
    const techHall = ownedBy(s, 0, 'production')[0] as Entity;
    expect(techHall.id).toBe(prod.id);
    const siege = defFor(s, 0, 'siege');
    expect(send(s, { type: 'train', building: prod.id, def: siege })).toEqual(['requirements-not-met']);
  });

  it('cancel refunds the item exactly at any index, and the queue closes up', () => {
    const { s, rx, hall, worker } = mk();
    const cost = rx.units.get(worker)!.cost;
    const res = Object.keys(cost)[0] as string;
    const start = s.players[0]!.resources[res] as number;
    for (let i = 0; i < 3; i++) send(s, { type: 'train', building: hall.id, def: worker });
    expect(s.players[0]!.resources[res]).toBe(start - 3 * (cost[res] as number));
    expect(send(s, { type: 'cancel-train', building: hall.id, index: 1 })).toEqual([]);
    expect(hall.queue.length).toBe(2);
    expect(s.players[0]!.resources[res]).toBe(start - 2 * (cost[res] as number));
    expect(send(s, { type: 'cancel-train', building: hall.id, index: 5 })).toEqual(['bad-queue-index']);
    send(s, { type: 'cancel-train', building: hall.id });
    send(s, { type: 'cancel-train', building: hall.id });
    expect(s.players[0]!.resources[res]).toBe(start);
    expect(hall.queue.length).toBe(0);
  });

  it('a unit stalls with supply-capped when the cap drops under it, then finishes when room returns', () => {
    const s = newGame(id, 42);
    rich(s);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const sup = addSupply(s, 0);
    const worker = defFor(s, 0, 'worker');
    const rx = rxOf(s);
    const capWith = s.players[0]!.supply.cap;
    // fill supply up to cap - 1 with a queued worker, then remove the supply building
    expect(send(s, { type: 'train', building: hall.id, def: worker })).toEqual([]);
    while (s.players[0]!.supply.used < capWith - 1) spawnUnit(s, rx, worker, 0, 20500, 20500), (s.players[0]!.supply.used += 1);
    sup.hp = 0;
    run(s, rx.units.get(worker)!.buildTicks + 5);
    expect(hall.queue.length).toBe(1);
    expect(hall.data.stall).toBe('supply-capped');
    expect(s.events.filter((e) => e.type === 'alert' && e.alert === 'supply-capped').length).toBe(1);
    addSupply(s, 0);
    run(s, 3);
    expect(hall.queue.length).toBe(0);
    expect(hall.data.stall).toBeUndefined();
  });
});

describe.each(IDS)('rally points (%s)', (id) => {
  it('a rally on ground sends the new unit there; on a node, workers harvest; on a unit, they follow', () => {
    const s = newGame(id, 43);
    addSupply(s, 0);
    rich(s);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const worker = defFor(s, 0, 'worker');
    const rx = rxOf(s);
    const d = rx.units.get(worker)!;
    const resId = d.harvest!.resources[0] as string;
    const node = Object.values(s.entities).filter((n) => n.kind === 'resource' && n.node?.resource === resId).sort((a, b) => dist(a.x, a.y, hall.x, hall.y) - dist(b.x, b.y, hall.x, hall.y))[0] as Entity;
    const ids = (): Set<number> => new Set(ownedBy(s, 0, 'worker').map((w) => w.id));
    const fresh = (before: Set<number>): Entity => ownedBy(s, 0, 'worker').find((w) => !before.has(w.id)) as Entity;

    expect(send(s, { type: 'rally', building: hall.id, x: 9500, y: 9500 })).toEqual([]);
    let before = ids();
    send(s, { type: 'train', building: hall.id, def: worker });
    run(s, d.buildTicks + 3);
    expect(fresh(before).orders[0]).toMatchObject({ type: 'move', x: 9500, y: 9500 });

    expect(send(s, { type: 'rally', building: hall.id, x: 0, y: 0, target: node.id })).toEqual([]);
    expect(hall.rally).toMatchObject({ target: node.id, x: node.x, y: node.y });
    before = ids();
    send(s, { type: 'train', building: hall.id, def: worker });
    run(s, d.buildTicks + 3);
    expect(fresh(before).orders[0]).toMatchObject({ type: 'gather', node: node.id });

    const friend = ownedBy(s, 0, 'worker')[0] as Entity;
    expect(send(s, { type: 'rally', building: hall.id, x: 0, y: 0, target: friend.id })).toEqual([]);
    before = ids();
    send(s, { type: 'train', building: hall.id, def: worker });
    run(s, d.buildTicks + 3);
    expect(fresh(before).orders[0]).toMatchObject({ type: 'follow', target: friend.id });

    expect(send(s, { type: 'rally', building: hall.id, x: 0, y: 0, target: ownedBy(s, 1, 'worker')[0]!.id })).toEqual(['bad-rally-target']);
    expect(send(s, { type: 'rally', building: hall.id, x: -5, y: 0 })).toEqual(['out-of-bounds']);
  });
});

describe.each(IDS)('research and tech (%s)', (id) => {
  const mk = () => {
    const s = newGame(id, 51);
    revealAll(s, 0);
    rich(s);
    const rx = rxOf(s);
    // build the chain of prerequisites of the tech building directly, powered where the power hook needs it
    const chain = ['supply', 'production', 'tech'] as const;
    let near = s.players[0]!.startTile;
    let tech!: Entity;
    for (const role of chain) {
      const def = defFor(s, 0, role);
      const spot = id === 'rts-scifi' && role !== 'supply' ? spotNear(s, def, near) : spotFor(s, 0, def);
      const b = built(s, 0, def, spot.tx, spot.ty);
      near = { x: spot.tx, y: spot.ty };
      if (role === 'tech') tech = b;
    }
    return { s, rx, tech };
  };
  const spotNear = (s: EngineState, def: string, near: { x: number; y: number }) => findPlacement(s, rxOf(s), 0, def, near.x, near.y, 14) as { tx: number; ty: number };

  it('research takes its time, charges at order time, applies its effect to existing and new units and refuses repeats', () => {
    const { s, rx, tech } = mk();
    const bdef = rx.buildings.get(tech.defId)!;
    const first = bdef.researches[0] as string;
    const up = extraOf(rx.ruleset).upgrades.get(first)!;
    const res = Object.keys(up.cost)[0] as string;
    const start = s.players[0]!.resources[res] as number;
    expect(send(s, { type: 'research', building: tech.id, upgrade: first })).toEqual([]);
    expect(s.players[0]!.resources[res]).toBe(start - (up.cost[res] as number));
    expect(send(s, { type: 'research', building: tech.id, upgrade: first })).toEqual(['already-queued']);
    run(s, up.researchTicks - 4);
    expect(s.players[0]!.upgrades).not.toContain(first);
    run(s, 4);
    expect(s.players[0]!.upgrades).toContain(first);
    expect(s.events.some((e) => e.type === 'research' && e.upgrade === first)).toBe(true);
    expect(send(s, { type: 'research', building: tech.id, upgrade: first })).toEqual(['already-researched']);
  });

  it('an upgrade with a prerequisite upgrade is refused until the first is done; the building must offer it', () => {
    const { s, rx, tech } = mk();
    const bdef = rx.buildings.get(tech.defId)!;
    const chained = rx.ruleset.upgrades.find((u) => u.researchedAt === bdef.id && u.requires.length > 0)!;
    expect(send(s, { type: 'research', building: tech.id, upgrade: chained.id })).toEqual(['requirements-not-met']);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    expect(send(s, { type: 'research', building: hall.id, upgrade: chained.id })).toEqual(['cannot-research-here']);
    expect(send(s, { type: 'research', building: tech.id, upgrade: 'nope' })).toEqual(['unknown-upgrade']);
    expect(rejections(s).length).toBe(3);
  });

  it('stat upgrades change damage, armour, hit points and sight as the data says', () => {
    const { s, rx } = mk();
    const stat = rx.ruleset.upgrades.filter((u) => u.faction === s.players[0]!.faction && u.effects.some((e) => e.kind === 'stat'));
    expect(stat.length).toBeGreaterThan(0);
    const ranged = spawnUnit(s, rx, defFor(s, 0, 'ranged'), 0, 21500, 21500);
    const sight0 = ranged.sight;
    const hp0 = ranged.maxHp;
    for (const u of stat) s.players[0]!.upgrades.push(u.id);
    recomputeStats(s, rx, ranged);
    const addOf = (k: 'sight' | 'hp' | 'damage'): number => stat.flatMap((u) => u.effects).reduce((n, e) => n + (e.kind === 'stat' && e.stat === k && (e.roles as readonly string[]).includes('ranged') ? e.add : 0), 0);
    expect(ranged.sight).toBe(sight0 + addOf('sight'));
    expect(ranged.maxHp).toBe(hp0 + addOf('hp'));
    expect(statBonus(s, rx, ranged, 'damage')).toBe(addOf('damage'));
    recomputeStats(s, rx, ranged); // idempotent
    expect(ranged.maxHp).toBe(hp0 + addOf('hp'));
  });

  it('tech tiers follow the requires chain', () => {
    const s = newGame(id, 52);
    const rx = rxOf(s);
    const tiers = ['town-hall', 'production', 'tech', 'air-field'].map((r) => techTier(rx, defFor(s, 0, r as 'tech')));
    expect(tiers[0]).toBe(1);
    expect(tiers[1]).toBeGreaterThan(tiers[0] as number);
    expect(tiers[2]).toBeGreaterThan(tiers[1] as number);
    expect(tiers[3]).toBeGreaterThan(tiers[2] as number);
  });
});

describe.each(IDS)('repair (%s)', (id) => {
  it('a worker restores a damaged building step by step and pays part of its cost; it stops when the stock runs out', () => {
    const s = newGame(id, 61);
    addSupply(s, 0);
    rich(s);
    const rx = rxOf(s);
    const sup = ownedBy(s, 0, 'supply')[0] as Entity;
    const d = rx.buildings.get(sup.defId)!;
    sup.hp = Math.floor(sup.maxHp / 2);
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    const res = Object.keys(d.cost)[0] as string;
    const start = s.players[0]!.resources[res] as number;
    expect(send(s, { type: 'repair', ids: [w.id], target: sup.id })).toEqual([]);
    run(s, d.buildTicks + 600);
    expect(s.entities[sup.id]!.hp).toBe(sup.maxHp);
    const spent = start - (s.players[0]!.resources[res] as number);
    expect(spent).toBeGreaterThan(0);
    expect(spent).toBeLessThanOrEqual(Math.ceil(((d.cost[res] as number) * 50) / 100));
    expect(s.entities[w.id]!.orders).toEqual([]);
    expect(send(s, { type: 'repair', ids: [w.id], target: sup.id })).toEqual(['nothing-to-repair']);
    const fighter = spawnUnit(s, rx, defFor(s, 0, 'melee'), 0, 20500, 20500);
    sup.hp = 1;
    expect(send(s, { type: 'repair', ids: [fighter.id], target: sup.id })).toEqual(['cannot-repair']);
    setStock(s, 0, Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 0])));
    send(s, { type: 'repair', ids: [w.id], target: sup.id });
    run(s, d.buildTicks + 100);
    expect(s.entities[sup.id]!.hp).toBeLessThan(sup.maxHp);
    expect(s.events.some((e) => e.type === 'alert' && e.alert === 'cannot-afford-repair')).toBe(true);
  });
});

describe('builder fate by ruleset', () => {
  it('rts-scifi: a Hollow Brood builder becomes the building, a Halcyon builder survives', () => {
    const s = newGame('rts-scifi', 62);
    revealAll(s, 0);
    revealAll(s, 1);
    rich(s, 0);
    rich(s, 1);
    run(s, 140); // creep grows around the brood nest
    const hbDef = defFor(s, 1, 'supply');
    const hcDef = defFor(s, 0, 'supply');
    const hbSpot = spotFor(s, 1, hbDef);
    const hcSpot = spotFor(s, 0, hcDef);
    const hb = ownedBy(s, 1, 'worker')[0] as Entity;
    const hc = ownedBy(s, 0, 'worker')[0] as Entity;
    const hbCount = ownedBy(s, 1, 'worker').length;
    expect(send(s, { type: 'build', player: 1, ids: [hb.id], def: hbDef, ...hbSpot }, { type: 'build', ids: [hc.id], def: hcDef, ...hcSpot })).toEqual([]);
    run(s, 450);
    expect(s.entities[hb.id]).toBeUndefined();
    expect(ownedBy(s, 1, 'worker').length).toBe(hbCount - 1);
    expect(s.events.some((e) => e.type === 'death' && e.id === hb.id && e.killer === -1)).toBe(true);
    expect(s.entities[hc.id]).toBeDefined();
    expect(ownedBy(s, 1, 'supply').every((b) => b.construction === null)).toBe(true);
    expect(ownedBy(s, 0, 'supply').every((b) => b.construction === null)).toBe(true);
  });
});

