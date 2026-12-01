import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  createCore,
  createCounterIds,
  createFixtureDomain,
  createManualClock,
  createMemoryStore,
  createStorageStore,
  foldEvents,
  type Core,
  type EventStore,
  type FxState,
  type Job,
  type Session,
  Registry,
} from './index';

const mk = (opts: { store?: EventStore; session?: Session; onSubmit?: (j: Job) => void } = {}) => {
  const calls: Job[] = [];
  const core = createCore({
    registrations: [createFixtureDomain({ onSubmit: (j) => { calls.push(j); opts.onSubmit?.(j); } })],
    clock: createManualClock(1000),
    ids: createCounterIds(),
    ...(opts.store ? { store: opts.store } : {}),
    ...(opts.session ? { session: opts.session } : {}),
  });
  return { core, calls };
};
const fx = (c: Core) => c.getState().domain['fx'] as FxState;
const move = (commandId: string, extra: Record<string, unknown> = {}) => ({
  commandId, domain: 'fx', capability: 'move', entityIds: ['u1', 'u2'], target: { type: 'point', x: 5, y: 6 }, args: {}, ...extra,
});

describe('headless import', () => {
  it('imports in node with no DOM globals and starts no timers', async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    vi.resetModules();
    const st = vi.spyOn(globalThis, 'setTimeout');
    const si = vi.spyOn(globalThis, 'setInterval');
    const mod = await import('./index');
    expect(typeof mod.createCore).toBe('function');
    expect(st).not.toHaveBeenCalled();
    expect(si).not.toHaveBeenCalled();
    st.mockRestore();
    si.mockRestore();
  });
});

describe('registry', () => {
  it('exposes searchable creation archetypes and rejects duplicate registrations', () => {
    const { core } = mk();
    expect(core.registry.searchArchetypes('S3').map((r) => r.archetype.id)).toEqual(['bucket']);
    expect(core.registry.searchArchetypes('zzz')).toEqual([]);
    const reg = createFixtureDomain();
    expect(() => new Registry([reg, reg])).toThrow(/duplicate domain/);
  });
  it('stage point and work objective are distinct target types: cross-type target rejected', () => {
    const { core } = mk();
    const r = core.dispatch({ commandId: 'c1', domain: 'fx', capability: 'report', entityIds: [], target: { type: 'point', x: 1, y: 1 } });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.rejection.code).toBe('invalid_target');
    expect(core.dispatch({ commandId: 'c2', domain: 'fx', capability: 'report', entityIds: [], target: { type: 'objective', id: 'o' } }).ok).toBe(true);
  });
});

describe('dispatcher', () => {
  it('captures command id, domain, capability, entity ids, target, args, shot time immutably', () => {
    const { core } = mk();
    const input = move('c1', { shotTime: 2, origin: 'viewport' });
    const r = core.dispatch(input);
    expect(r.ok && r.outcome).toMatchObject({ commandId: 'c1', state: 'confirmed', source: 'Local simulator' });
    const rec = core.getState().ledger.commands['c1']!;
    expect(rec.payload).toEqual({ domain: 'fx', capability: 'move', entityIds: ['u1', 'u2'], target: { type: 'point', x: 5, y: 6 }, args: { duration: 4 }, shotTime: 2 });
    expect(Object.isFrozen(rec.payload)).toBe(true);
    (input.target as { x: number }).x = 99; // mutating caller input does not change the record
    expect(rec.payload!.target).toMatchObject({ x: 5 });
    expect(fx(core).positions['u1']).toEqual({ x: 5, y: 6 });
  });

  it('same id + same payload returns the recorded outcome with no new effects', () => {
    const { core } = mk();
    core.dispatch(move('c1'));
    const n = core.probe.journal().length;
    const h = core.probe.fullHash();
    const again = core.dispatch(move('c1'));
    expect(again.ok && again.replayed).toBe(true);
    expect(core.probe.journal().length).toBe(n);
    expect(core.probe.fullHash()).toBe(h);
  });

  it('same id + different payload is rejected and leaves state unchanged', () => {
    const { core } = mk();
    core.dispatch(move('c1'));
    const before = core.probe.hash();
    const r = core.dispatch(move('c1', { target: { type: 'point', x: 7, y: 7 } }));
    expect(!r.ok && r.rejection.code).toBe('payload_mismatch');
    expect(core.probe.hash()).toBe(before);
    // the original record still answers
    const orig = core.dispatch(move('c1'));
    expect(orig.ok && orig.replayed).toBe(true);
  });

  it('rejects an ineligible group before any effect, naming the entity', () => {
    const { core } = mk();
    const before = core.probe.hash();
    const r = core.dispatch({ commandId: 'h1', domain: 'fx', capability: 'heavy', entityIds: ['u1', 'u3'], args: {} });
    expect(!r.ok && r.rejection).toMatchObject({ code: 'ineligible', reason: 'Unit 3 is busy' });
    expect(core.probe.hash()).toBe(before);
    expect(fx(core).positions['u1']).toEqual({ x: 0, y: 0 });
  });

  it('same payload from different origins (click, typed, sdk, widget) is equal; entity order and dupes are normalised', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('command-card', 'viewport', 'widget', 'typed', 'sdk', 'model'),
        fc.shuffledSubarray(['u1', 'u2', 'u3'], { minLength: 1 }),
        fc.boolean(),
        fc.integer({ min: -50, max: 50 }),
        (origin, ids, dupe, x) => {
          const a = mk().core;
          const b = mk().core;
          const base = { domain: 'fx', capability: 'move', target: { type: 'point', x, y: 1 } };
          a.dispatch({ commandId: 'A', ...base, entityIds: ids, args: { duration: 4 }, origin });
          b.dispatch({ commandId: 'B', entityIds: dupe ? [...ids, ...ids].reverse() : [...ids].sort().reverse(), args: undefined, origin: 'typed', capability: 'move', domain: 'fx', target: { y: 1, x, type: 'point' } });
          expect(a.getState().ledger.commands['A']!.canonical).toBe(b.getState().ledger.commands['B']!.canonical);
          expect(a.probe.hash()).toBe(b.probe.hash());
        },
      ),
    );
  });

  it('rejection leaves authored state, jobs and adapter calls untouched (property)', () => {
    const bad = fc.oneof(
      fc.constant({ capability: 'nope', entityIds: [] as string[] }),
      fc.constant({ capability: 'move', entityIds: ['ghost'], target: { type: 'point', x: 1, y: 1 } }),
      fc.constant({ capability: 'move', entityIds: ['u1'], target: { type: 'objective', id: 'x' } }),
      fc.constant({ capability: 'move', entityIds: ['u1'] }),
      fc.constant({ capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 'a', y: 1 } }),
      fc.constant({ capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 }, args: { duration: -1 } }),
      fc.constant({ capability: 'move', entityIds: [], target: { type: 'point', x: 1, y: 1 } }),
      fc.constant({ capability: 'heavy', entityIds: ['u3'] }),
      fc.constant({ capability: 'link', entityIds: [], args: { from: 'u1', to: 'u1' } }),
      fc.constant({ capability: 'create-bucket', entityIds: [], args: { name: 'x' } }),
      fc.constant({ capability: 'scale', entityIds: [], args: { size: 9 } }),
    );
    fc.assert(
      fc.property(bad, (c) => {
        const { core, calls } = mk();
        core.dispatch(move('ok1')); // some prior state
        const before = core.probe.hash();
        const nJobs = core.probe.jobs().length;
        const r = core.dispatch({ commandId: 'bad', domain: 'fx', ...c });
        expect(r.ok).toBe(false);
        expect(core.probe.hash()).toBe(before);
        expect(core.probe.jobs().length).toBe(nJobs);
        expect(calls.length).toBe(0);
        expect(core.probe.stats().adapterCalls).toBe(0);
        const last = core.probe.journal().at(-1)!;
        expect(last.kind).toBe('command.rejected');
        // the rejection itself is recorded and answers a repeat
        const again = core.dispatch({ commandId: 'bad', domain: 'fx', ...c });
        expect(!again.ok && again.replayed).toBe(true);
      }),
    );
  });

  it('invalid effects (relationship validation) reject the whole command', () => {
    const { core } = mk();
    const r = core.dispatch({ commandId: 'l1', domain: 'fx', capability: 'link', entityIds: [], args: { from: 'u1', to: 'u1' } });
    expect(!r.ok && r.rejection).toMatchObject({ code: 'invalid_effect' });
    expect(Object.keys(core.getState().edges)).toEqual([]);
    expect(core.dispatch({ commandId: 'l2', domain: 'fx', capability: 'link', entityIds: [], args: { from: 'u1', to: 'u2' } }).ok).toBe(true);
    expect(Object.values(core.getState().edges)).toEqual([{ id: 'l2:edge', type: 'routes-to', from: 'u1', to: 'u2' }]);
  });

  it('creation: derived id makes replay idempotent; created entity is selectable by later commands', () => {
    const { core } = mk();
    const c = { commandId: 'b1', domain: 'fx', capability: 'create-bucket', entityIds: [], args: { name: 'my-bucket' } };
    core.dispatch(c);
    core.dispatch(c);
    expect(core.view().entities({ archetype: 'bucket' }).map((e) => e.id)).toEqual(['b1:bucket']);
    // a different command id with the same bucket creation cannot collide
    core.dispatch({ ...c, commandId: 'b2' });
    expect(core.view().entities({ archetype: 'bucket' }).map((e) => e.id)).toEqual(['b1:bucket', 'b2:bucket']);
  });

  it('canonical JSON sorts keys, drops undefined, rejects non-finite', () => {
    expect(canonicalJson({ b: 1, a: [undefined, { z: undefined, y: -0 }] })).toBe('{"a":[null,{"y":0}],"b":1}');
    expect(() => canonicalJson({ a: NaN })).toThrow();
  });
});

describe('replay and persistence (INV-014)', () => {
  const script = (core: Core) => {
    core.dispatch(move('c1'));
    core.dispatch({ commandId: 'b1', domain: 'fx', capability: 'create-bucket', entityIds: [], args: { name: 'abc' } });
    core.dispatch({ commandId: 's1', domain: 'fx', capability: 'scale', entityIds: [], args: { size: 3 } });
    core.dispatch({ commandId: 'bad', domain: 'fx', capability: 'heavy', entityIds: ['u3'] });
  };

  it('restore from the store and replay() submit zero jobs and make zero adapter calls', () => {
    const store = createMemoryStore();
    const live = mk({ store });
    script(live.core);
    expect(live.calls.length).toBe(1);
    const hash = live.core.probe.fullHash();

    const restored = mk({ store });
    expect(restored.core.probe.fullHash()).toBe(hash);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(restored.calls.length).toBe(0);
    expect(restored.core.replay()).toBe(hash);
    expect(restored.calls.length).toBe(0);
    // repeating a command after reload is idempotent: still no job
    const again = restored.core.dispatch({ commandId: 's1', domain: 'fx', capability: 'scale', entityIds: [], args: { size: 3 } });
    expect(again.ok && again.replayed).toBe(true);
    expect(restored.calls.length).toBe(0);
  });

  it('live state equals replayed state for random command sequences (property)', () => {
    const cmd = fc.oneof(
      fc.record({ capability: fc.constant('move'), entityIds: fc.subarray(['u1', 'u2', 'u3']), target: fc.record({ type: fc.constant('point'), x: fc.integer({ min: -9, max: 9 }), y: fc.integer({ min: -9, max: 9 }) }) }),
      fc.record({ capability: fc.constant('create-bucket'), entityIds: fc.constant([] as string[]), args: fc.record({ name: fc.string({ minLength: 1, maxLength: 6 }) }) }),
      fc.record({ capability: fc.constant('scale'), entityIds: fc.constant([] as string[]), args: fc.record({ size: fc.integer({ min: 0, max: 5 }) }) }),
      fc.record({ capability: fc.constant('link'), entityIds: fc.constant([] as string[]), args: fc.record({ from: fc.constantFrom('u1', 'u2', 'zz'), to: fc.constantFrom('u1', 'u2', 'u3') }) }),
    );
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), cmd), { maxLength: 25 }), (cmds) => {
        const store = createMemoryStore();
        const live = mk({ store });
        for (const [id, c] of cmds) live.core.dispatch({ commandId: `c${id}`, domain: 'fx', ...c });
        const restored = mk({ store });
        expect(restored.core.probe.fullHash()).toBe(live.core.probe.fullHash());
        expect(restored.core.probe.stats().adapterCalls).toBe(0);
        expect(restored.calls.length).toBe(0);
        expect(foldEvents(restored.core.registry, store.load())).toEqual(live.core.getState());
      }),
      { numRuns: 60 },
    );
  });

  it('storage-backed store persists across instances and survives corrupt data', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const a = mk({ store: createStorageStore(storage, 'dc:fx') });
    script(a.core);
    const b = mk({ store: createStorageStore(storage, 'dc:fx') });
    expect(b.core.probe.fullHash()).toBe(a.core.probe.fullHash());
    mem.set('dc:fx', '{not json');
    expect(createStorageStore(storage, 'dc:fx').load()).toEqual([]);
  });
});

describe('undo (R-h)', () => {
  it('compensates with events, never truncates the journal; idempotent by undo id', () => {
    const { core } = mk();
    core.dispatch(move('c1'));
    const n = core.probe.journal().length;
    const r = core.undo('u-1', 'c1');
    expect(r.ok).toBe(true);
    expect(fx(core).positions['u1']).toEqual({ x: 0, y: 0 });
    expect(core.probe.journal().length).toBeGreaterThan(n);
    const again = core.undo('u-1', 'c1');
    expect(again.ok && again.replayed).toBe(true);
    const twice = core.undo('u-2', 'c1');
    expect(!twice.ok && twice.rejection.code).toBe('not_undoable');
  });
  it('refuses to undo a command that submitted jobs, a rejected one, or an unknown one', () => {
    const { core } = mk();
    core.dispatch({ commandId: 's1', domain: 'fx', capability: 'scale', entityIds: [], args: { size: 2 } });
    core.dispatch({ commandId: 'x', domain: 'fx', capability: 'heavy', entityIds: ['u3'] });
    for (const t of ['s1', 'x', 'nope']) {
      const r = core.undo(`undo-${t}`, t);
      expect(!r.ok && r.rejection.code).toBe('not_undoable');
    }
  });
  it('undoing a creation removes the entity; replay restores the same state', () => {
    const store = createMemoryStore();
    const { core } = mk({ store });
    core.dispatch({ commandId: 'b1', domain: 'fx', capability: 'create-bucket', entityIds: [], args: { name: 'abc' } });
    core.undo('u1', 'b1');
    expect(core.view().entities({ archetype: 'bucket' })).toEqual([]);
    expect(mk({ store }).core.probe.fullHash()).toBe(core.probe.fullHash());
  });
});
