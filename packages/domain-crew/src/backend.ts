import type { AdapterRegistration, Job } from '@directorcraft/core';
import { ADAPTER_FOR, type BackendId } from './model';
import { extractDetail, extractKeyFact, type DocumentId } from './fixtures';
import { reasons } from './reasons';

// ------------------------------------------------------------------ execution backend contract
export interface ExecutionRequest {
  readonly jobId: string;
  readonly assignmentId: string;
  readonly workerId: string;
  readonly document: { readonly id: DocumentId; readonly title: string; readonly text: string };
}

/** Proof that a live gateway answered with the app's intended credential. Only a live backend may set it. */
export interface LiveIdentity {
  readonly gateway: string;
  readonly credential: string;
}

export type ExecutionResult =
  | { readonly status: 'completed'; readonly detail: string; readonly identity?: LiveIdentity }
  | { readonly status: 'unavailable' | 'unsupported' | 'denied'; readonly reason: string };

export interface ExecutionBackend {
  readonly id: string;
  /** `fake` backends serve contract tests and never produce the Live Kiro label (T-131). */
  readonly kind: 'local-simulator' | 'live-kiro' | 'fake';
  readonly label: string;
  execute(req: ExecutionRequest): ExecutionResult | Promise<ExecutionResult>;
}

/** Result label (INV-013). "Live Kiro" only for a live backend that returned an identifiable result. */
export function resultLabel(backend: ExecutionBackend, result: ExecutionResult): string {
  if (backend.kind === 'live-kiro' && result.status === 'completed' && result.identity) return 'Live Kiro';
  return backend.kind === 'live-kiro' ? 'Live Kiro: not verified' : backend.label;
}

// ------------------------------------------------------------------ backends
/** Deterministic, credential-free. Returns the `Key fact:` line, else the first non-empty line, verbatim (R-f, R-r). No LLM. */
export function createLocalSimulator(): ExecutionBackend {
  return {
    id: 'crew-sim',
    kind: 'local-simulator',
    label: 'Local simulator',
    execute: (req) => {
      const detail = extractDetail(req.document.text);
      return detail ? { status: 'completed', detail } : { status: 'unsupported', reason: `Document ${req.document.title} has no text to read.` };
    },
  };
}

/**
 * Live Kiro adapter stub. The installed gateway API is not verified, so this never calls out and never invents one.
 * Status stays "Live Kiro: not verified" until a real gateway returns an identifiable result.
 */
export function createLiveKiroBackend(): ExecutionBackend {
  return {
    id: 'crew-live',
    kind: 'live-kiro',
    label: 'Live Kiro: not verified',
    execute: () => ({ status: 'unavailable', reason: reasons.liveUnavailable }),
  };
}

/** Contract-test backend. Records calls; can be told to return anything, including an identity (which must still not yield "Live Kiro"). */
export function createFakeBackend(respond?: (req: ExecutionRequest) => ExecutionResult): ExecutionBackend & { readonly calls: ExecutionRequest[] } {
  const calls: ExecutionRequest[] = [];
  return {
    id: 'crew-fake',
    kind: 'fake',
    label: 'Fake backend (contract test)',
    calls,
    execute: (req) => {
      calls.push(req);
      return respond ? respond(req) : { status: 'completed', detail: extractKeyFact(req.document.text) ?? 'Key fact: (none)' };
    },
  };
}

// ------------------------------------------------------------------ adapter
/** Job input written by Run queue. `seq` is resolved at issue time from the ledger so reload never reuses a sequence number. */
export interface RunJobInput {
  readonly backend: BackendId;
  readonly assignmentId: string;
  readonly workerId: string;
  readonly documentId: DocumentId;
  readonly document: ExecutionRequest['document'];
  readonly seq: number;
}

/** Wraps an ExecutionBackend as a core adapter. Called by core on live dispatch only, after authorization. */
export function createBackendAdapter(slot: BackendId, backend: ExecutionBackend): AdapterRegistration {
  const id = ADAPTER_FOR[slot];
  return {
    id,
    label: backend.kind === 'live-kiro' ? 'Live Kiro: not verified' : backend.label,
    submit: async (job: Readonly<Job>) => {
      const input = job.input as RunJobInput;
      const res = await backend.execute({ jobId: job.jobId, assignmentId: input.assignmentId, workerId: input.workerId, document: input.document });
      if (res.status !== 'completed') return { state: res.status === 'unavailable' ? ('unresolved' as const) : ('failed' as const), reason: res.reason };
      return {
        state: 'running' as const,
        observations: [
          {
            source: id,
            eventId: `${job.jobId}:result`,
            seq: input.seq,
            kind: 'crew.result',
            payload: { assignmentId: input.assignmentId, workerId: input.workerId, documentId: input.documentId, title: input.document.title, detail: res.detail, sourceLabel: resultLabel(backend, res) },
          },
        ],
      };
    },
  };
}
