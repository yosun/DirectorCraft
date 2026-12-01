import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createCore,
  createFixtureDomain,
  createManualClock,
  createMemoryStore,
  type AdapterResponse,
  type EventStore,
  type FxState,
  type Job,
  type Session,
} from './index';

type Hook = (job: Job) => AdapterResponse | void | Promise<AdapterResponse | void>;
const mk = (opts: { store?: EventStore; session?: Session; onSubmit?: Hook } = {}) => {
  const calls: Job[] = [];
  const core = createCore({
    registrations: [createFixtureDomain({ onSubmit: (j) => { calls.push(j); return opts.onSubmit ? opts.onSubmit(j) : { state: 'running' as const }; } })],
    clock: createManualClock(5),
    ...(opts.store ? { store: opts.store } : {}),
    ...(opts.session ? { session: opts.session } : {}),
  });
  return { core, calls };
};
const scale = (id: string, size = 3) => ({ commandId: id, domain: 'fx', capability: 'scale', entityIds: [], args: { size } });
const obs = (eventId: string, seq: number, kind: string, payload: unknown, extra: Record<string, unknown> = {}) => ({ source: 'sim', eventId, seq, kind, payload, ...extra });
const fx = (c: ReturnType<typeof mk>['core']) => c.getState().domain['fx'] as FxState;

describe('authorization (INV-013, R-k)', () => {
  it('denied actor: rejected before any effect, job or adapter call; granted actor proceeds', () => {
    const { core, calls } = mk({ session: { actor: 'guest', grants: ['fx:read'] } });
    const before = core.probe.hash();
    const r = core.dispatch(scale('s1'));
    expect(!r.ok && r.rejection).toMatchObject({ code: 'unauthorized' });
    expect(core.probe.hash()).toBe(before);
    expect(calls.length).toBe(0);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    core.setSession({ actor: 'op', grants: ['fx:write'] });
    expect(core.dispatch(scale('s2')).ok).toBe(true);
    expect(calls.length).toBe(1);
  });
});

describe('jobs (INV-012)', () => {
  it('are tracked separately from commands, carry the adapter source label, and start requested', () => {
    const { core, calls } = mk({ onSubmit: () => undefined });
    const r = core.dispatch(scale('s1'));
    expect(r.ok && r.outcome).toMatchObject({ state: 'requested', source: 'Local simulator', jobIds: ['s1#job0'] });
    expect(core.probe.jobs()).toEqual([
      expect.objectContaining({ jobId: 's1#job0', commandId: 's1', adapter: 'sim', operation: 'setDesired', input: { size: 3 }, state: 'requested', source: 'Local simulator' }),
    ]);
    expect(calls.length).toBe(1);
    expect(Object.isFrozen(calls[0])).toBe(true);
  });

  it('repeating the command id submits no second job', () => {
    const { core, calls } = mk();
    core.dispatch(scale('s1'));
    core.dispatch(scale('s1'));
    expect(calls.length).toBe(1);
    expect(core.probe.jobs().length).toBe(1);
  });

  it('all five outcome states are reachable and carry a source label', async () => {
    const seen = new Map<string, string>();
    const run = async (name: string, hook: Hook | undefined, then?: (c: ReturnType<typeof mk>['core']) => void) => {
      const { core } = mk(hook ? { onSubmit: hook } : {});
      core.dispatch(scale('s1'));
      await core.settled();
      then?.(core);
      const o = core.probe.outcome('s1')!;
      expect(o.source).toBe('Local simulator');
      seen.set(name, o.state);
    };
    await run('requested', () => undefined);
    await run('running', undefined);
    await run('confirmed', undefined, (c) => c.ingest(obs('e1', 1, 'healthy', { healthy: 3 }, { linkedJobId: 's1#job0' })));
    await run('failed', () => ({ state: 'failed', reason: 'denied by backend' }));
    await run('unresolved', () => { throw new Error('boom'); });
    expect([...seen.values()].sort()).toEqual(['confirmed', 'failed', 'requested', 'running', 'unresolved']);
  });

  it('async adapter responses are applied after settled(); rejected promise -> unresolved with reason', async () => {
    const a = mk({ onSubmit: async () => ({ state: 'running' as const }) });
    a.core.dispatch(scale('s1'));
    expect(a.core.probe.outcome('s1')!.state).toBe('requested');
    await a.core.settled();
    expect(a.core.probe.outcome('s1')!.state).toBe('running');
    const b = mk({ onSubmit: () => Promise.reject(new Error('net down')) });
    b.core.dispatch(scale('s1'));
    await b.core.settled();
    expect(b.core.probe.outcome('s1')).toMatchObject({ state: 'unresolved', reason: 'adapter error: net down' });
  });

  it('terminal states are final: an illegal transition is not applied', () => {
    const { core } = mk();
    core.dispatch(scale('s1'));
    expect(core.ingest(obs('e1', 1, 'healthy', { healthy: 3 }, { linkedJobId: 's1#job0' })).status).toBe('applied');
    expect(core.probe.outcome('s1')!.state).toBe('confirmed');
    const h = core.probe.fullHash();
    const r = core.ingest(obs('e2', 2, 'desired', { desired: 2 }, { linkedJobId: 's1#job0' })); // projector asks confirmed -> running
    expect(r.status).toBe('invalid');
    expect(r.reason).toMatch(/illegal job transition confirmed -> running/);
    expect(core.probe.fullHash()).toBe(h);
    expect(core.probe.outcome('s1')!.state).toBe('confirmed');
  });
});

describe('observations (INV-012, R-k)', () => {
  it('applies once by (source,eventId); a duplicate leaves state and journal unchanged', () => {
    const { core } = mk();
    expect(core.ingest(obs('e1', 1, 'desired', { desired: 2 })).status).toBe('applied');
    expect(fx(core).desired).toBe(2);
    const h = core.probe.fullHash();
    const n = core.probe.journal().length;
    expect(core.ingest(obs('e1', 1, 'desired', { desired: 2 })).status).toBe('duplicate');
    expect(core.ingest(obs('e1', 7, 'desired', { desired: 9 })).status).toBe('duplicate'); // same key, different body: still ignored
    expect(core.probe.fullHash()).toBe(h);
    expect(core.probe.journal().length).toBe(n);
    expect(fx(core).desired).toBe(2);
  });

  it('stale seq is journaled but not projected, and is not re-applied later', () => {
    const { core } = mk();
    core.ingest(obs('e1', 5, 'desired', { desired: 3 }));
    const h = core.probe.hash();
    const r = core.ingest(obs('e2', 4, 'desired', { desired: 1 }));
    expect(r.status).toBe('stale');
    expect(fx(core).desired).toBe(3);
    expect(core.probe.hash()).toBe(h);
    expect(core.probe.journal().at(-1)).toMatchObject({ kind: 'observation.stale' });
    expect(core.ingest(obs('e2', 4, 'desired', { desired: 1 })).status).toBe('duplicate');
    // equal seq is also stale; higher applies
    expect(core.ingest(obs('e3', 5, 'desired', { desired: 1 })).status).toBe('stale');
    expect(core.ingest(obs('e4', 6, 'desired', { desired: 4 })).status).toBe('applied');
    expect(fx(core).desired).toBe(4);
  });

  it('rejects unverified sources, unknown kinds and bad payloads without journaling', () => {
    const { core } = mk();
    const n = core.probe.journal().length;
    expect(core.ingest({ ...obs('e1', 1, 'desired', { desired: 1 }), source: 'rogue' }).status).toBe('unverified_source');
    expect(core.ingest(obs('e1', 1, 'nope', {})).status).toBe('unknown_kind');
    expect(core.ingest(obs('e1', 1, 'desired', { desired: 'x' })).status).toBe('invalid');
    expect(core.ingest({ source: 'sim' }).status).toBe('invalid');
    expect(core.probe.journal().length).toBe(n);
  });

  it('links to the job and its command when known; unknown links are dropped', () => {
    const { core } = mk();
    core.dispatch(scale('s1'));
    core.ingest(obs('e1', 1, 'desired', { desired: 2 }, { linkedJobId: 's1#job0' }));
    core.ingest(obs('e2', 2, 'desired', { desired: 2 }, { linkedJobId: 'ghost#job0', linkedCommandId: 'ghost' }));
    const l = core.getState().ledger.observations;
    expect(l['sim|e1']).toMatchObject({ status: 'applied', linkedJobId: 's1#job0', linkedCommandId: 's1' });
    expect(l['sim|e2']).toEqual({ seq: 2, status: 'applied' });
    expect(core.getState().jobs['s1#job0']!.observationKeys).toEqual(['sim|e1']);
  });

  it('fleet-style independence: each observation kind alone moves only its own slice, in any order', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray([0, 1], { minLength: 2 }), (order) => {
        const { core } = mk();
        const items = [obs('d', 0, 'desired', { desired: 2 }), obs('h', 0, 'healthy', { healthy: 1 })];
        // distinct sources would carry independent seq; here one source, so give increasing seq
        order.forEach((i, n) => core.ingest({ ...items[i]!, seq: n + 1 }));
        expect(fx(core)).toMatchObject({ desired: 2, healthy: 1 });
      }),
    );
  });

  it('duplicates never change the result (property): replaying a stream with repeats == applying it once', () => {
    const stream = fc.array(fc.record({ id: fc.integer({ min: 0, max: 6 }), kind: fc.constantFrom('desired', 'healthy'), v: fc.integer({ min: 0, max: 4 }) }), { maxLength: 20 });
    fc.assert(
      fc.property(stream, (items) => {
        const feed = (list: typeof items) => {
          const { core } = mk();
          // seq is assigned by first appearance of the event id so repeats carry the same seq
          const seqs = new Map<number, number>();
          for (const it of list) {
            if (!seqs.has(it.id)) seqs.set(it.id, seqs.size + 1);
            core.ingest(obs(`e${it.id}`, seqs.get(it.id)!, it.kind, it.kind === 'desired' ? { desired: it.v } : { healthy: it.v }));
          }
          return core;
        };
        const once = feed(items);
        const twice = feed([...items, ...items]);
        expect(twice.probe.fullHash()).toBe(once.probe.fullHash());
        expect(twice.probe.journal().length).toBe(once.probe.journal().length);
      }),
      { numRuns: 80 },
    );
  });
});

describe('replay with observations (INV-014)', () => {
  it('restore/replay make zero adapter calls and keep dedup: re-sent observations stay duplicates', async () => {
    const store = createMemoryStore();
    const live = mk({ store });
    live.core.dispatch(scale('s1'));
    live.core.ingest(obs('e1', 1, 'desired', { desired: 2 }, { linkedJobId: 's1#job0' }));
    live.core.ingest(obs('e2', 2, 'healthy', { healthy: 3 }, { linkedJobId: 's1#job0' }));
    await live.core.settled();
    expect(live.core.probe.outcome('s1')!.state).toBe('confirmed');

    const again = mk({ store });
    expect(again.core.probe.fullHash()).toBe(live.core.probe.fullHash());
    expect(again.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(again.core.replay()).toBe(live.core.probe.fullHash());
    expect(again.calls.length).toBe(0);
    expect(again.core.ingest(obs('e1', 1, 'desired', { desired: 2 })).status).toBe('duplicate');
    expect(again.core.ingest(obs('e0', 1, 'desired', { desired: 0 })).status).toBe('stale');
    expect(again.core.probe.outcome('s1')).toMatchObject({ state: 'confirmed', source: 'Local simulator', jobIds: ['s1#job0'] });
  });
});
