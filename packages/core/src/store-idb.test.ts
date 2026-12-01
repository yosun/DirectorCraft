import { describe, expect, it } from 'vitest';
import {
  createCore,
  createFakeIdbFactory,
  createFixtureDomain,
  createManualClock,
  createStorageStore,
  JOURNAL_VERSION,
  openIndexedDbStore,
  type EventStore,
  type IdbFactoryLike,
  type IndexedDbStore,
  type JournalEvent,
  type StorageLike,
} from './index';

// G-RTS-56: IndexedDB store with async preload and write-behind, tested against an in-memory fake.

// Compile-time: the real browser factory satisfies the minimal interface the store codes against.
export const realFactoryFits = (f: IDBFactory): IdbFactoryLike => f;

const DB = 'dc:journal:fx';
const move = (id: string, ids = ['u1']) => ({ commandId: id, domain: 'fx', capability: 'move', entityIds: ids, target: { type: 'point', x: 5, y: 6 }, args: {} });
const scale = (id: string) => ({ commandId: id, domain: 'fx', capability: 'scale', entityIds: [], args: { size: 3 } });

const mk = (store: EventStore) => {
  const calls = { n: 0 };
  const core = createCore({ registrations: [createFixtureDomain({ onSubmit: () => { calls.n++; return { state: 'running' as const }; } })], clock: createManualClock(1000), store });
  return { core, calls };
};
const open = (idb: IdbFactoryLike, legacy?: { storage: StorageLike; key: string }) => openIndexedDbStore(idb, { name: DB, ...(legacy ? { legacy } : {}) });
const memStorage = () => {
  const m = new Map<string, string>();
  const storage: StorageLike = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  return { m, storage };
};

describe('IndexedDB store: preload, write-behind, reload', () => {
  it('starts empty, accepts commands synchronously, writes behind, and a second open replays to the same hash with no adapter calls', async () => {
    const idb = createFakeIdbFactory();
    const store = await open(idb);
    const { core, calls } = mk(store);
    expect(core.dispatch(move('c1')).ok).toBe(true);
    expect(core.dispatch(scale('s1')).ok).toBe(true);
    expect(calls.n).toBe(1);
    expect(idb.dump(DB, 'events')).toHaveLength(0); // nothing written yet: the dispatch did not wait for IndexedDB
    expect(store.unsaved()).toBeGreaterThan(0);
    await store.flush();
    expect(store.unsaved()).toBe(0);
    expect(idb.dump(DB, 'events')).toEqual(JSON.parse(JSON.stringify(core.probe.journal())));
    expect(idb.commits()).toBeLessThanOrEqual(3); // one transaction per drain (migration probe + version row + the batches), not one per event

    const again = mk(await open(idb));
    expect(again.core.probe.fullHash()).toBe(core.probe.fullHash());
    expect(again.calls.n).toBe(0);
    expect(again.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(again.core.storageHealth()).toEqual({ status: 'ok', quarantined: 0, unsavedRejections: 0 });
  });

  it('every command of a drain is stored whole: batches queued together share one transaction', async () => {
    const idb = createFakeIdbFactory();
    const store = await open(idb);
    const { core } = mk(store);
    const before = idb.commits();
    for (let i = 0; i < 50; i++) core.dispatch(move(`m${i}`));
    await store.flush();
    expect(idb.commits() - before).toBe(1);
    expect(idb.dump(DB, 'events')).toHaveLength(core.probe.journal().length);
  });

  it('Reset: clear() empties the store and a reopened journal is empty', async () => {
    const idb = createFakeIdbFactory();
    const store = await open(idb);
    const { core } = mk(store);
    core.dispatch(move('c1'));
    await store.flush();
    store.clear();
    await store.flush();
    expect(idb.dump(DB, 'events')).toEqual([]);
    expect((await open(idb)).load()).toEqual([]);
  });
});

describe('IndexedDB store: failures surface through health().blocked', () => {
  it('a failed write blocks the store; the next dispatch is storage_failed with the plain-language reason; retry() recovers without losing the tail', async () => {
    const idb = createFakeIdbFactory();
    const store = await open(idb);
    const { core } = mk(store);
    expect(core.dispatch(move('c1')).ok).toBe(true);
    idb.failNextWrites(1, 'QuotaExceededError');
    await store.flush();
    expect(store.health?.().blocked).toMatch(/could not save \d+ recent changes? to this browser's storage: browser storage is full/);
    expect(store.unsaved()).toBeGreaterThan(0);
    expect(core.storageHealth()).toMatchObject({ status: 'failed', readOnly: true });

    const hashBefore = core.probe.fullHash();
    const r = core.dispatch(move('c2'));
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(!r.ok && r.rejection.reason).toMatch(/browser storage is full/);
    expect(core.probe.fullHash()).toBe(hashBefore);
    expect(core.getState().ledger.commands['c2']).toBeUndefined(); // not even a ledger row

    await store.retry();
    expect(store.health?.().blocked).toBeUndefined();
    expect(store.unsaved()).toBe(0);
    expect(core.dispatch(move('c2')).ok).toBe(true); // the same id works now
    await store.flush();
    expect((await open(idb)).load()).toEqual(JSON.parse(JSON.stringify(core.probe.journal())));
  });

  it('another tab wrote the same seq: the write is refused (ConstraintError), the store blocks with the "other tab" reason and nothing is overwritten', async () => {
    const idb = createFakeIdbFactory();
    const a = await open(idb);
    const b = await open(idb); // both opened before either wrote
    const ca = mk(a).core;
    const cb = mk(b).core;
    ca.dispatch(move('a1'));
    await a.flush();
    const stored = idb.dump(DB, 'events');
    cb.dispatch(move('b1'));
    await b.flush();
    expect(b.health?.().blocked).toMatch(/another browser tab/);
    expect(idb.dump(DB, 'events')).toEqual(stored);
    const r = cb.dispatch(move('b2'));
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
  });

  it('a journal written by a newer version is not read or touched, and writes are refused', async () => {
    const idb = createFakeIdbFactory();
    const first = await open(idb);
    mk(first).core.dispatch(move('c1'));
    await first.flush();
    idb.seed(DB, 'meta', [{ k: 'version', v: JOURNAL_VERSION + 1 }]);
    const store = await open(idb);
    expect(store.load()).toEqual([]);
    expect(store.health?.().blocked).toMatch(/newer version/);
    const core = mk(store).core;
    expect(!core.dispatch(move('c2')).ok).toBe(true);
    await store.retry(); // not a write failure: stays blocked
    expect(store.health?.().blocked).toMatch(/newer version/);
    expect(idb.dump(DB, 'events')).toHaveLength(first.load().length);
  });
});

describe('IndexedDB store: unreadable records and migration', () => {
  it('records that fail validation are moved to quarantine (never deleted) and the rest loads', async () => {
    const idb = createFakeIdbFactory();
    const first = await open(idb);
    const live = mk(first).core;
    live.dispatch(move('c1'));
    live.dispatch(move('c2'));
    await first.flush();
    const good = idb.dump(DB, 'events') as Array<{ seq: number }>;
    idb.seed(DB, 'events', [...good, { seq: good.length, at: 1, kind: 'bogus.kind' }]);
    const store = await open(idb);
    await store.flush();
    expect(store.load()).toHaveLength(good.length);
    expect(store.health?.().quarantined).toBe(1);
    expect(idb.dump(DB, 'quarantine')).toEqual([expect.objectContaining({ raw: expect.stringContaining('bogus.kind') })]);
    expect(idb.dump(DB, 'events')).toHaveLength(good.length); // the seq is free again
    const core = mk(store).core;
    expect(core.dispatch(move('c3')).ok).toBe(true);
    await store.flush();
    expect(store.health?.().blocked).toBeUndefined();
    expect(core.storageHealth().status).toBe('quarantined');
  });

  it('adopts a localStorage journal (v2 with canonical) once: same hash, legacy copy untouched, never re-adopted after Reset', async () => {
    const { m, storage } = memStorage();
    const legacy = mk(createStorageStore(storage, 'dc:journal:fx')).core;
    legacy.dispatch(move('c1'));
    legacy.dispatch(scale('s1'));
    legacy.dispatch({ commandId: 'b1', domain: 'fx', capability: 'create-bucket', entityIds: [], args: { name: 'abc' } });
    const legacyText = m.get('dc:journal:fx');
    const idb = createFakeIdbFactory();
    const store = await open(idb, { storage, key: 'dc:journal:fx' });
    expect(store.migrated).toBe(true);
    const { core, calls } = mk(store);
    expect(core.probe.fullHash()).toBe(legacy.probe.fullHash());
    expect(calls.n).toBe(0);
    expect(idb.dump(DB, 'events')).toHaveLength(legacy.probe.journal().length);
    expect(m.get('dc:journal:fx')).toBe(legacyText);
    expect(core.dispatch(move('c2')).ok).toBe(true);
    await store.flush();

    const reopened = await open(idb, { storage, key: 'dc:journal:fx' });
    expect(reopened.migrated).toBe(false);
    expect(reopened.load()).toHaveLength(store.load().length);

    reopened.clear();
    await reopened.flush();
    const afterReset = await open(idb, { storage, key: 'dc:journal:fx' });
    expect(afterReset.load()).toEqual([]);
    expect(afterReset.migrated).toBe(false);
  });

  it('adopts a v1 (bare array) legacy journal as well', async () => {
    const { m, storage } = memStorage();
    const events = mk(createStorageStore(storage, 'k')).core;
    events.dispatch(move('c1'));
    m.set('k', JSON.stringify(JSON.parse(m.get('k')!).events)); // rewrite as the old bare array
    const store = await open(createFakeIdbFactory(), { storage, key: 'k' });
    expect(store.migrated).toBe(true);
    expect(mk(store).core.probe.fullHash()).toBe(events.probe.fullHash());
  });

  it('no legacy journal and an empty database: starts empty and does not claim a migration', async () => {
    const { storage } = memStorage();
    const store = await open(createFakeIdbFactory(), { storage, key: 'nothing' });
    expect(store.migrated).toBe(false);
    expect(store.load()).toEqual([]);
  });
});

describe('IndexedDB store: the journal it writes is what the memory store would hold', () => {
  it('new events carry no canonical string; reload recomputes it', async () => {
    const idb = createFakeIdbFactory();
    const store: IndexedDbStore = await open(idb);
    const { core } = mk(store);
    core.dispatch(move('c1'));
    await store.flush();
    const stored = idb.dump(DB, 'events') as JournalEvent[];
    expect(stored.find((e) => e.kind === 'command.accepted')).not.toHaveProperty('canonical');
    const again = mk(await open(idb)).core;
    expect(again.getState().ledger.commands['c1']!.canonical).toBe(core.getState().ledger.commands['c1']!.canonical);
  });
});

describe('IndexedDB store: events a leaving page could not wait for (G-RTS-182)', () => {
  const cmd = (n: number) => move(`c${n}`);
  it('pending() lists what is accepted but not stored, oldest first, and is empty once flushed', async () => {
    const store = await open(createFakeIdbFactory());
    const { core } = mk(store);
    core.dispatch(cmd(1));
    await store.flush();
    expect(store.pending()).toEqual([]);
    const stored = core.probe.journal().length;
    core.dispatch(cmd(2));
    core.dispatch(scale('s2'));
    expect(store.pending().map((e) => e.seq)).toEqual(core.probe.journal().slice(stored).map((e) => e.seq));
    await store.flush();
    expect(store.pending()).toEqual([]);
  });

  it('adds only what continues the stored journal: a stale or gapped copy changes nothing', async () => {
    const idb = createFakeIdbFactory();
    const first = await open(idb);
    const { core } = mk(first);
    core.dispatch(cmd(1));
    await first.flush();
    const stored = core.probe.journal();
    core.dispatch(cmd(2));
    const tail = JSON.parse(JSON.stringify(first.pending()));
    expect(tail.length).toBeGreaterThan(0);
    // simulate the lost write: a store that never saw the second command
    const idb2 = createFakeIdbFactory();
    const seed = await openIndexedDbStore(idb2, { name: DB });
    seed.appendBatch(stored);
    await seed.flush();
    const gapped = tail.slice(1);
    expect((await openIndexedDbStore(idb2, { name: DB, recover: gapped })).recovered).toBe(0);
    const stale = await openIndexedDbStore(idb2, { name: DB, recover: JSON.parse(JSON.stringify(stored)) });
    expect(stale.recovered).toBe(0);
    expect(stale.load()).toHaveLength(stored.length);
    const back = await openIndexedDbStore(idb2, { name: DB, recover: tail });
    expect(back.recovered).toBe(tail.length);
    await back.flush();
    expect(idb2.dump(DB, 'events')).toEqual(JSON.parse(JSON.stringify(core.probe.journal())));
    // opening again with the same copy adds nothing
    expect((await openIndexedDbStore(idb2, { name: DB, recover: tail })).recovered).toBe(0);
  });
});
