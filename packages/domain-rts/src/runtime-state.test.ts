import { describe, expect, it } from 'vitest';
import { EV, initialRtsState, reduceRts, syncEntityEffects, syncRecordOf } from './runtime-state';
import { createEngine, snapshot, syncInPlace, type EngineEvent } from './sim';
import { getRuleset } from './ruleset';
import { buildSetup, startSkirmishArgsSchema } from './skirmish';
import { mkGame } from './runtime-testkit';

/** Journal compatibility (R-o): events only gain optional fields, an unknown event is ignored, a payload the reducer cannot read leaves the state alone. */
describe('domain state reducer', () => {
  const s0 = initialRtsState('rts-fantasy');
  const setup = buildSetup(startSkirmishArgsSchema(getRuleset('rts-fantasy')).parse({ aiCount: 0 }));

  it('ignores an event type it does not know (a journal written by a newer build)', () => {
    expect(reduceRts(s0, { type: 'future-thing', payload: { a: 1 } })).toBe(s0);
  });

  it('leaves the state alone for a payload it cannot read, and never throws', () => {
    for (const type of Object.values(EV)) for (const payload of [null, undefined, 3, 'x', {}, { tick: 'no' }]) expect(() => reduceRts(s0, { type, payload })).not.toThrow();
    expect(reduceRts(s0, { type: EV.order, payload: { tick: 1, cmd: { type: 'move' } } })).toBe(s0);
  });

  it('reads a skirmish start from an older journal that lacks the later optional fields', () => {
    const old = { setup: { seed: 4, mapSize: 64, players: setup.players.map(({ ai: _a, ...p }) => p) } };
    const s = reduceRts(s0, { type: EV.started, payload: old });
    expect(s.skirmish).toMatchObject({ difficulty: 'normal', local: 0, setup: { seed: 4, startingWorkers: 4 } });
  });

  it('keeps only the orders at or after the last snapshot', () => {
    let s = reduceRts(s0, { type: EV.started, payload: { setup } });
    const move = (tick: number) => ({ tick, cmd: { type: 'stop', tick, player: 0, ids: [1] } });
    for (const t of [3, 40, 700]) s = reduceRts(s, { type: EV.order, payload: move(t) });
    expect(s.orderCount).toBe(3);
    const rs = getRuleset('rts-fantasy');
    const snap = { tick: 600, hash: 'h', snapshot: JSON.parse(JSON.stringify(createEngineSnapshot(rs))) };
    s = reduceRts(s, { type: EV.snapshot, payload: snap });
    expect(s.orders.map((o) => o.tick)).toEqual([700]);
    expect(s.orderCount).toBe(3);
    expect(s.snapshot?.tick).toBe(600);
  });
});

function createEngineSnapshot(rs: ReturnType<typeof getRuleset>) {
  return snapshot(createEngine(rs, { seed: 1, mapSize: 64, startingWorkers: 2, players: [{ name: 'a', faction: rs.factions[0]!.id, team: 0, controller: 'human', aiLevel: null }, { name: 'b', faction: rs.factions[1]!.id, team: 1, controller: 'human', aiLevel: null }] }));
}

describe('thin entities from a sync', () => {
  const g = mkGame('rts-fantasy');
  const view = g.core.view();
  const names = (d: string): string => d;
  const spawn = (id: number, kind: 'unit' | 'building' | 'resource' | 'projectile' | 'corpse', defId = 'serf'): EngineEvent => ({ type: 'spawn', tick: 1, id, kind, defId, owner: 0, x: 1000, y: 1000 });
  const death = (id: number): EngineEvent => ({ type: 'death', tick: 2, id, defId: 'serf', owner: 0, killer: -1 });
  const fx = (events: EngineEvent[]) => syncEntityEffects('rts-fantasy', events, view, names, 'cmd').map((f) => (f.kind === 'entity.created' ? `+${f.entity.id}` : f.kind === 'entity.removed' ? `-${f.entityId}` : f.kind));

  it('creates one per spawn with the prefix of its kind, and none for projectiles and corpses', () => {
    expect(fx([spawn(1, 'unit'), spawn(2, 'building', 'granary'), spawn(3, 'resource', 'gold'), spawn(4, 'projectile'), spawn(5, 'corpse')])).toEqual(['+u1', '+b2', '+r3']);
  });

  it('never creates the same id twice in one sync', () => {
    expect(fx([spawn(1, 'unit'), spawn(1, 'unit')])).toEqual(['+u1']);
  });

  it('a spawn and a death in the same sync give a create then a remove; a death of something unknown gives nothing', () => {
    expect(fx([spawn(7, 'unit'), death(7)])).toEqual(['+u7', '-u7']);
    expect(fx([death(99999)])).toEqual([]);
  });

  it('labels and props carry the name, owner and kind; the record of a sync keeps outcomes but not spawns', () => {
    const [created] = syncEntityEffects('rts-fantasy', [spawn(1, 'unit')], view, () => 'Serf', 'cmd');
    expect(created).toMatchObject({ kind: 'entity.created', entity: { id: 'u1', archetype: 'serf', label: 'Serf 1', props: { owner: 0, kind: 'unit', defId: 'serf' }, createdBy: 'cmd' } });
    const e = createEngine(g.ruleset, { seed: 9, mapSize: 64, startingWorkers: 1, players: [{ name: 'a', faction: g.ruleset.factions[0]!.id, team: 0, controller: 'human', aiLevel: null }, { name: 'b', faction: g.ruleset.factions[1]!.id, team: 1, controller: 'human', aiLevel: null }] });
    const sum = syncInPlace(e);
    expect(sum.events.some((x) => x.type === 'spawn')).toBe(true);
    expect(syncRecordOf(sum).outcomes.every((o) => o.type !== 'spawn')).toBe(true);
  });
});
