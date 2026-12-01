import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createMemoryStore, type CommandInput, type Core } from '@directorcraft/core';
import { createHistoryDriver } from '@directorcraft/surface';
import { OBJECTIVE_ID, selectCrew } from './model';
import { registerCrew } from './register';

const mk = () => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore(), session: { actor: 'operator', grants: ['*'] } });
/**
 * What the user sees, without ids or refs: workers, live documents, and the effective assignments with their state.
 * Crew keeps a tombstone and a counter for an undone add (ids and refs are never reused, R-r), so the raw authored hash after an
 * undone add is not the start hash; the visible state is.
 */
const visible = (c: Core) => {
  const p = selectCrew(c.getState());
  const workers = Object.values(c.getState().entities).filter((e) => e.archetype === 'worker').map((e) => e.label);
  return JSON.stringify({
    workers: workers.sort(),
    docs: p.documents.map((d) => `${d.title}|${d.text}`).sort(),
    // effective work only: the log keeps withdrawn and superseded rows by design (append-only), so those rows differ after an undo
    rows: p.effective.map((a) => `${a.workerLabel}|${a.docTitle}|${a.status}`).sort(),
  });
};

type Op = { kind: 'do' | 'undo' | 'redo'; pick: number; n: number };
const opArb = fc.record({ kind: fc.constantFrom('do', 'do', 'do', 'undo', 'redo') as fc.Arbitrary<Op['kind']>, pick: fc.nat(7), n: fc.nat(30) });

/** One authored command chosen from the live state (so most are valid); invalid ones are simply rejected. */
function authored(c: Core, { pick, n }: Op): Omit<CommandInput, 'commandId'> {
  const p = selectCrew(c.getState());
  const workers = Object.values(c.getState().entities).filter((e) => e.archetype === 'worker').map((e) => e.id);
  const docs = p.documents.map((d) => d.id);
  const queued = p.queued;
  const worker = workers[n % Math.max(1, workers.length)] ?? 'W1';
  const doc = docs[n % Math.max(1, docs.length)] ?? 'D1';
  const row = queued[n % Math.max(1, queued.length)];
  const base = { domain: 'crew', entityIds: [] as string[] };
  switch (pick) {
    case 0:
      return { ...base, capability: 'add-document', args: { title: `Doc ${n}`, text: `Key fact: token-${n}` } };
    case 1:
      return { ...base, capability: 'add-worker', args: { name: `Wk${n}` } };
    case 2:
      return { ...base, capability: 'add-document', args: { title: `Memo ${n}`, text: `Second line\nKey fact: memo-${n}` } };
    case 3:
      return { ...base, capability: 'assign-documents', entityIds: [worker], target: { type: 'work-objective', id: OBJECTIVE_ID }, args: { documents: [doc] } };
    case 4:
      return { ...base, capability: 'reassign-assignment', args: { assignmentId: row?.id ?? 'none', documentId: doc } };
    case 5:
      return { ...base, capability: 'cancel-assignment', args: { assignmentId: row?.id ?? 'none' } };
    case 6:
      return { ...base, capability: 'remove-worker', entityIds: [worker], args: {} };
    default:
      return { ...base, capability: 'remove-document', args: { documentId: doc } };
  }
}

describe('redo re-resolves ids in Crew (R-n, RA1 H-1)', () => {
  it('property: over random edit, undo and redo chains every redo is accepted and undo, redo, undo returns to the same state', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 40 }), (ops) => {
        const core = mk();
        const h = createHistoryDriver(core);
        core.dispatch({ commandId: core.newCommandId(), domain: 'crew', capability: 'supply-documents', entityIds: [] });
        for (const op of ops) {
          if (op.kind === 'do') h.dispatch(authored(core, op));
          else if (op.kind === 'undo') h.undo();
          else expect(h.redo()?.ok ?? true).toBe(true);
        }
        const redoAll = () => {
          let k = 0;
          for (let r = h.redo(); r; r = h.redo()) {
            expect(r.ok, `redo ${k + 1}`).toBe(true);
            k++;
          }
          return k;
        };
        const undoAll = () => {
          let k = 0;
          while (h.undo()?.ok) k++; // a rejected undo (a later edit depends on it) ends the walk, as it does for the user
          return k;
        };
        redoAll();
        const full = visible(core);
        const depth = undoAll();
        const low = visible(core); // Assign and Run queue cannot be undone (R-n), so undo-all stops at the first of them
        expect(redoAll()).toBe(depth);
        expect(visible(core)).toBe(full);
        expect(undoAll()).toBe(depth);
        expect(visible(core)).toBe(low);
      }),
      { numRuns: 150 },
    );
  });
});
