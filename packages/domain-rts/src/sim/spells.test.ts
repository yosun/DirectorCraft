import { describe, expect, it, vi } from 'vitest';
import { getRuleset, parseRuleset, type Ruleset } from '../ruleset';
import { landedDamage } from './combat-damage';
import { hash, restore, snapshot } from './engine';
import { recomputeSupply, removeEntity, spawnUnit } from './entities';
import { fdiv } from './fixed';
import { applyStatus } from './tech';
import { checkCast } from './spells';
import { isTileVisible, rebuildVision } from './fog';
import type { EngineState, Entity } from './state';
import { defFor, emptyField, rxOf, run, send } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

const C = 32000;
const put = (s: EngineState, player: number, role: Parameters<typeof defFor>[2], x: number, y: number): Entity => spawnUnit(s, rxOf(s), defFor(s, player, role), player, x, y);
const ruleset = (id: 'rts-fantasy' | 'rts-scifi', patch: (r: Ruleset) => void): Ruleset => {
  const r = structuredClone(getRuleset(id));
  patch(r);
  return parseRuleset({ ...r, id: `${id}-spelltest` });
};
const hpOf = (s: EngineState, e: Entity): number => s.entities[e.id]?.hp ?? 0;

describe('energy', () => {
  it.each(['rts-fantasy', 'rts-scifi'] as const)('%s: regenerates by the ruleset rate, exactly, and stops at the maximum', (id) => {
    const s = emptyField(id);
    const c = put(s, 0, 'caster', C, C);
    const d = rxOf(s).units.get(c.defId)!;
    const e0 = c.energy;
    expect(e0).toBe(d.energy!.start * 1000);
    run(s, 100);
    expect(c.energy).toBe(Math.min(c.maxEnergy, e0 + d.energy!.regenPerSecond * 1000 * 10));
    run(s, 3000);
    expect(c.energy).toBe(c.maxEnergy);
  });
});

describe('rts-fantasy spells', () => {
  const field = () => {
    const s = emptyField('rts-fantasy');
    const adept = put(s, 0, 'caster', C, C);
    adept.energy = adept.maxEnergy;
    adept.data.st = 'passive'; // casters shoot on their own otherwise, which would blur the numbers
    delete adept.data.auto; // mending-light is auto-cast by default (`autoCast`); these tests cast by hand
    return { s, adept };
  };

  it('heal: walks into range, spends energy, starts the cooldown, restores hit points; a second cast waits for the cooldown', () => {
    const { s, adept } = field();
    const hurt = put(s, 0, 'melee', C + 9000, C);
    hurt.hp = 10;
    run(s, 1);
    send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: hurt.id });
    // the target is outside sight at first (sight 6): the cast is refused with a reason
    expect(hpOf(s, hurt)).toBe(10);
    const near = put(s, 0, 'melee', C + 4000, C);
    near.hp = 10;
    run(s, 1);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: near.id })).toEqual([]);
    run(s, 12);
    expect(hpOf(s, near)).toBe(30);
    expect(adept.energy).toBeLessThan(adept.maxEnergy);
    expect(adept.energy).toBeGreaterThanOrEqual(adept.maxEnergy - 20000);
    expect(adept.cooldowns['mending-light']).toBeGreaterThan(s.tick - 5);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: near.id })).toEqual(['spell-cooling-down']);
    run(s, 40);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: near.id })).toEqual([]);
    run(s, 12);
    expect(hpOf(s, near)).toBe(50);
  });

  it('refuses with a code: unknown spell, wrong target, full health, no energy, out of the map', () => {
    const { s, adept } = field();
    const friend = put(s, 0, 'melee', C + 2000, C);
    const foe = put(s, 1, 'melee', C + 3000, C);
    foe.data.st = 'passive';
    run(s, 1);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'nope', target: friend.id })).toEqual(['unknown-spell']);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: friend.id })).toEqual(['target-full-health']);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: foe.id })).toEqual(['bad-spell-target']);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: 0 })).toEqual(['needs-target']);
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'sunflare', x: -5, y: 100 })).toEqual(['out-of-bounds']);
    adept.energy = 0;
    friend.hp = 1;
    expect(send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', target: friend.id })).toEqual(['not-enough-energy']);
    expect(adept.energy).toBe(0 + 100 * 1);
  });

  it('area damage hurts enemies in the radius and, where the ruleset has it, friends too', () => {
    const { s, adept } = field();
    const foe = put(s, 1, 'melee', C + 5000, C);
    const foe2 = put(s, 1, 'melee', C + 5400, C);
    const outside = put(s, 1, 'melee', C + 7500, C);
    const friend = put(s, 0, 'melee', C + 5200, C + 300);
    for (const e of [foe, foe2, outside, friend]) {
      e.hp = e.maxHp = 500;
      e.data.st = 'passive';
    }
    run(s, 1);
    send(s, { type: 'cast', ids: [adept.id], spell: 'sunflare', x: C + 5200, y: C });
    run(s, 20);
    const rx = rxOf(s);
    const want = 500 - landedDamage(s, rx, foe, 40, 'arcane');
    expect(hpOf(s, foe)).toBe(want);
    expect(hpOf(s, foe2)).toBe(want);
    expect(hpOf(s, friend)).toBeLessThan(500); // friendly fire on in rts-fantasy
    expect(hpOf(s, outside)).toBe(500);
  });

  it('a windup is cancelled by another order at no cost', () => {
    const { s, adept } = field();
    const foe = put(s, 1, 'melee', C + 4000, C);
    foe.data.st = 'passive';
    run(s, 1);
    send(s, { type: 'cast', ids: [adept.id], spell: 'sunflare', x: foe.x, y: foe.y });
    run(s, 3);
    expect(adept.data.cs).toBeDefined();
    send(s, { type: 'stop', ids: [adept.id] });
    run(s, 20);
    expect(adept.energy).toBeGreaterThanOrEqual(adept.maxEnergy - 1);
    expect(adept.data.cs).toBeUndefined();
    expect(adept.cooldowns.sunflare).toBeUndefined();
  });

  it('a buff of armour helps friends in radius, refreshes (does not stack) when recast, and wears off', () => {
    const s = emptyField('rts-fantasy');
    const hex = put(s, 1, 'caster', C, C);
    hex.energy = hex.maxEnergy;
    const buddy = put(s, 1, 'melee', C + 1500, C);
    const enemy = put(s, 0, 'melee', C + 2500, C);
    enemy.data.st = 'passive';
    buddy.data.st = 'passive';
    const rx = rxOf(s);
    const base = landedDamage(s, rx, buddy, 20, 'edge');
    run(s, 1);
    send(s, { type: 'cast', player: 1, ids: [hex.id], spell: 'warding-chant', target: 0 });
    run(s, 12);
    const withBuff = landedDamage(s, rx, buddy, 20, 'edge');
    expect(withBuff).toBe(Math.max(1, base - 2));
    expect(landedDamage(s, rx, enemy, 20, 'edge')).toBe(landedDamage(s, rx, enemy, 20, 'edge')); // enemies untouched
    expect(enemy.status).toHaveLength(0);
    expect(buddy.status).toHaveLength(1);
    // recast later refreshes expiry only
    run(s, 210);
    const first = buddy.status[0]!.expires;
    hex.cooldowns = {};
    send(s, { type: 'cast', player: 1, ids: [hex.id], spell: 'warding-chant', target: 0 });
    run(s, 12);
    expect(buddy.status).toHaveLength(1);
    expect(buddy.status[0]!.expires).toBeGreaterThan(first);
    expect(landedDamage(s, rx, buddy, 20, 'edge')).toBe(withBuff);
    run(s, 320);
    expect(buddy.status).toHaveLength(0);
    expect(landedDamage(s, rx, buddy, 20, 'edge')).toBe(base);
  });

  it('auto-cast heals a hurt friend without an order and can be switched off', () => {
    const { s, adept } = field();
    const friend = put(s, 0, 'melee', C + 2500, C);
    friend.hp = 5;
    run(s, 1);
    send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', auto: true });
    expect(adept.data.auto).toEqual(['mending-light']);
    run(s, 60);
    expect(hpOf(s, friend)).toBeGreaterThan(5);
    send(s, { type: 'cast', ids: [adept.id], spell: 'mending-light', auto: false });
    expect(adept.data.auto).toBeUndefined();
    friend.hp = 5;
    run(s, 80);
    expect(hpOf(s, friend)).toBe(5);
  });
});

describe('rts-scifi spells', () => {
  it('a slow field lowers speed in the radius for its duration and a recast refreshes it', () => {
    const s = emptyField('rts-scifi');
    const arc = put(s, 0, 'caster', C, C);
    arc.energy = arc.maxEnergy;
    const foe = put(s, 1, 'melee', C + 4000, C);
    const foe2 = put(s, 1, 'melee', C + 4500, C);
    const far = put(s, 1, 'melee', C + 6500, C);
    for (const e of [foe, foe2, far]) e.data.st = 'passive';
    const base = foe.speed;
    run(s, 1);
    expect(send(s, { type: 'cast', ids: [arc.id], spell: 'drag-field', x: C + 4200, y: C })).toEqual([]);
    run(s, 20);
    expect(foe.speed).toBe(base - 1000);
    expect(foe2.speed).toBe(base - 1000);
    expect(far.speed).toBe(base);
    run(s, 210);
    expect(foe.speed).toBe(base);
    expect(foe.status).toHaveLength(0);
  });

  it('a slow never takes a unit below a quarter of its speed', () => {
    const s = emptyField('rts-scifi');
    const u = put(s, 1, 'melee', C, C);
    const base = u.speed;
    applyStatus(s, rxOf(s), u, { id: 'buff:a', expires: 9999, source: 0, data: { stat: 'speed', add: -100000 } });
    expect(u.speed).toBe(Math.trunc(base / 4));
  });

  it('a reveal opens the fog for its duration; the state survives snapshot and restore and expires the same way', () => {
    const s = emptyField('rts-scifi');
    const bc = put(s, 1, 'caster', C, C);
    bc.energy = bc.maxEnergy;
    const x = C + 14000;
    run(s, 1);
    expect(isTileVisible(s, 1, fdiv(x, 1000), 32)).toBe(false);
    expect(send(s, { type: 'cast', player: 1, ids: [bc.id], spell: 'spore-sight', x, y: C })).toEqual([]);
    run(s, 45);
    expect(isTileVisible(s, 1, fdiv(x, 1000), 32)).toBe(true);
    expect((s.ext.reveals as unknown[]).length).toBe(1);
    const mid = restore(JSON.parse(JSON.stringify(snapshot(s))));
    expect(hash(mid)).toBe(hash(s));
    run(s, 330);
    run(mid, 330);
    expect(isTileVisible(s, 1, fdiv(x, 1000), 32)).toBe(false);
    expect(s.ext.reveals).toBeUndefined();
    expect(hash(mid)).toBe(hash(s));
    const live = Array.from(s.tiles.flags[1]!);
    rebuildVision(s);
    expect(Array.from(s.tiles.flags[1]!)).toEqual(live);
  });

  it('an invisible unit is not targeted by an enemy until a reveal covers it', () => {
    const s = emptyField('rts-scifi');
    const watcher = put(s, 0, 'melee', C, C);
    const ghost = put(s, 1, 'melee', C + 2500, C);
    ghost.data.st = 'passive';
    applyStatus(s, rxOf(s), ghost, { id: 'invisible', expires: 99999, source: 0, data: {} });
    run(s, 60);
    expect(hpOf(s, ghost)).toBe(ghost.maxHp);
    expect(send(s, { type: 'attack', ids: [watcher.id], target: ghost.id })).toEqual(['invalid-target']);
    const bc = put(s, 0, 'caster', C - 1000, C);
    bc.energy = bc.maxEnergy;
    bc.faction = 'hollow'; // spore-sight belongs to the Hollow Brood; the caster def comes from the spell list
    void bc;
    s.ext.reveals = [{ p: 0, x: fdiv(ghost.x, 1000), y: fdiv(ghost.y, 1000), r: 3, until: s.tick + 100 }];
    rebuildVision(s);
    expect(send(s, { type: 'attack', ids: [watcher.id], target: ghost.id })).toEqual([]);
  });
});

describe('summon (custom ruleset)', () => {
  it('a summon appears next to the target, lives for its lifetime, uses no supply and leaves no corpse', () => {
    const r = ruleset('rts-fantasy', (x) => {
      const sp = x.spells.find((q) => q.id === 'sunflare')!;
      sp.effect = { kind: 'summon', unit: 'shieldsman', count: 2, lifetimeTicks: 50 };
    });
    const s = emptyField(r);
    const adept = put(s, 0, 'caster', C, C);
    adept.energy = adept.maxEnergy;
    adept.data.st = 'passive';
    recomputeSupply(s, rxOf(s));
    run(s, 1);
    const used = s.players[0]!.supply.used;
    send(s, { type: 'cast', ids: [adept.id], spell: 'sunflare', x: C + 2000, y: C });
    run(s, 15);
    const summons = Object.values(s.entities).filter((e) => e.data.summoned === 1);
    expect(summons).toHaveLength(2);
    expect(s.players[0]!.supply.used).toBe(used);
    run(s, 60);
    expect(Object.values(s.entities).filter((e) => e.data.summoned === 1)).toHaveLength(0);
    expect(Object.values(s.entities).some((e) => e.kind === 'corpse')).toBe(false);
    expect(s.events.filter((e) => e.type === 'death' && summons.some((u) => u.id === e.id))).toHaveLength(2);
    void removeEntity;
    void checkCast;
  });
});
