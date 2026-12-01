import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import {
  createCore,
  createManualClock,
  createMemoryStore,
  defineCapability,
  EngineSyncArgsSchema,
  hashString,
  type Core,
  type DomainRegistration,
  type EventStore,
  type JournalEvent,
} from './index';

/**
 * C2 item 3 (G-RTS-50, 51): the engine-driver contract. The "engine" here is a tiny integer LCG world; the driver is a plain loop
 * (no timers anywhere in core). Syncs and snapshots go through core.engine('rts').
 */

interface World { tick: number; seed: number; unit: number }
const step = (w: World): World => ({ tick: w.tick + 1, seed: (Math.imul(w.seed, 1103515245) + 12345) >>> 0, unit: w.unit + ((w.seed >>> 8) % 3) });
const engineHash = (w: World): string => hashString(JSON.stringify(w));
const run = (w: World, to: number): World => { let x = w; while (x.tick < to) x = step(x); return x; };

const Data = EngineSyncArgsSchema.extend({ data: z.object({ unit: z.number() }).optional() });

const makeReg = (calls: { adapter: number }): DomainRegistration => ({
  domain: 'rts',
  initialState: () => ({ lastSyncTick: -1, lastSyncUnit: 0, snapshot: null as World | null }),
  domainEvents: [
    { type: 'synced', schema: z.object({ tick: z.number(), unit: z.number() }) },
    { type: 'snapshotted', schema: z.object({ world: z.object({ tick: z.number(), seed: z.number(), unit: z.number() }) }) },
  ],
  reduce: (s, e) => {
    const st = s as { lastSyncTick: number; lastSyncUnit: number; snapshot: World | null };
    if (e.type === 'synced') return { ...st, lastSyncTick: (e.payload as { tick: number }).tick, lastSyncUnit: (e.payload as { unit: number }).unit };
    if (e.type === 'snapshotted') return { ...st, snapshot: (e.payload as { world: World }).world };
    return st;
  },
  engine: { sync: 'engine-sync', snapshot: 'engine-snapshot' },
  adapters: [{ id: 'sim', label: 'Local simulator', submit: () => { calls.adapter++; return { state: 'running' as const }; } }],
  capabilities: [
    defineCapability({
      id: 'engine-sync',
      label: 'Engine sync',
      card: false,
      argsSchema: Data,
      execute: (c) => ({ effects: [{ kind: 'domain', domain: 'rts', type: 'synced', payload: { tick: c.args.tick, unit: c.args.data?.unit ?? 0 } }] }),
    }),
    defineCapability({
      id: 'engine-snapshot',
      label: 'Engine snapshot',
      card: false,
      argsSchema: EngineSyncArgsSchema.extend({ data: z.object({ tick: z.number(), seed: z.number(), unit: z.number() }) }),
      execute: (c) => ({ effects: [{ kind: 'domain', domain: 'rts', type: 'snapshotted', payload: { world: c.args.data } }] }),
    }),
    defineCapability({ id: 'order', label: 'Order', argsSchema: z.object({ n: z.number() }), undoable: false, execute: () => ({ effects: [] }) }),
    defineCapability({ id: 'job', label: 'Job', argsSchema: z.object({}).default({}), execute: () => ({ jobs: [{ adapter: 'sim', operation: 'x' }] }) }),
  ],
});

const mk = (store: EventStore = createMemoryStore()) => {
  const calls = { adapter: 0 };
  const core = createCore({ registrations: [makeReg(calls)], clock: createManualClock(1), store });
  return { core, calls, store };
};

/** The driver loop a host would run: advance the engine, sync every 10 ticks, snapshot every 50. Returns the final world. */
const drive = (core: Core, upTo: number, from: World = { tick: 0, seed: 7, unit: 0 }): World => {
  const h = core.engine('rts')!;
  let w = from;
  while (w.tick < upTo) {
    w = step(w);
    if (w.tick % 10 === 0) expect(h.commit({ tick: w.tick, hash: engineHash(w), data: { unit: w.unit } }).ok).toBe(true);
    if (w.tick % 50 === 0) expect(h.commit({ kind: 'snapshot', tick: w.tick, hash: engineHash(w), data: w }).ok).toBe(true);
  }
  return w;
};

describe('engine commits (origin system, validated, journaled)', () => {
  it('a sync is a normal accepted command: payload carries the tick, origin is system, state is updated by the domain reducer', () => {
    const { core, store } = mk();
    const r = core.engine('rts')!.commit({ tick: 10, hash: 'h10', data: { unit: 4 } });
    expect(r).toMatchObject({ ok: true, replayed: false });
    const rec = core.getState().ledger.commands['engine:rts:sync:10']!;
    expect(rec.origin).toBe('system');
    expect(rec.payload).toMatchObject({ domain: 'rts', capability: 'engine-sync', tick: 10, args: { tick: 10, hash: 'h10', data: { unit: 4 } } });
    expect(core.getState().domain['rts']).toMatchObject({ lastSyncTick: 10, lastSyncUnit: 4 });
    expect(store.load().filter((e) => e.kind === 'command.accepted')).toHaveLength(1);
  });

  it('only the registered capabilities are reachable, and a bad payload is a rejection (also marked system), not an exception', () => {
    const { core } = mk();
    const h = core.engine('rts')!;
    const r = h.commit({ tick: 3, hash: 'h', data: { unit: 'x' } as never });
    expect(r).toMatchObject({ ok: false, rejection: { code: 'invalid_args' } });
    expect(core.getState().ledger.commands['engine:rts:sync:3']).toMatchObject({ origin: 'system', rejected: { code: 'invalid_args' } });
    expect(h.commit({ tick: -1, hash: 'h' })).toMatchObject({ ok: false });
    expect(createCore({ registrations: [{ ...makeReg({ adapter: 0 }), engine: { sync: 'engine-sync' } }], clock: createManualClock(1) }).engine('rts')!.commit({ kind: 'snapshot', tick: 1, hash: 'h' })).toMatchObject({ ok: false, rejection: { code: 'unknown_capability' } });
    expect(core.engine('nothing')).toBeUndefined();
  });

  it('registration errors: engine names a capability that does not exist, or the same one twice', () => {
    const base = makeReg({ adapter: 0 });
    expect(() => createCore({ registrations: [{ ...base, engine: { sync: 'nope' } }], clock: createManualClock(1) })).toThrow(/engine.sync/);
    expect(() => createCore({ registrations: [{ ...base, engine: { sync: 'engine-sync', snapshot: 'nope' } }], clock: createManualClock(1) })).toThrow(/engine.snapshot/);
    expect(() => createCore({ registrations: [{ ...base, engine: { sync: 'engine-sync', snapshot: 'engine-sync' } }], clock: createManualClock(1) })).toThrow(/different/);
  });

  it('repeating a commit at a tick is a recorded replay (nothing new is journaled); a different hash is refused and flagged without journaling', () => {
    const { core, store } = mk();
    const h = core.engine('rts')!;
    h.commit({ tick: 10, hash: 'a', data: { unit: 1 } });
    const n = store.load().length;
    expect(h.commit({ tick: 10, hash: 'a', data: { unit: 1 } })).toMatchObject({ ok: true, replayed: true });
    const r = h.commit({ tick: 10, hash: 'b', data: { unit: 1 } });
    expect(r).toMatchObject({ ok: false, rejection: { code: 'payload_mismatch' } });
    expect(store.load()).toHaveLength(n);
    expect(h.health()).toMatchObject({ status: 'mismatch', mismatches: [{ kind: 'sync', tick: 10, recorded: 'a', actual: 'b' }] });
  });

  it('a failing store returns storage_failed, records nothing and leaves the engine free to retry', () => {
    const mem = createMemoryStore();
    let fail = true;
    const store: EventStore = { ...mem, appendBatch: (b) => { if (fail) throw new Error('quota'); mem.appendBatch(b); } };
    const { core } = mk(store);
    const h = core.engine('rts')!;
    expect(h.commit({ tick: 10, hash: 'a' })).toMatchObject({ ok: false, rejection: { code: 'storage_failed' } });
    expect(h.recorded()).toEqual([]);
    fail = false;
    expect(h.commit({ tick: 10, hash: 'a' }).ok).toBe(true);
    expect(h.recorded()).toEqual([{ kind: 'sync', tick: 10, hash: 'a' }]);
  });
});

describe('replay of recorded syncs', () => {
  it('reload folds the journal with zero adapter calls and zero jobs; the engine re-run from the start matches every recorded hash', () => {
    const live = mk();
    // a job command in the middle: its adapter call is live only
    live.core.dispatch({ commandId: 'j1', domain: 'rts', capability: 'job', entityIds: [], args: {} });
    expect(live.calls.adapter).toBe(1);
    const finalWorld = drive(live.core, 200);
    const reloaded = mk(createMemoryStore(live.store.load() as JournalEvent[]));
    expect(reloaded.calls.adapter).toBe(0);
    expect(reloaded.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(reloaded.core.probe.fullHash()).toBe(live.core.probe.fullHash());

    const h = reloaded.core.engine('rts')!;
    expect(h.health()).toMatchObject({ status: 'ok', syncs: 20, snapshots: 4, lastSyncTick: 200, lastSnapshotTick: 200, mismatches: [] });
    // The driver on reload: take the last snapshot from domain state, fast-forward, verify at each recorded tick.
    const snap = (reloaded.core.getState().domain['rts'] as { snapshot: World }).snapshot;
    expect(snap.tick).toBe(200);
    let w: World = { tick: 0, seed: 7, unit: 0 };
    const results: string[] = [];
    for (const mark of h.recorded()) {
      w = run(w, mark.tick);
      results.push(h.verify(mark.tick, engineHash(w)));
    }
    expect(results.every((x) => x === 'match')).toBe(true);
    expect(engineHash(w)).toBe(engineHash(finalWorld));
    expect(h.verify(205, 'whatever')).toBe('unknown');
    expect(h.health().status).toBe('ok');
    expect(reloaded.calls.adapter).toBe(0);
    expect(reloaded.core.replay()).toBe(live.core.probe.fullHash());
    expect(reloaded.calls.adapter).toBe(0);
  });

  it('a hash mismatch is reported through health and subscribers, never thrown, and state stays as recorded', () => {
    const live = mk();
    drive(live.core, 100);
    const reloaded = mk(createMemoryStore(live.store.load() as JournalEvent[]));
    const hashBefore = reloaded.core.probe.fullHash();
    const listener = vi.fn();
    reloaded.core.subscribe(listener);
    const h = reloaded.core.engine('rts')!;
    // a driver whose engine diverged (different seed, as after a rules change)
    const wrong = run({ tick: 0, seed: 8, unit: 0 }, 50);
    expect(() => h.verify(50, engineHash(wrong))).not.toThrow();
    expect(h.verify(50, engineHash(wrong))).toBe('mismatch');
    expect(listener).toHaveBeenCalledTimes(1); // the second verify of the same pair is not a new report
    const hl = reloaded.core.engineHealth();
    expect(hl).toHaveLength(1);
    expect(hl[0]).toMatchObject({ domain: 'rts', status: 'mismatch', mismatches: [{ kind: 'sync', tick: 50 }, { kind: 'snapshot', tick: 50 }] });
    expect(hl[0]!.message).toMatch(/tick 50/);
    expect(reloaded.core.probe.fullHash()).toBe(hashBefore);
    expect(reloaded.core.storageHealth().status).toBe('ok');
  });

  it('system commits leave no mark on the user-visible history: every engine ledger row is origin system, orders stay unmarked', () => {
    const { core } = mk();
    core.dispatch({ commandId: 'o1', domain: 'rts', capability: 'order', entityIds: [], args: { n: 1 }, tick: 3, origin: 'viewport' });
    drive(core, 20);
    const rows = Object.values(core.getState().ledger.commands);
    expect(rows.filter((r) => r.commandId.startsWith('engine:')).every((r) => r.origin === 'system')).toBe(true);
    expect(rows.filter((r) => !r.commandId.startsWith('engine:')).map((r) => r.origin)).toEqual(['viewport']);
    expect(core.undo('u1', 'o1')).toMatchObject({ ok: false, rejection: { code: 'not_undoable' } });
  });
});
