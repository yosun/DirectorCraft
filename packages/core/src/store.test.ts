import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createCore,
  createCounterIds,
  createFixtureDomain,
  createManualClock,
  createMemoryStore,
  createStorageStore,
  foldEvents,
  JOURNAL_VERSION,
  QUARANTINE_SUFFIX,
  STORAGE_FAILED_REASON,
  type EventStore,
  type JournalEvent,
  type StorageLike,
} from './index';

const fixtureV1 = JSON.parse(readFileSync(new URL('./testing/journal-v1.fixture.json', import.meta.url), 'utf8')) as JournalEvent[];
const fixtureHash = readFileSync(new URL('./testing/journal-v1.fixture.hash.txt', import.meta.url), 'utf8').trim();

const mk = (store: EventStore) => {
  const calls: unknown[] = [];
  const core = createCore({
    registrations: [createFixtureDomain({ onSubmit: (j) => void calls.push(j) })],
    clock: createManualClock(1000),
    ids: createCounterIds(),
    store,
  });
  return { core, calls };
};
const scale = (id: string, size = 3) => ({ commandId: id, domain: 'fx', capability: 'scale', entityIds: [], args: { size } });
const bucket = (id: string, name = 'abc') => ({ commandId: id, domain: 'fx', capability: 'create-bucket', entityIds: [], args: { name } });
const move = (id: string) => ({ commandId: id, domain: 'fx', capability: 'move', entityIds: ['u1', 'u2'], target: { type: 'point', x: 5, y: 6 }, args: {} });

/** Store double: delegates to a memory store while `failing` is true appendBatch/append throw before anything is stored. */
const flaky = (inner = createMemoryStore()) => {
  const s = { failing: false, batches: [] as number[] };
  const store: EventStore = {
    append: (e) => store.appendBatch([e]),
    appendBatch: (b) => {
      s.batches.push(b.length);
      if (s.failing) throw new Error('QuotaExceededError');
      inner.appendBatch(b);
    },
    load: () => inner.load(),
    clear: () => inner.clear(),
  };
  return { store, s };
};

/** localStorage double with a byte quota over all keys, like a browser. */
const quotaStorage = (limit: number) => {
  const mem = new Map<string, string>();
  const state = { limit };
  const bytes = (skip?: string) => [...mem].reduce((n, [k, v]) => n + (k === skip ? 0 : k.length + v.length), 0);
  const storage: StorageLike = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      if (bytes(k) + k.length + v.length > state.limit) throw new Error('QuotaExceededError');
      mem.set(k, v);
    },
    removeItem: (k) => void mem.delete(k),
  };
  return { mem, storage, state };
};

describe('A2-2: a command is committed in one atomic append', () => {
  it('writes accepted + effects + jobs with a single appendBatch call', () => {
    const { store, s } = flaky();
    const { core } = mk(store);
    expect(core.dispatch(scale('s1')).ok).toBe(true);
    expect(s.batches).toHaveLength(1);
    expect(s.batches[0]).toBeGreaterThanOrEqual(2);
    expect(core.probe.journal()).toHaveLength(s.batches[0]!);
  });

  it('store failure: nothing recorded, state hash unchanged, no job, no adapter call, new rejection code', () => {
    const { store, s } = flaky();
    const { core, calls } = mk(store);
    core.dispatch(move('c1'));
    const hash = core.probe.fullHash();
    const journal = core.probe.journal();
    const stats = core.probe.stats();
    s.failing = true;
    const r = core.dispatch(scale('s1'));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.rejection).toMatchObject({ commandId: 's1', code: 'storage_failed', reason: STORAGE_FAILED_REASON, domain: 'fx', capability: 'scale' });
    expect(core.probe.fullHash()).toBe(hash); // not even a ledger row
    expect(core.probe.journal()).toEqual(journal);
    expect(core.probe.outcome('s1')).toBeUndefined();
    expect(core.probe.jobs()).toEqual([]);
    expect(calls).toEqual([]);
    expect(core.probe.stats()).toEqual(stats);
    expect(core.storageHealth()).toMatchObject({ status: 'failed', message: 'QuotaExceededError' });
    // once storage works again the same id is a fresh command, not a replay
    s.failing = false;
    const again = core.dispatch(scale('s1'));
    expect(again.ok && again.replayed).toBe(false);
    expect(core.probe.jobs()).toHaveLength(1);
    expect(core.storageHealth().status).toBe('ok');
  });

  it('reject() survives a failing store: no throw, in-memory only, flagged, journal untouched', () => {
    const { store, s } = flaky();
    const { core } = mk(store);
    core.dispatch(move('c1'));
    const authored = core.probe.hash();
    const journal = core.probe.journal();
    s.failing = true;
    const r = core.dispatch({ commandId: 'x1', domain: 'fx', capability: 'nope', entityIds: [] });
    expect(!r.ok && r.rejection.code).toBe('unknown_capability'); // the real reason is kept
    expect(core.probe.hash()).toBe(authored);
    expect(core.probe.journal()).toEqual(journal);
    expect(core.getState().ledger.commands['x1']?.rejected?.code).toBe('unknown_capability'); // visible in this session
    expect(core.storageHealth()).toMatchObject({ unsavedRejections: 1, status: 'failed' });
    // a later stored event gets a seq no earlier stored event has
    s.failing = false;
    core.dispatch(scale('s1'));
    const seqs = core.probe.journal().map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('undo with a failing store: storage_failed, authored state unchanged, can be retried', () => {
    const { store, s } = flaky();
    const { core } = mk(store);
    core.dispatch(move('c1'));
    const hash = core.probe.fullHash();
    s.failing = true;
    const r = core.undo('u1', 'c1');
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(core.probe.fullHash()).toBe(hash);
    s.failing = false;
    expect(core.undo('u1', 'c1')).toMatchObject({ ok: true, replayed: false });
  });

  it('ingest with a failing store: storage_failed, not recorded, applies once storage works', () => {
    const { store, s } = flaky();
    const { core } = mk(store);
    core.dispatch(scale('s1'));
    const o = { source: 'sim', eventId: 'e1', seq: 1, kind: 'desired', payload: { desired: 2 } };
    const hash = core.probe.fullHash();
    s.failing = true;
    expect(core.ingest(o).status).toBe('storage_failed');
    expect(core.probe.fullHash()).toBe(hash);
    s.failing = false;
    expect(core.ingest(o).status).toBe('applied');
    expect(core.ingest(o).status).toBe('duplicate');
  });

  it('property: with a randomly failing store, authored state restored from the journal equals live state, and no failed command is in the ledger', () => {
    const cmd = fc.oneof(
      fc.constant((id: string) => move(id)),
      fc.constant((id: string) => bucket(id, `b${id}`)),
      fc.integer({ min: 0, max: 4 }).map((n) => (id: string) => scale(id, n)),
      fc.constant((id: string) => ({ commandId: id, domain: 'fx', capability: 'nope', entityIds: [] })),
    );
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.boolean(), cmd), { maxLength: 30 }), (steps) => {
        const { store, s } = flaky();
        const { core } = mk(store);
        const failedIds: string[] = [];
        steps.forEach(([fail, make], i) => {
          s.failing = fail;
          const id = `k${i}`;
          const r = core.dispatch(make(id));
          if (!r.ok && r.rejection.code === 'storage_failed') failedIds.push(id);
        });
        for (const id of failedIds) expect(core.getState().ledger.commands[id]).toBeUndefined();
        const restored = mk(store);
        expect(restored.core.probe.hash()).toBe(core.probe.hash());
        expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
        expect(restored.calls).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });
});

describe('quota-full localStorage', () => {
  it('dispatch returns storage_failed when setItem throws, keeps earlier data readable, and recovers when space returns', () => {
    const { mem, storage, state } = quotaStorage(1_000_000);
    const { core } = mk(createStorageStore(storage, 'dc:fx'));
    expect(core.dispatch(move('c1')).ok).toBe(true);
    const stored = mem.get('dc:fx')!;
    state.limit = stored.length + 20; // full
    const hash = core.probe.fullHash();
    const r = core.dispatch(scale('s1'));
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(core.probe.fullHash()).toBe(hash);
    expect(mem.get('dc:fx')).toBe(stored); // byte-for-byte what was there
    expect(mk(createStorageStore(storage, 'dc:fx')).core.probe.fullHash()).toBe(hash);
    state.limit = 1_000_000;
    expect(core.dispatch(scale('s1')).ok).toBe(true);
    expect(mk(createStorageStore(storage, 'dc:fx')).core.probe.fullHash()).toBe(core.probe.fullHash());
  });
});

describe('A2-3: versioned journal', () => {
  it('reads today\'s unversioned journal (a bare array, v1) and gives the recorded state with zero jobs and adapter calls', () => {
    const { mem, storage } = quotaStorage(1e9);
    mem.set('dc:fx', JSON.stringify(fixtureV1));
    const { core, calls } = mk(createStorageStore(storage, 'dc:fx'));
    expect(core.probe.fullHash()).toBe(fixtureHash);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(calls).toEqual([]);
    expect(core.storageHealth()).toEqual({ status: 'ok', quarantined: 0, unsavedRejections: 0 });
    expect(mem.get('dc:fx')).toBe(JSON.stringify(fixtureV1)); // reading does not rewrite
  });

  it('the first write after loading v1 upgrades the envelope, keeps every old event, and reloads to the same state', () => {
    const { mem, storage } = quotaStorage(1e9);
    mem.set('dc:fx', JSON.stringify(fixtureV1));
    const { core } = mk(createStorageStore(storage, 'dc:fx'));
    expect(core.dispatch(scale('s9', 2)).ok).toBe(true);
    const written = JSON.parse(mem.get('dc:fx')!) as { version: number; events: JournalEvent[] };
    expect(written.version).toBe(JOURNAL_VERSION);
    expect(written.events.slice(0, fixtureV1.length)).toEqual(fixtureV1);
    expect(mk(createStorageStore(storage, 'dc:fx')).core.probe.fullHash()).toBe(core.probe.fullHash());
  });

  it('a journal written by a newer version is left untouched and writes are refused', () => {
    const { mem, storage } = quotaStorage(1e9);
    const future = JSON.stringify({ version: JOURNAL_VERSION + 1, events: fixtureV1 });
    mem.set('dc:fx', future);
    const { core } = mk(createStorageStore(storage, 'dc:fx'));
    const r = core.dispatch(scale('s1'));
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(mem.get('dc:fx')).toBe(future);
    expect(core.storageHealth()).toMatchObject({ status: 'failed' });
    expect(core.storageHealth().message).toMatch(/newer version/);
  });
});

describe('A2-3: corrupt records are quarantined, not truncated', () => {
  const corrupt = (i: number): unknown[] => fixtureV1.map((e, n) => (n === i ? { ...e, kind: 'bogus.kind' } : e));

  for (const format of ['v1', 'v2'] as const) {
    it(`${format}: one bad record in the middle: the others still load, the bad one is kept under ${QUARANTINE_SUFFIX}, a new command does not delete anything`, () => {
      const { mem, storage } = quotaStorage(1e9);
      const records = corrupt(5);
      mem.set('dc:fx', JSON.stringify(format === 'v1' ? records : { version: 2, events: records }));
      const store = createStorageStore(storage, 'dc:fx');
      expect(store.load()).toHaveLength(fixtureV1.length - 1);
      expect(store.health?.()).toEqual({ quarantined: 1 });
      const q = JSON.parse(mem.get('dc:fx' + QUARANTINE_SUFFIX)!) as { raw: string; reason: string }[];
      expect(q).toHaveLength(1);
      expect(JSON.parse(q[0]!.raw)).toEqual(records[5]);

      const { core } = mk(store);
      expect(core.storageHealth()).toMatchObject({ status: 'quarantined', quarantined: 1 });
      expect(core.dispatch(scale('s9', 2)).ok).toBe(true);
      const after = (JSON.parse(mem.get('dc:fx')!) as { events: JournalEvent[] }).events;
      expect(after.length).toBeGreaterThan(fixtureV1.length - 1);
      expect(after.slice(0, 5)).toEqual(fixtureV1.slice(0, 5));
      expect(after.slice(5, fixtureV1.length - 1)).toEqual(fixtureV1.slice(6)); // everything after the bad record survived
    });
  }

  it('loading the same corrupt journal twice does not duplicate quarantine entries; seq stays unique after a gap', () => {
    const { mem, storage } = quotaStorage(1e9);
    mem.set('dc:fx', JSON.stringify(corrupt(2)));
    createStorageStore(storage, 'dc:fx');
    const second = createStorageStore(storage, 'dc:fx');
    expect(second.health?.()).toEqual({ quarantined: 1 });
    expect(JSON.parse(mem.get('dc:fx' + QUARANTINE_SUFFIX)!)).toHaveLength(1);
    const { core } = mk(second);
    core.dispatch(scale('s9', 2));
    const seqs = core.probe.journal().map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('whole-file garbage is kept under the quarantine key, the journal loads empty, and the host sees quarantined', () => {
    const { mem, storage } = quotaStorage(1e9);
    mem.set('dc:fx', '{not json');
    const store = createStorageStore(storage, 'dc:fx');
    expect(store.load()).toEqual([]);
    expect(JSON.parse(mem.get('dc:fx' + QUARANTINE_SUFFIX)!)[0].raw).toBe('{not json');
    expect(mk(store).core.storageHealth()).toMatchObject({ status: 'quarantined', quarantined: 1 });
  });

  it('if the quarantine copy cannot be saved the store refuses writes instead of overwriting the unreadable records', () => {
    const { mem, storage, state } = quotaStorage(1e9);
    const records = JSON.stringify(corrupt(3));
    mem.set('dc:fx', records);
    state.limit = records.length + 'dc:fx'.length + 10; // no room for the quarantine key
    const { core } = mk(createStorageStore(storage, 'dc:fx'));
    const r = core.dispatch(scale('s77')); // 's1' is already in the fixture journal
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(mem.get('dc:fx')).toBe(records);
    expect(core.storageHealth().status).toBe('failed');
  });

  it('property: any subset of corrupted records still loads every other record, in order', () => {
    fc.assert(
      fc.property(fc.subarray([...fixtureV1.keys()]), (bad) => {
        const { mem, storage } = quotaStorage(1e9);
        mem.set('dc:fx', JSON.stringify(fixtureV1.map((e, i) => (bad.includes(i) ? { seq: 'x', i } : e))));
        const store = createStorageStore(storage, 'dc:fx');
        expect(store.load()).toEqual(fixtureV1.filter((_, i) => !bad.includes(i)));
        expect(store.health?.()?.quarantined).toBe(new Set(bad).size);
      }),
      { numRuns: 40 },
    );
  });
});

describe('replay stays side-effect free', () => {
  it('replay and reload from a v2 store submit zero jobs and zero adapter calls', () => {
    const { storage } = quotaStorage(1e9);
    const live = mk(createStorageStore(storage, 'dc:fx'));
    live.core.dispatch(scale('s1'));
    live.core.dispatch(bucket('b1'));
    expect(live.calls).toHaveLength(1);
    const again = mk(createStorageStore(storage, 'dc:fx'));
    expect(again.core.probe.fullHash()).toBe(live.core.probe.fullHash());
    expect(again.core.replay()).toBe(live.core.probe.fullHash());
    expect(again.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(again.calls).toEqual([]);
    expect(foldEvents(again.core.registry, again.core.probe.journal())).toEqual(live.core.getState());
  });
});

describe('S8: journal append cost (localStorage store)', () => {
  /** The pre-S8 behaviour, for the timing comparison: re-serialise the whole journal on every append. */
  const fullRewrite = (storage: StorageLike, key: string): EventStore => {
    const inner = createMemoryStore();
    const appendBatch = (b: readonly JournalEvent[]) => {
      const next = [...inner.load(), ...b];
      storage.setItem(key, JSON.stringify({ version: JOURNAL_VERSION, events: next }));
      inner.appendBatch(b);
    };
    return { append: (e) => appendBatch([e]), appendBatch, load: inner.load, clear: inner.clear };
  };
  const run = (store: EventStore, n: number) => {
    const { core } = mk(store);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) expect(core.dispatch({ ...move(`m${i}`), args: { note: 'x'.repeat(300) } }).ok).toBe(true);
    return { ms: performance.now() - t0, hash: core.probe.fullHash() };
  };

  it('1,000 commands: incremental append is byte-identical to a full rewrite, reloads to the same state, and is faster', () => {
    const a = quotaStorage(1e9);
    const b = quotaStorage(1e9);
    const before = run(fullRewrite(a.storage, 'dc:fx'), 1000);
    const after = run(createStorageStore(b.storage, 'dc:fx'), 1000);
    // eslint-disable-next-line no-console
    console.log(`1,000 commands, ${(b.mem.get('dc:fx')!.length / 1e6).toFixed(2)} MB journal: full rewrite ${before.ms.toFixed(0)} ms, incremental ${after.ms.toFixed(0)} ms (${(before.ms / after.ms).toFixed(1)}x)`);
    expect(b.mem.get('dc:fx')).toBe(a.mem.get('dc:fx'));
    expect(after.hash).toBe(before.hash);
    expect(mk(createStorageStore(b.storage, 'dc:fx')).core.probe.fullHash()).toBe(after.hash);
    expect(after.ms).toBeLessThan(before.ms / 2);
  });

  it('appends after a v1 load, after quarantine, and after clear() still produce a loadable envelope', () => {
    const { mem, storage } = quotaStorage(1e9);
    mem.set('dc:fx', JSON.stringify([...fixtureV1, { seq: 'bad' }]));
    const store = createStorageStore(storage, 'dc:fx');
    const { core } = mk(store);
    for (let i = 0; i < 3; i++) core.dispatch(scale(`s${i}`, 2 + (i % 2)));
    const env = JSON.parse(mem.get('dc:fx')!) as { version: number; events: unknown[] };
    expect(env.version).toBe(JOURNAL_VERSION);
    expect(store.health?.().quarantined).toBe(1);
    expect(mem.has('dc:fx' + QUARANTINE_SUFFIX)).toBe(true);
    expect(mk(createStorageStore(storage, 'dc:fx')).core.probe.fullHash()).toBe(core.probe.fullHash());
    store.clear();
    expect(mem.has('dc:fx')).toBe(false);
    store.appendBatch(fixtureV1.slice(0, 2));
    expect(JSON.parse(mem.get('dc:fx')!).events).toHaveLength(2);
  });
});
