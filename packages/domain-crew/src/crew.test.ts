import { createCore, createCounterIds, createMemoryStore, type Core, type EventStore } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { createFakeBackend, createLiveKiroBackend, resultLabel } from './backend';
import { FIXTURE_DOCUMENTS, extractKeyFact } from './fixtures';
import { OBJECTIVE_ID, selectCrew } from './model';
import { buildReport } from './report';
import { registerCrew, type CrewOptions } from './register';

const OBJ = { type: 'work-objective', id: OBJECTIVE_ID };
const keyFact = (id: string) => extractKeyFact(FIXTURE_DOCUMENTS.find((d) => d.id === id)!.text)!;

function make(opts: CrewOptions = {}, grants: string[] = ['*'], store: EventStore = createMemoryStore()): Core {
  return createCore({ registrations: [registerCrew(opts)], clock: { now: () => 1 }, ids: createCounterIds(), store, session: { actor: 'operator', grants } });
}
const cmd = (core: Core, capability: string, extra: Record<string, unknown> = {}, id = core.newCommandId()) =>
  core.dispatch({ commandId: id, domain: 'crew', capability, entityIds: [], ...extra } as never);
const supply = (c: Core) => cmd(c, 'supply-documents');
const assign = (c: Core, ids = ['W1', 'W2', 'W3'], id?: string) => cmd(c, 'assign-documents', { entityIds: ids, target: OBJ }, id);

/** Demo path: supply, assign three, reassign W2 to D4. */
function queued(opts?: CrewOptions, grants?: string[]) {
  const core = make(opts, grants);
  supply(core);
  assign(core);
  return core;
}
const w2 = (core: Core) => selectCrew(core.getState()).log.find((a) => a.workerId === 'W2' && a.documentId === 'D2')!;

describe('fixtures (T-121, R-f)', () => {
  it('has D1-D4, each with exactly one Key fact line holding a unique token', () => {
    expect(FIXTURE_DOCUMENTS.map((d) => d.id)).toEqual(['D1', 'D2', 'D3', 'D4']);
    const facts = FIXTURE_DOCUMENTS.map((d) => d.text.split('\n').filter((l) => l.startsWith('Key fact:')));
    expect(facts.every((f) => f.length === 1)).toBe(true);
    expect(new Set(facts.map((f) => f[0])).size).toBe(4);
  });
});

describe('AssignDocuments (T-122, T-230, R-e)', () => {
  it('expands into three assignments with deterministic ids, sorted by worker id, and starts no work', () => {
    const core = make();
    supply(core);
    const r = assign(core, ['W3', 'W1', 'W2'], 'cmd-assign');
    expect(r.ok).toBe(true);
    const p = selectCrew(core.getState());
    expect(p.log.map((a) => [a.id, a.workerId, a.documentId, a.status])).toEqual([
      ['cmd-assign:assignment:W1', 'W1', 'D1', 'queued'],
      ['cmd-assign:assignment:W2', 'W2', 'D2', 'queued'],
      ['cmd-assign:assignment:W3', 'W3', 'D3', 'queued'],
    ]);
    expect(core.probe.stats()).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
    expect(Object.keys(core.getState().jobs)).toHaveLength(0);
  });

  it('rejects an ineligible group with a reason and no effects (INV-004, R-g)', () => {
    const core = queued();
    const before = core.probe.hash();
    const dup = assign(core, ['W1', 'W4']);
    expect(dup.ok).toBe(false);
    expect(!dup.ok && dup.rejection.reason).toMatch(/W1 already has queued work \(D1\)/);
    const mixed = assign(core, ['W4', OBJECTIVE_ID]);
    expect(mixed.ok).toBe(false);
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats().adapterCalls).toBe(0);
  });

  it('rejects documents before they are supplied, a wrong document count and a cross-type target', () => {
    const core = make();
    expect(assign(core).ok).toBe(false);
    supply(core);
    expect(cmd(core, 'assign-documents', { entityIds: ['W1', 'W2'], target: OBJ, args: { documents: ['D1'] } }).ok).toBe(false);
    const stage = cmd(core, 'assign-documents', { entityIds: ['W1'], target: { type: 'stage-point', mark: 'B' } });
    expect(stage.ok).toBe(false);
    expect(cmd(core, 'assign-documents', { entityIds: ['W1'] }).ok).toBe(false); // no target
    expect(cmd(core, 'assign-documents', { entityIds: ['W1'], target: { type: 'work-objective', id: 'W2' } }).ok).toBe(false); // not an objective
  });

  it('same id + same payload is idempotent; different payload is rejected (INV-011)', () => {
    const core = make();
    supply(core);
    assign(core, ['W1', 'W2', 'W3'], 'a1');
    const again = assign(core, ['W3', 'W2', 'W1'], 'a1');
    expect(again.ok && again.replayed).toBe(true);
    expect(selectCrew(core.getState()).log).toHaveLength(3);
    const diff = assign(core, ['W1', 'W2'], 'a1');
    expect(!diff.ok && diff.rejection.code).toBe('payload_mismatch');
    expect(selectCrew(core.getState()).log).toHaveLength(3);
  });
});

describe('ReassignAssignment (T-064, T-123, R-d)', () => {
  it('is a new command with its own id; the original stays in the log as superseded; effective is a projection', () => {
    const core = queued();
    const orig = w2(core);
    const r = cmd(core, 'reassign-assignment', { args: { assignmentId: orig.id, documentId: 'D4' } }, 'reassign-1');
    expect(r.ok && r.outcome.source).toBe('Operator edit');
    const p = selectCrew(core.getState());
    expect(p.log).toHaveLength(4);
    expect(p.log.find((a) => a.id === orig.id)).toMatchObject({ status: 'superseded', supersededBy: 'reassign-1:assignment', effective: false });
    expect(p.effective.map((a) => `${a.workerId}/${a.documentId}`)).toEqual(['W1/D1', 'W3/D3', 'W2/D4']);
    // reusing the id with a different payload is rejected
    expect(cmd(core, 'reassign-assignment', { args: { assignmentId: orig.id, documentId: 'D3' } }, 'reassign-1').ok).toBe(false);
  });

  it('can be undone before Run queue by a compensating event, not after', async () => {
    const core = queued();
    const orig = w2(core);
    cmd(core, 'reassign-assignment', { args: { assignmentId: orig.id, documentId: 'D4' } }, 'r1');
    expect(core.undo('u1', 'r1').ok).toBe(true);
    expect(selectCrew(core.getState()).effective.map((a) => `${a.workerId}/${a.documentId}`)).toEqual(['W1/D1', 'W2/D2', 'W3/D3']);
    expect(core.probe.journal().some((e) => e.kind === 'command.undone')).toBe(true);

    cmd(core, 'reassign-assignment', { args: { assignmentId: orig.id, documentId: 'D4' } }, 'r2');
    cmd(core, 'run-queue');
    await core.settled();
    expect(core.undo('u2', 'r2').ok).toBe(false);
  });

  it('rejects an unknown assignment and a non-queued one', async () => {
    const core = queued();
    expect(cmd(core, 'reassign-assignment', { args: { assignmentId: 'nope', documentId: 'D4' } }).ok).toBe(false);
    const orig = w2(core);
    cmd(core, 'run-queue');
    await core.settled();
    expect(cmd(core, 'reassign-assignment', { args: { assignmentId: orig.id, documentId: 'D4' } }).ok).toBe(false);
  });
});

describe('Run queue + Local simulator (T-124, T-125, T-221)', () => {
  async function demo(opts?: CrewOptions) {
    const core = queued(opts);
    cmd(core, 'reassign-assignment', { args: { assignmentId: w2(core).id, documentId: 'D4' } });
    cmd(core, 'run-queue', {}, 'run-1');
    await core.settled();
    return core;
  }

  it('submits exactly three jobs for the effective assignments; none references D2', async () => {
    const core = await demo();
    const jobs = Object.values(core.getState().jobs);
    expect(jobs).toHaveLength(3);
    expect(jobs.map((j) => (j.input as { documentId: string }).documentId).sort()).toEqual(['D1', 'D3', 'D4']);
    expect(JSON.stringify(jobs)).not.toContain(keyFact('D2'));
    expect(JSON.stringify(jobs.map((j) => (j.input as { assignmentId: string; documentId: string }).documentId))).not.toContain('D2');
    expect(jobs.every((j) => j.state === 'confirmed' && j.source === 'Local simulator')).toBe(true);
    expect(core.probe.stats()).toMatchObject({ jobsSubmitted: 3, adapterCalls: 3 });
    expect(w2(core)).toMatchObject({ status: 'superseded' });
    expect(w2(core).job).toBeUndefined();
  });

  it('queued work starts no job before Run queue; a second Run queue is rejected', async () => {
    const core = queued();
    expect(core.probe.stats().jobsSubmitted).toBe(0);
    cmd(core, 'run-queue');
    await core.settled();
    expect(cmd(core, 'run-queue').ok).toBe(false);
  });

  it('report lists W1/D1, W2/D4, W3/D3 with a verbatim Key fact; D2 detail and id absent (T-126..128)', async () => {
    const core = await demo();
    const md = buildReport(core.getState());
    for (const [w, d] of [['W1', 'D1'], ['W2', 'D4'], ['W3', 'D3']] as const) {
      expect(md).toContain(`## ${w} / ${d}`);
      expect(md).toContain(keyFact(d));
      expect(FIXTURE_DOCUMENTS.find((x) => x.id === d)!.text).toContain(keyFact(d));
    }
    expect(md).not.toContain(keyFact('D2'));
    expect(md).not.toContain('COPPER-HERON-9082');
    expect(md).not.toMatch(/\bD2\b/);
    expect(md).toContain('(Local simulator)');
  });

  it('report before Run queue has no details', () => {
    const md = buildReport(queued().getState());
    expect(md).toContain('pending, not run yet');
    expect(md).not.toContain('Key fact:');
  });
});

describe('replay and reload (INV-014)', () => {
  it('reload from the store submits zero jobs and zero adapter calls; observations are duplicates', async () => {
    const store = createMemoryStore();
    const calls = createFakeBackend();
    const live = make({ simulator: calls }, ['*'], store);
    supply(live);
    assign(live);
    cmd(live, 'run-queue');
    await live.settled();
    expect(calls.calls).toHaveLength(3);
    const before = live.probe.fullHash();

    const restored = make({ simulator: calls }, ['*'], store);
    expect(restored.probe.fullHash()).toBe(before);
    expect(restored.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(calls.calls).toHaveLength(3);
    expect(restored.replay()).toBe(before);
    expect(calls.calls).toHaveLength(3);
    expect(buildReport(restored.getState())).toBe(buildReport(live.getState()));
  });

  it('a Run queue repeated with the same id after reload makes no new backend call', async () => {
    const store = createMemoryStore();
    const fake = createFakeBackend();
    const a = make({ simulator: fake }, ['*'], store);
    supply(a);
    assign(a);
    cmd(a, 'run-queue', {}, 'run-x');
    await a.settled();
    const b = make({ simulator: fake }, ['*'], store);
    const again = cmd(b, 'run-queue', {}, 'run-x');
    await b.settled();
    expect(again.ok && again.replayed).toBe(true);
    expect(fake.calls).toHaveLength(3);
  });

  it('observation seq stays monotonic across reload (new Run queue after restore is not stale)', async () => {
    const store = createMemoryStore();
    const a = make({}, ['*'], store);
    supply(a);
    assign(a, ['W1']);
    cmd(a, 'run-queue');
    await a.settled();
    const b = make({}, ['*'], store);
    assign(b, ['W2']);
    cmd(b, 'run-queue');
    await b.settled();
    expect(selectCrew(b.getState()).effective.every((r) => r.result)).toBe(true);
  });
});

describe('authorization and Live Kiro (T-130..132, T-234)', () => {
  it('an actor without crew:run is rejected before any backend call', async () => {
    const fake = createFakeBackend();
    const core = queued({ simulator: fake }, ['crew:edit']);
    const before = core.probe.hash();
    const r = cmd(core, 'run-queue');
    await core.settled();
    expect(!r.ok && r.rejection.code).toBe('unauthorized');
    expect(fake.calls).toHaveLength(0);
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats().adapterCalls).toBe(0);
  });

  it('Live Kiro slot returns unavailable without calling out; outcome unresolved; label never "Live Kiro"; local demo still finishes', async () => {
    const core = queued();
    const r = cmd(core, 'run-queue', { args: { backend: 'live-kiro' } });
    await core.settled();
    const jobs = Object.values(core.getState().jobs);
    expect(core.probe.outcome(r.ok ? r.outcome.commandId : '')?.state).toBe('unresolved');
    expect(jobs).toHaveLength(3);
    expect(jobs.every((j) => j.state === 'unresolved' && /not verified/.test(j.reason ?? '') && j.source === 'Live Kiro: not verified')).toBe(true);
    expect(jobs.some((j) => j.source === 'Live Kiro')).toBe(false);
    expect(buildReport(core.getState())).not.toContain('Key fact:');
    // retry on the local simulator finishes the demo
    expect(cmd(core, 'run-queue').ok).toBe(true);
    await core.settled();
    expect(selectCrew(core.getState()).effective.every((a) => a.result?.sourceLabel === 'Local simulator')).toBe(true);
  });

  it('a fake backend, even one returning an identity, never yields the Live Kiro label', async () => {
    const identity = { gateway: 'fake', credential: 'fake' };
    const fake = createFakeBackend((req) => ({ status: 'completed', detail: extractKeyFact(req.document.text)!, identity }));
    expect(resultLabel(fake, { status: 'completed', detail: 'x', identity })).toBe('Fake backend (contract test)');
    const core = queued({ live: fake });
    cmd(core, 'run-queue', { args: { backend: 'live-kiro' } });
    await core.settled();
    const labels = selectCrew(core.getState()).effective.map((a) => a.result?.sourceLabel);
    expect(labels).toEqual(['Fake backend (contract test)', 'Fake backend (contract test)', 'Fake backend (contract test)']);
    expect(Object.values(core.getState().jobs).some((j) => j.source === 'Live Kiro')).toBe(false);
  });

  it('only an identifiable result from a live-kiro backend earns the Live Kiro label', () => {
    const live = createLiveKiroBackend();
    expect(resultLabel(live, { status: 'unavailable', reason: 'x' })).toBe('Live Kiro: not verified');
    expect(resultLabel(live, { status: 'completed', detail: 'x' })).toBe('Live Kiro: not verified');
    expect(resultLabel(live, { status: 'completed', detail: 'x', identity: { gateway: 'g', credential: 'c' } })).toBe('Live Kiro');
  });

  it('denied and unsupported backend answers become failed jobs with the reason; the demo continues', async () => {
    const fake = createFakeBackend((req) => (req.workerId === 'W1' ? { status: 'denied', reason: 'no credential' } : { status: 'completed', detail: extractKeyFact(req.document.text)! }));
    const core = queued({ simulator: fake });
    cmd(core, 'run-queue');
    await core.settled();
    const rows = selectCrew(core.getState()).effective;
    expect(rows.find((r) => r.workerId === 'W1')!.job).toMatchObject({ state: 'failed' });
    expect(rows.find((r) => r.workerId === 'W2')!.job).toMatchObject({ state: 'confirmed' });
  });
});

describe('stable ids and target types (T-025, T-026)', () => {
  it('seeds W1-W4 and one objective with stable ids across instances', () => {
    const ids = (c: Core) => c.view().entities().map((e) => e.id).sort();
    expect(ids(make())).toEqual(['W1', 'W2', 'W3', 'W4', OBJECTIVE_ID]);
    expect(ids(make())).toEqual(ids(make()));
  });
});
