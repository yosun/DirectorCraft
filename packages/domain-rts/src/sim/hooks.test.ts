import { describe, expect, it, vi } from 'vitest';
import { findPlacement, validatePlacement } from './build';
import { dealDamage, landedDamage } from './combat-damage';
import { hash, restore, snapshot } from './engine';
import { spawnUnit } from './entities';
import { TILE, fdiv } from './fixed';
import { creepPatches, inPowerField, larvaeOf, larvaInfo, onCreep } from './hooks';
import { footprintOrigin } from './map';
import { liftOf } from './production-util';
import type { EngineState, Entity } from './state';
import { addSupply, built, defFor, emptyField, newGame, ownedBy, rejections, revealAll, rxOf, run, send, setStock } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

const C = 32000;
const rich = (s: EngineState, p: number): void => setStock(s, p, { minerals: 9000, gas: 9000 });

describe('larva and creep (Hollow Brood, rts-scifi)', () => {
  it('larvae accumulate on a timer up to the cap, training uses one, a cancel gives it back', () => {
    const s = newGame('rts-scifi', 71);
    rich(s, 1);
    const nest = ownedBy(s, 1, 'town-hall')[0] as Entity;
    const worker = defFor(s, 1, 'worker');
    run(s, 2);
    expect(larvaeOf(nest)).toBe(1);
    run(s, 110);
    expect(larvaeOf(nest)).toBe(2);
    run(s, 110);
    expect(larvaeOf(nest)).toBe(3);
    run(s, 300);
    expect(larvaeOf(nest)).toBe(3); // capped
    addSupply(s, 1); // room under the supply cap, so only larvae limit the queue
    const train = { player: 1, type: 'train', building: nest.id, def: worker };
    expect(send(s, train)).toEqual([]);
    expect(larvaeOf(nest)).toBe(2);
    send(s, train, train);
    expect(larvaeOf(nest)).toBe(0);
    expect(send(s, train)).toEqual(['no-larva']);
    expect(send(s, { player: 1, type: 'cancel-train', building: nest.id })).toEqual([]);
    expect(larvaeOf(nest)).toBe(1);
    run(s, 111);
    expect(larvaeOf(nest)).toBe(2);
  });

  it('larvaInfo tells the count, the cap and when the next one hatches (F-04)', () => {
    const s = newGame('rts-scifi', 71);
    const rs = rxOf(s).ruleset;
    const nest = ownedBy(s, 1, 'town-hall')[0] as Entity;
    run(s, 2);
    expect(larvaInfo(rs, nest)).toEqual({ count: 1, cap: 3, nextInTicks: 108 });
    run(s, 110);
    expect(larvaInfo(rs, nest)?.count).toBe(2);
    run(s, 220);
    expect(larvaInfo(rs, nest)).toEqual({ count: 3, cap: 3, nextInTicks: null });
    expect(larvaInfo(rs, ownedBy(s, 0, 'town-hall')[0] as Entity)).toBeNull(); // another faction's hall
  });

  it('creep spreads from the nest one tile at a time, covers a radius, speeds units on it and retreats when the source dies', () => {
    const s = newGame('rts-scifi', 72);
    const nest = ownedBy(s, 1, 'town-hall')[0] as Entity;
    const c = { x: fdiv(nest.x, TILE), y: fdiv(nest.y, TILE) };
    run(s, 5);
    expect(creepPatches(s)).toHaveLength(1);
    const near = (tiles: number): boolean => onCreep(s, c.x + tiles, c.y, 1);
    expect(near(1)).toBe(true);
    expect(near(8)).toBe(false);
    run(s, 80);
    expect(near(8)).toBe(true);
    expect(near(11)).toBe(false);
    run(s, 40);
    expect(creepPatches(s)[0]!.r).toBe(10);
    expect(onCreep(s, c.x, c.y, 0)).toBe(false); // creep belongs to its owner
    const worker = ownedBy(s, 1, 'worker')[0] as Entity;
    const base = rxOf(s).units.get(worker.defId)!.speed;
    expect(worker.speed).toBe(Math.trunc((base * 130) / 100));
    expect(ownedBy(s, 0, 'worker')[0]!.speed).toBe(rxOf(s).units.get(ownedBy(s, 0, 'worker')[0]!.defId)!.speed);
    built(s, 1, defFor(s, 1, 'production'), 5, 5); // keeps the player in the game when the nest falls
    nest.hp = 0;
    run(s, 2);
    for (let i = 0; i < 400 && creepPatches(s).length > 0; i++) run(s, 1);
    expect(creepPatches(s)).toHaveLength(0);
    expect(worker.speed).toBe(base);
    expect(s.entities[worker.id]!.data.creep).toBeUndefined();
  });

  it('Hollow Brood buildings other than the nest need creep under them', () => {
    const s = newGame('rts-scifi', 73);
    revealAll(s, 1);
    run(s, 140);
    const rx = rxOf(s);
    const pool = rx.buildings.get(defFor(s, 1, 'supply'))!;
    const nest = ownedBy(s, 1, 'town-hall')[0] as Entity;
    const o = footprintOrigin(nest);
    const seen = new Set<string>();
    for (let dy = -16; dy <= 16; dy++) for (let dx = -16; dx <= 16; dx++) seen.add(String(validatePlacement(s, rx, 1, pool, o.tx + dx, o.ty + dy)));
    expect(seen.has('needs-creep')).toBe(true);
    expect(seen.has('null')).toBe(true);
    const spot = findPlacement(s, rx, 1, pool.id, o.tx, o.ty, 14)!;
    expect(onCreep(s, spot.tx, spot.ty, 1)).toBe(true);
  });
});

describe('power fields and shields (Halcyon, rts-scifi)', () => {
  const setup = () => {
    const s = newGame('rts-scifi', 74);
    revealAll(s, 0);
    rich(s, 0);
    const rx = rxOf(s);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const o = footprintOrigin(hall);
    const spire = built(s, 0, defFor(s, 0, 'supply'), ...(Object.values(findPlacement(s, rx, 0, defFor(s, 0, 'supply'), o.tx, o.ty + 5, 10)!) as [number, number]));
    return { s, rx, hall, spire };
  };

  it('a building that needs power can only be placed inside the field of a finished power building', () => {
    const { s, rx, spire } = setup();
    const foundry = rx.buildings.get(defFor(s, 0, 'production'))!;
    const reasons = new Set<string>();
    for (let y = 2; y < 60; y += 1) for (let x = 2; x < 60; x += 1) reasons.add(String(validatePlacement(s, rx, 0, foundry, x, y)));
    expect(reasons.has('no-power-field')).toBe(true);
    expect(reasons.has('null')).toBe(true);
    const spot = findPlacement(s, rx, 0, foundry.id, spire.x / TILE, spire.y / TILE, 8)!;
    expect(inPowerField(s, rx, 0, (spot.tx * 2 + foundry.footprint.w) * 500, (spot.ty * 2 + foundry.footprint.h) * 500)).toBe(true);
    // the power building itself and the hall need none
    expect(validatePlacement(s, rx, 0, rx.buildings.get(spire.defId)!, 3, 3)).not.toBe('no-power-field');
  });

  it('an unpowered building cannot be queued at, a queue in progress stalls with a reason and resumes when power returns', () => {
    const { s, rx, spire } = setup();
    const foundryDef = defFor(s, 0, 'production');
    const spot = findPlacement(s, rx, 0, foundryDef, spire.x / TILE, spire.y / TILE, 8)!;
    const foundry = built(s, 0, foundryDef, spot.tx, spot.ty);
    const unit = defFor(s, 0, 'melee');
    expect(send(s, { type: 'train', building: foundry.id, def: unit })).toEqual([]);
    run(s, 20);
    spire.hp = 0;
    run(s, 2);
    expect(send(s, { type: 'train', building: foundry.id, def: unit })).toEqual(['unpowered']);
    run(s, 30);
    expect(foundry.data.stall).toBe('unpowered');
    const frozen = foundry.queue[0]!.progress;
    run(s, 30);
    expect(foundry.queue[0]!.progress).toBe(frozen);
    built(s, 0, defFor(s, 0, 'supply'), ...(Object.values(findPlacement(s, rx, 0, defFor(s, 0, 'supply'), spot.tx, spot.ty, 6)!) as [number, number]));
    run(s, 5);
    expect(foundry.data.stall).toBeUndefined();
    expect(foundry.queue[0]!.progress).toBeGreaterThan(frozen);
  });

  it('Halcyon units and buildings carry a shield of the hook percent; damage takes it first and it recharges after a pause', () => {
    const s = emptyField('rts-scifi');
    const rx = rxOf(s);
    const u = spawnUnit(s, rx, defFor(s, 0, 'melee'), 0, C, C);
    const enemy = spawnUnit(s, rx, defFor(s, 1, 'melee'), 1, C + 20000, C + 20000);
    run(s, 2);
    const shieldPct = (rx.ruleset.hooks.find((h) => h.kind === 'power-shields') as { shieldPct: number }).shieldPct;
    expect(u.maxShield).toBe(Math.trunc((u.maxHp * shieldPct) / 100));
    expect(u.shield).toBe(u.maxShield);
    expect(enemy.maxShield).toBe(0); // the Hollow Brood has no shields
    const hp0 = u.hp;
    const dt = rx.ruleset.damageTypes[0] as string;
    const dmg = landedDamage(s, rx, u, 10, dt);
    // hit it through the engine's damage function: shield first
    const sh0 = u.shield;
    dealDamage(s, rx, s.tick, u, 10, dt, { id: enemy.id, owner: 1 });
    expect(u.shield).toBe(sh0 - dmg);
    expect(u.hp).toBe(hp0);
    run(s, 90);
    expect(u.shield).toBe(sh0 - dmg); // delay not over
    run(s, 200);
    expect(u.shield).toBeGreaterThan(sh0 - dmg);
    run(s, 2000);
    expect(u.shield).toBe(u.maxShield);
    // overflow goes to hit points
    dealDamage(s, rx, s.tick, u, 1000, dt, { id: enemy.id, owner: 1 });
    expect(u.shield).toBe(0);
    expect(u.hp).toBeLessThan(hp0);
  });
});

describe('liftoff (Halcyon, rts-scifi)', () => {
  const setup = () => {
    const s = newGame('rts-scifi', 75);
    revealAll(s, 0);
    rich(s, 0);
    const rx = rxOf(s);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    const o = footprintOrigin(hall);
    const spire = built(s, 0, defFor(s, 0, 'supply'), ...(Object.values(findPlacement(s, rx, 0, defFor(s, 0, 'supply'), o.tx, o.ty + 5, 10)!) as [number, number]));
    const fdef = defFor(s, 0, 'production');
    const spot = findPlacement(s, rx, 0, fdef, spire.x / TILE, spire.y / TILE, 8)!;
    const foundry = built(s, 0, fdef, spot.tx, spot.ty);
    return { s, rx, hall, spire, foundry, spot };
  };

  it('lifts, flies, lands where ordered after the landing time, and works again', () => {
    const { s, rx, foundry, spot, spire } = setup();
    const o = footprintOrigin(foundry);
    expect(s.tiles.structure[o.ty * 64 + o.tx]).toBe(1);
    expect(send(s, { type: 'liftoff', building: foundry.id })).toEqual([]);
    expect(liftOf(foundry)?.s).toBe('lifting');
    expect(send(s, { type: 'train', building: foundry.id, def: defFor(s, 0, 'melee') })).toEqual(['is-lifted']);
    run(s, 40);
    expect(liftOf(foundry)?.s).toBe('air');
    expect(foundry.layer).toBe('air');
    expect(s.tiles.structure[o.ty * 64 + o.tx]).toBe(0);
    expect(send(s, { type: 'liftoff', building: foundry.id })).toEqual(['is-lifted']);
    // land two tiles to the side if the spot is legal, else anywhere legal in the field
    const target = findPlacement(s, rx, 0, foundry.defId, spot.tx + 2, spot.ty, 8, { ignore: foundry.id }) ?? spot;
    let dark: { tx: number; ty: number } | undefined;
    const fdef = rx.buildings.get(foundry.defId)!;
    for (let y = 2; y < 60 && !dark; y++) for (let x = 2; x < 60 && !dark; x++) if (validatePlacement(s, rx, 0, fdef, x, y, { ignore: foundry.id }) === 'no-power-field') dark = { tx: x, ty: y };
    expect(dark).toBeDefined();
    expect(send(s, { type: 'land', building: foundry.id, ...dark })).toEqual(['no-power-field']);
    void spire;
    expect(send(s, { type: 'land', building: foundry.id, tx: target.tx, ty: target.ty })).toEqual([]);
    for (let i = 0; i < 300 && liftOf(foundry); i++) run(s, 1);
    expect(liftOf(foundry)).toBeUndefined();
    expect(foundry.layer).toBe('ground');
    const n = footprintOrigin(foundry);
    expect([n.tx, n.ty]).toEqual([target.tx, target.ty]);
    expect(s.tiles.structure[n.ty * 64 + n.tx]).toBe(1);
    expect(send(s, { type: 'train', building: foundry.id, def: defFor(s, 0, 'melee') })).toEqual([]);
  });

  it('refuses: a building with a queue, a building that cannot lift, landing on the ground, landing on something', () => {
    const { s, foundry, spire, hall } = setup();
    send(s, { type: 'train', building: foundry.id, def: defFor(s, 0, 'melee') });
    expect(send(s, { type: 'liftoff', building: foundry.id })).toEqual(['queue-not-empty']);
    expect(send(s, { type: 'liftoff', building: spire.id })).toEqual(['not-liftable']);
    expect(send(s, { type: 'land', building: foundry.id, tx: 5, ty: 5 })).toEqual(['not-lifted']);
    send(s, { type: 'cancel-train', building: foundry.id });
    send(s, { type: 'liftoff', building: foundry.id });
    run(s, 40);
    const ho = footprintOrigin(hall);
    expect(send(s, { type: 'land', building: foundry.id, tx: ho.tx, ty: ho.ty })).toEqual(['occupied']);
    expect(send(s, { type: 'liftoff', building: 99999 })).toEqual(['target-missing']);
  });

  it('a lifted building is an air target and its death frees nothing that belongs to another building', () => {
    const { s, foundry, spire } = setup();
    send(s, { type: 'liftoff', building: foundry.id });
    run(s, 40);
    const so = footprintOrigin(spire);
    foundry.x = spire.x;
    foundry.y = spire.y;
    foundry.hp = 0;
    run(s, 2);
    expect(s.entities[foundry.id]).toBeUndefined();
    expect(s.tiles.structure[so.ty * 64 + so.tx]).toBe(1);
    expect(s.events.filter((e) => e.type === 'death' && e.id === foundry.id)).toHaveLength(1);
  });
});

describe('rts-fantasy activates no hook', () => {
  it('300 ticks of play leave no larvae, creep, shields, reveals or lift state; hook commands are refused', () => {
    const s = newGame('rts-fantasy', 76);
    const rx = rxOf(s);
    expect(rx.ruleset.hooks).toEqual([]);
    revealAll(s, 0);
    const hall = ownedBy(s, 0, 'town-hall')[0] as Entity;
    run(s, 300);
    // `seen` is the fog memory: the revealed enemy hall is on player 0's list. Nothing else (no larvae, creep, shield or lift state).
    expect(Object.keys(s.ext).sort()).toEqual(['seen', 'vic']);
    expect(s.ext.vic).toEqual({ armed: [0, 1] });
    for (const e of Object.values(s.entities)) {
      expect(e.maxShield).toBe(0);
      expect(e.data.lv).toBeUndefined();
      expect(e.data.lift).toBeUndefined();
      expect(e.data.creep).toBeUndefined();
    }
    expect(send(s, { type: 'liftoff', building: hall.id })).toEqual(['not-liftable']);
    expect(inPowerField(s, rx, 0, 0, 0)).toBe(true); // no power rule: nowhere is unpowered
    expect(rejections(s)).toEqual(['not-liftable']);
    const sup = rx.buildings.get(defFor(s, 0, 'supply'))!;
    expect(String(validatePlacement(s, rx, 0, sup, 20, 20))).not.toMatch(/creep|power/);
  });

  it('snapshot and restore in the middle of hook activity continue identically (rts-scifi)', () => {
    const s = newGame('rts-scifi', 77);
    run(s, 150);
    const copy = restore(JSON.parse(JSON.stringify(snapshot(s))));
    expect(hash(copy)).toBe(hash(s));
    run(s, 200);
    run(copy, 200);
    expect(hash(copy)).toBe(hash(s));
  });
});
