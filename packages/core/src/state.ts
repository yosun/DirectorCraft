import { canonicalJson, hashValue } from './canonical';
import type { Registry } from './registry';
import type {
  CommandPayload,
  Edge,
  Entity,
  Job,
  JournalEvent,
  OutcomeState,
} from './schema';

export interface CommandRecord {
  readonly commandId: string;
  /** Canonical JSON of the resolved payload (idempotency key). */
  readonly canonical: string;
  readonly payload?: CommandPayload;
  readonly actor: string;
  readonly origin?: string;
  readonly outcome?: { state: OutcomeState; source: string; reason?: string };
  readonly jobIds: readonly string[];
  readonly rejected?: { code: string; reason: string; issues?: string[]; domain?: string; capability?: string };
  readonly undoneBy?: string;
}

export interface ObservationRecord {
  readonly seq: number;
  readonly status: 'applied' | 'stale';
  readonly linkedCommandId?: string;
  readonly linkedJobId?: string;
}

/**
 * Bookkeeping that is not authored state: idempotency table, observation dedup.
 *
 * G-RTS-55: the four maps (and `CoreState.jobs`) are updated IN PLACE by the live core and by replay, so one accepted command costs
 * O(1) instead of a copy of every earlier command. Each change still returns a new `CoreState` and a new `Ledger` object, so identity
 * checks on the state still see every change. A reader must treat a map as "current content", not as a frozen snapshot: do not keep
 * an old `state.ledger.commands` and expect it to stay as it was. The pure `reduce(registry, s, e)` (no `tx`) still copies and leaves
 * its input untouched.
 */
export interface Ledger {
  readonly commands: Readonly<Record<string, CommandRecord>>;
  readonly undos: Readonly<Record<string, string>>;
  readonly observations: Readonly<Record<string, ObservationRecord>>;
  readonly lastSeq: Readonly<Record<string, number>>;
}

export interface CoreState {
  readonly entities: Readonly<Record<string, Entity>>;
  readonly edges: Readonly<Record<string, Edge>>;
  /** Opaque per-domain state, owned by each domain's pure reducer. */
  readonly domain: Readonly<Record<string, unknown>>;
  readonly jobs: Readonly<Record<string, Job>>;
  readonly ledger: Ledger;
}

export const LEGAL_JOB_TRANSITIONS: Record<OutcomeState, readonly OutcomeState[]> = {
  requested: ['requested', 'running', 'confirmed', 'failed', 'unresolved'],
  running: ['running', 'confirmed', 'failed', 'unresolved'],
  unresolved: ['unresolved', 'running', 'confirmed', 'failed'],
  confirmed: ['confirmed'],
  failed: ['failed'],
};

export function initialState(registry: Registry): CoreState {
  const entities: Record<string, Entity> = {};
  const edges: Record<string, Edge> = {};
  const domain: Record<string, unknown> = {};
  for (const r of registry.registrations) {
    domain[r.domain] = r.initialState ? r.initialState() : {};
    for (const e of r.entities ?? []) {
      if (entities[e.id]) throw new Error(`duplicate seed entity "${e.id}"`);
      if (!registry.archetype(r.domain, e.archetype)) throw new Error(`seed entity "${e.id}": unknown archetype "${e.archetype}"`);
      entities[e.id] = { id: e.id, archetype: e.archetype, domain: r.domain, label: e.label, props: { ...(e.props ?? {}) } };
    }
    for (const rel of r.relationships ?? []) for (const edge of rel.seed ?? []) edges[edge.id] = edge;
  }
  for (const edge of Object.values(edges)) {
    if (!entities[edge.from] || !entities[edge.to]) throw new Error(`seed edge "${edge.id}": endpoint missing`);
  }
  return { entities, edges, domain, jobs: {}, ledger: { commands: {}, undos: {}, observations: {}, lastSeq: {} } };
}

/** Command outcome derived from its jobs (any failed > any unresolved > all confirmed > any progress > requested). */
function aggregate(jobs: readonly Job[]): OutcomeState {
  if (jobs.some((j) => j.state === 'failed')) return 'failed';
  if (jobs.some((j) => j.state === 'unresolved')) return 'unresolved';
  if (jobs.every((j) => j.state === 'confirmed')) return 'confirmed';
  if (jobs.some((j) => j.state === 'running' || j.state === 'confirmed')) return 'running';
  return 'requested';
}

/**
 * Write context for in-place ledger updates. Pass one to `reduce` only when nothing else holds the maps of the state you pass in
 * (a fresh `initialState`, or the live core's own state). `log` collects what each write replaced so the live core can undo a failed
 * atomic batch; `null` means "do not record".
 */
export interface LedgerTx {
  log: Array<[Record<string, unknown>, string, boolean, unknown]> | null;
}
export const createLedgerTx = (): LedgerTx => ({ log: null });

/** Undo every in-place write recorded in `tx.log` (newest first) and stop recording. */
export function rollbackLedger(tx: LedgerTx): void {
  const log = tx.log;
  tx.log = null;
  if (!log) return;
  for (let i = log.length - 1; i >= 0; i--) {
    const [map, k, had, prev] = log[i]!;
    if (had) writeOwn(map, k, prev);
    else delete map[k];
  }
}

/** `__proto__` is a legal id (hostile journals); a plain assignment would set the prototype instead of a property. */
function writeOwn(map: Record<string, unknown>, k: string, v: unknown): void {
  if (k === '__proto__') Object.defineProperty(map, k, { value: v, enumerable: true, writable: true, configurable: true });
  else map[k] = v;
}

/** `{...map, [k]: v}`, or, with a `tx`, the same map updated in place. */
function setIn<T>(tx: LedgerTx | undefined, map: Readonly<Record<string, T>>, k: string, v: T): Record<string, T> {
  if (!tx) return { ...map, [k]: v };
  const m = map as Record<string, T>;
  tx.log?.push([m, k, Object.hasOwn(m, k), Object.hasOwn(m, k) ? m[k] : undefined]);
  writeOwn(m, k, v);
  return m;
}

function withCommand(s: CoreState, id: string, patch: Partial<CommandRecord>, tx?: LedgerTx): CoreState {
  const prev = own(s.ledger.commands, id);
  if (!prev) return s;
  return { ...s, ledger: { ...s.ledger, commands: setIn(tx, s.ledger.commands, id, { ...prev, ...patch }) } };
}

function recomputeOutcome(s: CoreState, commandId: string, tx?: LedgerTx): CoreState {
  const rec = own(s.ledger.commands, commandId);
  if (!rec || !rec.outcome || rec.jobIds.length === 0) return s;
  const state = aggregate(rec.jobIds.map((j) => s.jobs[j]!).filter(Boolean));
  const reason = rec.jobIds.map((j) => s.jobs[j]?.reason).find((r) => !!r);
  return withCommand(s, commandId, { outcome: { ...rec.outcome, state, ...(reason ? { reason } : {}) } }, tx);
}

/**
 * Reducer: (state, journal event) -> state. Never reads clock, randomness or I/O.
 * Without `tx` it is pure: the input state is never modified. With a `tx` the ledger maps and `jobs` are updated in place (see `Ledger`).
 */
export function reduce(registry: Registry, s: CoreState, e: JournalEvent, tx?: LedgerTx): CoreState {
  switch (e.kind) {
    case 'entity.created':
      return { ...s, entities: { ...s.entities, [e.entity.id]: e.entity } };
    case 'entity.updated': {
      const prev = own(s.entities, e.entityId);
      if (!prev) return s;
      return { ...s, entities: { ...s.entities, [e.entityId]: { ...prev, props: { ...prev.props, ...e.props } } } };
    }
    case 'entity.removed': {
      const { [e.entityId]: _gone, ...rest } = s.entities;
      const edges = Object.fromEntries(Object.entries(s.edges).filter(([, x]) => x.from !== e.entityId && x.to !== e.entityId));
      return { ...s, entities: rest, edges };
    }
    case 'edge.added':
      return { ...s, edges: { ...s.edges, [e.edge.id]: e.edge } };
    case 'edge.removed': {
      const { [e.edgeId]: _gone, ...rest } = s.edges;
      return { ...s, edges: rest };
    }
    case 'domain': {
      const reg = registry.byDomain.get(e.domain);
      if (!reg?.reduce) return s;
      const commandId = e.cause?.commandId;
      const next = reg.reduce(s.domain[e.domain], { type: e.type, payload: e.payload, ...(commandId ? { commandId } : {}) });
      return { ...s, domain: { ...s.domain, [e.domain]: next } };
    }
    case 'job.submitted': {
      const jobs = setIn(tx, s.jobs, e.job.jobId, e.job);
      const prev = own(s.ledger.commands, e.job.commandId);
      let next: CoreState = { ...s, jobs };
      if (prev) next = withCommand(next, prev.commandId, { jobIds: [...prev.jobIds, e.job.jobId] }, tx);
      return recomputeOutcome(next, e.job.commandId, tx);
    }
    case 'job.updated': {
      const prev = own(s.jobs, e.jobId);
      if (!prev) return s;
      const job: Job = { ...prev, state: e.state, ...(e.reason !== undefined ? { reason: e.reason } : {}) };
      return recomputeOutcome({ ...s, jobs: setIn(tx, s.jobs, e.jobId, job) }, prev.commandId, tx);
    }
    case 'command.accepted': {
      const rec: CommandRecord = {
        commandId: e.commandId,
        // Journal v3 does not store the canonical string; `payload` is its parsed form and canonicalJson is idempotent on it.
        canonical: e.canonical ?? canonicalJson(e.payload),
        payload: e.payload,
        actor: e.actor,
        ...(e.origin ? { origin: e.origin } : {}),
        outcome: e.outcome,
        jobIds: [],
      };
      return { ...s, ledger: { ...s.ledger, commands: setIn(tx, s.ledger.commands, e.commandId, rec) } };
    }
    case 'command.rejected': {
      // A payload mismatch on a reused id must not overwrite the original record.
      if (e.rejection.code === 'payload_mismatch') return s;
      const rec: CommandRecord = {
        commandId: e.rejection.commandId,
        canonical: e.canonical ?? '',
        actor: e.actor,
        ...(e.origin ? { origin: e.origin } : {}),
        jobIds: [],
        rejected: { code: e.rejection.code, reason: e.rejection.reason, ...(e.rejection.issues ? { issues: e.rejection.issues } : {}), ...(e.rejection.capability ? { domain: e.rejection.domain, capability: e.rejection.capability } : {}) },
      };
      return { ...s, ledger: { ...s.ledger, commands: setIn(tx, s.ledger.commands, e.rejection.commandId, rec) } };
    }
    case 'command.outcome':
      return withCommand(s, e.commandId, { outcome: { state: e.state, source: e.source, ...(e.reason ? { reason: e.reason } : {}) } }, tx);
    case 'command.undone': {
      const next = withCommand(s, e.targetCommandId, { undoneBy: e.commandId }, tx);
      return { ...next, ledger: { ...next.ledger, undos: setIn(tx, next.ledger.undos, e.commandId, e.targetCommandId) } };
    }
    case 'observation.applied': {
      const o = e.observation;
      const key = `${o.source}|${o.eventId}`;
      let next: CoreState = {
        ...s,
        ledger: {
          ...s.ledger,
          observations: setIn(tx, s.ledger.observations, key, {
            seq: o.seq,
            status: 'applied',
            ...(e.linkedCommandId ? { linkedCommandId: e.linkedCommandId } : {}),
            ...(e.linkedJobId ? { linkedJobId: e.linkedJobId } : {}),
          }),
          lastSeq: setIn(tx, s.ledger.lastSeq, o.source, Math.max(own(s.ledger.lastSeq, o.source) ?? -1, o.seq)),
        },
      };
      const job = e.linkedJobId ? own(next.jobs, e.linkedJobId) : undefined;
      if (job) next = { ...next, jobs: setIn(tx, next.jobs, job.jobId, { ...job, observationKeys: [...job.observationKeys, key] }) };
      return next;
    }
    case 'observation.stale': {
      const o = e.observation;
      const key = `${o.source}|${o.eventId}`;
      return { ...s, ledger: { ...s.ledger, observations: setIn(tx, s.ledger.observations, key, { seq: o.seq, status: 'stale' }) } };
    }
  }
}

/** Own-property lookup: ids come from users and journals, so `constructor` or `__proto__` must not find Object.prototype members. */
export const own = <T,>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);

export function foldEvents(registry: Registry, events: readonly JournalEvent[]): CoreState {
  let s = initialState(registry);
  const tx = createLedgerTx(); // `s` is fresh and private to this fold, so in-place ledger writes are safe
  for (const e of events) s = reduce(registry, s, e, tx);
  return s;
}

/** Fingerprint of authored state (entities, edges, domain state, jobs). Unchanged by rejected commands and duplicate observations. */
export const authoredHash = (s: CoreState): string => hashValue({ entities: s.entities, edges: s.edges, domain: s.domain, jobs: s.jobs });
/** Fingerprint of everything including the ledger. Equal after live run and after replay. */
export const fullHash = (s: CoreState): string => hashValue(s);
