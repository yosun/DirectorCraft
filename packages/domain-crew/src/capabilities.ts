import { z } from 'zod';
import { defineCapability, type CapabilityRegistration, type CheckContext, type Entity, type StateView } from '@directorcraft/core';
import { FIXTURE_DOCUMENTS, MAX_DOCUMENT_BYTES, MAX_TITLE_CHARS, byteLength } from './fixtures';
import {
  ADAPTER_FOR,
  BACKEND_IDS,
  DOMAIN,
  DocumentIdSchema,
  crewOf,
  docRefOf,
  isCurrent,
  isEffective,
  isInFlight,
  isLiveMode,
  isRunnable,
  selectCrew,
  workerRefOf,
  type Assignment,
} from './model';
import { MAX_WORKERS, cycleDocuments, nextWorkerSlot, orderWorkers, workerRefOf as workerRefIn } from './workers';
import { reasons } from './reasons';
import type { RunJobInput } from './backend';
import { liveCapabilities } from './live/capabilities';

const effect = (type: string, payload: unknown) => ({ kind: 'domain' as const, domain: DOMAIN, type, payload });
const crew = (view: StateView) => crewOf(view.state);

/** Grant required to start work (R-k). The session actor must hold it before any adapter call. */
export const RUN_GRANT = 'crew:run';
export const MAX_WORKER_NAME = 40;

/** The surface pre-checks a card before any target exists (no `target`); real commands always carry one. */
const isPreCheck = (command: CheckContext['command']): boolean => command.target === undefined;

const liveDocs = (view: StateView) => Object.values(crew(view).documents).filter((d) => !d.removed);
const workerRef = (view: StateView, id: string): string => workerRefIn(view, id);
const currentAssignments = (view: StateView) => crew(view).assignments.filter(isCurrent);

/** Each selected entity must be a worker, with a plain reason when it is not (INV-004). */
const workerOnly = (e: Entity): true | string => (e.archetype === 'worker' ? true : e.archetype === 'objective' ? reasons.objectiveSelected : reasons.notAWorker(e.label ?? e.id));

const TextSchema = z
  .string({ error: reasons.textMissing })
  .refine((t) => t.trim().length > 0, { error: reasons.textMissing })
  .refine((t) => byteLength(t) <= MAX_DOCUMENT_BYTES, { error: reasons.textTooLong(MAX_DOCUMENT_BYTES / 1024) });
const TitleSchema = z
  .string({ error: reasons.titleMissing })
  .transform((t) => t.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1, { error: reasons.titleMissing }).max(MAX_TITLE_CHARS, { error: reasons.titleTooLong(MAX_TITLE_CHARS) }));
export const NameSchema = z
  .string()
  .transform((t) => t.replace(/\s+/g, ' ').trim())
  .pipe(z.string().max(MAX_WORKER_NAME, { error: reasons.nameTooLong(MAX_WORKER_NAME) }))
  .default('');

const RestoreSchema = z.record(z.string(), z.object({ label: z.string().optional(), props: z.record(z.string(), z.unknown()) }));

function baseCapabilities(): CapabilityRegistration<never>[] {
  return [
    defineCapability({
      id: 'supply-documents',
      label: 'Supply fixture documents',
      source: 'Operator edit',
      argsSchema: z.object({}).default({}),
      prerequisites: [{ id: 'not-supplied', check: ({ view }) => (FIXTURE_DOCUMENTS.some((d) => crew(view).documents[d.id]) ? reasons.fixturesAlready : true) }],
      execute: () => ({ effects: [effect('documents-supplied', { documents: FIXTURE_DOCUMENTS })] }),
    }),

    // Add / remove documents (R-r). Documents are state in the journal, not map entities; ids come from derive.
    defineCapability({
      id: 'add-document',
      label: 'Add document',
      source: 'Operator edit',
      argsSchema: z.object({ title: TitleSchema.describe('Title'), text: TextSchema.describe('Text (up to 20 KB)') }),
      execute: (ctx) => {
        const ref = `U${crew(ctx.view).docSeq + 1}`;
        return { effects: [effect('document-added', { id: ctx.derive('document'), ref, title: ctx.args.title, text: ctx.args.text })] };
      },
      undo: (ctx) => {
        const id = `${ctx.commandId}:document`; // undo's derive() is keyed by the undo id, so use the target command id
        const c = crew(ctx.view);
        if (c.assignments.some((a) => a.documentId === id)) return reasons.docUndoBusy(docRefOf(c, id));
        return [effect('document-removed', { id })];
      },
    }),
    defineCapability({
      id: 'remove-document',
      label: 'Remove document',
      source: 'Operator edit',
      argsSchema: z.object({ documentId: DocumentIdSchema }),
      prerequisites: [
        {
          id: 'document-removable',
          check: ({ args, view }) => {
            const { documentId } = args as { documentId?: string };
            if (!documentId) return true;
            const d = crew(view).documents[documentId];
            if (!d || d.removed) return reasons.documentMissing(documentId);
            const use = currentAssignments(view).find((a) => a.documentId === documentId && isEffective(a));
            if (!use) return true;
            const ref = docRefOf(crew(view), documentId);
            return use.status === 'queued' ? reasons.docInQueue(ref, workerRefOf(use)) : reasons.docInReport(ref, workerRefOf(use));
          },
        },
      ],
      execute: (ctx) => ({ effects: [effect('document-removed', { id: ctx.args.documentId })] }),
      undo: (ctx) => (crew(ctx.view).documents[ctx.args.documentId]?.removed ? [effect('document-restored', { id: ctx.args.documentId })] : reasons.documentMissing(ctx.args.documentId)),
    }),

    // Add / remove workers (R-r). A worker is a map entity; its id comes from derive, its short name W5.. from a monotonic counter.
    defineCapability({
      id: 'add-worker',
      label: 'Add worker',
      source: 'Operator edit',
      argsSchema: z.object({ name: NameSchema.describe('Name (optional)') }).default({ name: '' }),
      prerequisites: [
        {
          id: 'room-on-map',
          check: ({ view }) => (view.entities({ archetype: 'worker', domain: DOMAIN }).length >= MAX_WORKERS || !nextWorkerSlot(view) ? reasons.mapFull(MAX_WORKERS) : true),
        },
      ],
      execute: (ctx) => {
        const n = crew(ctx.view).workerSeq + 1;
        const slot = nextWorkerSlot(ctx.view)!;
        const id = ctx.derive('worker');
        const ref = `W${n}`;
        const entity = { id, archetype: 'worker', domain: DOMAIN, label: ctx.args.name || `Worker ${n}`, props: {}, createdBy: ctx.commandId };
        return { effects: [{ kind: 'entity.created' as const, entity }, effect('worker-added', { id, ref, order: n, x: slot.x, y: slot.y })] };
      },
      undo: (ctx) => {
        const id = `${ctx.commandId}:worker`;
        if (!ctx.view.entity(id)) return reasons.workerGone;
        if (crew(ctx.view).assignments.some((a) => a.workerId === id)) return reasons.workerUndoBusy(workerRef(ctx.view, id));
        return [{ kind: 'entity.removed' as const, entityId: id }];
      },
    }),
    defineCapability({
      id: 'remove-worker',
      label: 'Remove worker',
      source: 'Operator edit',
      selection: { min: 1, each: (e, view) => workerOnly(e) === true ? removable(e, view) : workerOnly(e) },
      argsSchema: z.object({ restore: RestoreSchema.optional() }).default({}),
      // Captured at issue time so undo can put the worker back exactly as it was (INV-011).
      resolveArgs: ({ args, entityIds, view }) => {
        const restore: Record<string, { label?: string; props: Record<string, unknown> }> = {};
        for (const id of entityIds) {
          const e = view.entity(id);
          if (e?.archetype === 'worker') restore[id] = { ...(e.label !== undefined ? { label: e.label } : {}), props: e.props };
        }
        return { ...((args ?? {}) as object), restore };
      },
      execute: (ctx) => ({ effects: ctx.command.entityIds.map((id) => ({ kind: 'entity.removed' as const, entityId: id })) }),
      undo: (ctx) => {
        const restore = ctx.args.restore as z.infer<typeof RestoreSchema> | undefined;
        if (!restore) return 'The worker details were not recorded, so this cannot be undone.';
        const back = Object.entries(restore).filter(([id]) => !ctx.view.entity(id));
        return back.map(([id, r]) => ({ kind: 'entity.created' as const, entity: { id, archetype: 'worker', domain: DOMAIN, ...(r.label !== undefined ? { label: r.label } : {}), props: r.props, createdBy: ctx.commandId } }));
      },
    }),

    // R-e, R-r: one command, one assignment per worker. `documents` is an explicit list in worker creation order
    // (see assignArgs); omitted means D1..Dn so old payloads and the typed shortcut keep working.
    // Decision (CW6): a worker may hold several documents. The same worker and document twice in a round is refused, and a busy worker is refused.
    defineCapability({
      id: 'assign-documents',
      label: 'Assign documents',
      acceptedTargets: ['work-objective'],
      selection: {
        min: 1,
        each: (w, view) => {
          const ok = workerOnly(w);
          if (ok !== true) return ok;
          const busy = currentAssignments(view).find((a) => a.workerId === w.id && isInFlight(a, view.state));
          return busy ? reasons.workerBusy(workerRef(view, w.id), docRefOf(crew(view), busy.documentId)) : true;
        },
      },
      argsSchema: z.object({ documents: z.array(DocumentIdSchema).min(1).optional() }).default({}),
      // Captured at issue time (INV-011): when the caller names no documents, the i-th worker gets the i-th live document, cycling past the last. Old journals keep their stored payloads (no `documents`), which replay without calling this.
      resolveArgs: ({ args, entityIds, view }) => {
        const a = args as { documents?: string[] };
        if (a.documents || !entityIds.length) return args;
        const docs = cycleDocuments(view.state, entityIds.length);
        return docs.length ? { ...a, documents: docs } : args;
      },
      prerequisites: [
        {
          id: 'objective-exists',
          check: ({ command, view }) => {
            // The surface pre-checks eligibility before a target exists; the dispatcher rejects a missing target itself.
            const id = (command.target as { id?: string } | undefined)?.id;
            return id === undefined || view.entity(id)?.archetype === 'objective' ? true : reasons.notAnObjective;
          },
        },
        { id: 'documents-supplied', check: ({ view }) => (liveDocs(view).length ? true : reasons.noDocuments) },
        {
          id: 'documents-match-workers',
          check: ({ command, args }) => {
            const docs = (args as { documents?: string[] }).documents;
            return !docs || docs.length === command.entityIds.length ? true : reasons.documentCount(docs.length, command.entityIds.length);
          },
        },
        {
          id: 'documents-exist',
          check: ({ command, args, view }) => {
            const docs = (args as { documents?: string[] }).documents ?? cycleDocuments(view.state, command.entityIds.length);
            const c = crew(view);
            const missing = docs.find((d) => !c.documents[d] || c.documents[d]!.removed);
            return missing ? reasons.documentMissing(docRefOf(c, missing)) : true;
          },
        },
        {
          id: 'not-already-assigned',
          check: ({ command, args, view }) => {
            if (isPreCheck(command)) return true; // the picker chooses documents later; only a real command is checked
            const workers = orderWorkers(command.entityIds, view);
            const docs = (args as { documents?: string[] }).documents ?? workers.map((_, i) => `D${i + 1}`);
            const c = crew(view);
            for (const [i, w] of workers.entries()) {
              const same = currentAssignments(view).find((a) => a.workerId === w && a.documentId === docs[i] && isEffective(a));
              if (same) return isRunnable(same, view.state) ? reasons.alreadyQueued(workerRef(view, w), docRefOf(c, docs[i]!)) : reasons.alreadyInReport(workerRef(view, w), docRefOf(c, docs[i]!));
            }
            return true;
          },
        },
      ],
      execute: (ctx) => {
        const workers = orderWorkers(ctx.command.entityIds, ctx.view);
        const docs = ctx.args.documents ?? workers.map((_, i) => `D${i + 1}`);
        const objectiveId = (ctx.command.target as unknown as { id: string }).id;
        const assignments: Assignment[] = workers.map((workerId, i) => ({
          id: ctx.derive(`assignment:${workerId}`),
          workerId,
          documentId: docs[i]!,
          objectiveId,
          createdBy: ctx.commandId,
          status: 'queued',
          workerRef: workerRef(ctx.view, workerId),
        }));
        return { effects: [effect('assignments-added', { assignments })] };
      },
    }),

    // R-d: a new command with its own id; the original assignment stays in the log as superseded.
    defineCapability({
      id: 'reassign-assignment',
      label: 'Reassign document',
      source: 'Operator edit',
      argsSchema: z.object({ assignmentId: z.string().min(1), documentId: DocumentIdSchema }),
      prerequisites: [
        {
          id: 'queued-assignment',
          check: ({ args, view }) => {
            const { assignmentId, documentId } = args as { assignmentId?: string; documentId?: string };
            if (!assignmentId || !documentId) return true; // surface pre-check runs without args; the args schema rejects a real omission
            const c = crew(view);
            const a = c.assignments.find((x) => x.id === assignmentId);
            if (!a) return reasons.unknownAssignment;
            const label = `${workerRefOf(a)}/${docRefOf(c, a.documentId)}`;
            if (!isCurrent(a) || !isRunnable(a, view.state)) return reasons.onlyQueuedReassign(label, selectCrew(view.state).log.find((r) => r.id === a.id)?.state ?? a.status);
            if (a.documentId === documentId) return reasons.sameDocument(workerRefOf(a), docRefOf(c, documentId));
            if (!c.documents[documentId] || c.documents[documentId]!.removed) return reasons.documentMissing(docRefOf(c, documentId));
            const dup = currentAssignments(view).find((x) => x.id !== a.id && x.workerId === a.workerId && x.documentId === documentId && isEffective(x));
            return dup ? reasons.alreadyQueued(workerRefOf(a), docRefOf(c, documentId)) : true;
          },
        },
      ],
      execute: (ctx) => {
        const old = crew(ctx.view).assignments.find((a) => a.id === ctx.args.assignmentId)!;
        const next: Assignment = { id: ctx.derive('assignment'), workerId: old.workerId, documentId: ctx.args.documentId, objectiveId: old.objectiveId, createdBy: ctx.commandId, status: 'queued', ...(old.workerRef ? { workerRef: old.workerRef } : {}) };
        return { effects: [effect('assignments-added', { assignments: [next] }), effect('assignment-superseded', { assignmentId: old.id, supersededBy: next.id })] };
      },
      // R-h: compensating event, only before Run queue.
      undo: (ctx) => {
        const c = crew(ctx.view);
        const next = c.assignments.find((a) => a.id === `${ctx.commandId}:assignment`); // undo's derive() is keyed by the undo id, so use the target command id
        const orig = c.assignments.find((a) => a.id === ctx.args.assignmentId);
        if (!next || next.status !== 'queued' || !isCurrent(next) || !orig || !isCurrent(orig)) return reasons.replacementGone;
        return [effect('assignment-reinstated', { assignmentId: ctx.args.assignmentId, withdrawId: next.id })];
      },
    }),

    // R-r: cancel queued work. The assignment stays in the log as `cancelled`; it never gets a job.
    defineCapability({
      id: 'cancel-assignment',
      label: 'Cancel assignment',
      source: 'Operator edit',
      argsSchema: z.object({ assignmentId: z.string().min(1) }),
      prerequisites: [
        {
          id: 'queued-assignment',
          check: ({ args, view }) => {
            const { assignmentId } = args as { assignmentId?: string };
            if (!assignmentId) return true;
            const c = crew(view);
            const a = c.assignments.find((x) => x.id === assignmentId);
            if (!a) return reasons.unknownAssignment;
            if (isCurrent(a) && isRunnable(a, view.state)) return true;
            return reasons.onlyQueuedCancel(`${workerRefOf(a)}/${docRefOf(c, a.documentId)}`, selectCrew(view.state).log.find((r) => r.id === a.id)?.state ?? a.status);
          },
        },
      ],
      execute: (ctx) => ({ effects: [effect('assignment-cancelled', { assignmentId: ctx.args.assignmentId, cancelledBy: ctx.commandId })] }),
      undo: (ctx) => {
        const a = crew(ctx.view).assignments.find((x) => x.id === ctx.args.assignmentId);
        if (!a || a.status !== 'cancelled') return reasons.cancelUndoGone;
        if (!isCurrent(a)) return reasons.cancelUndoArchived;
        return [effect('assignment-uncancelled', { assignmentId: a.id })];
      },
    }),

    // Submits one job per EFFECTIVE queued assignment. Superseded and cancelled items never reach an adapter.
    defineCapability({
      id: 'run-queue',
      label: 'Run queue',
      requires: [RUN_GRANT],
      argsSchema: z.object({ backend: z.enum(BACKEND_IDS).default('local-simulator') }).default({ backend: 'local-simulator' }),
      prerequisites: [{ id: 'has-queued', check: ({ view }) => (currentAssignments(view).some((a) => isEffective(a) && isRunnable(a, view.state)) ? true : reasons.nothingQueued) }],
      execute: (ctx) => {
        const c = crew(ctx.view);
        const queued = c.assignments.filter((a) => isCurrent(a) && isEffective(a) && isRunnable(a, ctx.view.state));
        const adapter = ADAPTER_FOR[ctx.args.backend];
        const base = ctx.view.state.ledger.lastSeq[adapter] ?? 0;
        const jobs = queued.map((a, i) => {
          const d = c.documents[a.documentId]!;
          const input: RunJobInput = { backend: ctx.args.backend, assignmentId: a.id, workerId: a.workerId, documentId: a.documentId, document: { id: d.id, title: d.title, text: d.text }, seq: base + 1 + i };
          return { adapter, operation: 'process-document', input };
        });
        return { effects: [effect('queue-run', { runs: queued.map((a, i) => ({ assignmentId: a.id, jobId: `${ctx.commandId}#job${i}` })) })], jobs };
      },
    }),

    // R-t: authored. Archives finished and replaced/cancelled work so a rerun has no stale duplicates. Not undoable: the archive stays in the log and can be exported.
    defineCapability({
      id: 'start-new-round',
      label: 'Start new round',
      source: 'Operator edit',
      argsSchema: z.object({}).default({}),
      prerequisites: [{ id: 'finished-work', check: ({ view }) => (selectCrew(view.state).finished.length ? true : reasons.noFinishedWork) }],
      execute: (ctx) => {
        const p = selectCrew(ctx.view.state);
        const finished = new Set(p.finished.map((a) => a.id));
        const archivedIds = p.current.filter((a) => finished.has(a.id) || !a.effective).map((a) => a.id);
        return { effects: [effect('round-started', { round: p.round + 1, archivedIds })] };
      },
    }),
  ];
}

/** remove-worker: a worker with queued or reported work stays until that work is cancelled or the round is closed. */
function removable(e: Entity, view: StateView): true | string {
  const mine = currentAssignments(view).filter((a) => a.workerId === e.id && isEffective(a));
  if (!mine.length) return true;
  const ref = workerRef(view, e.id);
  return mine.some((a) => a.status === 'submitted') ? reasons.workerHasReport(ref) : reasons.workerHasQueued(ref);
}

/** Sentences shown before these run (X5). Both stay in the journal; neither can be undone. */
export const CREW_IRREVERSIBLE: Readonly<Record<string, string>> = {
  'run-queue': 'Cannot be undone. Running sends every queued assignment to the backend and the results stay in the report.',
  'start-new-round': 'Cannot be undone. Finished and replaced work moves to the archive; the archive stays in the journal.',
};

/** Capabilities the Crew panels already offer with better forms (pickers, confirmations): they stay dispatchable but off the Commands card. */
export const CREW_OFF_CARD: ReadonlySet<string> = new Set(['supply-documents', 'remove-document', 'remove-worker', 'reassign-assignment', 'cancel-assignment']);

/** Simulator commands refuse first, in plain words, while Kiro Crew (live) mode shows the owner's sessions (X3). */
const SIMULATOR_ONLY = { id: 'local-simulator-mode', check: ({ view }: CheckContext) => (isLiveMode(view.state) ? reasons.simulatorOnly : true) };

export function crewCapabilities(): CapabilityRegistration<never>[] {
  const base = baseCapabilities().map((c) => ({ ...c, prerequisites: [SIMULATOR_ONLY, ...(c.prerequisites ?? [])] }));
  return [...base, ...liveCapabilities()].map((c) => ({
    ...c,
    ...(CREW_IRREVERSIBLE[c.id] ? { irreversible: CREW_IRREVERSIBLE[c.id] } : {}),
    ...(CREW_OFF_CARD.has(c.id) ? { card: false as const } : {}),
  }));
}
