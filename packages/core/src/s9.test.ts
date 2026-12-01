import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import {
  createCore,
  createCounterIds,
  createFixtureDomain,
  createManualClock,
  createMemoryStore,
  createStorageStore,
  defineCapability,
  type DomainRegistration,
  type EventStore,
  type JournalEvent,
  type StorageLike,
} from './index';

// S9: RA2 re-audit findings F-1 (two tabs), F-3 (reducer that throws on restore), F-6 (hostile ids), F-8 (blocked journal text).

const fixtureV1 = JSON.parse(readFileSync(new URL('./testing/journal-v1.fixture.json', import.meta.url), 'utf8')) as JournalEvent[];
const KEY = 'dc:journal:fx';
const scale = (id: string, size = 3) => ({ commandId: id, domain: 'fx', capability: 'scale', entityIds: [], args: { size } });
const move = (id: string, entityIds = ['u1']) => ({ commandId: id, domain: 'fx', capability: 'move', entityIds, target: { type: 'point', x: 5, y: 6 }, args: {} });

const mk = (store: EventStore, reg: DomainRegistration = createFixtureDomain()) => createCore({ registrations: [reg], clock: createManualClock(1000), ids: createCounterIds(), store });

/** One shared localStorage, as two tabs of the same origin see it. */
const sharedStorage = () => {
  const mem = new Map<string, string>();
  const storage: StorageLike = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
  return { mem, storage };
};

describe('F-1: two tabs over one storage', () => {
  it('a stale tab cannot overwrite what another tab wrote: its command is refused and the stored journal keeps both', () => {
    const { mem, storage } = sharedStorage();
    const a = mk(createStorageStore(storage, KEY));
    const b = mk(createStorageStore(storage, KEY)); // opened before A wrote anything
    expect(a.dispatch(move('a1')).ok).toBe(true);
    const afterA = mem.get(KEY)!;
    const r = b.dispatch(move('b1'));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(!r.ok && r.rejection.reason).toMatch(/another browser tab/);
    expect(mem.get(KEY)).toBe(afterA);
    expect(JSON.parse(afterA).events.some((e: JournalEvent) => e.kind === 'command.accepted' && e.commandId === 'a1')).toBe(true);
    expect(b.storageHealth()).toMatchObject({ status: 'failed', readOnly: true });
    expect(b.storageHealth().message).toMatch(/Reload this tab/);
    // the tab that is up to date keeps working
    expect(a.dispatch(move('a2')).ok).toBe(true);
  });

  it('a Reset in another tab is not undone by a stale tab writing its cached journal back', () => {
    const { mem, storage } = sharedStorage();
    const a = mk(createStorageStore(storage, KEY));
    expect(a.dispatch(move('a1')).ok).toBe(true);
    const b = mk(createStorageStore(storage, KEY)); // loads a1
    mem.delete(KEY); // tab A confirms Reset: the host removes the journal key
    const r = b.dispatch(move('b1'));
    expect(r.ok).toBe(false);
    expect(mem.has(KEY)).toBe(false);
    expect(b.storageHealth().readOnly).toBe(true);
  });

  it('a tab that is the only writer is unaffected (appends, reload, clear)', () => {
    const { storage } = sharedStorage();
    const a = mk(createStorageStore(storage, KEY));
    for (let i = 0; i < 5; i++) expect(a.dispatch(move(`m${i}`)).ok).toBe(true);
    const again = mk(createStorageStore(storage, KEY));
    expect(again.probe.hash()).toBe(a.probe.hash());
    expect(again.dispatch(move('m9')).ok).toBe(true);
    expect(again.storageHealth().status).toBe('ok');
  });
});

describe('F-3: a stored event the domain reducer cannot apply', () => {
  const forged = (seq: number): JournalEvent => ({ seq, at: 1, kind: 'domain', domain: 'fx', type: 'moved', payload: null } as JournalEvent);

  it('loads, skips only that event, reports it, and keeps accepting commands', () => {
    const clean = mk(createMemoryStore(fixtureV1));
    const maxSeq = fixtureV1.reduce((m, e) => Math.max(m, e.seq), 0);
    const bad = [...fixtureV1.slice(0, 4), forged(maxSeq + 1), ...fixtureV1.slice(4)];
    const store = createMemoryStore(bad);
    const core = mk(store); // used to throw "Cannot read properties of null"
    expect(core.probe.hash()).toBe(clean.probe.hash());
    expect(core.storageHealth()).toMatchObject({ status: 'quarantined', skipped: 1 });
    expect(store.load()).toHaveLength(bad.length); // nothing deleted from the journal
    expect(core.dispatch(move('after')).ok).toBe(true);
    expect(core.replay()).toBe(core.probe.fullHash());
    expect(core.storageHealth().skipped).toBe(1);
  });
});

describe('F-6: hostile ids reject cleanly and change nothing', () => {
  const fx = createFixtureDomain();
  const reg: DomainRegistration = {
    ...fx,
    capabilities: [
      ...(fx.capabilities ?? []),
      defineCapability({
        id: 'resolving',
        label: 'Resolving',
        selection: { archetypes: ['unit'], min: 1 },
        argsSchema: z.object({}).default({}),
        resolveArgs: ({ entityIds }) => {
          throw new Error(`no cues for ${entityIds[0]}`);
        },
        execute: () => ({}),
      }),
    ],
  };

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('entity id %s is unknown: rejected, authored hash unchanged, no throw', (id) => {
    const core = mk(createMemoryStore(), reg);
    const before = core.probe.hash();
    for (const cap of ['move', 'resolving']) {
      const r = core.dispatch({ commandId: `h-${cap}-${id}`, domain: 'fx', capability: cap, entityIds: [id], ...(cap === 'move' ? { target: { type: 'point', x: 1, y: 1 } } : {}), args: {} });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.rejection.reason).toMatch(/unknown entity/);
    }
    expect(core.probe.hash()).toBe(before);
  });

  it('a resolveArgs that throws on a known entity is a rejection, not an exception', () => {
    const core = mk(createMemoryStore(), reg);
    const before = core.probe.hash();
    const r = core.dispatch({ commandId: 'r1', domain: 'fx', capability: 'resolving', entityIds: ['u1'], args: {} });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.rejection.code).toBe('invalid_args');
    expect(!r.ok && r.rejection.reason).toMatch(/no cues for u1/);
    expect(core.probe.hash()).toBe(before);
  });

  it.each(['constructor', '__proto__', 'toString'])('command id %s is an ordinary id: accepted once, repeat is a replay', (id) => {
    const core = mk(createMemoryStore());
    const first = core.dispatch(move(id));
    expect(first.ok).toBe(true);
    const again = core.dispatch(move(id));
    expect(again).toMatchObject({ ok: true, replayed: true });
    expect(core.probe.outcome(id)).toBeDefined();
  });
});

describe('F-8: a blocked journal explains itself', () => {
  it('the rejection and the health message use the store\'s own text, not "storage is full"', () => {
    const { storage, mem } = sharedStorage();
    mem.set(KEY, JSON.stringify({ version: 99, events: fixtureV1 }));
    const core = mk(createStorageStore(storage, KEY));
    const r = core.dispatch(scale('s1'));
    expect(!r.ok && r.rejection.reason).toMatch(/newer version \(v99\)/);
    expect(!r.ok && r.rejection.reason).not.toMatch(/full or unavailable/);
    expect(core.storageHealth()).toMatchObject({ status: 'failed', readOnly: true });
    expect(core.storageHealth().message).toMatch(/newer version/);
    expect(core.storageHealth().message).not.toMatch(/read-only: /);
  });
  it('a plain write failure keeps the generic text and is not read-only', () => {
    const inner = createMemoryStore();
    const store: EventStore = { ...inner, appendBatch: () => { throw new Error('QuotaExceededError'); } };
    const core = mk(store);
    const r = core.dispatch(move('q1'));
    expect(!r.ok && r.rejection.reason).toMatch(/full or unavailable/);
    expect(core.storageHealth().readOnly).toBeUndefined();
  });
});

describe('RA2 mutation M6: reload and replay submit nothing, even later', () => {
  it('after a macrotask and settled(), a reloaded core and a replay made zero adapter calls', async () => {
    const store = createMemoryStore();
    const calls: unknown[] = [];
    const open = () => createCore({ registrations: [createFixtureDomain({ onSubmit: (j) => void calls.push(j) })], clock: createManualClock(1000), ids: createCounterIds(), store });
    const first = open();
    expect(first.dispatch(scale('s1')).ok).toBe(true);
    await first.settled();
    const submitted = calls.length;
    expect(submitted).toBe(1);
    const again = open(); // reload
    again.replay();
    await new Promise((r) => setTimeout(r, 10)); // a deferred resubmit (setTimeout, promise, queueMicrotask) would land here
    await again.settled();
    expect(calls.length).toBe(submitted);
    expect(again.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });
});
