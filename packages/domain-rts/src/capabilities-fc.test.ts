import { describe, expect, it } from 'vitest';
import { dryRun, nextAutoState, toEngineCommands } from './capabilities-orders';
import { planFor } from './capabilities-card';
import { reasonWords } from './reasons-ui';
import { getRuleset } from './ruleset';
import { spawnUnit } from './sim/entities';
import { built, defFor, emptyField, paint, rxOf, run, setStock } from './sim/testkit';
import { selectionModel } from './panels/selectors';
import { queueModel } from './panels/selectors';
import { syncEntityEffects } from './runtime-state';
import type { StateView } from '@directorcraft/core';
import type { EngineEvent, EngineState } from './sim';

/**
 * The cards and panels of the finish-core features (tiers, transports, auto-cast): the order each card turns into, the plain words of each
 * refusal, the plan of the Special page, the panel rows, and the core entities that follow a boarding and an upgrade.
 */

const view = { entity: () => undefined } as unknown as StateView;
const cmd = (state: EngineState, rs: ReturnType<typeof getRuleset>, kind: Parameters<typeof toEngineCommands>[0]['kind'], ids: string[], rest: Partial<Parameters<typeof toEngineCommands>[0]> = {}) =>
  toEngineCommands({ kind, ids, args: {}, tick: state.tick, player: 0, view, ruleset: rs, engine: state, ...rest });

describe.each(['rts-fantasy', 'rts-scifi'] as const)('the Special page (%s)', (id) => {
  const rs = getRuleset(id);
  const plan = planFor(rs);
  const special = plan.items.filter((i) => i.page === 'special');

  it('opens from the root page, fits the 3 by 3 card and leaves the Back cell free', () => {
    expect(plan.pages.map((p) => p.id)).toContain('special');
    const opener = plan.pages.find((p) => p.id === 'special')!;
    expect(opener.slot).toEqual({ row: 2, col: 2 });
    for (const i of special) {
      expect(i.slot.row, i.id).toBeLessThan(2);
      expect(`${i.slot.row},${i.slot.col}`, i.id).not.toBe('2,2');
    }
  });

  it('holds the tier upgrades, load and unload, auto-cast switches and self-destruct, each with a key and a sentence', () => {
    const ids = special.map((i) => i.id);
    for (const b of rs.buildings.filter((x) => x.upgradesTo)) expect(ids).toContain(`upgrade-${b.upgradesTo}`);
    for (const need of ['load', 'unload', 'unload-here', 'self-destruct']) expect(ids).toContain(need);
    expect(ids.some((x) => x.startsWith('autocast-'))).toBe(true);
    for (const i of special) {
      expect(i.hotkey, i.id).toMatch(/^[A-Z]$/);
      expect(i.tooltip, i.id).toMatch(/\.$/);
    }
    const up = special.find((i) => i.kind === 'upgrade')!;
    expect(up.cost.length).toBeGreaterThan(0);
    expect(up.time).toBeGreaterThan(0);
    expect(up.tooltip).toMatch(/production queue/);
  });

  it('a transport exists for the load card to aim at, and only ground units that can be carried get the card', () => {
    const load = plan.items.find((i) => i.id === 'load')!;
    expect(load.target).toBe('own');
    for (const a of load.archetypes) expect(rs.units.find((u) => u.id === a)!.layer).toBe('ground');
    expect(rs.units.some((u) => u.carryCapacity > 0)).toBe(true);
    const unload = plan.items.find((i) => i.id === 'unload')!;
    expect(unload.archetypes.every((a) => (rs.units.find((u) => u.id === a)?.carryCapacity ?? 0) > 0)).toBe(true);
  });
});

describe('orders from the cards', () => {
  it('upgrade, load, unload and the auto-cast switch become the engine commands', () => {
    const rs = getRuleset('rts-scifi');
    const s = emptyField('rts-scifi');
    const ship = spawnUnit(s, rxOf(s), defFor(s, 0, 'transport'), 0, 20000, 20000);
    expect(cmd(s, rs, 'upgrade', ['b3'])).toEqual([{ tick: 0, player: 0, type: 'upgrade', building: 3 }]);
    expect(cmd(s, rs, 'load', ['u5', 'u6'], { target: { type: 'own', entityId: `u${ship.id}` } })).toEqual([{ tick: 0, player: 0, type: 'load', ids: [5, 6], target: ship.id }]);
    expect(cmd(s, rs, 'load', ['u5'])).toBe('no-target');
    expect(cmd(s, rs, 'unload', [`u${ship.id}`], { target: { type: 'map-point', x: 25000, y: 21000 } })).toEqual([{ tick: 0, player: 0, type: 'unload', ids: [ship.id], x: 25000, y: 21000, unit: 0 }]);
    expect(cmd(s, rs, 'unload', [`u${ship.id}`])).toBe('no-target');
    // "here" and one passenger at a time use the transport's own place
    expect(cmd(s, rs, 'unload', [`u${ship.id}`], { def: 'here' })).toEqual([{ tick: 0, player: 0, type: 'unload', ids: [ship.id], x: 20000, y: 20000, unit: 0 }]);
    expect(cmd(s, rs, 'unload', [`u${ship.id}`], { args: { unit: 'u77' } })).toMatchObject([{ type: 'unload', unit: 77, x: 20000, y: 20000 }]);
    expect(cmd(s, rs, 'autocast', ['u8'], { def: 'arc-lance', args: { on: false } })).toEqual([{ tick: 0, player: 0, type: 'cast', ids: [8], spell: 'arc-lance', target: 0, x: 0, y: 0, queue: false, auto: false }]);
  });

  it('the engine gets the selected ids in numeric order, not the core\'s string order (G-RTS-74)', () => {
    const rs = getRuleset('rts-fantasy');
    const s = emptyField('rts-fantasy');
    expect(cmd(s, rs, 'stop', ['u10', 'u2', 'u100', 'u9'])).toEqual([{ tick: 0, player: 0, type: 'stop', ids: [2, 9, 10, 100] }]);
  });

  it('the switch flips what the selected casters have: all on gives off, a mixed group gives on', () => {
    const s = emptyField('rts-fantasy');
    const a = spawnUnit(s, rxOf(s), defFor(s, 0, 'caster'), 0, 20000, 20000);
    const b = spawnUnit(s, rxOf(s), defFor(s, 0, 'caster'), 0, 21000, 20000);
    const keys = [`u${a.id}`, `u${b.id}`];
    expect(nextAutoState(s, keys, 'mending-light')).toBe(false); // both on by default
    delete b.data.auto;
    expect(nextAutoState(s, keys, 'mending-light')).toBe(true);
    expect(nextAutoState(s, [], 'mending-light')).toBe(true);
  });
});

describe('plain words for every refusal', () => {
  it('each new reason has a sentence a player can act on', () => {
    for (const c of ['no-upgrade', 'already-upgrading', 'not-a-transport', 'cannot-be-carried', 'transport-full', 'transport-empty', 'not-in-transport', 'cannot-unload-there', 'cannot-reach-transport', 'cannot-reach-spot']) {
      expect(reasonWords(c), c).not.toBe(c);
      expect(reasonWords(c), c).toMatch(/\.$/);
    }
  });

  it('the dry run gives those sentences for a card press that would be refused, and changes nothing', () => {
    const rs = getRuleset('rts-fantasy');
    const s = emptyField('rts-fantasy');
    const hall = built(s, 0, 'crown-hall', 20, 20);
    setStock(s, 0, { gold: 1000, lumber: 1000 });
    const before = JSON.stringify(hall.queue);
    expect(dryRun(s, rs, cmd(s, rs, 'upgrade', [`b${hall.id}`]) as never)).toBe(reasonWords('requirements-not-met'));
    built(s, 0, 'muster-hall', 30, 20);
    expect(dryRun(s, rs, cmd(s, rs, 'upgrade', [`b${hall.id}`]) as never)).toBeNull();
    setStock(s, 0, { gold: 10, lumber: 10 });
    expect(dryRun(s, rs, cmd(s, rs, 'upgrade', [`b${hall.id}`]) as never)).toBe(reasonWords('cannot-afford'));
    expect(JSON.stringify(hall.queue)).toBe(before);
    const ship = spawnUnit(s, rxOf(s), defFor(s, 0, 'transport'), 0, 20500, 30500);
    expect(dryRun(s, rs, cmd(s, rs, 'unload', [`u${ship.id}`], { def: 'here' }) as never)).toBe(reasonWords('transport-empty'));
    const grunt = spawnUnit(s, rxOf(s), defFor(s, 0, 'melee'), 0, 20500, 31500);
    const flier = spawnUnit(s, rxOf(s), defFor(s, 0, 'air'), 0, 20500, 32500);
    expect(dryRun(s, rs, cmd(s, rs, 'load', [`u${flier.id}`], { target: { type: 'own', entityId: `u${ship.id}` } }) as never)).toBe(reasonWords('cannot-be-carried'));
    expect(dryRun(s, rs, cmd(s, rs, 'load', [`u${grunt.id}`], { target: { type: 'own', entityId: `u${grunt.id}` } }) as never)).toBe(reasonWords('not-a-transport'));
  });
});

describe('panel rows', () => {
  it('the selection panel lists the passengers of a transport with a per-unit unload, and the auto-cast rows of a caster', () => {
    const rs = getRuleset('rts-scifi');
    const s = emptyField('rts-scifi');
    const ship = spawnUnit(s, rxOf(s), defFor(s, 0, 'transport'), 0, 20000, 20000);
    const g1 = spawnUnit(s, rxOf(s), defFor(s, 0, 'melee'), 0, 21000, 20000);
    const g2 = spawnUnit(s, rxOf(s), defFor(s, 0, 'ranged'), 0, 21500, 20000);
    const arc = spawnUnit(s, rxOf(s), defFor(s, 0, 'caster'), 0, 22000, 22000);
    g2.hp = 11;
    // board by the engine's own order
    run(s, 1, () => [{ type: 'load', tick: s.tick, player: 0, ids: [g1.id, g2.id], target: ship.id }]);
    run(s, 30);
    const m = selectionModel(s, rs, [`u${ship.id}`], 0).single!;
    expect(m.cargo).toMatchObject({ capacity: 8, summary: '2 of 8 aboard.' });
    expect(m.cargo!.items.map((c) => c.key)).toEqual([`u${g1.id}`, `u${g2.id}`]);
    expect(m.cargo!.items[1]).toMatchObject({ hp: 11, name: 'Pulse Rifleman' });
    expect(selectionModel(s, rs, [`u${ship.id}`], 1).single!.cargo).toBeNull(); // not yours
    const caster = selectionModel(s, rs, [`u${arc.id}`], 0).single!;
    expect(caster.autos).toEqual([{ spell: 'arc-lance', name: 'Arc Lance', on: false, description: 'casts it on an enemy in range when idle' }]);
    expect(selectionModel(s, rs, [`u${ship.id}`], 0).single!.autos).toEqual([]);
  });

  it('the queue and the building panel show an upgrade with its bar, and a cancel index that refunds it', () => {
    const rs = getRuleset('rts-fantasy');
    const s = emptyField('rts-fantasy');
    const hall = built(s, 0, 'crown-hall', 20, 20);
    built(s, 0, 'muster-hall', 30, 20);
    setStock(s, 0, { gold: 1000, lumber: 1000 });
    run(s, 1, () => [{ type: 'upgrade', tick: s.tick, player: 0, building: hall.id }]);
    run(s, 70);
    const q = queueModel(s, rs, `b${hall.id}`, 0);
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ kind: 'upgrade', name: 'Upgrade to Crown Keep', active: true, refund: '300 gold, 200 lumber' });
    expect(q.items[0]!.pct).toBe(10);
    const up = selectionModel(s, rs, [`b${hall.id}`], 0).single!.upgrade!;
    expect(up).toMatchObject({ label: 'Upgrade to Crown Keep', pct: 10 });
  });
});

describe('core entities follow boarding and upgrading', () => {
  const names = (d: string): string => d;
  const fakeView = (have: Record<string, { props: Record<string, unknown> }>): StateView => ({ entity: (id: string) => (have[id] ? { id, ...have[id] } : undefined) }) as unknown as StateView;

  it('a boarding removes the thin entity and an unload makes it again, in the order the events happened', () => {
    const have = { u4: { props: { owner: 0, kind: 'unit', defId: 'blade-sentinel' } } };
    const ev: EngineEvent[] = [
      { type: 'custom', tick: 5, name: 'cargo-in', data: { id: 4, transport: 9 } },
      { type: 'spawn', tick: 40, id: 4, kind: 'unit', defId: 'blade-sentinel', owner: 0, x: 1000, y: 1000 },
    ];
    const fx = syncEntityEffects('rts-scifi', ev, fakeView(have), names, 'c1');
    expect(fx.map((e) => e.kind)).toEqual(['entity.removed', 'entity.created']);
    // a transport that died carrying it: the removal came with the boarding, the death finds nothing left to remove
    const dead = syncEntityEffects('rts-scifi', [ev[0]!, { type: 'death', tick: 9, id: 4, defId: 'blade-sentinel', owner: 0, killer: -1 }], fakeView(have), names, 'c1');
    expect(dead.map((e) => e.kind)).toEqual(['entity.removed']);
  });

  it('an upgrade swaps the thin entity for one of the new definition, keeping the owner', () => {
    const have = { b2: { props: { owner: 0, kind: 'building', defId: 'anchor-platform' } } };
    const fx = syncEntityEffects('rts-scifi', [{ type: 'custom', tick: 5, name: 'morph', data: { id: 2, defId: 'orbital-platform' } }], fakeView(have), names, 'c1');
    expect(fx.map((e) => e.kind)).toEqual(['entity.removed', 'entity.created']);
    expect(fx[1]).toMatchObject({ entity: { id: 'b2', archetype: 'orbital-platform', props: { owner: 0, kind: 'building', defId: 'orbital-platform' } } });
  });
});

describe('water: the unload card says why a ship at sea cannot unload', () => {
  it('"here" at sea is refused with the plain sentence', () => {
    const rs = getRuleset('rts-fantasy');
    const s = emptyField('rts-fantasy');
    paint(s, 40, 0, 24, 64, rxOf(s).classes.deep);
    const ship = spawnUnit(s, rxOf(s), defFor(s, 0, 'transport'), 0, 50500, 30500);
    const grunt = spawnUnit(s, rxOf(s), defFor(s, 0, 'melee'), 0, 50500, 31500);
    ship.data.cargo = [JSON.parse(JSON.stringify(grunt))];
    expect(dryRun(s, rs, cmd(s, rs, 'unload', [`u${ship.id}`], { def: 'here' }) as never)).toBe(reasonWords('cannot-unload-there'));
  });
});
