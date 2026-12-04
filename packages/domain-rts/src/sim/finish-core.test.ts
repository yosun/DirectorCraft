import { describe, expect, it, vi } from 'vitest';
import { getRuleset, parseRuleset, type Ruleset } from '../ruleset';
import { hash, restore, snapshot } from './engine';
import { spawnUnit } from './entities';
import { requirementsMet } from './production-util';
import { cargoOf } from './transport';
import type { EngineState, Entity } from './state';
import { built, defFor, emptyField, paint, rxOf, run, send, setStock } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

const C = 32000;
type Id = 'rts-fantasy' | 'rts-scifi';
const put = (s: EngineState, player: number, role: Parameters<typeof defFor>[2], x: number, y: number): Entity => spawnUnit(s, rxOf(s), defFor(s, player, role), player, x, y);
const patched = (id: Id, patch: (r: Ruleset) => void): Ruleset => {
  const r = structuredClone(getRuleset(id));
  patch(r);
  return parseRuleset({ ...r, id: `${id}-fctest` });
};

// ----------------------------------------------------------------------------------------------------------- building tiers

describe.each([
  ['rts-fantasy', 'crown-hall', 'crown-keep', 'crown-citadel', 'muster-hall', 'lore-hall', 'masonry'],
  ['rts-scifi', 'anchor-platform', 'orbital-platform', 'zenith-platform', 'foundry-bay', 'lattice-lab', 'bulwark-plating'],
] as const)('building tiers (%s)', (id, base, tier2, tier3, need2, need3, research) => {
  const field = () => {
    const s = emptyField(id);
    const hall = built(s, 0, base, 20, 20);
    setStock(s, 0, { gold: 5000, lumber: 5000, minerals: 5000, gas: 5000 });
    return { s, hall };
  };

  it('is refused without the building the tier needs, and says so', () => {
    const { s, hall } = field();
    expect(send(s, { type: 'upgrade', building: hall.id })).toEqual(['requirements-not-met']);
    expect(hall.queue).toHaveLength(0);
  });

  it('upgrades in place: pays the target cost, keeps the building alive, becomes the target, gains its hit points', () => {
    const { s, hall } = field();
    built(s, 0, need2, 30, 20);
    const rx = rxOf(s);
    const target = rx.buildings.get(tier2)!;
    const before = Object.fromEntries(Object.keys(target.cost).map((r) => [r, s.players[0]!.resources[r] as number]));
    expect(send(s, { type: 'upgrade', building: hall.id })).toEqual([]);
    for (const r of Object.keys(target.cost)) expect(s.players[0]!.resources[r]).toBe((before[r] as number) - (target.cost[r] as number));
    expect(hall.queue).toMatchObject([{ kind: 'upgrade', def: tier2, total: target.buildTicks }]);
    const maxBefore = hall.maxHp;
    run(s, target.buildTicks - 3);
    expect(hall.defId).toBe(base);
    expect(hall.hp).toBeGreaterThan(0); // still standing while it works
    run(s, 6);
    expect(s.entities[hall.id]).toBe(hall);
    expect(hall).toMatchObject({ defId: tier2, role: 'town-hall', maxHp: target.hp });
    expect(hall.maxHp).toBeGreaterThan(maxBefore);
    expect(hall.hp).toBe(hall.maxHp); // full before, so the added points come with it
    expect(hall.queue).toHaveLength(0);
    expect(s.events.some((e) => e.type === 'complete' && e.id === hall.id && e.defId === tier2)).toBe(true);
    expect(s.events.some((e) => e.type === 'custom' && e.name === 'morph' && e.data.id === hall.id)).toBe(true);
  });

  it('a second upgrade is refused while one runs; a cancel refunds exactly and leaves the building as it was', () => {
    const { s, hall } = field();
    built(s, 0, need2, 30, 20);
    const stock = { ...s.players[0]!.resources };
    send(s, { type: 'upgrade', building: hall.id });
    expect(send(s, { type: 'upgrade', building: hall.id })).toEqual(['already-upgrading']);
    run(s, 40);
    expect(send(s, { type: 'cancel-train', building: hall.id, index: 0 })).toEqual([]);
    expect(s.players[0]!.resources).toEqual(stock);
    expect(hall).toMatchObject({ defId: base });
    expect(hall.queue).toHaveLength(0);
  });

  it('queue rule: items queued before the upgrade finish first, items behind it wait until the tier is done', () => {
    const { s, hall } = field();
    built(s, 0, need2, 30, 20);
    const worker = defFor(s, 0, 'worker');
    send(s, { type: 'train', building: hall.id, def: worker });
    send(s, { type: 'upgrade', building: hall.id });
    send(s, { type: 'train', building: hall.id, def: worker });
    expect(hall.queue.map((q) => q.kind)).toEqual(['train', 'upgrade', 'train']);
    const unitTotal = rxOf(s).units.get(worker)!.buildTicks;
    run(s, unitTotal + 5);
    expect(hall.queue.map((q) => q.kind)).toEqual(['upgrade', 'train']);
    expect(hall.queue[0]!.progress).toBeGreaterThan(0);
    expect(hall.queue[1]!.progress).toBe(0);
    run(s, rxOf(s).buildings.get(tier2)!.buildTicks + 5);
    expect(hall.defId).toBe(tier2);
    expect(hall.queue.map((q) => q.kind)).toEqual(['train']); // the tier trains the same worker
    expect(hall.queue[0]!.progress).toBeGreaterThan(0);
  });

  it('the tier counts for the building it grew from, and unlocks what lists it in `requires`', () => {
    const { s, hall } = field();
    built(s, 0, need2, 30, 20);
    built(s, 0, need3, 40, 20);
    built(s, 0, defFor(s, 0, 'supply'), 40, 25); // powers a lab where the ruleset has power fields
    const rx = rxOf(s);
    expect(requirementsMet(s, rx, 0, [base])).toBe(true);
    expect(requirementsMet(s, rx, 0, [tier2])).toBe(false);
    const lab = Object.values(s.entities).find((e) => e.defId === need3)!;
    expect(send(s, { type: 'research', building: lab.id, upgrade: research })).toEqual(['requirements-not-met']);
    send(s, { type: 'upgrade', building: hall.id });
    run(s, rx.buildings.get(tier2)!.buildTicks + 3);
    expect(requirementsMet(s, rx, 0, [base])).toBe(true); // a Keep satisfies "requires Hall"
    expect(requirementsMet(s, rx, 0, [tier2])).toBe(true);
    expect(send(s, { type: 'research', building: lab.id, upgrade: research })).toEqual([]);
  });

  it('two steps: the tier upgrades again, then has no further upgrade', () => {
    const { s, hall } = field();
    built(s, 0, need2, 30, 20);
    built(s, 0, need3, 40, 20);
    const rx = rxOf(s);
    send(s, { type: 'upgrade', building: hall.id });
    run(s, rx.buildings.get(tier2)!.buildTicks + 3);
    expect(send(s, { type: 'upgrade', building: hall.id })).toEqual([]);
    run(s, rx.buildings.get(tier3)!.buildTicks + 3);
    expect(hall.defId).toBe(tier3);
    expect(send(s, { type: 'upgrade', building: hall.id })).toEqual(['no-upgrade']);
  });

  it('a tier still takes workers home and trains the faction worker (drop-off and producer data carry over)', () => {
    const { s, hall } = field();
    built(s, 0, need2, 30, 20);
    send(s, { type: 'upgrade', building: hall.id });
    run(s, rxOf(s).buildings.get(tier2)!.buildTicks + 3);
    expect(send(s, { type: 'train', building: hall.id, def: defFor(s, 0, 'worker') })).toEqual([]);
  });
});

describe('tier validation', () => {
  it('rejects a tier that changes role or footprint, loops, or can be built from scratch', () => {
    expect(() => patched('rts-fantasy', (r) => void (r.buildings.find((b) => b.id === 'crown-hall')!.upgradesTo = 'granary'))).toThrow(/role|footprint/);
    expect(() => patched('rts-fantasy', (r) => void (r.buildings.find((b) => b.id === 'crown-citadel')!.upgradesTo = 'crown-keep'))).toThrow(/loops|more than one/);
    expect(() => patched('rts-fantasy', (r) => void r.units.find((u) => u.id === 'serf')!.builds.push('crown-keep'))).toThrow(/upgrade target/);
    expect(() => patched('rts-fantasy', (r) => void (r.buildings.find((b) => b.id === 'crown-hall')!.upgradesTo = 'nope'))).toThrow(/unknown building/);
  });

  it('a unit or building can name a tier in `requires`, and is then available only after the upgrade', () => {
    const r = patched('rts-fantasy', (x) => void (x.units.find((u) => u.id === 'shieldsman')!.requires = ['crown-keep']));
    const s = emptyField(r);
    const hall = built(s, 0, 'crown-hall', 20, 20);
    built(s, 0, 'muster-hall', 30, 20);
    const barracks = Object.values(s.entities).find((e) => e.defId === 'muster-hall')!;
    setStock(s, 0, { gold: 5000, lumber: 5000 });
    expect(send(s, { type: 'train', building: barracks.id, def: 'shieldsman' })).toEqual(['requirements-not-met']);
    send(s, { type: 'upgrade', building: hall.id });
    run(s, rxOf(s).buildings.get('crown-keep')!.buildTicks + 3);
    expect(send(s, { type: 'train', building: barracks.id, def: 'shieldsman' })).toEqual([]);
  });
});

// ----------------------------------------------------------------------------------------------------------------- auto-cast

describe('auto-cast', () => {
  it('a new caster starts with the spells whose definition says autoCast, and the others stay hand-cast', () => {
    const s = emptyField('rts-fantasy');
    expect(put(s, 0, 'caster', C, C).data.auto).toEqual(['mending-light']);
    expect(put(s, 1, 'caster', C + 3000, C).data.auto).toBeUndefined();
  });

  it('the default heals a hurt friend with no order, and the switch turns it off per unit', () => {
    const s = emptyField('rts-fantasy');
    const adept = put(s, 0, 'caster', C, C);
    const other = put(s, 0, 'caster', C, C + 4000);
    adept.energy = other.energy = adept.maxEnergy;
    adept.data.st = other.data.st = 'passive';
    const friend = put(s, 0, 'melee', C + 2500, C);
    friend.hp = 5;
    run(s, 60);
    expect(s.entities[friend.id]!.hp).toBeGreaterThan(5);
    send(s, { type: 'cast', ids: [adept.id, other.id], spell: 'mending-light', auto: false });
    expect(adept.data.auto).toBeUndefined();
    expect(other.data.auto).toBeUndefined();
    friend.hp = 5;
    run(s, 90);
    expect(s.entities[friend.id]!.hp).toBe(5);
    send(s, { type: 'cast', ids: [other.id], spell: 'mending-light', auto: true });
    expect(other.data.auto).toEqual(['mending-light']);
    expect(adept.data.auto).toBeUndefined();
  });

  it('only a heal or damage spell on a unit may default to auto-cast', () => {
    expect(() => patched('rts-fantasy', (r) => void (r.spells.find((s) => s.id === 'sunflare')!.autoCast = true))).toThrow(/auto-cast/);
  });
});

// ------------------------------------------------------------------------------------------------- invisibility and detection

describe('invisibility and detection', () => {
  const fx = patched('rts-fantasy', (r) => {
    r.spells.find((s) => s.id === 'warding-chant')!.effect = { kind: 'invisibility', durationTicks: 100 } as never;
    r.spells.find((s) => s.id === 'sunflare')!.effect = { kind: 'detection', radiusTiles: 3, durationTicks: 100 } as never;
    r.spells.find((s) => s.id === 'sunflare')!.target = 'point';
  });

  it('invisibility makes the caster untargetable for the enemy until it runs out', () => {
    const s = emptyField(fx);
    const hex = put(s, 1, 'caster', C + 2500, C);
    hex.energy = hex.maxEnergy;
    hex.data.st = 'passive';
    const watcher = put(s, 0, 'melee', C, C);
    run(s, 2);
    expect(send(s, { type: 'attack', ids: [watcher.id], target: hex.id })).toEqual([]);
    send(s, { type: 'cast', player: 1, ids: [hex.id], spell: 'warding-chant' });
    run(s, 15);
    expect(hex.status.some((x) => x.id === 'invisible')).toBe(true);
    expect(send(s, { type: 'attack', ids: [watcher.id], target: hex.id })).toEqual(['invalid-target']);
    run(s, 110);
    expect(hex.status.some((x) => x.id === 'invisible')).toBe(false);
    expect(send(s, { type: 'attack', ids: [watcher.id], target: hex.id })).toEqual([]);
  });

  it('a detection circle exposes invisible enemies inside it for its duration, shows no map, and ends', () => {
    const s = emptyField(fx);
    const ghost = put(s, 1, 'melee', C + 2500, C);
    ghost.data.st = 'passive';
    s.players[1]!.faction = s.players[1]!.faction;
    ghost.status.push({ id: 'invisible', expires: 99999, source: 0, stacks: 1, data: {} });
    const adept = put(s, 0, 'caster', C, C);
    adept.energy = adept.maxEnergy;
    adept.data.st = 'passive';
    run(s, 2);
    expect(send(s, { type: 'attack', ids: [adept.id], target: ghost.id })).toEqual(['invalid-target']);
    const flagsBefore = Array.from(s.tiles.flags[0]!);
    send(s, { type: 'cast', ids: [adept.id], spell: 'sunflare', x: ghost.x, y: ghost.y });
    run(s, 15);
    expect(s.ext.detects).toHaveLength(1);
    expect(Array.from(s.tiles.flags[0]!)).toEqual(flagsBefore); // no map was revealed
    expect(send(s, { type: 'attack', ids: [adept.id], target: ghost.id })).toEqual([]);
    run(s, 120);
    expect(s.ext.detects).toBeUndefined();
    expect(send(s, { type: 'attack', ids: [adept.id], target: ghost.id })).toEqual(['invalid-target']);
  });
});

// ----------------------------------------------------------------------------------------------------------------- transports

const aboard = (s: EngineState, t: Entity): number[] => cargoOf(t).map((c) => c.id);

describe('transports on the air layer (rts-scifi)', () => {
  const field = (n = 3) => {
    const s = emptyField('rts-scifi');
    const t = put(s, 0, 'transport', C, C);
    const units = Array.from({ length: n }, (_, i) => put(s, 0, 'melee', C + 2000 + i * 600, C + 1000));
    return { s, t, units };
  };

  it('units walk to the transport and board: they leave the map, cannot be targeted, and still use supply', () => {
    const { s, t, units } = field();
    const foe = put(s, 1, 'ranged', C + 3000, C + 3000);
    const used = s.players[0]!.supply.used;
    expect(send(s, { type: 'load', ids: units.map((u) => u.id), target: t.id })).toEqual([]);
    run(s, 40);
    expect(aboard(s, t)).toEqual(units.map((u) => u.id).sort((a, b) => a - b) as number[]);
    for (const u of units) expect(s.entities[u.id]).toBeUndefined();
    expect(send(s, { type: 'attack', player: 1, ids: [foe.id], target: units[0]!.id })).toEqual(['target-missing']);
    expect(s.players[0]!.supply.used).toBe(used);
    expect(s.events.filter((e) => e.type === 'custom' && e.name === 'cargo-in')).toHaveLength(3);
  });

  it('a transport takes only its capacity; the rest are not given the order, and a full one says so', () => {
    const { s, t } = field(0);
    const cap = rxOf(s).units.get(t.defId)!.carryCapacity;
    const many = Array.from({ length: cap + 3 }, (_, i) => put(s, 0, 'melee', C + 2000, C + 1000 + i * 600));
    expect(send(s, { type: 'load', ids: many.map((u) => u.id), target: t.id })).toEqual([]);
    // the nearest one boards in the same tick, so count orders and passengers together
    expect(many.filter((u) => u.orders[0]?.type === 'load').length + cargoOf(t).length).toBe(cap);
    run(s, 80);
    expect(cargoOf(t)).toHaveLength(cap);
    const late = put(s, 0, 'melee', C + 1500, C);
    expect(send(s, { type: 'load', ids: [late.id], target: t.id })).toEqual(['transport-full']);
  });

  it('refuses a unit that cannot be carried, a target that is no transport and a transport of someone else', () => {
    const { s, t } = field(1);
    const flier = put(s, 0, 'air', C + 1500, C);
    const grunt = put(s, 0, 'melee', C + 2500, C);
    expect(send(s, { type: 'load', ids: [flier.id], target: t.id })).toEqual(['cannot-be-carried']);
    expect(send(s, { type: 'load', ids: [grunt.id], target: flier.id })).toEqual(['not-a-transport']);
    const theirs = put(s, 1, 'transport', C + 4000, C);
    expect(send(s, { type: 'load', ids: [grunt.id], target: theirs.id })).toEqual(['not-yours']);
  });

  it('unloads onto open ground with the same ids and hit points, one at a time or all, and each unit is on the map again', () => {
    const { s, t, units } = field(3);
    units[0]!.hp = 7;
    send(s, { type: 'load', ids: units.map((u) => u.id), target: t.id });
    run(s, 40);
    const [a, b] = units.map((u) => u.id);
    s.events = [];
    expect(send(s, { type: 'unload', ids: [t.id], x: t.x, y: t.y, unit: b })).toEqual([]);
    run(s, 3);
    expect(s.entities[b!]).toBeDefined();
    expect(aboard(s, t)).not.toContain(b);
    expect(aboard(s, t)).toHaveLength(2);
    expect(send(s, { type: 'unload', ids: [t.id], x: C + 6000, y: C + 6000, unit: 0 })).toEqual([]);
    run(s, 80);
    expect(cargoOf(t)).toHaveLength(0);
    expect(t.data.cargo).toBeUndefined();
    expect(s.entities[a!]!.hp).toBe(7);
    expect(Math.hypot(s.entities[a!]!.x - (C + 6000), s.entities[a!]!.y - (C + 6000))).toBeLessThan(5000);
    expect(s.events.filter((e) => e.type === 'spawn' && e.kind === 'unit' && units.some((u) => u.id === e.id))).toHaveLength(3);
  });

  it('says plainly when there is nothing inside, no such passenger, or the spot is not ground', () => {
    const { s, t, units } = field(1);
    expect(send(s, { type: 'unload', ids: [t.id], x: C, y: C })).toEqual(['transport-empty']);
    send(s, { type: 'load', ids: [units[0]!.id], target: t.id });
    run(s, 40);
    expect(send(s, { type: 'unload', ids: [t.id], x: C, y: C, unit: 999 })).toEqual(['not-in-transport']);
    paint(s, 40, 40, 4, 4, rxOf(s).classes.blocked[0]!);
    expect(send(s, { type: 'unload', ids: [t.id], x: 41500, y: 41500 })).toEqual(['cannot-unload-there']);
    expect(aboard(s, t)).toHaveLength(1);
  });

  it('a destroyed transport takes its passengers with it: deaths, no corpses, supply given back', () => {
    const { s, t, units } = field(2);
    send(s, { type: 'load', ids: units.map((u) => u.id), target: t.id });
    run(s, 40);
    const used = s.players[0]!.supply.used;
    s.events = [];
    t.hp = 0;
    run(s, 2);
    expect(s.entities[t.id]).toBeUndefined();
    const dead = s.events.filter((e) => e.type === 'death').map((e) => (e.type === 'death' ? e.id : 0));
    for (const u of units) expect(dead).toContain(u.id);
    expect(s.players[0]!.supply.used).toBeLessThan(used);
    expect(Object.values(s.entities).some((e) => e.kind === 'unit' && e.owner === 0)).toBe(false);
  });

  it('the cargo is part of the snapshot and the hash: a restored game unloads to the same state', () => {
    const { s, t, units } = field(3);
    send(s, { type: 'load', ids: units.map((u) => u.id), target: t.id });
    run(s, 40);
    const twin = restore(JSON.parse(JSON.stringify(snapshot(s))));
    expect(hash(twin)).toBe(hash(s));
    for (const g of [s, twin]) {
      send(g, { type: 'unload', ids: [t.id], x: t.x, y: t.y + 2000 });
      run(g, 60);
    }
    expect(hash(twin)).toBe(hash(s));
    expect(Object.values(s.entities).filter((e) => e.kind === 'unit' && e.role === 'melee')).toHaveLength(3);
  });
});

describe('transports on the water (rts-fantasy)', () => {
  /** Land on the left (x < 40), deep water on the right. A ship rests at tile (41, 30), one tile off the shore. */
  const shore = () => {
    const s = emptyField('rts-fantasy');
    const rx = rxOf(s);
    paint(s, 40, 0, 24, 64, rx.classes.deep);
    const ship = put(s, 0, 'transport', 41500, 30500);
    return { s, ship, units: Array.from({ length: 3 }, (_, i) => put(s, 0, 'melee', 36500, 29500 + i * 800)) };
  };

  it('ground units walk to a ship at the shore and board; a ship far out is out of reach, and they say so', () => {
    const { s, ship, units } = shore();
    send(s, { type: 'load', ids: units.map((u) => u.id), target: ship.id });
    run(s, 80);
    expect(cargoOf(ship)).toHaveLength(3);
    const far = put(s, 0, 'transport', 55500, 30500);
    const walker = put(s, 0, 'melee', 30500, 30500);
    s.events = [];
    send(s, { type: 'load', ids: [walker.id], target: far.id });
    run(s, 400);
    expect(cargoOf(far)).toHaveLength(0);
    expect(s.events.some((e) => e.type === 'rejected' && e.reason === 'cannot-reach-transport')).toBe(true);
    expect(walker.orders).toHaveLength(0);
  });

  it('unloads onto the shore, never into the water; "here" works at the shore and not out at sea', () => {
    const { s, ship, units } = shore();
    send(s, { type: 'load', ids: units.map((u) => u.id), target: ship.id });
    run(s, 80);
    expect(send(s, { type: 'unload', ids: [ship.id], x: 45500, y: 30500 })).toEqual(['cannot-unload-there']); // a water tile
    expect(send(s, { type: 'unload', ids: [ship.id], x: ship.x, y: ship.y, unit: units[1]!.id })).toEqual([]); // here: land within 3 tiles
    run(s, 4);
    const landed = s.entities[units[1]!.id]!;
    expect(landed.x).toBeLessThan(40000);
    // a spot two tiles from the water is within the transport's reach; one far inland is not
    expect(send(s, { type: 'unload', ids: [ship.id], x: 30500, y: 30500 })).toEqual([]);
    run(s, 300);
    expect(s.events.some((e) => e.type === 'rejected' && e.reason === 'cannot-reach-spot')).toBe(true);
    expect(cargoOf(ship)).toHaveLength(2);
    expect(send(s, { type: 'unload', ids: [ship.id], x: 38500, y: 30500 })).toEqual([]);
    run(s, 80);
    expect(cargoOf(ship)).toHaveLength(0);
    for (const u of units) expect(s.entities[u.id]!.x).toBeLessThan(40000);
    const out = put(s, 0, 'transport', 55500, 30500);
    out.data.cargo = [JSON.parse(JSON.stringify(units[0]))];
    expect(send(s, { type: 'unload', ids: [out.id], x: out.x, y: out.y })).toEqual(['cannot-unload-there']);
  });
});
