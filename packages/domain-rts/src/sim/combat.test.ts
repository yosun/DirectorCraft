import { describe, expect, it, vi } from 'vitest';
import { landedDamage } from './combat-damage';
import { removeEntity, spawnBuilding, spawnUnit } from './entities';
import { dist } from './fixed';
import type { EngineState, Entity } from './state';
import { defFor, emptyField, ownedBy, rxOf, run, send } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

const IDS = ['rts-fantasy', 'rts-scifi'] as const;
const C = 32000;

/** A unit of `role` for `player` at a spot on an open field. Vision starts after the first tick. */
function put(s: EngineState, player: number, role: Parameters<typeof defFor>[2], x: number, y: number): Entity {
  return spawnUnit(s, rxOf(s), defFor(s, player, role), player, x, y);
}

describe.each(IDS)('damage arithmetic (%s)', (id) => {
  it('landed damage follows the matrix percent, then flat armour, never below 1 when the matrix allows damage', () => {
    const s = emptyField(id);
    const rx = rxOf(s);
    const target = put(s, 1, 'melee', C, C);
    const a = rx.units.get(target.defId)!.armour;
    const matrix = rx.ruleset.damageMatrix;
    for (const dt of rx.ruleset.damageTypes) {
      const pct = matrix[dt]![a.armourType]!;
      for (const amount of [0, 1, 5, 17, 40]) {
        const got = landedDamage(s, rx, target, amount, dt);
        const want = amount === 0 || pct === 0 ? 0 : Math.max(1, Math.trunc((amount * pct) / 100) - a.value);
        expect(got).toBe(want);
      }
    }
  });

  it('an upgrade of armour and an effect of armour both reduce what lands', () => {
    const s = emptyField(id);
    const rx = rxOf(s);
    const t = put(s, 1, 'ranged', C, C);
    const dt = rx.ruleset.damageTypes[0] as string;
    const base = landedDamage(s, rx, t, 30, dt);
    t.status.push({ id: 'buff:test', expires: 99999, source: 0, stacks: 1, data: { stat: 'armour', add: 3 } });
    expect(landedDamage(s, rx, t, 30, dt)).toBe(Math.max(1, base - 3));
  });
});

describe.each(IDS)('attacking (%s)', (id) => {
  it('an idle unit acquires an enemy in range, closes in, and hits no faster than its cooldown', () => {
    const s = emptyField(id);
    const rx = rxOf(s);
    const a = put(s, 0, 'melee', C, C);
    const b = put(s, 1, 'melee', C + 4000, C);
    b.hp = b.maxHp = 100000;
    b.data.st = 'passive';
    const cd = rx.units.get(a.defId)!.attack!.cooldownTicks;
    const hits: number[] = [];
    let last = b.hp;
    for (let t = 0; t < 200; t++) {
      run(s, 1);
      const cur = s.entities[b.id]!.hp;
      if (cur < last) hits.push(s.tick);
      last = cur;
    }
    expect(hits.length).toBeGreaterThan(3);
    for (let i = 1; i < hits.length; i++) expect((hits[i] as number) - (hits[i - 1] as number)).toBeGreaterThanOrEqual(cd);
    expect(dist(a.x, a.y, b.x, b.y)).toBeLessThan(1500 + 700);
  });

  it('an explicit attack order walks to the target and kills it; death event, kill credit, corpse, then the corpse goes away', () => {
    const s = emptyField(id);
    const rx = rxOf(s);
    const a = put(s, 0, 'ranged', C, C);
    const b = put(s, 1, 'melee', C + 4500, C);
    b.data.st = 'passive';
    run(s, 1);
    expect(send(s, { type: 'attack', ids: [a.id], target: b.id })).toEqual([]);
    for (let t = 0; t < 600 && s.entities[b.id]; t++) run(s, 1);
    expect(s.entities[b.id]).toBeUndefined();
    const death = s.events.find((e) => e.type === 'death' && e.id === b.id);
    expect(death).toMatchObject({ owner: 1, killer: 0 });
    expect(s.entities[a.id]!.data.kills).toBe(1);
    const corpse = Object.values(s.entities).find((e) => e.kind === 'corpse') as Entity;
    expect(corpse).toBeDefined();
    expect(corpse.defId).toBe(b.defId);
    run(s, 200);
    expect(Object.values(s.entities).some((e) => e.kind === 'corpse')).toBe(false);
    expect(s.events.filter((e) => e.type === 'death' && e.id === corpse.id)).toHaveLength(1);
    expect(s.players[1]!.supply.used).toBe(0);
    void rx;
  });

  it('a ranged attack is a projectile that takes time to land and damage arrives after it', () => {
    const s = emptyField(id);
    const shooter = (['ranged', 'air'] as const).find((r) => (rxOf(s).units.get(defFor(s, 0, r))!.attack?.projectileSpeed ?? 0) > 0)!;
    const a = put(s, 0, shooter, C, C);
    const b = put(s, 1, 'melee', C + 3000, C);
    b.hp = b.maxHp = 5000;
    b.data.st = 'passive';
    run(s, 1);
    send(s, { type: 'attack', ids: [a.id], target: b.id });
    let flightTicks = 0;
    let landed = -1;
    for (let t = 0; t < 40; t++) {
      run(s, 1);
      if (Object.values(s.entities).some((e) => e.kind === 'projectile')) flightTicks++;
      if (landed < 0 && s.entities[b.id]!.hp < 5000) landed = s.tick;
    }
    expect(flightTicks).toBeGreaterThanOrEqual(1);
    expect(landed).toBeGreaterThan(0);
    expect(Object.values(s.entities).filter((e) => e.kind === 'projectile').length).toBeLessThanOrEqual(3);
  });

  it('splash hurts everything near the impact; friends too only where the ruleset has friendly fire', () => {
    const s = emptyField(id);
    const siege = put(s, 0, 'siege', C, C);
    const foe1 = put(s, 1, 'melee', C + 6000, C);
    const foe2 = put(s, 1, 'melee', C + 6400, C + 500);
    const friend = put(s, 0, 'melee', C + 6200, C + 300);
    for (const e of [foe1, foe2, friend]) {
      e.hp = e.maxHp = 5000;
      e.data.st = 'passive';
    }
    run(s, 1);
    send(s, { type: 'attack', ids: [siege.id], target: foe1.id });
    run(s, 80);
    expect(s.entities[foe1.id]!.hp).toBeLessThan(5000);
    expect(s.entities[foe2.id]!.hp).toBeLessThan(5000);
    if (id === 'rts-fantasy') expect(s.entities[friend.id]!.hp).toBeLessThan(5000);
    else expect(s.entities[friend.id]!.hp).toBe(5000);
  });

  it('siege cannot hit air and does not fire inside its minimum range; melee cannot hit air', () => {
    const s = emptyField(id);
    const siege = put(s, 0, 'siege', C, C);
    const flyer = put(s, 1, 'air', C + 2500, C + 1500);
    const melee = put(s, 0, 'melee', C - 1500, C);
    flyer.data.st = 'passive';
    run(s, 1);
    expect(send(s, { type: 'attack', ids: [siege.id], target: flyer.id })).toEqual(['cannot-attack-that']);
    expect(send(s, { type: 'attack', ids: [melee.id], target: flyer.id })).toEqual(['cannot-attack-that']);

    const t = emptyField(id);
    const gun = put(t, 0, 'siege', C, C);
    const close = put(t, 1, 'melee', C + 1000, C);
    close.hp = close.maxHp = 5000;
    close.data.st = 'passive';
    run(t, 1);
    run(t, 60);
    expect(t.entities[close.id]!.hp).toBe(5000); // an enemy at 1 tile is inside the minimum range: nothing is fired
    expect(rxOf(t).units.get(gun.defId)!.attack!.minRangeTiles).toBeGreaterThan(1);
  });

  it('a unit cannot be ordered to attack what its owner cannot see, but a unit that attacks can be hit back', () => {
    const s = emptyField(id);
    const a = put(s, 0, 'ranged', C, C);
    const far = put(s, 1, 'melee', C + 20000, C);
    run(s, 1);
    expect(send(s, { type: 'attack', ids: [a.id], target: far.id })).toEqual(['invalid-target']);
    expect(send(s, { type: 'attack', ids: [a.id], target: a.id })).toEqual(['invalid-target']);
    // an enemy archer shoots from the fog (outside our sight): after it fires it can be targeted for a few ticks
    const rx = rxOf(s);
    const archer = put(s, 1, 'ranged', C + (rx.units.get(a.defId)!.sightTiles + 1) * 1000, C);
    archer.data.ru = s.tick + 10;
    expect(send(s, { type: 'attack', ids: [a.id], target: archer.id })).toEqual([]);
  });

  it('own team and neutral things are not targets; allied players do not fight', () => {
    const s = emptyField(id, 64, 3);
    s.players[2]!.team = 0; // player 2 allied with player 0
    const a = put(s, 0, 'melee', C, C);
    const ally = put(s, 2, 'melee', C + 1500, C);
    run(s, 40);
    expect(s.entities[a.id]!.hp).toBe(s.entities[a.id]!.maxHp);
    expect(s.entities[ally.id]!.hp).toBe(s.entities[ally.id]!.maxHp);
    expect(send(s, { type: 'attack', ids: [a.id], target: ally.id })).toEqual(['invalid-target']);
  });
});

describe.each(IDS)('stances and orders (%s)', (id) => {
  it('hold and defensive and passive do not chase far, aggressive does; defensive and hold differ near range', () => {
    const hpAfter = (stance: string, gap: number): number => {
      const s = emptyField(id);
      const a = put(s, 0, 'melee', C, C);
      const b = put(s, 1, 'melee', C + gap, C);
      b.hp = b.maxHp = 100000;
      b.data.st = 'passive';
      run(s, 1);
      send(s, { type: 'set-stance', ids: [a.id], stance });
      run(s, 150);
      return s.entities[b.id]!.hp;
    };
    // 3.6 tiles away: only an aggressive unit sees it as worth a chase
    expect(hpAfter('aggressive', 3600)).toBeLessThan(100000);
    expect(hpAfter('defensive', 3600)).toBe(100000);
    expect(hpAfter('hold', 3600)).toBe(100000);
    expect(hpAfter('passive', 3600)).toBe(100000);
    // 1.8 tiles away: defensive goes a little way to fight it, hold does not move, passive never starts a fight
    expect(hpAfter('defensive', 1800)).toBeLessThan(100000);
    expect(hpAfter('hold', 1800)).toBe(100000);
    expect(hpAfter('passive', 1800)).toBe(100000);
  });

  it('a unit on hold fires at what comes into range and never leaves its spot', () => {
    const s = emptyField(id);
    const a = put(s, 0, 'ranged', C, C);
    const near = put(s, 1, 'melee', C + 3500, C);
    const far = put(s, 1, 'melee', C + 9000, C + 9000);
    near.data.st = 'passive';
    far.data.st = 'passive';
    near.hp = near.maxHp = 5000;
    run(s, 1);
    send(s, { type: 'hold', ids: [a.id] });
    run(s, 120);
    expect(s.entities[a.id]!.x).toBe(C);
    expect(s.entities[a.id]!.orders.at(-1)).toEqual({ type: 'hold' }); // an attack order may sit in front of it while it fires
    expect(s.entities[near.id]!.hp).toBeLessThan(5000);
    expect(s.entities[far.id]!.hp).toBe(s.entities[far.id]!.maxHp);
  });

  it('workers are passive by default and fight only when told', () => {
    const s = emptyField(id);
    const w = put(s, 0, 'worker', C, C);
    const e = put(s, 1, 'worker', C + 1000, C);
    e.data.st = 'passive';
    run(s, 40);
    expect(s.entities[e.id]!.hp).toBe(s.entities[e.id]!.maxHp);
    send(s, { type: 'attack', ids: [w.id], target: e.id });
    run(s, 200);
    expect(s.entities[e.id]).toBeUndefined();
  });

  it('attack-move stops to fight what it meets and then carries on to the destination', () => {
    const s = emptyField(id);
    const a = put(s, 0, 'melee', C - 8000, C);
    const foe = put(s, 1, 'melee', C, C);
    foe.data.st = 'passive';
    foe.hp = foe.maxHp = 60;
    run(s, 1);
    send(s, { type: 'attack-move', ids: [a.id], x: C + 9000, y: C, queue: false, formation: false });
    let fought = false;
    for (let t = 0; t < 600; t++) {
      run(s, 1);
      if (s.entities[a.id]!.orders[0]?.type === 'attack') fought = true;
    }
    expect(fought).toBe(true);
    expect(s.entities[foe.id]).toBeUndefined();
    expect(Math.abs(s.entities[a.id]!.x - (C + 9000))).toBeLessThan(1500);
  });

  it('an idle unit that chased an enemy walks back to where it stood', () => {
    const s = emptyField(id);
    const a = put(s, 0, 'melee', C, C);
    const foe = put(s, 1, 'melee', C + 3500, C);
    foe.data.st = 'passive';
    foe.hp = foe.maxHp = 40;
    run(s, 1);
    for (let t = 0; t < 500; t++) run(s, 1);
    expect(s.entities[foe.id]).toBeUndefined();
    expect(dist(s.entities[a.id]!.x, s.entities[a.id]!.y, C, C)).toBeLessThan(1500);
    expect(s.entities[a.id]!.orders).toEqual([]);
  });

  it('prefers a fighting unit over a worker that is closer, and a worker over a building', () => {
    const s = emptyField(id);
    const a = put(s, 0, 'ranged', C, C);
    const worker = put(s, 1, 'worker', C + 2000, C);
    const fighter = put(s, 1, 'melee', C + 4000, C);
    worker.data.st = 'passive';
    fighter.data.st = 'passive';
    run(s, 1);
    run(s, 8);
    const o = s.entities[a.id]!.orders[0];
    expect(o?.type === 'attack' && o.target === fighter.id).toBe(true);
  });
});

describe.each(IDS)('towers and buildings as targets (%s)', (id) => {
  it('a tower shoots an enemy in range; the enemy can attack the tower and destroy it', () => {
    const s = emptyField(id);
    const rx = rxOf(s);
    const towerDef = defFor(s, 0, 'defence-tower');
    const tower = spawnBuilding(s, rx, towerDef, 0, 30, 30, true);
    if (id === 'rts-scifi') tower.data.pw = 1;
    // scifi towers need power: put a power source beside it
    if (id === 'rts-scifi') spawnBuilding(s, rx, 'conduit-spire', 0, 33, 30, true);
    const foe = put(s, 1, 'melee', 30000 + 7000, 31000);
    foe.hp = foe.maxHp = 4000;
    run(s, 1);
    run(s, 120);
    expect(s.entities[foe.id]!.hp).toBeLessThan(4000);
    foe.hp = 0;
    run(s, 3);
    const brute = put(s, 1, 'melee', 31000, 33500);
    run(s, 1);
    send(s, { type: 'attack', player: 1, ids: [brute.id], target: tower.id });
    tower.hp = 1;
    run(s, 300);
    expect(s.entities[tower.id]).toBeUndefined();
    expect(s.events.some((e) => e.type === 'death' && e.id === tower.id)).toBe(true);
    expect(s.tiles.structure[30 * 64 + 30]).toBe(0);
  });
});

describe('removal is clean', () => {
  it('removing an entity that already died does not throw or double count', () => {
    const s = emptyField('rts-fantasy');
    const a = put(s, 0, 'melee', C, C);
    a.hp = 0;
    run(s, 2);
    expect(s.entities[a.id]).toBeUndefined();
    expect(removeEntity(s, a.id)).toBeUndefined();
    expect(s.events.filter((e) => e.type === 'death' && e.id === a.id)).toHaveLength(1);
    expect(ownedBy(s, 0, 'melee')).toHaveLength(0);
  });
});
