import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { canonicalJson, createCore, createFixtureDomain, createManualClock, createMemoryStore, defineCapability, foldEvents, initialState, reduce, type DomainRegistration, type EventStore, type JournalEvent } from './index';

/**
 * G-RTS-55 regression (benchmark from .crew/rts/ui-feature-inventory.md Appendix A, variant B): one system-origin command per sim tick.
 * 30 minutes at 10 ticks per second is 18,000 commands. Before the fix the ledger map was copied per command: 18,000 commands took
 * 33 s to replay. Measured after the fix on a quiet laptop: replay 0.12 s, live 0.8 s. The bounds (5 s replay, 15 s live, test timeout 120 s) are
 * about 40x that so a loaded CI box does not flake, and still fail on a return to a per-command copy of the ledger (before: 52 s replay, 62 s live).
 */
const UNITS = 200;
const TICKS = 18_000;
const ids = Array.from({ length: UNITS }, (_, i) => `u${i}`);

type Pos = Record<string, [number, number]>;
const reg = (): DomainRegistration => ({
  domain: 'rts',
  initialState: () => ({ t: 0, pos: Object.fromEntries(ids.map((id, i) => [id, [i * 1000, i * 500]])) as Pos }),
  domainEvents: [{ type: 'sim-delta', schema: z.object({ t: z.number(), u: z.array(z.tuple([z.number(), z.number(), z.number()])) }) }],
  reduce: (s, e) => {
    const st = s as { t: number; pos: Pos };
    if (e.type !== 'sim-delta') return st;
    const p = e.payload as { t: number; u: Array<[number, number, number]> };
    const pos: Pos = { ...st.pos };
    for (const [i, x, y] of p.u) pos[ids[i]!] = [x, y];
    return { t: p.t, pos };
  },
  adapters: [{ id: 'sim', label: 'Local simulator', submit: () => ({ state: 'running' as const }) }],
  observations: [{ kind: 'sim.tick', schema: z.object({ t: z.number() }), project: () => [] }],
  capabilities: [
    defineCapability({
      id: 'advance',
      label: 'Advance',
      argsSchema: z.object({ n: z.number().int().min(1).default(1) }),
      execute: (ctx) => {
        const st = ctx.view.domainState<{ t: number }>('rts');
        const t = st.t + ctx.args.n;
        return { effects: [{ kind: 'domain', domain: 'rts', type: 'sim-delta', payload: { t, u: Array.from({ length: 100 }, (_, k) => [k * 2, t % 97, t % 89] as [number, number, number]) } }] };
      },
    }),
  ],
});

const ms = (f: () => void): number => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

describe('G-RTS-55: ledger updates are constant time per command', () => {
  it(`${TICKS} system commands: live, replay and a second replay stay far below the quadratic cost`, () => {
    const store = createMemoryStore();
    const core = createCore({ registrations: [reg()], clock: createManualClock(1), store });
    const live = ms(() => {
      for (let i = 1; i <= TICKS; i++) {
        const r = core.dispatch({ commandId: `t${i}`, domain: 'rts', capability: 'advance', args: { n: 1 }, origin: 'system' });
        if (!r.ok) throw new Error(JSON.stringify(r));
      }
    });
    const events: JournalEvent[] = store.load();
    let replayed!: ReturnType<typeof createCore>;
    const replay = ms(() => {
      replayed = createCore({ registrations: [reg()], clock: createManualClock(1), store: createMemoryStore(events) });
    });
    const fold = ms(() => void foldEvents(core.registry, events));
    const coreReplay = ms(() => void core.replay());
    // eslint-disable-next-line no-console
    console.log(`G-RTS-55 ${TICKS} commands (${events.length} events): live ${live.toFixed(0)} ms, replay ${replay.toFixed(0)} ms, foldEvents ${fold.toFixed(0)} ms, core.replay ${coreReplay.toFixed(0)} ms`);
    expect(replayed.probe.fullHash()).toBe(core.probe.fullHash());
    expect(replayed.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(Object.keys(replayed.getState().ledger.commands)).toHaveLength(TICKS);
    expect(replay).toBeLessThan(5000);
    expect(fold).toBeLessThan(5000);
    expect(coreReplay).toBeLessThan(5000);
    expect(live).toBeLessThan(15_000);
  }, 120_000);

  it('9,000 applied observations and 9,000 stale ones: observation and lastSeq bookkeeping is constant time too', () => {
    const store = createMemoryStore();
    const core = createCore({ registrations: [reg()], clock: createManualClock(1), store });
    const n = 9000;
    const live = ms(() => {
      for (let i = 0; i < n; i++) core.ingest({ source: 'sim', eventId: `e${i}`, seq: i, kind: 'sim.tick', payload: { t: i } });
      for (let i = 0; i < n; i++) core.ingest({ source: 'sim', eventId: `s${i}`, seq: i, kind: 'sim.tick', payload: { t: i } }); // stale
    });
    const events = store.load();
    let replayed!: ReturnType<typeof createCore>;
    const replay = ms(() => {
      replayed = createCore({ registrations: [reg()], clock: createManualClock(1), store: createMemoryStore(events) });
    });
    // eslint-disable-next-line no-console
    console.log(`G-RTS-55 ${n} applied + ${n} stale observations (${events.length} events): live ${live.toFixed(0)} ms, replay ${replay.toFixed(0)} ms`);
    expect(replayed.probe.fullHash()).toBe(core.probe.fullHash());
    expect(Object.keys(replayed.getState().ledger.observations)).toHaveLength(2 * n);
    expect(replayed.getState().ledger.lastSeq['sim']).toBe(n - 1);
    expect(replay).toBeLessThan(5000);
    expect(live).toBeLessThan(15_000);
  }, 120_000);
});

describe('in-place ledger writes keep their promises', () => {
  const fx = (store?: EventStore) => createCore({ registrations: [createFixtureDomain()], clock: createManualClock(1), ...(store ? { store } : {}) });
  const scale = (id: string) => ({ commandId: id, domain: 'fx', capability: 'scale', entityIds: [], args: { size: 3 } });
  const move = (id: string) => ({ commandId: id, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 2 }, args: {} });

  it('every accepted or rejected command yields a new state and ledger object (identity checks still see changes)', () => {
    const core = fx();
    const seen = new Set<unknown>([core.getState()]);
    const ledgers = new Set<unknown>([core.getState().ledger]);
    for (const input of [move('a'), { ...move('b'), capability: 'nope' }, scale('c')]) {
      core.dispatch(input);
      expect(seen.has(core.getState())).toBe(false);
      expect(ledgers.has(core.getState().ledger)).toBe(false);
      seen.add(core.getState());
      ledgers.add(core.getState().ledger);
    }
  });

  it('the pure reduce (no tx) never modifies the state it is given', () => {
    const core = fx();
    const events = (core.dispatch(scale('s1')), core.ingest({ source: 'sim', eventId: 'e1', seq: 0, kind: 'desired', payload: { desired: 3 }, linkedJobId: 's1#job0' }), core.probe.journal());
    let s = initialState(core.registry);
    for (const e of events) {
      const before = canonicalJson(s);
      const next = reduce(core.registry, s, e);
      expect(canonicalJson(s)).toBe(before);
      s = next;
    }
    expect(canonicalJson(s)).toBe(canonicalJson(core.getState()));
  });

  it('a store failure in the middle of a command with a job restores the ledger and jobs exactly (undo log)', () => {
    const mem = createMemoryStore();
    let failNext = false;
    const store: EventStore = { ...mem, appendBatch: (b) => { if (failNext) throw new Error('quota'); mem.appendBatch(b); } };
    const core = fx(store);
    expect(core.dispatch(move('m1')).ok).toBe(true);
    expect(core.dispatch(scale('s1')).ok).toBe(true);
    const before = core.probe.fullHash();
    const keys = Object.keys(core.getState().ledger.commands);
    failNext = true;
    const r = core.dispatch(scale('s2'));
    expect(!r.ok && r.rejection.code).toBe('storage_failed');
    expect(core.ingest({ source: 'sim', eventId: 'e9', seq: 5, kind: 'healthy', payload: { healthy: 3 }, linkedJobId: 's1#job0' }).status).toBe('storage_failed');
    expect(core.undo('u1', 'm1').ok).toBe(false);
    expect(core.probe.fullHash()).toBe(before);
    expect(Object.keys(core.getState().ledger.commands)).toEqual(keys);
    expect(core.getState().ledger.lastSeq).toEqual({});
    expect(core.getState().jobs['s1#job0']!.observationKeys).toEqual([]);
    failNext = false;
    expect(core.dispatch(scale('s2')).ok).toBe(true); // the same id works once the store does
  });

  it('hostile ids (__proto__, constructor) are stored as own keys and never touch Object.prototype', () => {
    const core = fx();
    for (const id of ['__proto__', 'constructor', 'toString']) expect(core.dispatch(move(id)).ok).toBe(true);
    expect(Object.keys(core.getState().ledger.commands)).toEqual(['__proto__', 'constructor', 'toString']);
    expect(Object.getPrototypeOf(core.getState().ledger.commands)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['payload']).toBeUndefined();
    expect(core.dispatch(move('__proto__'))).toMatchObject({ ok: true, replayed: true });
    const again = createCore({ registrations: [createFixtureDomain()], clock: createManualClock(1), store: createMemoryStore(core.probe.journal() as JournalEvent[]) });
    expect(again.probe.fullHash()).toBe(core.probe.fullHash());
  });
});
