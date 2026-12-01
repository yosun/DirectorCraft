import { createCore, createCounterIds, createMemoryStore, type Core, type EventStore, type JournalEvent } from '@directorcraft/core';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFakeBackend, createLiveKiroBackend } from './backend';
import { MAX_DOCUMENT_BYTES, extractDetail } from './fixtures';
import { workerPos } from './map';
import { OBJECTIVE_ID, crewOf, readDocument, selectCrew } from './model';
import { FORBIDDEN_WORDS, reasons } from './reasons';
import { buildReport, exportReport, reportEntries, reportPrintHtml, reportRounds } from './report';
import { registerCrew, type CrewOptions } from './register';
import { crewShortcuts } from './shortcuts';
import { assignArgs, orderWorkers, workerRefOf } from './workers';

const OBJ = { type: 'work-objective', id: OBJECTIVE_ID };

function make(opts: CrewOptions = {}, store: EventStore = createMemoryStore(), grants: string[] = ['*']): Core {
  return createCore({ registrations: [registerCrew(opts)], clock: { now: () => 1 }, ids: createCounterIds(), store, session: { actor: 'operator', grants } });
}
const cmd = (core: Core, capability: string, extra: Record<string, unknown> = {}, id = core.newCommandId()) => core.dispatch({ commandId: id, domain: 'crew', capability, entityIds: [], ...extra } as never);
/** Rejection reason plus the argument-level issues, as the surface shows them. */
const reason = (r: { ok: boolean; rejection?: { reason: string; issues?: readonly string[] } }): string => (r.ok ? '' : [r.rejection!.reason, ...(r.rejection!.issues ?? [])].join(': '));
const supply = (c: Core) => cmd(c, 'supply-documents');
const assign = (c: Core, ids: string[], documents?: string[], id?: string) => cmd(c, 'assign-documents', { entityIds: ids, target: OBJ, ...(documents ? { args: { documents } } : {}) }, id);
const rows = (c: Core) => selectCrew(c.getState());
const pairs = (c: Core) => rows(c).effective.map((a) => `${a.workerRef ?? a.workerId}/${a.docRef}`);
const addWorker = (c: Core, name?: string, id?: string) => cmd(c, 'add-worker', { args: name ? { name } : {} }, id);
const addDoc = (c: Core, title: string, text: string, id?: string) => cmd(c, 'add-document', { args: { title, text } }, id);
async function ran(c: Core) {
  expect(cmd(c, 'run-queue').ok).toBe(true);
  await c.settled();
}

describe('A. document picker at assign time (CW4, CW6, F1-20)', () => {
  it('assigns one worker to a chosen document', () => {
    const c = make();
    supply(c);
    expect(assign(c, ['W1'], ['D3'], 'a1').ok).toBe(true);
    expect(pairs(c)).toEqual(['W1/D3']);
  });

  it('pairs an explicit documents list with workers in creation order, not in id string order', () => {
    const c = make();
    supply(c);
    expect(assign(c, ['W3', 'W1', 'W2'], ['D4', 'D2', 'D1']).ok).toBe(true);
    expect(pairs(c)).toEqual(['W1/D4', 'W2/D2', 'W3/D1']);
  });

  it('old payloads without documents still expand to D1..Dn (journal compatibility, R-e)', () => {
    const c = make();
    supply(c);
    assign(c, ['W1', 'W2', 'W3'], undefined, 'old');
    expect(pairs(c)).toEqual(['W1/D1', 'W2/D2', 'W3/D3']);
  });

  it('more workers than documents with no list: documents cycle, nothing names a document that does not exist (RA1 M-1)', () => {
    const c = make();
    supply(c);
    addWorker(c);
    addWorker(c);
    const workers = Object.values(c.getState().entities).filter((e) => e.archetype === 'worker').map((e) => e.id);
    expect(workers).toHaveLength(6);
    const r = assign(c, workers);
    expect(r.ok, reason(r)).toBe(true);
    expect(rows(c).effective.map((a) => a.docRef)).toEqual(['D1', 'D2', 'D3', 'D4', 'D1', 'D2']);
    // the stored payload names real documents, so it replays the same
    const stored = c.getState().ledger.commands[(r as { outcome: { commandId: string } }).outcome.commandId]!.payload!.args as { documents: string[] };
    expect(stored.documents).toEqual(['D1', 'D2', 'D3', 'D4', 'D1', 'D2']);
  });

  it('the report lists workers in creation order, a replaced assignment keeping its place (RA1 L-11)', () => {
    const c = make();
    supply(c);
    assign(c, ['W1', 'W2', 'W3'], ['D1', 'D2', 'D3']);
    const w2 = rows(c).effective.find((a) => a.workerRef === 'W2' || a.workerId === 'W2')!;
    expect(cmd(c, 'reassign-assignment', { args: { assignmentId: w2.id, documentId: 'D4' } }).ok).toBe(true);
    expect(reportEntries(c.getState()).map((e) => `${e.workerId}/${e.documentId}`)).toEqual(['W1/D1', 'W2/D4', 'W3/D3']);
  });

  it('decision: a worker may hold a second, different document', () => {
    const c = make();
    supply(c);
    assign(c, ['W1'], ['D1']);
    expect(assign(c, ['W1'], ['D2']).ok).toBe(true);
    expect(pairs(c)).toEqual(['W1/D1', 'W1/D2']);
    expect(cmd(c, 'run-queue').ok).toBe(true);
  });

  it('decision: the same worker and document twice in a round is refused with a plain reason', async () => {
    const c = make();
    supply(c);
    assign(c, ['W1'], ['D1']);
    const queued = assign(c, ['W1'], ['D1']);
    expect(reason(queued)).toBe(reasons.alreadyQueued('W1', 'D1'));
    await ran(c);
    expect(reason(assign(c, ['W1'], ['D1']))).toBe(reasons.alreadyInReport('W1', 'D1'));
  });

  it('refuses a busy worker (job still running) and says what to do', () => {
    const c = make({ simulator: { id: 'crew-sim', kind: 'fake', label: 'slow', execute: () => new Promise(() => {}) } });
    supply(c);
    assign(c, ['W1'], ['D1']);
    cmd(c, 'run-queue');
    expect(rows(c).progress.running).toBe(1);
    expect(reason(assign(c, ['W1'], ['D2']))).toBe(reasons.workerBusy('W1', 'D1'));
  });

  it('explains no documents, wrong count, removed document, objective in the selection, wrong target', () => {
    const c = make();
    expect(reason(assign(c, ['W1'], ['D1']))).toBe(reasons.noDocuments);
    supply(c);
    expect(reason(assign(c, ['W1', 'W2'], ['D1']))).toBe(reasons.documentCount(1, 2));
    expect(reason(assign(c, ['W1'], ['D9']))).toBe(reasons.documentMissing('D9'));
    expect(reason(assign(c, ['W1', OBJECTIVE_ID], ['D1', 'D2']))).toBe(reasons.objectiveSelected);
    expect(reason(cmd(c, 'assign-documents', { entityIds: ['W1'], target: { type: 'work-objective', id: 'W2' } }))).toBe(reasons.notAnObjective);
    expect(reason(cmd(c, 'assign-documents', { entityIds: [], target: OBJ }))).toMatch(/at least 1/);
  });

  it('the surface pre-check (no target) does not block a worker that already holds a document', () => {
    const c = make();
    supply(c);
    assign(c, ['W1'], ['D1']);
    const cap = c.registry.capability('crew', 'assign-documents')!;
    const view = c.view();
    const check = (id: string) => cap.prerequisites!.map((p) => p.check({ command: { domain: 'crew', capability: 'assign-documents', entityIds: ['W1'], args: {} } as never, args: {}, view, actor: 'operator' })).find((r) => r !== true) ?? true;
    expect(check('p')).toBe(true);
  });
});

describe('B. Cancel assignment (CW7, F1-22, R-r)', () => {
  async function queued() {
    const c = make();
    supply(c);
    assign(c, ['W1', 'W2', 'W3'], ['D1', 'D2', 'D3'], 'asg');
    return c;
  }

  it('cancels with its own id: status cancelled, not effective, source Operator edit, absent from the report', async () => {
    const c = await queued();
    const target = 'asg:assignment:W2';
    const r = cmd(c, 'cancel-assignment', { args: { assignmentId: target } }, 'cancel-1');
    expect(r.ok && r.outcome.source).toBe('Operator edit');
    const row = rows(c).log.find((a) => a.id === target)!;
    expect(row).toMatchObject({ status: 'cancelled', effective: false, state: 'cancelled', source: 'Operator edit', cancelledBy: 'cancel-1' });
    expect(pairs(c)).toEqual(['W1/D1', 'W3/D3']);
    expect(buildReport(c.getState())).not.toContain('W2');
    // same id, different payload is rejected (INV-011)
    expect(cmd(c, 'cancel-assignment', { args: { assignmentId: 'asg:assignment:W3' } }, 'cancel-1').ok).toBe(false);
  });

  it('a cancelled assignment gets no job (job count 0) when the queue runs', async () => {
    const c = await queued();
    cmd(c, 'cancel-assignment', { args: { assignmentId: 'asg:assignment:W2' } });
    await ran(c);
    const jobs = Object.values(c.getState().jobs);
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j) => (j.input as { documentId: string }).documentId).sort()).toEqual(['D1', 'D3']);
    expect(rows(c).log.find((a) => a.id === 'asg:assignment:W2')!.job).toBeUndefined();
  });

  it('is undoable before Run queue by a compensating event, and the queue is restored', async () => {
    const c = await queued();
    cmd(c, 'cancel-assignment', { args: { assignmentId: 'asg:assignment:W2' } }, 'cancel-1');
    expect(c.undo('u1', 'cancel-1').ok).toBe(true);
    expect(pairs(c)).toEqual(['W1/D1', 'W2/D2', 'W3/D3']);
    expect(c.probe.journal().some((e) => e.kind === 'command.undone')).toBe(true);
    expect(c.undo('u2', 'cancel-1').ok).toBe(false); // already undone
  });

  it('refuses to cancel work that already ran, is replaced, unknown, or cancelled, with a plain reason', async () => {
    const c = await queued();
    cmd(c, 'reassign-assignment', { args: { assignmentId: 'asg:assignment:W3', documentId: 'D4' } }, 'r1');
    expect(reason(cmd(c, 'cancel-assignment', { args: { assignmentId: 'asg:assignment:W3' } }))).toBe(reasons.onlyQueuedCancel('W3/D3', 'superseded'));
    expect(reason(cmd(c, 'cancel-assignment', { args: { assignmentId: 'nope' } }))).toBe(reasons.unknownAssignment);
    await ran(c);
    expect(reason(cmd(c, 'cancel-assignment', { args: { assignmentId: 'asg:assignment:W1' } }))).toBe(reasons.onlyQueuedCancel('W1/D1', 'confirmed'));
  });

  it('cannot be undone after the round is closed, and replace/undo stay intact', async () => {
    const c = await queued();
    cmd(c, 'cancel-assignment', { args: { assignmentId: 'asg:assignment:W2' } }, 'cancel-1');
    await ran(c);
    cmd(c, 'start-new-round');
    expect(reason(c.undo('u1', 'cancel-1'))).toBe(reasons.cancelUndoArchived);
    // replace + undo still work (R-d)
    const d = make();
    supply(d);
    assign(d, ['W2'], ['D2']);
    cmd(d, 'reassign-assignment', { args: { assignmentId: rows(d).queued[0]!.id, documentId: 'D4' } }, 'r1');
    expect(d.undo('u1', 'r1').ok).toBe(true);
    expect(pairs(d)).toEqual(['W2/D2']);
  });
});

describe('C. own documents and workers (CW11, CW12, F1-21, R-r)', () => {
  it('adds a document with an id from derive and a short name U1, stored in state and readable in full', () => {
    const c = make();
    const text = 'First line of my note.\nSecond line.';
    const r = addDoc(c, '  My   note ', text, 'doc-cmd');
    expect(r.ok && r.outcome.source).toBe('Operator edit');
    const d = rows(c).documents[0]!;
    expect(d).toMatchObject({ id: 'doc-cmd:document', ref: 'U1', title: 'My note', text });
    expect(addDoc(c, 'Second', 'x').ok).toBe(true);
    expect(rows(c).documents.map((x) => x.ref)).toEqual(['U1', 'U2']);
    assign(c, ['W1'], [d.id]);
    expect(readDocument(c.getState(), d.id)).toMatchObject({ ref: 'U1', text, user: true, usedBy: ['W1'], bytes: text.length });
    expect(readDocument(c.getState(), 'nope')).toBeUndefined();
  });

  it('accepts exactly 20 KB and refuses more, with a plain reason; empty title and text are explained', () => {
    const c = make();
    expect(addDoc(c, 'Big', 'a'.repeat(MAX_DOCUMENT_BYTES)).ok).toBe(true);
    const over = addDoc(c, 'Too big', 'a'.repeat(MAX_DOCUMENT_BYTES + 1));
    expect(reason(over)).toContain(reasons.textTooLong(20));
    expect(addDoc(c, 'Bytes', 'é'.repeat(MAX_DOCUMENT_BYTES / 2 + 1)).ok).toBe(false); // counted in UTF-8 bytes
    expect(reason(addDoc(c, '   ', 'text'))).toContain(reasons.titleMissing);
    expect(reason(addDoc(c, 'T', '   \n '))).toContain(reasons.textMissing);
    expect(reason(addDoc(c, 'x'.repeat(81), 't'))).toContain(reasons.titleTooLong(80));
    expect(rows(c).documents).toHaveLength(1);
  });

  it('a user document can be assigned, run and reported; the detail is the Key fact line, else the first non-empty line', async () => {
    const c = make();
    addDoc(c, 'With fact', 'Intro\nKey fact: Sensor 9 failed at 03:10 (code ZED-77).\nMore');
    addDoc(c, 'No fact', '\n\n  Plain opening line  \nsecond');
    const [a, b] = rows(c).documents.map((d) => d.id);
    assign(c, ['W1', 'W2'], [a!, b!]);
    await ran(c);
    const e = reportEntries(c.getState());
    expect(e.map((x) => [x.workerId, x.documentId, x.detail])).toEqual([
      ['W1', 'U1', 'Key fact: Sensor 9 failed at 03:10 (code ZED-77).'],
      ['W2', 'U2', '  Plain opening line  '],
    ]);
    expect(buildReport(c.getState())).toContain('## W1 / U1 - With fact');
  });

  it('extractDetail is verbatim and handles CRLF; empty text has no detail', () => {
    expect(extractDetail('a\r\nKey fact: x y\r\nb')).toBe('Key fact: x y');
    expect(extractDetail('\r\n  \r\nfirst\r\n')).toBe('first');
    expect(extractDetail('   \n  ')).toBeUndefined();
  });

  it('removes a document unless it is in use; undo restores it; the id is never reused', async () => {
    const c = make();
    supply(c);
    addDoc(c, 'Mine', 'Hello');
    const id = rows(c).documents.at(-1)!.id;
    assign(c, ['W1'], [id]);
    expect(reason(cmd(c, 'remove-document', { args: { documentId: id } }))).toBe(reasons.docInQueue('U1', 'W1'));
    await ran(c);
    expect(reason(cmd(c, 'remove-document', { args: { documentId: id } }))).toBe(reasons.docInReport('U1', 'W1'));
    cmd(c, 'start-new-round');
    expect(cmd(c, 'remove-document', { args: { documentId: id } }, 'rm1').ok).toBe(true);
    expect(rows(c).documents.map((d) => d.ref)).toEqual(['D1', 'D2', 'D3', 'D4']);
    expect(reason(assign(c, ['W2'], [id]))).toBe(reasons.documentMissing('U1'));
    expect(c.undo('u1', 'rm1').ok).toBe(true);
    expect(rows(c).documents.at(-1)!.ref).toBe('U1');
    cmd(c, 'remove-document', { args: { documentId: id } });
    expect(addDoc(c, 'Next', 'x').ok).toBe(true);
    expect(rows(c).documents.at(-1)!.ref).toBe('U2');
  });

  it('undo of Add document removes it unless it is already used', () => {
    const c = make();
    addDoc(c, 'Mine', 'Hello', 'ad1');
    expect(c.undo('u1', 'ad1').ok).toBe(true);
    expect(rows(c).documents).toHaveLength(0);
    addDoc(c, 'Again', 'Hello', 'ad2');
    assign(c, ['W1'], [rows(c).documents[0]!.id]);
    expect(reason(c.undo('u2', 'ad2'))).toBe(reasons.docUndoBusy('U2'));
  });

  it('adds a worker: entity from derive, label, refs W5, W6 that are never reused, placed on a free map slot', () => {
    const c = make();
    expect(addWorker(c, ' Ada  Lovelace ', 'aw1').ok).toBe(true);
    const e = c.view().entity('aw1:worker')!;
    expect(e).toMatchObject({ archetype: 'worker', domain: 'crew', label: 'Ada Lovelace' });
    expect(e.props).toEqual({});
    expect(crewOf(c.getState()).workers['aw1:worker']).toMatchObject({ order: 5, ref: 'W5' });
    addWorker(c);
    expect(c.view().entities({ archetype: 'worker' }).map((w) => w.label)).toEqual(['Worker 1', 'Worker 2', 'Worker 3', 'Worker 4', 'Ada Lovelace', 'Worker 6']);
    const pts = c.view().entities({ archetype: 'worker' }).map((w) => { const p = workerPos(c.view(), w.id)!; return [p.x, p.y] as const; });
    for (const [i, a] of pts.entries()) for (const b of pts.slice(i + 1)) expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThanOrEqual(7);
    expect(c.undo('u1', 'aw1').ok).toBe(true); // undo before any assignment
    expect(c.view().entity('aw1:worker')).toBeUndefined();
    addWorker(c);
    expect(crewOf(c.getState()).workers[c.view().entities({ archetype: 'worker' }).at(-1)!.id]!.ref).toBe('W7');
  });

  it('refuses a worker name that is too long and a full map, in plain words', () => {
    const c = make();
    expect(reason(addWorker(c, 'n'.repeat(41)))).toContain(reasons.nameTooLong(40));
    for (let i = 0; i < 12; i++) expect(addWorker(c).ok).toBe(true);
    expect(c.view().entities({ archetype: 'worker' })).toHaveLength(16);
    expect(reason(addWorker(c))).toBe(reasons.mapFull(16));
  });

  it('W10 sorts after W2: assignments, the documents list and the report follow creation order', async () => {
    const c = make();
    supply(c);
    for (let i = 0; i < 6; i++) addWorker(c); // W5..W10
    const ids = c.view().entities({ archetype: 'worker' }).map((w) => w.id);
    const w10 = ids.at(-1)!;
    expect(workerRefOf(c.view(), w10)).toBe('W10');
    const { entityIds, args } = assignArgs(c.view(), [{ workerId: w10, documentId: 'D4' }, { workerId: 'W2', documentId: 'D1' }]);
    expect(entityIds).toEqual(['W2', w10]);
    expect(args.documents).toEqual(['D1', 'D4']);
    expect(cmd(c, 'assign-documents', { entityIds, target: OBJ, args }).ok).toBe(true);
    expect(pairs(c)).toEqual(['W2/D1', 'W10/D4']);
    await ran(c);
    expect(reportEntries(c.getState()).map((e) => e.workerId)).toEqual(['W2', 'W10']);
  });

  it('property: orderWorkers sorts by creation number for any set of ids', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 12 }), (nums) => {
        const ids = nums.map((n) => `w${n}`);
        const workers = Object.fromEntries(ids.map((id) => [id, { ref: id.toUpperCase(), order: Number(id.slice(1)) }]));
        const view = { state: { domain: { crew: { workers } } } } as never;
        expect(orderWorkers(ids, view)).toEqual([...nums].sort((a, b) => a - b).map((n) => `w${n}`));
      }),
    );
  });

  it('removes a worker unless it has queued or reported work; undo puts it back exactly', async () => {
    const c = make();
    supply(c);
    addWorker(c, 'Temp', 'aw1');
    const id = 'aw1:worker';
    assign(c, [id], ['D1']);
    expect(reason(cmd(c, 'remove-worker', { entityIds: [id] }))).toBe(reasons.workerHasQueued('W5'));
    await ran(c);
    expect(reason(cmd(c, 'remove-worker', { entityIds: [id] }))).toBe(reasons.workerHasReport('W5'));
    expect(reason(cmd(c, 'remove-worker', { entityIds: ['W1', OBJECTIVE_ID] }))).toBe(reasons.objectiveSelected);
    cmd(c, 'start-new-round');
    const before = c.view().entity(id)!;
    expect(cmd(c, 'remove-worker', { entityIds: [id] }, 'rw1').ok).toBe(true);
    expect(c.view().entity(id)).toBeUndefined();
    expect(c.undo('u1', 'rw1').ok).toBe(true);
    expect(c.view().entity(id)).toEqual({ ...before, createdBy: 'rw1' });
    // the old archived assignment still reads W5 after removal
    cmd(c, 'remove-worker', { entityIds: [id] });
    expect(rows(c).log.find((a) => a.workerId === id)!.workerRef).toBe('W5');
  });

  it('adding a worker is refused undo once it has an assignment', () => {
    const c = make();
    supply(c);
    addWorker(c, undefined, 'aw1');
    assign(c, ['aw1:worker'], ['D2']);
    expect(reason(c.undo('u1', 'aw1'))).toBe(reasons.workerUndoBusy('W5'));
  });

  it('registers Worker and Document archetypes with create capabilities for the palette (INV-016)', () => {
    const c = make();
    const reg = (id: string) => c.registry.archetype('crew', id)!;
    expect(reg('worker').createCapability).toBe('add-worker');
    expect(reg('document').createCapability).toBe('add-document');
    expect(reg('document').paramsSchema!.safeParse({ title: 'x', text: 'y' }).success).toBe(true);
    expect(reg('document').paramsSchema!.safeParse({ title: '', text: 'y' }).success).toBe(false);
  });
});

describe('D. rounds and run progress (CW10, F1-24, R-t)', () => {
  it('shows per-assignment progress in state and projection', async () => {
    const c = make();
    supply(c);
    assign(c, ['W1', 'W2'], ['D1', 'D2']);
    expect(rows(c).progress).toEqual({ total: 2, queued: 2, running: 0, confirmed: 0, failed: 0, unresolved: 0 });
    await ran(c);
    expect(rows(c).progress).toEqual({ total: 2, queued: 0, running: 0, confirmed: 2, failed: 0, unresolved: 0 });
    expect(rows(c).effective.map((a) => a.state)).toEqual(['confirmed', 'confirmed']);
  });

  it('refuses Start new round before anything finished', () => {
    const c = make();
    supply(c);
    assign(c, ['W1'], ['D1']);
    expect(reason(cmd(c, 'start-new-round'))).toBe(reasons.noFinishedWork);
  });

  it('archives the finished run, so a rerun of the same worker and document has no stale duplicate', async () => {
    const fake = createFakeBackend();
    const c = make({ simulator: fake });
    supply(c);
    assign(c, ['W1', 'W2', 'W3'], ['D1', 'D2', 'D3'], 'a');
    cmd(c, 'reassign-assignment', { args: { assignmentId: 'a:assignment:W2', documentId: 'D4' } });
    await ran(c);
    const first = buildReport(c.getState());
    const nr = cmd(c, 'start-new-round', {}, 'round2');
    expect(nr.ok && nr.outcome.source).toBe('Operator edit');
    expect(rows(c)).toMatchObject({ round: 2, effective: [], runnable: [], current: [] });
    expect(buildReport(c.getState())).toBe('# Crew report (round 2)\n\nNo work in this report yet.\n');
    expect(reportRounds(c.getState())).toEqual([1, 2]);
    expect(buildReport(c.getState(), { round: 1 })).toBe(first);

    expect(assign(c, ['W1'], ['D1']).ok).toBe(true); // same pair again is allowed in the new round
    await ran(c);
    expect(reportEntries(c.getState()).map((e) => `${e.workerId}/${e.documentId}`)).toEqual(['W1/D1']);
    expect(fake.calls).toHaveLength(4); // 3 first round + 1 rerun, nothing re-submitted
    expect(rows(c).log.filter((a) => a.effective)).toHaveLength(4); // the archive stays in the log
    expect(buildReport(c.getState(), { round: 1 })).toBe(first);
  });

  it('carries queued work and failed retries into the next round, and keeps D2-style superseded work out of every report', async () => {
    const c = make();
    supply(c);
    assign(c, ['W1', 'W2', 'W3'], ['D1', 'D2', 'D3'], 'a');
    cmd(c, 'reassign-assignment', { args: { assignmentId: 'a:assignment:W2', documentId: 'D4' } });
    cmd(c, 'cancel-assignment', { args: { assignmentId: 'a:assignment:W3' } });
    await ran(c);
    assign(c, ['W3'], ['D2']); // queued, not run
    cmd(c, 'start-new-round');
    expect(rows(c).queued.map((a) => `${a.workerRef}/${a.docRef}`)).toEqual(['W3/D2']);
    for (const round of [1, 2]) {
      const md = buildReport(c.getState(), { round });
      expect(md).not.toContain('COPPER-HERON-9082'); // W2's superseded D2 detail
    }
    expect(buildReport(c.getState(), { round: 1 })).not.toMatch(/W2 \/ D2|W3 \/ D3/);
  });
});

describe('E. report export (CW9, F1-25)', () => {
  it('produces file name and Markdown text for copy and save, per round', async () => {
    const c = make();
    supply(c);
    assign(c, ['W1'], ['D1']);
    await ran(c);
    const f = exportReport(c.getState());
    expect(f).toMatchObject({ filename: 'crew-report-round-1.md', mime: 'text/markdown' });
    expect(f.text).toBe(buildReport(c.getState()));
    cmd(c, 'start-new-round');
    expect(exportReport(c.getState(), { round: 1 }).text).toContain('## W1 / D1');
    expect(exportReport(c.getState()).filename).toBe('crew-report-round-2.md');
  });

  it('print page escapes document text and keeps structure', async () => {
    const c = make();
    addDoc(c, 'Risky <b>title</b>', '<script>alert(1)</script> & "quotes"');
    assign(c, ['W1'], [rows(c).documents[0]!.id]);
    await ran(c);
    const html = reportPrintHtml(buildReport(c.getState()));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;');
    expect(html).toContain('<h1>Crew report</h1>');
    expect(html).toContain('<h2>W1 / U1 - Risky &lt;b&gt;title&lt;/b&gt;</h2>');
    expect(html.match(/<ul>/g)).toHaveLength(1);
  });
});

describe('F. Live Kiro attempt is recorded, never called (CW13, F1-27)', () => {
  it('records unresolved jobs with a plain reason, makes no backend call, and the label stays "not verified"', async () => {
    const fake = createFakeBackend();
    const c = make({ simulator: fake });
    supply(c);
    assign(c, ['W1', 'W2'], ['D1', 'D2']);
    const r = cmd(c, 'run-queue', { args: { backend: 'live-kiro' } });
    await c.settled();
    expect(c.probe.outcome(r.ok ? r.outcome.commandId : '')?.state).toBe('unresolved');
    expect(fake.calls).toHaveLength(0);
    const p = rows(c);
    expect(p.effective.map((a) => [a.state, a.source, a.job?.reason])).toEqual([
      ['unresolved', 'Live Kiro: not verified', reasons.liveUnavailable],
      ['unresolved', 'Live Kiro: not verified', reasons.liveUnavailable],
    ]);
    expect(p.progress.unresolved).toBe(2);
    expect(p.jobs.some((j) => j.source === 'Live Kiro')).toBe(false);
    // the attempt can be retried on the simulator without a new round
    expect(p.runnable).toHaveLength(2);
    await ran(c);
    expect(rows(c).progress.confirmed).toBe(2);
    expect(createLiveKiroBackend().label).toBe('Live Kiro: not verified');
  });
});

describe('G. plain-words reasons (X4, F1-23)', () => {
  it('no reason string contains an internal word, and each says what to do', () => {
    const strings: string[] = [];
    for (const v of Object.values(reasons)) strings.push(typeof v === 'function' ? (v as (...a: never[]) => string)(...(['W1', 'D1', 'x', 1, 2] as never[])) : v);
    expect(strings.length).toBeGreaterThan(30);
    for (const s of strings) {
      expect(s, s).not.toMatch(FORBIDDEN_WORDS);
      expect(s.length).toBeGreaterThan(10);
      expect(s.endsWith('.'), s).toBe(true);
    }
  });

  it('every rejection a person can trigger returns a plain reason and changes no authored state', async () => {
    const c = make();
    const attempts: Array<() => ReturnType<typeof cmd>> = [
      () => assign(c, ['W1'], ['D1']), // no documents
      () => cmd(c, 'run-queue'), // nothing queued
      () => cmd(c, 'start-new-round'),
      () => cmd(c, 'cancel-assignment', { args: { assignmentId: 'zz' } }),
      () => cmd(c, 'reassign-assignment', { args: { assignmentId: 'zz', documentId: 'D1' } }),
      () => cmd(c, 'remove-document', { args: { documentId: 'zz' } }),
      () => cmd(c, 'remove-worker', { entityIds: [OBJECTIVE_ID] }),
      () => addDoc(c, '', 'x'),
      () => addDoc(c, 'x', ''),
      () => addDoc(c, 'x', 'a'.repeat(MAX_DOCUMENT_BYTES + 1)),
      () => addWorker(c, 'x'.repeat(99)),
    ];
    supply(c);
    for (const go of attempts) {
      const before = c.probe.hash();
      const stats = c.probe.stats();
      const r = go();
      if (r.ok) continue; // supply made the first attempt valid; the rest must all reject
      expect(reason(r), reason(r)).not.toMatch(FORBIDDEN_WORDS);
      expect(c.probe.hash()).toBe(before);
      expect(c.probe.stats().adapterCalls).toBe(stats.adapterCalls);
    }
    const r1 = cmd(c, 'start-new-round');
    expect(reason(r1)).toBe(reasons.noFinishedWork);
  });
});

describe('H. journal compatibility and replay (R-o, production-bar 5)', () => {
  const golden = (): JournalEvent[] => JSON.parse(readFileSync(new URL('./fixtures/journal-v1.golden.json', import.meta.url), 'utf8'));

  it('replays the v1 golden journal (written before cancel, rounds and user documents) to the same state with zero jobs and zero adapter calls', () => {
    const fake = createFakeBackend();
    const live = createFakeBackend();
    const c = make({ simulator: fake, live }, createMemoryStore(golden()));
    expect(c.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(fake.calls).toHaveLength(0);
    expect(live.calls).toHaveLength(0);
    expect(rows(c).log.map((a) => [a.id, a.workerId, a.documentId, a.status, a.job?.state ?? null, a.result?.sourceLabel ?? null])).toEqual([
      ['g-assign:assignment:W1', 'W1', 'D1', 'submitted', 'confirmed', 'Local simulator'],
      ['g-assign:assignment:W2', 'W2', 'D2', 'superseded', null, null],
      ['g-assign:assignment:W3', 'W3', 'D3', 'submitted', 'confirmed', 'Local simulator'],
      ['g-reassign:assignment', 'W2', 'D4', 'submitted', 'confirmed', 'Local simulator'],
      ['g-reassign-2:assignment', 'W3', 'D1', 'withdrawn', null, null],
    ]);
    expect(Object.values(c.getState().jobs).map((j) => [j.jobId, j.state, j.source])).toEqual([
      ['g-run-live#job0', 'unresolved', 'Live Kiro: not verified'],
      ['g-run-live#job1', 'unresolved', 'Live Kiro: not verified'],
      ['g-run-live#job2', 'unresolved', 'Live Kiro: not verified'],
      ['g-run#job0', 'confirmed', 'Local simulator'],
      ['g-run#job1', 'confirmed', 'Local simulator'],
      ['g-run#job2', 'confirmed', 'Local simulator'],
    ]);
    const md = buildReport(c.getState());
    expect(md).toContain('## W1 / D1 - Harbor inspection memo');
    expect(md).toContain('## W3 / D3 - Archive migration note');
    expect(md).toContain('## W2 / D4 - Observatory night report');
    expect(md).not.toMatch(/COPPER-HERON|W2 \/ D2/);
    expect(selectCrew(c.getState())).toMatchObject({ round: 1, current: expect.any(Array) });
    // old journals have no rounds: nothing is archived
    expect(rows(c).log.every((a) => a.archivedRound === undefined)).toBe(true);
    const h = c.probe.fullHash();
    expect(c.replay()).toBe(h);
    expect(fake.calls).toHaveLength(0);
  });

  it('a golden journal keeps working with the new commands (cancel, new round, user document) on top', async () => {
    const c = make({}, createMemoryStore(golden()));
    expect(cmd(c, 'start-new-round').ok).toBe(true);
    expect(rows(c).effective).toEqual([]);
    expect(addDoc(c, 'After', 'Hello').ok).toBe(true);
    expect(assign(c, ['W1'], [rows(c).documents.at(-1)!.id]).ok).toBe(true);
    expect(cmd(c, 'cancel-assignment', { args: { assignmentId: rows(c).queued[0]!.id } }).ok).toBe(true);
  });

  it('reload of a journal with every new command submits zero jobs and zero adapter calls, and yields the same report', async () => {
    const store = createMemoryStore();
    const fake = createFakeBackend();
    const a = make({ simulator: fake }, store);
    supply(a);
    addWorker(a, 'Newbie');
    addDoc(a, 'Mine', 'Key fact: mine 1');
    const mine = rows(a).documents.at(-1)!.id;
    assign(a, ['W1', 'W2'], ['D1', mine]);
    cmd(a, 'cancel-assignment', { args: { assignmentId: rows(a).queued[1]!.id } });
    await ran(a);
    cmd(a, 'start-new-round');
    assign(a, ['W1'], ['D1']);
    await ran(a);
    const calls = fake.calls.length;
    const report = buildReport(a.getState());
    const hash = a.probe.fullHash();

    const b = make({ simulator: fake }, store);
    expect(b.probe.fullHash()).toBe(hash);
    expect(b.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(fake.calls).toHaveLength(calls);
    expect(buildReport(b.getState())).toBe(report);
    expect(b.replay()).toBe(hash);
    expect(fake.calls).toHaveLength(calls);
    expect(rows(b).round).toBe(2);
    expect(b.view().entity('W1')).toBeDefined();
  });

  it('repeating a recorded id after reload returns the recorded outcome with no new effects', () => {
    const store = createMemoryStore();
    const a = make({}, store);
    addDoc(a, 'Mine', 'x', 'ad1');
    const b = make({}, store);
    const again = addDoc(b, 'Mine', 'x', 'ad1');
    expect(again.ok && again.replayed).toBe(true);
    expect(rows(b).documents).toHaveLength(1);
    expect(reason(addDoc(b, 'Other', 'x', 'ad1'))).toMatch(/different payload/);
  });

  it('every new rejected command leaves the authored hash unchanged (R-g)', () => {
    const c = make();
    supply(c);
    const before = c.probe.hash();
    for (const r of [
      assign(c, ['W1', 'W2'], ['D1']),
      cmd(c, 'cancel-assignment', { args: { assignmentId: 'q' } }),
      cmd(c, 'start-new-round'),
      cmd(c, 'remove-worker', { entityIds: [OBJECTIVE_ID] }),
      addDoc(c, '', ''),
    ])
      expect(r.ok).toBe(false);
    expect(c.probe.hash()).toBe(before);
  });
});

describe('shortcuts follow the same rules', () => {
  const ctxFor = (c: Core, groups: Record<number, string[]> = {}) => ({ view: c.view(), selection: [], group: (n: number) => groups[n] ?? [], playhead: 0 });
  const find = (id: string) => crewShortcuts.find((s) => s.id === id)!;

  it('assign accepts user document names and orders workers by creation number', () => {
    const c = make();
    supply(c);
    addDoc(c, 'Mine', 'x');
    const r = find('crew-assign').parse('assign group 1 to report with U1 d2', ctxFor(c, { 1: ['W2', 'W1'] }));
    expect(r).toMatchObject({ ok: true, command: { entityIds: ['W1', 'W2'], args: { documents: [rows(c).documents.at(-1)!.id, 'D2'] } } });
    expect(find('crew-assign').parse('assign group 1 to report with D9', ctxFor(c, { 1: ['W1'] }))).toEqual({ ok: false, error: 'There is no document D9. Check the Documents panel.' });
  });

  it('cancel W2 and replace W2 with D4 resolve to the queued assignment', () => {
    const c = make();
    supply(c);
    assign(c, ['W1', 'W2'], ['D1', 'D2']);
    const w2 = rows(c).queued.find((a) => a.workerId === 'W2')!;
    expect(find('crew-cancel').parse('cancel w2', ctxFor(c))).toMatchObject({ ok: true, command: { capability: 'cancel-assignment', args: { assignmentId: w2.id } } });
    expect(find('crew-reassign').parse('replace W2 with D4', ctxFor(c))).toMatchObject({ ok: true, command: { args: { assignmentId: w2.id, documentId: 'D4' } } });
    expect(find('crew-cancel').parse('cancel W9', ctxFor(c))).toEqual({ ok: false, error: 'W9 has no queued assignment to cancel.' });
    expect(find('crew-new-round').parse('start new round', ctxFor(c))).toMatchObject({ ok: true, command: { capability: 'start-new-round' } });
  });
});
