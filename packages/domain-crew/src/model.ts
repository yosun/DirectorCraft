import { z } from 'zod';
import type { CoreState, Job } from '@directorcraft/core';
import type { CrewDocument, DocumentId } from './fixtures';

export const DOMAIN = 'crew';
export const OBJECTIVE_ID = 'report-objective';
export const WORKER_IDS = ['W1', 'W2', 'W3', 'W4'] as const;

export const BACKEND_IDS = ['local-simulator', 'live-kiro'] as const;
export type BackendId = (typeof BACKEND_IDS)[number];
export const ADAPTER_FOR: Record<BackendId, string> = { 'local-simulator': 'crew-sim', 'live-kiro': 'crew-live' };

/** Fixture ids are D1..D4; user documents have derived ids. Existence is checked against state, not the schema. */
export const DocumentIdSchema = z.string().min(1);

// ------------------------------------------------------------------ domain state
export type AssignmentStatus = 'queued' | 'submitted' | 'superseded' | 'withdrawn' | 'cancelled';

export interface Assignment {
  readonly id: string;
  readonly workerId: string;
  readonly documentId: DocumentId;
  readonly objectiveId: string;
  readonly createdBy: string;
  readonly status: AssignmentStatus;
  /** Id of the assignment that replaced this one (R-d). */
  readonly supersededBy?: string;
  /** Job created when this assignment was submitted by Run queue. */
  readonly jobId?: string;
  /** Short worker name (W5) captured at creation, so history stays readable after the worker is removed. Absent on old journals. */
  readonly workerRef?: string;
  /** Command that cancelled this assignment (source label "Operator edit"). */
  readonly cancelledBy?: string;
  /** Set by "Start new round": the round this assignment was archived from. Archived work is not in the current report or queue. */
  readonly archivedRound?: number;
}

export interface CrewResult {
  readonly assignmentId: string;
  readonly workerId: string;
  readonly documentId: DocumentId;
  readonly title: string;
  /** The verbatim `Key fact:` line from the assigned document. */
  readonly detail: string;
  readonly sourceLabel: string;
}

export interface CrewState {
  readonly documents: Readonly<Record<string, CrewDocument>>;
  /** Append-only log of every assignment ever authored, in order. */
  readonly assignments: readonly Assignment[];
  readonly results: Readonly<Record<string, CrewResult>>;
  /** Current round, starting at 1. "Start new round" archives finished work and increments it. */
  readonly round: number;
  /** Highest worker number ever issued (W1..W4 are seeded). Never decreases, so refs are not reused. */
  readonly workerSeq: number;
  /** Workers added by the user: short name, creation number and map position. Kept after removal so undo restores them. W1..W4 are not listed. */
  readonly workers: Readonly<Record<string, WorkerInfo>>;
  /** Highest user document number ever issued (U1, U2..). Never decreases. */
  readonly docSeq: number;
  /** Live mode (the owner's Kiro Crew). Absent until the mode is first switched, so the state and every golden hash of the Local simulator stay as they were. */
  readonly live?: LiveCrewState;
}

/** An entity of the Local simulator (a worker or the Report hall) put aside while Live mode shows the owner's sessions. */
export interface StashedEntity {
  readonly id: string;
  readonly archetype: string;
  readonly label?: string;
  readonly props: Readonly<Record<string, unknown>>;
}
export interface LiveCrewState {
  readonly mode: 'local' | 'live';
  /** Observation sequence number of the last applied sync. */
  readonly seq: number;
  /** Agents the owner's Kiro Crew offers for a new session, from the last sync that changed them. */
  readonly agents: readonly { readonly name: string; readonly description: string | null }[];
  readonly stash: readonly StashedEntity[];
}

export interface WorkerInfo {
  readonly ref: string;
  readonly order: number;
  readonly x?: number;
  readonly y?: number;
}

export const SEEDED_WORKERS = 4;
export const initialCrewState = (): CrewState => ({ documents: {}, assignments: [], results: {}, round: 1, workerSeq: SEEDED_WORKERS, workers: {}, docSeq: 0 });

// ------------------------------------------------------------------ domain events
const AssignmentSchema = z.object({
  id: z.string(),
  workerId: z.string(),
  documentId: DocumentIdSchema,
  objectiveId: z.string(),
  createdBy: z.string(),
  status: z.enum(['queued', 'submitted', 'superseded', 'withdrawn', 'cancelled']),
  workerRef: z.string().optional(),
});
export const ResultSchema = z.object({
  assignmentId: z.string(),
  workerId: z.string(),
  documentId: DocumentIdSchema,
  title: z.string(),
  detail: z.string(),
  sourceLabel: z.string(),
});

export const CREW_EVENTS = [
  { type: 'documents-supplied', schema: z.object({ documents: z.array(z.object({ id: DocumentIdSchema, title: z.string(), text: z.string() })) }) },
  { type: 'document-added', schema: z.object({ id: DocumentIdSchema, ref: z.string(), title: z.string(), text: z.string() }) },
  { type: 'document-removed', schema: z.object({ id: DocumentIdSchema }) },
  { type: 'document-restored', schema: z.object({ id: DocumentIdSchema }) },
  { type: 'worker-added', schema: z.object({ id: z.string(), ref: z.string(), order: z.number(), x: z.number().optional(), y: z.number().optional() }) },
  { type: 'assignment-cancelled', schema: z.object({ assignmentId: z.string(), cancelledBy: z.string() }) },
  { type: 'assignment-uncancelled', schema: z.object({ assignmentId: z.string() }) },
  { type: 'round-started', schema: z.object({ round: z.number().int().min(2), archivedIds: z.array(z.string()) }) },
  { type: 'assignments-added', schema: z.object({ assignments: z.array(AssignmentSchema) }) },
  { type: 'assignment-superseded', schema: z.object({ assignmentId: z.string(), supersededBy: z.string() }) },
  { type: 'assignment-reinstated', schema: z.object({ assignmentId: z.string(), withdrawId: z.string() }) },
  { type: 'queue-run', schema: z.object({ runs: z.array(z.object({ assignmentId: z.string(), jobId: z.string() })) }) },
  { type: 'result-recorded', schema: ResultSchema },
  {
    type: 'live-mode-set',
    schema: z.object({ mode: z.enum(['local', 'live']), stash: z.array(z.object({ id: z.string(), archetype: z.string(), label: z.string().optional(), props: z.record(z.string(), z.unknown()) })).optional() }),
  },
  { type: 'live-synced', schema: z.object({ seq: z.number().int().nonnegative(), agents: z.array(z.object({ name: z.string(), description: z.string().nullable() })).optional() }) },
] as const;

const patch = (list: readonly Assignment[], id: string, f: (a: Assignment) => Assignment): Assignment[] => list.map((a) => (a.id === id ? f(a) : a));

/** Pure reducer. Schemas are validated before this runs. */
export function reduceCrew(state: unknown, e: { type: string; payload: unknown }): CrewState {
  const s = state as CrewState;
  const p = e.payload as never as Record<string, never>;
  switch (e.type) {
    case 'documents-supplied': {
      const documents = { ...s.documents };
      for (const d of (p as unknown as { documents: CrewDocument[] }).documents) documents[d.id] = d;
      return { ...s, documents };
    }
    case 'document-added': {
      const d = e.payload as { id: string; ref: string; title: string; text: string };
      const n = Number(/^U(\d+)$/.exec(d.ref)?.[1] ?? 0);
      return { ...s, documents: { ...s.documents, [d.id]: { id: d.id, ref: d.ref, title: d.title, text: d.text } }, docSeq: Math.max(s.docSeq, n) };
    }
    case 'document-removed':
    case 'document-restored': {
      const id = (e.payload as { id: string }).id;
      const d = s.documents[id];
      if (!d) return s;
      const { removed: _r, ...rest } = d;
      return { ...s, documents: { ...s.documents, [id]: e.type === 'document-removed' ? { ...rest, removed: true } : rest } };
    }
    case 'worker-added': {
      const w = e.payload as { id: string; ref: string; order: number; x?: number; y?: number };
      return { ...s, workerSeq: Math.max(s.workerSeq, w.order), workers: { ...s.workers, [w.id]: { ref: w.ref, order: w.order, ...(w.x !== undefined && w.y !== undefined ? { x: w.x, y: w.y } : {}) } } };
    }
    case 'assignment-cancelled': {
      const { assignmentId, cancelledBy } = e.payload as { assignmentId: string; cancelledBy: string };
      return { ...s, assignments: patch(s.assignments, assignmentId, (a) => ({ ...a, status: 'cancelled', cancelledBy })) };
    }
    case 'assignment-uncancelled': {
      const { assignmentId } = e.payload as { assignmentId: string };
      return {
        ...s,
        assignments: patch(s.assignments, assignmentId, (a) => {
          const { cancelledBy: _c, ...rest } = a;
          return { ...rest, status: a.jobId ? 'submitted' : 'queued' };
        }),
      };
    }
    case 'round-started': {
      const { round, archivedIds } = e.payload as { round: number; archivedIds: string[] };
      const ids = new Set(archivedIds);
      return { ...s, round, assignments: s.assignments.map((a) => (ids.has(a.id) ? { ...a, archivedRound: round - 1 } : a)) };
    }
    case 'assignments-added':
      return { ...s, assignments: [...s.assignments, ...(p as unknown as { assignments: Assignment[] }).assignments] };
    case 'assignment-superseded': {
      const { assignmentId, supersededBy } = p as unknown as { assignmentId: string; supersededBy: string };
      return { ...s, assignments: patch(s.assignments, assignmentId, (a) => ({ ...a, status: 'superseded', supersededBy })) };
    }
    case 'assignment-reinstated': {
      const { assignmentId, withdrawId } = p as unknown as { assignmentId: string; withdrawId: string };
      let next = patch(s.assignments, withdrawId, (a) => ({ ...a, status: 'withdrawn' }));
      next = patch(next, assignmentId, (a) => {
        const { supersededBy: _x, ...rest } = a;
        return { ...rest, status: 'queued' };
      });
      return { ...s, assignments: next };
    }
    case 'queue-run': {
      let next = s.assignments;
      for (const r of (p as unknown as { runs: { assignmentId: string; jobId: string }[] }).runs) next = patch(next, r.assignmentId, (a) => ({ ...a, status: 'submitted', jobId: r.jobId }));
      return { ...s, assignments: next };
    }
    case 'result-recorded': {
      const r = e.payload as CrewResult;
      return { ...s, results: { ...s.results, [r.assignmentId]: r } };
    }
    case 'live-mode-set': {
      const { mode, stash } = e.payload as { mode: 'local' | 'live'; stash?: StashedEntity[] };
      const prev = s.live;
      return { ...s, live: { mode, seq: prev?.seq ?? 0, agents: mode === 'live' ? (prev?.agents ?? []) : [], stash: mode === 'live' ? (stash ?? []) : [] } };
    }
    case 'live-synced': {
      const { seq, agents } = e.payload as { seq: number; agents?: LiveCrewState['agents'] };
      const prev = s.live ?? { mode: 'live' as const, seq: 0, agents: [], stash: [] };
      return { ...s, live: { ...prev, seq: Math.max(prev.seq, seq), agents: agents ?? prev.agents } };
    }
    default:
      return s;
  }
}

// ------------------------------------------------------------------ projections (selectors)
export const liveOf = (state: Pick<CoreState, 'domain'>): LiveCrewState | undefined => crewOf(state).live;
/** True while the map shows the owner's Kiro Crew instead of the Local simulator. */
export const isLiveMode = (state: Pick<CoreState, 'domain'>): boolean => liveOf(state)?.mode === 'live';
export const crewOf = (state: Pick<CoreState, 'domain'>): CrewState => (state.domain[DOMAIN] as CrewState | undefined) ?? initialCrewState();

/** Runnable = queued, or submitted earlier whose job failed or stayed unresolved with no result (retry). */
export function isRunnable(a: Assignment, state: Pick<CoreState, 'jobs' | 'domain'>): boolean {
  if (a.status === 'queued') return true;
  if (a.status !== 'submitted' || !a.jobId) return false;
  const j = state.jobs[a.jobId];
  return !!j && (j.state === 'failed' || j.state === 'unresolved') && !crewOf(state).results[a.id];
}

/** Effective = not superseded, withdrawn or cancelled (R-d, R-r). A projection of the append-only log. */
export const isEffective = (a: Assignment): boolean => a.status === 'queued' || a.status === 'submitted';

/** Effective and in the current round: what the queue, the report and Run queue work on. */
export const isCurrent = (a: Assignment): boolean => a.archivedRound === undefined;

/** A job that was submitted and has not finished. The worker is busy until it ends. */
export function isInFlight(a: Assignment, state: Pick<CoreState, 'jobs'>): boolean {
  const j = a.status === 'submitted' && a.jobId ? state.jobs[a.jobId] : undefined;
  return !!j && (j.state === 'requested' || j.state === 'running');
}

export const workerRefOf = (a: Pick<Assignment, 'workerId' | 'workerRef'>): string => a.workerRef ?? a.workerId;
export const docRefOf = (c: CrewState, id: string): string => c.documents[id]?.ref ?? id;

/** What an assignment is doing now, as one word for the queue and the report. */
export type RowState = 'queued' | 'requested' | 'running' | 'confirmed' | 'failed' | 'unresolved' | 'cancelled' | 'superseded' | 'withdrawn';

export interface AssignmentRow extends Assignment {
  readonly effective: boolean;
  readonly job?: Job;
  readonly result?: CrewResult;
  readonly workerLabel: string;
  readonly docRef: string;
  readonly docTitle: string;
  readonly state: RowState;
  /** Label of what produced the current state: job source, or "Operator edit" for cancel and replace. */
  readonly source: string;
}

export interface RunProgress {
  readonly total: number;
  readonly queued: number;
  readonly running: number;
  readonly confirmed: number;
  readonly failed: number;
  readonly unresolved: number;
}

export interface CrewProjection {
  /** At least one usable document exists (fixture or user). */
  readonly documentsSupplied: boolean;
  /** The four fixture documents were supplied (the "Supply fixture documents" button is then done). */
  readonly fixturesSupplied: boolean;
  /** Documents that are not removed, in creation order. */
  readonly documents: readonly (CrewDocument & { readonly ref: string })[];
  readonly round: number;
  /** Full log, including superseded, cancelled and archived items. */
  readonly log: readonly AssignmentRow[];
  /** Log without work archived by "Start new round": what the queue panel lists. */
  readonly current: readonly AssignmentRow[];
  readonly effective: readonly AssignmentRow[];
  readonly queued: readonly AssignmentRow[];
  /** Effective assignments Run queue would submit now. */
  readonly runnable: readonly AssignmentRow[];
  /** Effective assignments that already have a result: "Start new round" archives these. */
  readonly finished: readonly AssignmentRow[];
  /** Per-assignment progress of the current round. */
  readonly progress: RunProgress;
  /** Jobs submitted for this domain (all jobs of Run queue commands). */
  readonly jobs: readonly Job[];
}

const rowState = (a: Assignment, job: Job | undefined): RowState => {
  if (a.status === 'queued') return 'queued';
  if (a.status === 'submitted') return job ? job.state : 'requested';
  return a.status;
};

export function selectCrew(state: CoreState): CrewProjection {
  const c = crewOf(state);
  const log: AssignmentRow[] = c.assignments.map((a) => {
    const job = a.jobId ? state.jobs[a.jobId] : undefined;
    const result = c.results[a.id];
    const operator = a.status === 'cancelled' || a.status === 'superseded' || a.status === 'withdrawn';
    return {
      ...a,
      effective: isEffective(a),
      ...(job ? { job } : {}),
      ...(result ? { result } : {}),
      workerLabel: state.entities[a.workerId]?.label ?? workerRefOf(a),
      docRef: docRefOf(c, a.documentId),
      docTitle: c.documents[a.documentId]?.title ?? a.documentId,
      state: rowState(a, job),
      source: operator ? 'Operator edit' : job?.source ?? state.ledger.commands[a.createdBy]?.outcome?.source ?? 'Local simulator',
    };
  });
  const current = log.filter((a) => isCurrent(a));
  const effective = current.filter((a) => a.effective);
  const documents = Object.values(c.documents).filter((d) => !d.removed).map((d) => ({ ...d, ref: d.ref ?? d.id }));
  const count = (f: (r: AssignmentRow) => boolean) => effective.filter(f).length;
  return {
    documentsSupplied: documents.length > 0,
    fixturesSupplied: ['D1', 'D2', 'D3', 'D4'].every((id) => !!c.documents[id]),
    documents,
    round: c.round,
    log,
    current,
    effective,
    queued: effective.filter((a) => a.status === 'queued'),
    runnable: effective.filter((a) => isRunnable(a, state)),
    finished: effective.filter((a) => a.status === 'submitted' && !!a.result),
    progress: {
      total: effective.length,
      queued: count((r) => r.state === 'queued'),
      running: count((r) => r.state === 'requested' || r.state === 'running'),
      confirmed: count((r) => r.state === 'confirmed'),
      failed: count((r) => r.state === 'failed'),
      unresolved: count((r) => r.state === 'unresolved'),
    },
    jobs: Object.values(state.jobs).filter((j) => j.adapter === ADAPTER_FOR['local-simulator'] || j.adapter === ADAPTER_FOR['live-kiro']),
  };
}

export interface DocumentView {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  /** The full text, for the document viewer. */
  readonly text: string;
  readonly bytes: number;
  /** Added by the user (U1..) rather than a fixture (D1..D4). */
  readonly user: boolean;
  /** Current-round effective assignments that use it. */
  readonly usedBy: readonly string[];
}

/** One document in full, with where it is used. Undefined when it does not exist or was removed. */
export function readDocument(state: CoreState, id: string): DocumentView | undefined {
  const c = crewOf(state);
  const d = c.documents[id];
  if (!d || d.removed) return undefined;
  return {
    id: d.id,
    ref: d.ref ?? d.id,
    title: d.title,
    text: d.text,
    bytes: new TextEncoder().encode(d.text).length,
    user: d.ref?.startsWith('U') ?? false,
    usedBy: c.assignments.filter((a) => a.documentId === id && isCurrent(a) && isEffective(a)).map(workerRefOf),
  };
}
