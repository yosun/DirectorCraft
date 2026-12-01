import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import {
  createCore,
  createFixtureDomain,
  createManualClock,
  createMemoryStore,
  defineCapability,
  type Core,
  type DomainRegistration,
  type JournalEvent,
} from './index';

/**
 * C2 golden journal (R-o). A rich journal recorded by the core BEFORE the C2 changes (journal v2: command.accepted carries `canonical`): every journal event kind, rejections, undo, jobs,
 * observations (applied, stale, duplicate), a throwing adapter, and 200 system-origin ticks. Replaying the frozen file must give the
 * recorded hashes forever, and a live rebuild must produce the same events byte for byte. Regenerate only with WRITE_GOLDEN=1 and
 * only when the journal format changes on purpose (never to make a failing hash pass).
 */
const FIXTURE = new URL('./testing/journal-pre-c2-rich.fixture.json', import.meta.url);
const HASHES = new URL('./testing/journal-pre-c2-rich.fixture.hash.json', import.meta.url);

const gx = (calls: { n: number }): DomainRegistration => ({
  domain: 'gx',
  label: 'Golden extras',
  initialState: () => ({ ticks: 0, last: 0 }),
  domainEvents: [{ type: 'ticked', schema: z.object({ n: z.number() }) }],
  reduce: (s, e) => {
    const st = s as { ticks: number; last: number };
    return e.type === 'ticked' ? { ticks: st.ticks + 1, last: (e.payload as { n: number }).n } : st;
  },
  archetypes: [{ id: 'node', name: 'Node', art: { world: 'n.svg', portrait: 'n-p.svg', inspector: 'n-i.svg' } }],
  entities: [
    { id: 'n1', archetype: 'node', label: 'Node 1' },
    { id: 'n2', archetype: 'node', label: 'Node 2' },
  ],
  adapters: [
    { id: 'boom', label: 'Local simulator', submit: () => { calls.n++; throw new Error('boom'); } },
    { id: 'gsim', label: 'Local simulator', submit: () => { calls.n++; return { state: 'running' as const }; } },
  ],
  observations: [
    { kind: 'g.done', schema: z.object({ ok: z.boolean() }), project: (o) => (o.linkedJobId ? [{ kind: 'job.updated' as const, jobId: o.linkedJobId, state: 'confirmed' as const }] : []) },
  ],
  capabilities: [
    defineCapability({ id: 'tick', label: 'Tick', argsSchema: z.object({ n: z.number().int() }), execute: (c) => ({ effects: [{ kind: 'domain', domain: 'gx', type: 'ticked', payload: { n: c.args.n } }] }) }),
    defineCapability({ id: 'tag', label: 'Tag', selection: { archetypes: ['node'], min: 1 }, argsSchema: z.object({ k: z.string() }), execute: (c) => ({ effects: c.command.entityIds.map((id) => ({ kind: 'entity.updated' as const, entityId: id, props: { tag: c.args.k } })) }) }),
    defineCapability({ id: 'drop', label: 'Drop', selection: { archetypes: ['node'], min: 1 }, argsSchema: z.object({}).default({}), execute: (c) => ({ effects: c.command.entityIds.map((id) => ({ kind: 'entity.removed' as const, entityId: id })) }) }),
    defineCapability({ id: 'unlink', label: 'Unlink', argsSchema: z.object({ edge: z.string() }), execute: (c) => ({ effects: [{ kind: 'edge.removed' as const, edgeId: c.args.edge }] }) }),
    defineCapability({ id: 'boom', label: 'Boom', argsSchema: z.object({}).default({}), execute: () => ({ jobs: [{ adapter: 'boom', operation: 'go' }] }) }),
    defineCapability({ id: 'go', label: 'Go', argsSchema: z.object({}).default({}), execute: () => ({ jobs: [{ adapter: 'gsim', operation: 'go' }] }) }),
  ],
});

const regs = (calls: { n: number }): DomainRegistration[] => [createFixtureDomain({ onSubmit: () => { calls.n++; return { state: 'running' as const }; } }), gx(calls)];

const fxMove = (id: string, ids = ['u1', 'u2'], x = 5, y = 6) => ({ commandId: id, domain: 'fx', capability: 'move', entityIds: ids, target: { type: 'point', x, y }, args: {}, origin: 'viewport' });
const scale = (id: string, size = 3) => ({ commandId: id, domain: 'fx', capability: 'scale', entityIds: [], args: { size } });
const obs = (source: string, eventId: string, seq: number, kind: string, payload: unknown, extra: Record<string, unknown> = {}) => ({ source, eventId, seq, kind, payload, ...extra });

/** Drives a core through the whole scripted history. Deterministic: manual clock, fixed ids, no randomness. */
function runScript(core: Core, clock: ReturnType<typeof createManualClock>): void {
  const d = (x: unknown) => core.dispatch(x);
  clock.set(1000);
  d(fxMove('c1'));
  d({ commandId: 'b1', domain: 'fx', capability: 'create-bucket', entityIds: [], args: { name: 'abc' }, origin: 'command-card' });
  d(scale('s1'));
  clock.advance(10);
  core.ingest(obs('sim', 'e1', 0, 'desired', { desired: 3 }, { linkedJobId: 's1#job0' }));
  core.ingest(obs('sim', 'e2', 1, 'healthy', { healthy: 2 }, { linkedJobId: 's1#job0' }));
  core.ingest(obs('sim', 'e2', 1, 'healthy', { healthy: 2 }, { linkedJobId: 's1#job0' })); // duplicate: nothing journaled
  core.ingest(obs('sim', 'e3', 1, 'healthy', { healthy: 9 }, { linkedJobId: 's1#job0' })); // stale: journaled, not projected
  core.ingest(obs('sim', 'e4', 2, 'healthy', { healthy: 3 }, { linkedJobId: 's1#job0' })); // confirms the job
  core.ingest(obs('sim', 'bad', 3, 'nope', {})); // unknown kind: not journaled
  clock.advance(10);
  // rejections of every journaled kind
  d({ commandId: 'r1', domain: 'fx', capability: 'nothing', entityIds: [], args: {} });
  d({ commandId: 'r2', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 }, args: { duration: -1 } });
  d({ commandId: 'r3', domain: 'fx', capability: 'heavy', entityIds: ['u3'], args: {} });
  d({ commandId: 'r4', domain: 'fx', capability: 'move', entityIds: ['ghost'], target: { type: 'point', x: 1, y: 1 }, args: {} });
  d(fxMove('c1', ['u1'], 7, 7)); // payload_mismatch: not journaled
  d(fxMove('c1')); // recorded replay: nothing journaled
  core.setSession({ actor: 'guest', grants: ['fx:read'] });
  d(scale('r5'));
  core.setSession({ actor: 'operator', grants: ['*'] });
  clock.advance(10);
  d({ commandId: 'l1', domain: 'fx', capability: 'link', entityIds: [], args: { from: 'u1', to: 'u2' } });
  d({ commandId: 'l2', domain: 'fx', capability: 'link', entityIds: [], args: { from: 'u1', to: 'u1' } }); // self loop: invalid_effect
  d({ commandId: 'x1', domain: 'gx', capability: 'unlink', entityIds: [], args: { edge: 'l1:edge' } });
  d({ commandId: 't1', domain: 'gx', capability: 'tag', entityIds: ['n1', 'n2'], args: { k: 'alpha' } });
  d({ commandId: 'p1', domain: 'gx', capability: 'drop', entityIds: ['n2'], args: {} });
  d({ commandId: 'g1', domain: 'gx', capability: 'go', entityIds: [], args: {} });
  core.ingest(obs('gsim', 'g-e1', 0, 'g.done', { ok: true }, { linkedJobId: 'g1#job0' }));
  d({ commandId: 'k1', domain: 'gx', capability: 'boom', entityIds: [], args: {} }); // throwing adapter: job unresolved
  clock.advance(10);
  core.undo('u-1', 'c1');
  core.undo('u-2', 'c1'); // already undone: rejected
  core.undo('u-3', 'p1'); // not undoable: rejected
  core.undo('u-4', 'b1');
  for (let i = 0; i < 200; i++) {
    clock.advance(1);
    d({ commandId: `tick-${i}`, domain: 'gx', capability: 'tick', entityIds: [], args: { n: i }, origin: 'system' });
  }
  d(fxMove('c2', ['u3'], 2, 2));
  core.undo('u-5', 'c2');
}

const build = () => {
  const calls = { n: 0 };
  const clock = createManualClock(1000);
  const store = createMemoryStore();
  const core = createCore({ registrations: regs(calls), clock, store });
  runScript(core, clock);
  return { core, store, calls, events: store.load() };
};

const load = (events: readonly JournalEvent[]) => {
  const calls = { n: 0 };
  const core = createCore({ registrations: regs(calls), clock: createManualClock(5000), store: createMemoryStore(events) });
  return { core, calls };
};

if (process.env['WRITE_GOLDEN']) {
  const { core, events } = build();
  writeFileSync(FIXTURE, JSON.stringify(events));
  writeFileSync(HASHES, JSON.stringify({ fullHash: core.probe.fullHash(), authoredHash: core.probe.hash(), events: events.length }, null, 2) + '\n');
}

const golden = JSON.parse(readFileSync(FIXTURE, 'utf8')) as JournalEvent[];
const recorded = JSON.parse(readFileSync(HASHES, 'utf8')) as { fullHash: string; authoredHash: string; events: number };

describe('C2 golden journal (recorded before the ledger, driver and store changes)', () => {
  it('covers every journal event kind', () => {
    const kinds = new Set(golden.map((e) => e.kind));
    for (const k of ['command.accepted', 'command.rejected', 'command.undone', 'job.submitted', 'job.updated', 'observation.applied', 'observation.stale', 'entity.created', 'entity.updated', 'entity.removed', 'edge.added', 'edge.removed', 'domain']) {
      expect(kinds, k).toContain(k);
    }
    expect(golden).toHaveLength(recorded.events);
  });

  it('replays to the recorded hashes with zero adapter calls and zero jobs (INV-014)', () => {
    const { core, calls } = load(golden);
    expect(core.probe.fullHash()).toBe(recorded.fullHash);
    expect(core.probe.hash()).toBe(recorded.authoredHash);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(calls.n).toBe(0);
    expect(core.replay()).toBe(recorded.fullHash);
    expect(calls.n).toBe(0);
  });

  it('a live run of the same script reaches the same hashes and writes the same events, except that journal v3 omits `canonical`', () => {
    const live = build();
    const v3Golden = golden.map((e) => {
      if (e.kind !== 'command.accepted') return e;
      const { canonical: _derived, ...rest } = e;
      return rest;
    });
    expect(JSON.parse(JSON.stringify(live.events))).toEqual(v3Golden);
    expect(live.events.some((e) => e.kind === 'command.accepted' && e.canonical !== undefined)).toBe(false);
    // the stripped journal reloads to the same state: canonical is recomputed from payload
    const reloaded = load(live.events);
    expect(reloaded.core.probe.fullHash()).toBe(recorded.fullHash);
    for (const [id, rec] of Object.entries(live.core.getState().ledger.commands)) expect(reloaded.core.getState().ledger.commands[id]!.canonical).toBe(rec.canonical);
    expect(live.core.probe.fullHash()).toBe(recorded.fullHash);
    expect(live.core.probe.hash()).toBe(recorded.authoredHash);
  });

  it('a replayed core and the live core stay equal when both take the same further commands', () => {
    const live = build();
    const replayed = load(golden);
    // the replayed core has no clock history; compare state, which never contains `at`
    for (const c of [live.core, replayed.core]) {
      c.dispatch(fxMove('after-1', ['u3'], 4, 4));
      c.dispatch({ commandId: 'after-2', domain: 'gx', capability: 'tick', entityIds: [], args: { n: 999 }, origin: 'system' });
      c.dispatch({ commandId: 'after-bad', domain: 'gx', capability: 'nothing', entityIds: [], args: {} });
      c.undo('after-u', 'after-1');
    }
    expect(replayed.core.probe.fullHash()).toBe(live.core.probe.fullHash());
    expect(replayed.core.probe.hash()).toBe(live.core.probe.hash());
  });
});
