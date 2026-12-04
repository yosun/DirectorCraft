import { describe, expect, it, vi } from 'vitest';
import { getRuleset } from '../ruleset';
import { SYSTEM_ORDER } from './context';
import { createEngine, fastForward, hash, listSystems, registerSystem, restore, runUntil, snapshot, SnapshotError, step, stepInPlace, sync, unregisterSystem } from './engine';
import { emit } from './entities';
import { Rng } from './rng';
import { SnapshotSchema, cloneState, EngineCommandSchema, EngineSetupSchema, SyncSummarySchema, type CommandsByTick, type EngineCommand, type EngineState } from './state';
import { newGame, randomCommands, spawnArmy } from './testkit';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

/** A scripted game: commands come from a seeded RNG that is not part of the engine, so the script itself is reproducible. */
function script(id: 'rts-fantasy' | 'rts-scifi', seed: number, ticks: number, scriptSeed = 99): { state: EngineState; log: CommandsByTick; hashes: string[] } {
  const state = newGame(id, seed, 64, 2);
  spawnArmy(state, 0, 40);
  spawnArmy(state, 1, 40);
  const rng = new Rng(scriptSeed);
  const log: Record<number, EngineCommand[]> = {};
  const hashes: string[] = [];
  for (let t = 0; t < ticks; t++) {
    const cmds = t % 12 === 0 ? randomCommands(state, rng, 2) : [];
    if (cmds.length) log[t] = cmds;
    stepInPlace(state, cmds);
    if ((t + 1) % 250 === 0) hashes.push(hash(state));
  }
  return { state, log, hashes };
}

describe('determinism', () => {
  for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
    it(`${id}: same seed and commands give identical hashes over 2000 ticks, three runs`, () => {
      const runs = [script(id, 1234, 2000), script(id, 1234, 2000), script(id, 1234, 2000)];
      expect(runs[1]!.hashes).toEqual(runs[0]!.hashes);
      expect(runs[2]!.hashes).toEqual(runs[0]!.hashes);
      expect(hash(runs[2]!.state)).toBe(hash(runs[0]!.state));
      expect(new Set(runs[0]!.hashes).size).toBeGreaterThan(4); // the state really evolves
    }, 60_000);
  }

  it('golden hashes: the initial state and a 600-tick scripted game are pinned', () => {
    // These values pin the engine so an accidental change to map generation, hashing, movement or the PRNG is caught. A deliberate
    // change updates them and bumps MAP_GENERATOR_VERSION or STATE_SCHEMA_VERSION when old saves would no longer replay.
    // Re-pinned by R2 (index 1 only): the rules systems now run, so caster energy regenerates and the Halcyon units and buildings
    // gain shields (scifi), idle units fight and a hold order holds. The initial-state hashes (index 0) are unchanged, and rules-compat.test.ts proves
    // the old index 1 values still come out when the rules systems are unplugged.
    // Re-pinned by fc-b (balance data: mine and tree amounts, fantasy two workers per node, sci-fi shield percent and Pulse Rifleman): both indexes move because the initial state holds the node amounts.
    // Re-pinned by the path-smoothing change (units walk string-pulled straight lines instead of the A* dog-leg): index 1 only; the initial states are unchanged.
    const golden = {
      'rts-fantasy': ['1f2f57e888faca16', 'a6fbd6335e3aa562'],
      'rts-scifi': ['c947806a658dd981', '949c2ff304d2ab60'],
    } as const;
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      const s = newGame(id, 1, 64, 2);
      expect(hash(s)).toBe(golden[id][0]);
      spawnArmy(s, 0, 20);
      spawnArmy(s, 1, 20);
      const rng = new Rng(5);
      for (let t = 0; t < 600; t++) stepInPlace(s, t % 12 === 0 ? randomCommands(s, rng, 2) : []);
      expect(hash(s)).toBe(golden[id][1]);
    }
  });

  it('a different seed gives a different game', () => {
    expect(hash(newGame('rts-fantasy', 1))).not.toBe(hash(newGame('rts-fantasy', 2)));
  });

  it('a different command changes the hash', () => {
    const a = script('rts-fantasy', 5, 300, 1);
    const b = script('rts-fantasy', 5, 300, 2);
    expect(hash(a.state)).not.toBe(hash(b.state));
  });

  it('step is pure and equals stepInPlace', () => {
    const a = newGame('rts-fantasy', 3);
    spawnArmy(a, 0, 20);
    const before = JSON.stringify(snapshot(a));
    const cmds = randomCommands(a, new Rng(5), 4);
    const b = step(a, cmds);
    expect(JSON.stringify(snapshot(a))).toBe(before);
    const c = stepInPlace(cloneState(a), cmds);
    expect(hash(b)).toBe(hash(c));
    expect(b.tick).toBe(a.tick + 1);
  });

  it('hash rejects a non-integer number in the state', () => {
    const s = newGame('rts-fantasy', 3);
    const e = Object.values(s.entities)[0]!;
    e.x = 1.5;
    expect(() => hash(s)).toThrow(/non-integer/);
  });
});

describe('snapshot and restore', () => {
  it('snapshot -> restore -> continue equals the uninterrupted run', () => {
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      const { log } = script(id, 77, 900);
      const live = newGame(id, 77, 64, 2);
      spawnArmy(live, 0, 40);
      spawnArmy(live, 1, 40);
      runUntil(live, log, 400);
      const snap = JSON.parse(JSON.stringify(snapshot(live)));
      const resumed = restore(snap);
      expect(hash(resumed)).toBe(hash(live));
      runUntil(live, log, 900);
      runUntil(resumed, log, 900);
      expect(hash(resumed)).toBe(hash(live));
      expect(snapshot(resumed)).toEqual(snapshot(live));
    }
  }, 60_000);

  it('fastForward equals live', () => {
    const { state: live, log } = script('rts-fantasy', 21, 1200);
    const mid = newGame('rts-fantasy', 21, 64, 2);
    spawnArmy(mid, 0, 40);
    spawnArmy(mid, 1, 40);
    runUntil(mid, log, 500);
    const snap = snapshot(mid);
    const ff = fastForward(snap, log, 1200);
    expect(ff.tick).toBe(1200);
    expect(hash(ff)).toBe(hash(live));
    // the snapshot object is not consumed
    expect(snap.tick).toBe(500);
    expect(() => fastForward(snap, log, 100)).toThrow(/before the snapshot/);
  }, 60_000);

  it('a snapshot is JSON-safe, versioned, schema-valid and round-trips through JSON', () => {
    const { state } = script('rts-scifi', 5, 300);
    const snap = snapshot(state);
    expect(snap.schemaVersion).toBe(1);
    const text = JSON.stringify(snap);
    expect(JSON.parse(text)).toEqual(snap);
    expect(SnapshotSchema.safeParse(JSON.parse(text)).success).toBe(true);
    expect(hash(restore(JSON.parse(text)))).toBe(hash(state));
  });

  it('restore rebuilds vision counters identical to the live ones', () => {
    const { state } = script('rts-fantasy', 8, 400);
    const r = restore(snapshot(state));
    state.tiles.vision.forEach((v, p) => expect(Array.from(r.tiles.vision[p]!)).toEqual(Array.from(v)));
  });

  it('rejects an unknown version, a bad shape, a foreign ruleset and corrupt tile data', () => {
    const state = newGame('rts-fantasy', 1);
    const snap = JSON.parse(JSON.stringify(snapshot(state)));
    expect(() => restore({ ...snap, schemaVersion: 2 })).toThrow(SnapshotError);
    expect(() => restore({ ...snap, schemaVersion: 2 })).toThrow(/schemaVersion/);
    expect(() => restore({ ...snap, tick: -1 })).toThrow(SnapshotError);
    expect(() => restore('nope')).toThrow(SnapshotError);
    expect(() => restore({ ...snap, rulesetHash: 'deadbeefdeadbeef' }, getRuleset('rts-fantasy'))).toThrow(/ruleset hash/);
    expect(() => restore({ ...snap, tiles: { ...snap.tiles, terrain: 'AAAA' } })).toThrow(SnapshotError);
    expect(() => restore({ ...snap, tiles: { ...snap.tiles, flags: [snap.tiles.flags[0]] } })).toThrow(SnapshotError);
  });

  it('reports snapshot sizes', () => {
    const { state } = script('rts-fantasy', 5, 100);
    const small = JSON.stringify(snapshot(state)).length;
    const big = newGame('rts-fantasy', 5, 128, 4);
    spawnArmy(big, 0, 100);
    spawnArmy(big, 1, 100);
    spawnArmy(big, 2, 100);
    spawnArmy(big, 3, 100);
    const bigLen = JSON.stringify(snapshot(big)).length;
    console.info(`snapshot size: 64x64 2 players 80 units: ${small} bytes; 128x128 4 players 400 units: ${bigLen} bytes`);
    expect(small).toBeLessThan(120_000);
    expect(bigLen).toBeLessThan(400_000);
  });
});

describe('systems and commands', () => {
  it('runs registered systems in (order, name) order and lets a system be replaced or removed', () => {
    const seen: string[] = [];
    registerSystem('zz-test-b', SYSTEM_ORDER.economy, () => seen.push('b'));
    registerSystem('zz-test-a', SYSTEM_ORDER.economy, () => seen.push('a'));
    registerSystem('zz-test-first', -5, () => seen.push('first'));
    registerSystem('zz-test-last', 5000, () => seen.push('last'));
    try {
      const names = listSystems().map((s) => s.name);
      expect(names.indexOf('zz-test-first')).toBe(0);
      expect(names.indexOf('zz-test-last')).toBe(names.length - 1);
      expect(names.indexOf('commands')).toBeLessThan(names.indexOf('orders'));
      expect(names.indexOf('orders')).toBeLessThan(names.indexOf('zz-test-a'));
      expect(names.indexOf('zz-test-b')).toBeLessThan(names.indexOf('movement'));
      expect(names.indexOf('movement')).toBeLessThan(names.indexOf('fog'));
      stepInPlace(newGame('rts-scifi', 1));
      expect(seen).toEqual(['first', 'a', 'b', 'last']);
      registerSystem('zz-test-a', SYSTEM_ORDER.economy, () => seen.push('a2'));
      seen.length = 0;
      stepInPlace(newGame('rts-scifi', 1));
      expect(seen).toEqual(['first', 'a2', 'b', 'last']);
    } finally {
      for (const n of ['zz-test-a', 'zz-test-b', 'zz-test-first', 'zz-test-last']) unregisterSystem(n);
    }
    expect(listSystems().map((s) => s.name)).not.toContain('zz-test-a');
  });

  it('a system can use the PRNG and events, and the state hash follows', () => {
    registerSystem('zz-rng', SYSTEM_ORDER.economy, (ctx) => {
      ctx.state.ext.draw = ((ctx.state.ext.draw as number | undefined) ?? 0) + (ctx.state.rng & 7);
      emit(ctx.state, { type: 'custom', tick: ctx.tick, name: 'x', data: {} });
    });
    try {
      const a = newGame('rts-scifi', 4);
      const b = newGame('rts-scifi', 4);
      for (let i = 0; i < 20; i++) {
        stepInPlace(a);
        stepInPlace(b);
      }
      expect(hash(a)).toBe(hash(b));
      expect(a.events.filter((e) => e.type === 'custom')).toHaveLength(20);
    } finally {
      unregisterSystem('zz-rng');
    }
  });

  it('rejects commands for the wrong tick, wrong owner, missing units and a finished match, without changing state', () => {
    const s = newGame('rts-fantasy', 2);
    const mine = Object.values(s.entities).filter((e) => e.kind === 'unit' && e.owner === 0).map((e) => e.id);
    const theirs = Object.values(s.entities).filter((e) => e.kind === 'unit' && e.owner === 1).map((e) => e.id);
    const before = hash(s);
    const bad: EngineCommand[] = [
      { type: 'move', tick: 5, player: 0, ids: mine, x: 5000, y: 5000, queue: false, formation: false },
      { type: 'move', tick: 0, player: 0, ids: theirs, x: 5000, y: 5000, queue: false, formation: false },
      { type: 'move', tick: 0, player: 0, ids: [9999], x: 5000, y: 5000, queue: false, formation: false },
      { type: 'move', tick: 0, player: 3, ids: mine, x: 5000, y: 5000, queue: false, formation: false },
      { type: 'custom', tick: 0, player: 0, name: 'nobody-home', ids: [], queue: false, data: {} },
      { type: 'follow', tick: 0, player: 0, ids: mine, target: 8888, queue: false },
    ];
    const next = step(s, bad);
    expect(next.events.filter((e) => e.type === 'rejected').map((e) => (e as { reason: string }).reason)).toEqual([
      'wrong-tick',
      'no-controllable-units',
      'no-controllable-units',
      'unknown-or-defeated-player',
      'unknown-custom-command',
      'target-missing',
    ]);
    expect(Object.values(next.entities).every((e) => e.orders.length === 0)).toBe(true);
    expect(hash(s)).toBe(before);
    const ended = cloneState(s);
    ended.match = { status: 'ended', winnerTeam: 0, endedTick: 0 };
    expect(step(ended, [{ type: 'stop', tick: 0, player: 0, ids: mine }]).events.some((e) => e.type === 'rejected' && e.reason === 'match-ended')).toBe(true);
  });

  it('validates setup and command payloads with Zod', () => {
    const r = getRuleset('rts-fantasy');
    const p = { name: 'a', faction: 'highmark', team: 0, controller: 'human' as const };
    expect(() => createEngine(r, { seed: 1, mapSize: 63, players: [p, p] })).toThrow();
    expect(() => createEngine(r, { seed: 1, mapSize: 129, players: [p, p] })).toThrow();
    expect(() => createEngine(r, { seed: 1, mapSize: 64, players: [p] })).toThrow();
    expect(() => createEngine(r, { seed: 1, mapSize: 64, players: [p, { ...p, faction: 'nope' }] })).toThrow(/faction/);
    expect(() => createEngine(r, { seed: 1, mapSize: 64, players: [p, p], rulesetHash: 'bad' })).toThrow(/hash mismatch/);
    expect(EngineSetupSchema.parse({ seed: 1, mapSize: 64, players: [p, p] }).startingWorkers).toBe(4);
    expect(EngineCommandSchema.safeParse({ type: 'move', tick: 1, player: 0, ids: [], x: 1, y: 1 }).success).toBe(false);
    expect(EngineCommandSchema.safeParse({ type: 'move', tick: 1, player: 0, ids: [1], x: 1.5, y: 1 }).success).toBe(false);
    expect(EngineCommandSchema.safeParse({ type: 'move', tick: 1, player: 0, ids: [1], x: 1, y: 1 }).data).toMatchObject({ queue: false, formation: true });
  });

  it('createEngine gives each player a hall, workers, stock, supply and vision', () => {
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      const r = getRuleset(id);
      for (const n of [2, 3, 4]) {
        const s = newGame(id, 11, 96, n);
        expect(s.players).toHaveLength(n);
        s.players.forEach((p, i) => {
          const halls = Object.values(s.entities).filter((e) => e.owner === i && e.role === 'town-hall');
          const workers = Object.values(s.entities).filter((e) => e.owner === i && e.role === 'worker');
          expect(halls).toHaveLength(1);
          expect(halls[0]!.construction).toBeNull();
          expect(workers).toHaveLength(4);
          expect(p.resources).toEqual(Object.fromEntries(r.resources.map((x) => [x.id, x.startingStock])));
          expect(p.supply.used).toBe(4);
          expect(p.supply.cap).toBeGreaterThan(0);
          expect(s.tiles.flags[i]!.some((f) => f & 2)).toBe(true);
        });
      }
    }
  });

  it('sync summaries carry discrete outcomes plus the hash and drain the outbox', () => {
    const s = newGame('rts-fantasy', 9);
    expect(s.events.filter((e) => e.type === 'spawn')).toHaveLength(Object.keys(s.entities).length);
    for (let i = 0; i < 25; i++) stepInPlace(s);
    const h = hash(s);
    const { state: drained, summary } = sync(s);
    expect(SyncSummarySchema.safeParse(JSON.parse(JSON.stringify(summary))).success).toBe(true);
    expect(summary.hash).toBe(h);
    expect(summary.tick).toBe(25);
    expect(summary.fromTick).toBe(0);
    expect(summary.events.length).toBeGreaterThan(0);
    expect(drained.events).toEqual([]);
    expect(drained.lastSyncTick).toBe(25);
    expect(hash(drained)).toBe(h); // draining the outbox does not change the state hash
    expect(s.events.length).toBe(summary.events.length); // pure: the input still holds its events
    expect(summary.players[0]).toMatchObject({ id: 0, alive: true, units: 4, buildings: 1 });
    const second = sync(drained);
    expect(second.summary.events).toEqual([]);
    expect(second.summary.fromTick).toBe(25);
  });
});
