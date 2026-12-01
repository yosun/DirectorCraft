import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore, defineCapability, type DomainRegistration, type JournalEvent } from './index';

/** G-RTS-70: on the live path a domain reducer runs once per effect (it ran twice: once on a draft, once on emit), with the same input as replay gives it. */
const mk = (calls: { n: number }): DomainRegistration => ({
  domain: 'd',
  initialState: () => ({ seen: [] as string[] }),
  domainEvents: [{ type: 'saw', schema: z.object({ v: z.number() }) }],
  // Depends on commandId on purpose: the draft must pass the same cause the journaled event has.
  reduce: (s, e) => {
    calls.n++;
    return e.type === 'saw' ? { seen: [...(s as { seen: string[] }).seen, `${e.commandId ?? 'none'}:${(e.payload as { v: number }).v}`] } : s;
  },
  adapters: [{ id: 'a', label: 'Local simulator', submit: () => ({ state: 'running' as const }) }],
  observations: [{ kind: 'o', schema: z.object({ v: z.number() }), project: (o, p) => [{ kind: 'domain' as const, domain: 'd', type: 'saw', payload: { v: (p as { v: number }).v } }, ...(o.linkedJobId ? [{ kind: 'job.updated' as const, jobId: o.linkedJobId, state: 'running' as const }] : [])] }],
  capabilities: [
    defineCapability({ id: 'three', label: 'Three', argsSchema: z.object({}).default({}), execute: () => ({ effects: [1, 2, 3].map((v) => ({ kind: 'domain' as const, domain: 'd', type: 'saw', payload: { v } })) }) }),
    defineCapability({ id: 'job', label: 'Job', argsSchema: z.object({}).default({}), execute: () => ({ jobs: [{ adapter: 'a', operation: 'x' }] }) }),
  ],
});

describe('G-RTS-70: one reducer run per effect on the live path', () => {
  it('a command with three effects runs the reducer three times live; replay runs it three times too and reaches the same state', () => {
    const live = { n: 0 };
    const store = createMemoryStore();
    const core = createCore({ registrations: [mk(live)], clock: createManualClock(1), store });
    core.dispatch({ commandId: 'c1', domain: 'd', capability: 'three', entityIds: [], args: {} });
    expect(live.n).toBe(3);
    expect(core.getState().domain['d']).toEqual({ seen: ['c1:1', 'c1:2', 'c1:3'] });
    const replay = { n: 0 };
    const again = createCore({ registrations: [mk(replay)], clock: createManualClock(1), store: createMemoryStore(store.load() as JournalEvent[]) });
    expect(replay.n).toBe(3);
    expect(again.probe.fullHash()).toBe(core.probe.fullHash());
  });

  it('an observation that projects a domain effect and a job.updated runs the reducer once, with the observation\'s linked command id', () => {
    const live = { n: 0 };
    const store = createMemoryStore();
    const core = createCore({ registrations: [mk(live)], clock: createManualClock(1), store });
    core.dispatch({ commandId: 'j1', domain: 'd', capability: 'job', entityIds: [], args: {} });
    live.n = 0;
    expect(core.ingest({ source: 'a', eventId: 'e1', seq: 0, kind: 'o', payload: { v: 9 }, linkedJobId: 'j1#job0' }).status).toBe('applied');
    expect(live.n).toBe(1);
    expect(core.getState().domain['d']).toEqual({ seen: ['j1:9'] });
    expect(core.getState().jobs['j1#job0']!.state).toBe('running');
    const again = createCore({ registrations: [mk({ n: 0 })], clock: createManualClock(1), store: createMemoryStore(store.load() as JournalEvent[]) });
    expect(again.probe.fullHash()).toBe(core.probe.fullHash());
  });

  it('a store failure after the effects were applied rolls state back (nothing is half applied)', () => {
    const mem = createMemoryStore();
    let fail = false;
    const calls = { n: 0 };
    const core = createCore({ registrations: [mk(calls)], clock: createManualClock(1), store: { ...mem, appendBatch: (b) => { if (fail) throw new Error('quota'); mem.appendBatch(b); } } });
    core.dispatch({ commandId: 'c1', domain: 'd', capability: 'three', entityIds: [], args: {} });
    const before = core.probe.fullHash();
    fail = true;
    expect(core.dispatch({ commandId: 'c2', domain: 'd', capability: 'three', entityIds: [], args: {} })).toMatchObject({ ok: false, rejection: { code: 'storage_failed' } });
    expect(core.probe.fullHash()).toBe(before);
    expect(core.getState().domain['d']).toEqual({ seen: ['c1:1', 'c1:2', 'c1:3'] });
  });
});
