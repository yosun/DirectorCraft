import { canonicalJson, cloneJson, deepFreeze } from './canonical';
import type { Clock, IdGenerator } from './clock';
import { Registry } from './registry';
import type { AdapterRegistration, CapabilityRegistration, DomainRegistration, StateView } from './registry';
import {
  CommandInputSchema,
  EffectSchema,
  ObservationSchema,
  observationKey,
  type CommandOutcome,
  type CommandPayload,
  type CommandRejected,
  type Effect,
  type IngestResult,
  type Job,
  type JobRequest,
  type JournalEvent,
  type LifecycleEvent,
  type Observation,
  type OutcomeState,
  type RejectionCode,
} from './schema';
import type { EngineCommit, EngineHandle, EngineHealth, EngineMark, EngineMismatch, EngineRecordKind } from './engine';
import { createMemoryStore, type EventStore } from './store';
import {
  authoredHash,
  createLedgerTx,
  fullHash,
  initialState,
  LEGAL_JOB_TRANSITIONS,
  own,
  reduce,
  rollbackLedger,
  type CommandRecord,
  type CoreState,
} from './state';

export interface Session {
  readonly actor: string;
  /** Grants held by the actor. "*" grants everything. */
  readonly grants: readonly string[];
}

export interface CoreOptions {
  readonly registrations: readonly DomainRegistration[];
  readonly clock: Clock;
  /** Only used by newCommandId(). The core derives every other id from command ids. */
  readonly ids?: IdGenerator;
  readonly store?: EventStore;
  readonly session?: Session;
}

export type DispatchResult =
  | { readonly ok: true; readonly replayed: boolean; readonly outcome: CommandOutcome }
  | { readonly ok: false; readonly replayed: boolean; readonly rejection: CommandRejected };

/** Shown by the host. `failed`: the last journal write failed. `quarantined`: some stored records were set aside on load. */
export interface StorageHealth {
  readonly status: 'ok' | 'quarantined' | 'failed';
  /** Stored records set aside because they could not be read (kept under a separate key). */
  readonly quarantined: number;
  /** Rejections held in memory only because the store was failing. They are lost on reload. */
  readonly unsavedRejections: number;
  /** Plain-language cause of the last failure or block, when there is one. */
  readonly message?: string;
  /** True when the store refuses writes on purpose (newer journal version, or another tab changed the journal). Reloading is the way out. */
  readonly readOnly?: boolean;
  /** Stored events whose domain reducer threw on restore. They stay in the journal and are skipped (F-3). Absent means 0. */
  readonly skipped?: number;
}

/** Plain-language reason carried by a `storage_failed` rejection. */
export const STORAGE_FAILED_REASON = 'Could not save: storage is full or unavailable. Your last change was not applied.';

export interface Stats {
  /** Commands accepted live in this session. Zero after restore/replay. */
  readonly commandsAccepted: number;
  /** Jobs recorded live in this session. Zero after restore/replay (INV-014). */
  readonly jobsSubmitted: number;
  /** adapter.submit calls in this session. Zero after restore/replay (INV-014). */
  readonly adapterCalls: number;
}

/** Read-only test/inspection seam. The surface exposes this as window.__dc. It cannot dispatch. */
export interface Probe {
  state(): CoreState;
  /** Fingerprint of authored state. Unchanged by rejected commands and duplicate observations. */
  hash(): string;
  /** Fingerprint including the ledger. Live == replayed. */
  fullHash(): string;
  journal(): readonly JournalEvent[];
  stats(): Stats;
  outcome(commandId: string): CommandOutcome | undefined;
  jobs(): readonly Job[];
}

export interface Core {
  readonly registry: Registry;
  readonly probe: Probe;
  getState(): CoreState;
  view(): StateView;
  subscribe(fn: () => void): () => void;
  getSession(): Session;
  /** Session is view state, not journaled. */
  setSession(s: Session): void;
  newCommandId(prefix?: string): string;
  dispatch(input: unknown): DispatchResult;
  /** Undo a local blocking edit by a compensating event (R-h). `undoId` is its own idempotency id. */
  undo(undoId: string, targetCommandId: string): DispatchResult;
  /** Apply a verified adapter observation exactly once by (source, eventId) (INV-012). */
  ingest(observation: unknown): IngestResult;
  /** Rebuild state from the store. Submits zero jobs and makes zero adapter calls. Returns the full hash. */
  replay(): string;
  /** Resolves when all async adapter responses issued so far have been processed. */
  settled(): Promise<void>;
  /** Read-only. Subscribers are notified when it may have changed. */
  storageHealth(): StorageHealth;
  /** Driver handle of a domain that registered an `engine` (see engine.ts); undefined for any other domain. */
  engine(domain: string): EngineHandle | undefined;
  /** Health of every registered engine, in registration order. Subscribers are notified when a mismatch is added. */
  engineHealth(): readonly EngineHealth[];
}

export function createCore(opts: CoreOptions): Core {
  const registry = new Registry(opts.registrations);
  const store = opts.store ?? createMemoryStore();
  let session: Session = opts.session ?? { actor: 'operator', grants: ['*'] };
  let state = initialState(registry);
  let seq = 0;
  let idCounter = 0;
  const stats = { commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 };
  const listeners = new Set<() => void>();
  const pending = new Set<Promise<void>>();
  /** G-RTS-55: ledger maps and jobs are updated in place by the live core. `tx.log` is set while an atomic batch is open so it can be undone. */
  const tx = createLedgerTx();

  // ------------------------------------------------------------ engine bookkeeping (read from the journal, never part of state or hashes)
  interface EngineBook {
    readonly marks: Record<EngineRecordKind, Map<number, string>>;
    mismatches: EngineMismatch[];
  }
  const books = new Map<string, EngineBook>();
  for (const r of registry.registrations) if (r.engine) books.set(r.domain, { marks: { sync: new Map(), snapshot: new Map() }, mismatches: [] });
  const engineKind = (domain: string, capability: string): EngineRecordKind | undefined => {
    const e = registry.byDomain.get(domain)?.engine;
    return e && capability === e.sync ? 'sync' : e && capability === e.snapshot ? 'snapshot' : undefined;
  };
  const noteMark = (domain: string, kind: EngineRecordKind, tick: number, hash: string): void => void books.get(domain)?.marks[kind].set(tick, hash);

  // ------------------------------------------------------------ restore (no adapters, no jobs)
  /** Events a domain reducer could not apply on the last restore (schema-valid but unreadable by the domain). Kept in the journal, skipped in state. */
  let skipped = 0;
  const restore = (): void => {
    const events = store.load();
    let s = initialState(registry);
    skipped = 0;
    for (const e of events) {
      try {
        s = reduce(registry, s, e, tx);
      } catch {
        skipped++; // F-3: one bad record must not make the whole domain unloadable
      }
    }
    state = s;
    for (const b of books.values()) {
      b.marks.sync.clear();
      b.marks.snapshot.clear();
      b.mismatches = [];
    }
    if (books.size)
      for (const e of events) {
        if (e.kind !== 'command.accepted') continue;
        const kind = engineKind(e.payload.domain, e.payload.capability);
        const a = e.payload.args as { tick?: unknown; hash?: unknown } | null;
        if (kind && typeof a?.tick === 'number' && typeof a.hash === 'string') noteMark(e.payload.domain, kind, a.tick, a.hash);
      }
    // Not events.length: quarantined records leave gaps, and a reused seq would be ambiguous.
    seq = events.reduce((m, e) => Math.max(m, e.seq + 1), 0);
  };
  restore();

  const notify = () => listeners.forEach((l) => l());

  // ------------------------------------------------------------ views
  const makeView = (s: CoreState): StateView => ({
    state: s,
    entity: (id) => own(s.entities, id),
    entities: (f) => Object.values(s.entities).filter((e) => (!f?.archetype || e.archetype === f.archetype) && (!f?.domain || e.domain === f.domain)),
    edges: (f) =>
      Object.values(s.edges).filter((e) => (!f?.type || e.type === f.type) && (!f?.from || e.from === f.from) && (!f?.to || e.to === f.to)),
    domainState: <T,>(d: string) => s.domain[d] as T,
    job: (id) => own(s.jobs, id),
  });

  // ------------------------------------------------------------ journal
  type Body = LifecycleEvent | Effect;
  type Cause = { commandId?: string; observationKey?: string };
  /** Events of the unit of work in progress. Written to the store by `atomically`, never one by one. */
  let staged: JournalEvent[] = [];
  let lastWriteError: string | undefined;
  let unsavedRejections = 0;
  const errText = (err: unknown): string => (err as Error)?.message ?? String(err);

  /** Journal v3: `canonical` duplicates `payload` (about 45% of a command event), so it is kept in memory for the reducer and not stored. */
  const forStore = (e: JournalEvent): JournalEvent => {
    if (e.kind !== 'command.accepted' || e.canonical === undefined) return e;
    const { canonical: _derived, ...rest } = e;
    return rest as JournalEvent;
  };

  /**
   * `known` (G-RTS-70): the draft state `validateEffects` already computed for this effect. Entities, edges and domain state are taken from it,
   * so a domain reducer runs once per effect on the live path. Only valid for effects other than job.updated, emitted from the state the
   * draft started from (lifecycle events before them never touch entities, edges or domain state), and with the same cause.
   */
  const emit = (body: Body, cause?: Cause, known?: CoreState): void => {
    const event = { seq: seq++, at: opts.clock.now(), ...(cause ? { cause } : {}), ...body } as JournalEvent;
    staged.push(event);
    state = known ? { ...state, entities: known.entities, edges: known.edges, domain: known.domain } : reduce(registry, state, event, tx);
  };

  /**
   * Run `fn` (which emits events), then commit all its events with ONE store.appendBatch.
   * If the store throws, state and seq are rolled back, so nothing of this unit of work is recorded (A2-2).
   * Errors thrown by `fn` itself also roll back and propagate.
   */
  const atomically = (fn: () => void): { ok: true } | { ok: false; error: string } => {
    const state0 = state;
    const seq0 = seq;
    staged = [];
    tx.log = [];
    try {
      fn();
    } catch (err) {
      rollbackLedger(tx);
      state = state0;
      seq = seq0;
      staged = [];
      throw err;
    }
    const batch = staged;
    staged = [];
    if (batch.length === 0) {
      tx.log = null;
      return { ok: true };
    }
    try {
      store.appendBatch(batch.map(forStore));
      tx.log = null;
      lastWriteError = undefined;
      return { ok: true };
    } catch (err) {
      rollbackLedger(tx);
      state = state0;
      seq = seq0;
      lastWriteError = errText(err);
      return { ok: false, error: lastWriteError };
    }
  };

  /**
   * Journal an event that only touches the ledger (a rejection, a stale observation).
   * If the store fails, keep it in memory so the UI can still show it, flag it, and never throw.
   * The in-memory event does not consume a seq, so a later stored event cannot collide with it.
   */
  const journalLedgerOnly = (body: Body, cause?: Cause): void => {
    const r = atomically(() => emit(body, cause));
    if (r.ok) return;
    const event = { seq, at: opts.clock.now(), ...(cause ? { cause } : {}), ...body } as JournalEvent;
    state = reduce(registry, state, event, tx);
    unsavedRejections++;
  };

  // ------------------------------------------------------------ effect validation (draft fold, nothing journaled)
  /** Returns an error string if any effect is invalid against the evolving draft state. */
  type Validated = { effects: Effect[]; after: Array<CoreState | undefined> };
  const validateEffects = (effects: readonly unknown[], domain: string, cause?: Cause): Validated | { error: string } => {
    let draft = state;
    const out: Effect[] = [];
    /** Draft state after each effect, handed to `emit` so the reducer is not run a second time. Undefined for job.updated. */
    const after: Array<CoreState | undefined> = [];
    const draftEvent = (e: Effect): JournalEvent => ({ seq: 0, at: 0, ...(cause ? { cause } : {}), ...e }) as JournalEvent;
    for (const raw of effects) {
      const p = EffectSchema.safeParse(raw);
      if (!p.success) return { error: `malformed effect: ${p.error.issues.map((i) => i.message).join('; ')}` };
      const e = p.data;
      const view = makeView(draft);
      switch (e.kind) {
        case 'entity.created': {
          if (own(draft.entities, e.entity.id)) return { error: `entity "${e.entity.id}" already exists` };
          if (!registry.archetype(e.entity.domain, e.entity.archetype)) return { error: `unknown archetype "${e.entity.archetype}"` };
          break;
        }
        case 'entity.updated':
        case 'entity.removed':
          if (!own(draft.entities, e.entityId)) return { error: `unknown entity "${e.entityId}"` };
          break;
        case 'edge.added': {
          const a = own(draft.entities, e.edge.from);
          const b = own(draft.entities, e.edge.to);
          if (!a || !b) return { error: `edge "${e.edge.id}": endpoint missing` };
          if (own(draft.edges, e.edge.id)) return { error: `edge "${e.edge.id}" already exists` };
          const rel = registry.relationship(a.domain, e.edge.type);
          if (!rel) return { error: `unregistered relationship type "${e.edge.type}"` };
          if (rel.from && !rel.from.includes(a.archetype)) return { error: `relationship "${rel.type}": "${a.archetype}" cannot be a source` };
          if (rel.to && !rel.to.includes(b.archetype)) return { error: `relationship "${rel.type}": "${b.archetype}" cannot be a destination` };
          const v = rel.validate?.(e.edge, view);
          if (typeof v === 'string') return { error: `relationship "${rel.type}": ${v}` };
          break;
        }
        case 'edge.removed':
          if (!own(draft.edges, e.edgeId)) return { error: `unknown edge "${e.edgeId}"` };
          break;
        case 'job.updated': {
          const j = own(draft.jobs, e.jobId);
          if (!j) return { error: `unknown job "${e.jobId}"` };
          if (!LEGAL_JOB_TRANSITIONS[j.state].includes(e.state)) return { error: `illegal job transition ${j.state} -> ${e.state}` };
          break;
        }
        case 'domain': {
          const reg = registry.domainEvent(e.domain, e.type);
          if (!reg) return { error: `unregistered domain event "${e.domain}/${e.type}"` };
          if (e.domain !== domain && !registry.byDomain.has(e.domain)) return { error: `unknown domain "${e.domain}"` };
          const pp = reg.schema.safeParse(e.payload);
          if (!pp.success) return { error: `domain event "${e.type}" payload: ${pp.error.issues.map((i) => i.message).join('; ')}` };
          out.push({ ...e, payload: pp.data });
          draft = reduce(registry, draft, draftEvent({ ...e, payload: pp.data }));
          after.push(draft);
          continue;
        }
      }
      out.push(e);
      if (e.kind === 'job.updated') {
        // Later validation reads only entities, edges, domain state and jobs, so the draft skips the ledger (O(commands) to copy).
        const j = own(draft.jobs, e.jobId)!;
        draft = { ...draft, jobs: { ...draft.jobs, [e.jobId]: { ...j, state: e.state, ...(e.reason !== undefined ? { reason: e.reason } : {}) } } };
        after.push(undefined);
        continue;
      }
      draft = reduce(registry, draft, draftEvent(e));
      after.push(draft);
    }
    return { effects: out, after };
  };

  // ------------------------------------------------------------ results
  const outcomeOf = (rec: CommandRecord): CommandOutcome => ({
    commandId: rec.commandId,
    state: rec.outcome?.state ?? 'requested',
    source: rec.outcome?.source ?? 'Local simulator',
    ...(rec.outcome?.reason ? { reason: rec.outcome.reason } : {}),
    jobIds: [...rec.jobIds],
  });

  const recordedResult = (rec: CommandRecord): DispatchResult =>
    rec.rejected
      ? { ok: false, replayed: true, rejection: { commandId: rec.commandId, code: rec.rejected.code as RejectionCode, reason: rec.rejected.reason, ...(rec.rejected.issues ? { issues: rec.rejected.issues } : {}), ...(rec.rejected.capability ? { domain: rec.rejected.domain, capability: rec.rejected.capability } : {}) } }
      : { ok: true, replayed: true, outcome: outcomeOf(rec) };

  /** Capability of the command being dispatched, stamped on its rejection record (D1). */
  let asked: { domain: string; capability: string; origin?: string } | undefined;

  /** Journal a rejection. Changes ledger only: authored state, jobs and adapters are untouched. */
  const reject = (commandId: string, canonical: string | undefined, code: RejectionCode, reason: string, issues?: string[]): DispatchResult => {
    const rejection: CommandRejected = { commandId, code, reason, ...(issues?.length ? { issues } : {}), ...(asked ? { domain: asked.domain, capability: asked.capability } : {}) };
    journalLedgerOnly({ kind: 'command.rejected', rejection, ...(canonical !== undefined ? { canonical } : {}), actor: session.actor, ...(asked?.origin === 'system' ? { origin: 'system' } : {}) });
    notify();
    return { ok: false, replayed: false, rejection };
  };

  /** A store that refuses writes on purpose says why (F-8); a failing setItem is reported as full or unavailable. */
  const storageFailedReason = (): string => {
    const why = store.health?.().blocked;
    return why ? `Could not save: ${why}. Your last change was not applied.` : STORAGE_FAILED_REASON;
  };

  /** The store refused the write. Nothing is recorded for this id (not even in memory), so the user can retry it. */
  const storageFailed = (commandId: string): DispatchResult => {
    notify();
    return { ok: false, replayed: false, rejection: { commandId, code: 'storage_failed', reason: storageFailedReason(), ...(asked ? { domain: asked.domain, capability: asked.capability } : {}) } };
  };

  const authorize = (cap: CapabilityRegistration): string | null => {
    for (const g of cap.requires ?? []) if (!session.grants.includes('*') && !session.grants.includes(g)) return `actor "${session.actor}" lacks grant "${g}"`;
    return null;
  };

  // ------------------------------------------------------------ dispatch
  const dispatch = (raw: unknown): DispatchResult => {
    asked = undefined;
    const parsed = CommandInputSchema.safeParse(raw);
    if (!parsed.success) {
      const id = typeof (raw as { commandId?: unknown })?.commandId === 'string' ? (raw as { commandId: string }).commandId : '';
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`);
      // No usable id: nothing to key a record on. Report without journaling.
      if (!id) return { ok: false, replayed: false, rejection: { commandId: '', code: 'invalid_envelope', reason: 'invalid command envelope', issues } };
      return reject(id, undefined, 'invalid_envelope', 'invalid command envelope', issues);
    }
    const input = parsed.data;
    asked = { domain: input.domain, capability: input.capability, ...(input.origin ? { origin: input.origin } : {}) };
    const commandId = input.commandId;
    const entityIds = [...new Set(input.entityIds)].sort();
    const cap = registry.capability(input.domain, input.capability);

    // --- resolve: validate target and args, build the canonical payload
    let resolveError: { code: RejectionCode; reason: string; issues?: string[] } | undefined;
    let target: CommandPayload['target'];
    // Missing args are treated as {} so click/typed/sdk callers that omit them produce equal payloads.
    let args: unknown = input.args ?? {};
    if (!cap) {
      resolveError = { code: 'unknown_capability', reason: `unknown capability "${input.domain}/${input.capability}"` };
    } else {
      const accepted = cap.acceptedTargets ?? [];
      if (accepted.length === 0) {
        if (input.target) resolveError = { code: 'invalid_target', reason: `"${cap.label}" takes no target` };
      } else if (!input.target) {
        if (!cap.targetOptional) resolveError = { code: 'invalid_target', reason: `"${cap.label}" needs a target (${accepted.join(' | ')})` };
      } else if (!accepted.includes(input.target.type)) {
        resolveError = { code: 'invalid_target', reason: `target type "${input.target.type}" not accepted by "${cap.label}" (accepts ${accepted.join(' | ')})` };
      } else {
        const tt = registry.targetType(input.domain, input.target.type)!;
        const tp = tt.schema.safeParse(input.target);
        if (!tp.success) resolveError = { code: 'invalid_target', reason: `invalid ${input.target.type} target`, issues: tp.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`) };
        else target = tp.data as CommandPayload['target'];
      }
      if (!resolveError) {
        const ap = cap.argsSchema.safeParse(args);
        if (!ap.success) resolveError = { code: 'invalid_args', reason: `invalid arguments for "${cap.label}"`, issues: ap.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`) };
        else {
          args = ap.data;
          if (cap.resolveArgs) {
            const prior = own(state.ledger.commands, input.commandId)?.payload?.args;
            // A repeated id keeps the args captured the first time (INV-011); a new id resolves against current state.
            let resolved: unknown;
            try {
              resolved = prior && typeof prior === 'object' ? { ...(prior as object), ...(ap.data as object) } : cap.resolveArgs({ args: ap.data, entityIds, view: makeView(state) });
            } catch (err) {
              // An unknown entity falls through to the eligibility check below, which names it; any other throw is a plain rejection.
              if (entityIds.every((id) => own(state.entities, id))) resolveError = { code: 'invalid_args', reason: `could not resolve arguments for "${cap.label}": ${(err as Error)?.message ?? String(err)}` };
            }
            if (!resolveError && resolved !== undefined) {
              const rp = cap.argsSchema.safeParse(resolved);
              if (rp.success) args = rp.data;
            }
          }
        }
      }
    }
    const payloadDraft = {
      domain: input.domain,
      capability: input.capability,
      entityIds,
      ...(target ? { target } : input.target && resolveError ? { target: input.target } : {}),
      args,
      ...(input.shotTime !== undefined ? { shotTime: input.shotTime } : {}),
      ...(input.tick !== undefined ? { tick: input.tick } : {}),
    };
    let canonical: string;
    try {
      canonical = canonicalJson(payloadDraft);
    } catch (err) {
      return reject(commandId, undefined, 'invalid_args', `payload is not canonical JSON: ${(err as Error).message}`);
    }

    // --- idempotency (INV-011): before eligibility, so replays are not affected by later state
    const existing = own(state.ledger.commands, commandId);
    if (existing) {
      if (existing.canonical === canonical) return recordedResult(existing);
      return reject(commandId, canonical, 'payload_mismatch', `command id "${commandId}" was already used with a different payload`);
    }
    if (resolveError || !cap) return reject(commandId, canonical, resolveError!.code, resolveError!.reason, resolveError!.issues);

    // --- authorization before anything else (INV-013)
    const denied = authorize(cap);
    if (denied) return reject(commandId, canonical, 'unauthorized', denied);

    // --- eligibility: whole group rejected before any effect (INV-004)
    const view = makeView(state);
    const sel = cap.selection;
    for (const id of entityIds) if (!own(state.entities, id)) return reject(commandId, canonical, 'ineligible', `unknown entity "${id}"`);
    if (sel) {
      if (sel.min !== undefined && entityIds.length < sel.min) return reject(commandId, canonical, 'ineligible', `"${cap.label}" needs at least ${sel.min} selected, got ${entityIds.length}`);
      if (sel.max !== undefined && entityIds.length > sel.max) return reject(commandId, canonical, 'ineligible', `"${cap.label}" accepts at most ${sel.max} selected, got ${entityIds.length}`);
      for (const id of entityIds) {
        const ent = own(state.entities, id)!;
        if (sel.archetypes && !sel.archetypes.includes(ent.archetype)) return reject(commandId, canonical, 'ineligible', `"${ent.label ?? id}" (${ent.archetype}) cannot take "${cap.label}"`);
        const r = sel.each?.(ent, view);
        if (typeof r === 'string') return reject(commandId, canonical, 'ineligible', r);
      }
    }
    const payload = deepFreeze(cloneJson(JSON.parse(canonical))) as CommandPayload;
    const checkCtx = { command: payload, args, view, actor: session.actor };
    for (const pre of cap.prerequisites ?? []) {
      const r = pre.check(checkCtx);
      if (typeof r === 'string') return reject(commandId, canonical, 'prerequisite_failed', r);
    }
    // Prerequisites of what this command creates (G-RTS-54), then the command card's disabled reason (G-RTS-52): same code, same sentence the surface shows.
    for (const a of registry.createdArchetypes(input.domain, input.capability)) {
      let unmet: string | null;
      try {
        unmet = registry.unmetPrerequisite(input.domain, a.id, checkCtx);
      } catch (err) {
        return reject(commandId, canonical, 'prerequisite_failed', `could not check what "${a.name}" needs: ${errText(err)}`);
      }
      if (unmet) return reject(commandId, canonical, 'prerequisite_failed', unmet);
    }
    if (cap.commandCard?.disabledReason) {
      let off: true | string;
      try {
        off = cap.commandCard.disabledReason({ view, entityIds, actor: session.actor });
      } catch (err) {
        return reject(commandId, canonical, 'prerequisite_failed', `could not check "${cap.label}": ${errText(err)}`);
      }
      if (typeof off === 'string') return reject(commandId, canonical, 'prerequisite_failed', off);
    }

    // --- execute (pure) and validate effects against a draft before journaling anything
    let result;
    try {
      result = cap.execute({ ...checkCtx, commandId, now: opts.clock.now(), derive: (s) => `${commandId}:${s}` });
    } catch (err) {
      return reject(commandId, canonical, 'invalid_effect', `executor threw: ${(err as Error).message}`);
    }
    const v = validateEffects(result.effects ?? [], input.domain, { commandId });
    if ('error' in v) return reject(commandId, canonical, 'invalid_effect', v.error);
    const jobs: JobRequest[] = [...(result.jobs ?? [])];
    for (const j of jobs) if (!registry.adapter(input.domain, j.adapter)) return reject(commandId, canonical, 'invalid_effect', `unknown adapter "${j.adapter}"`);

    // --- commit
    const cause = { commandId };
    const label = cap.source ?? (jobs[0] ? registry.adapter(input.domain, jobs[0].adapter)!.label : 'Local simulator');
    const base = jobs.length ? { state: 'requested' as OutcomeState } : (result.outcome ?? { state: 'confirmed' as OutcomeState });
    const submitted: Job[] = [];
    const written = atomically(() => {
      emit({ kind: 'command.accepted', commandId, payload, canonical, actor: session.actor, ...(input.origin ? { origin: input.origin } : {}), outcome: { state: base.state, source: label, ...('reason' in base && base.reason ? { reason: base.reason } : {}) } }, cause);
      v.effects.forEach((e, i) => emit(e, cause, v.after[i]));
      jobs.forEach((j, i) => {
        const ad = registry.adapter(input.domain, j.adapter)!;
        const job: Job = { jobId: `${commandId}#job${i}`, commandId, adapter: j.adapter, operation: j.operation, input: j.input === undefined ? null : cloneJson(j.input), state: 'requested', source: ad.label, observationKeys: [] };
        emit({ kind: 'job.submitted', job }, cause);
        submitted.push(job);
      });
    });
    if (!written.ok) return storageFailed(commandId);
    stats.commandsAccepted++;
    stats.jobsSubmitted += submitted.length;
    notify();
    // --- external work: live dispatch only, after commit and authorization
    for (const job of submitted) runJob(input.domain, job);
    return { ok: true, replayed: false, outcome: outcomeOf(state.ledger.commands[commandId]!) };
  };

  // ------------------------------------------------------------ adapters / jobs
  const applyJobEffects = (effects: Effect[], cause: { commandId?: string; observationKey?: string }) => {
    const v = validateEffects(effects, '', cause);
    if ('error' in v) return v.error;
    const r = atomically(() => v.effects.forEach((e, i) => emit(e, cause, v.after[i])));
    return r.ok ? null : `storage_failed: ${r.error}`;
  };

  const handleAdapterResponse = (domain: string, job: Job, resp: Awaited<ReturnType<AdapterRegistration['submit']>>) => {
    if (!resp) return;
    const cause = { commandId: job.commandId };
    if (resp.state) applyJobEffects([{ kind: 'job.updated', jobId: job.jobId, state: resp.state, ...(resp.reason ? { reason: resp.reason } : {}) }], cause);
    for (const o of resp.observations ?? []) ingest({ ...o, linkedJobId: o.linkedJobId ?? job.jobId });
    notify();
  };

  const runJob = (domain: string, job: Job): void => {
    const ad = registry.adapter(domain, job.adapter)!;
    stats.adapterCalls++;
    const fail = (err: unknown) => {
      applyJobEffects([{ kind: 'job.updated', jobId: job.jobId, state: 'unresolved', reason: `adapter error: ${(err as Error)?.message ?? String(err)}` }], { commandId: job.commandId });
      notify();
    };
    try {
      const r = ad.submit(deepFreeze(cloneJson(job)));
      if (r && typeof (r as Promise<unknown>).then === 'function') {
        const p: Promise<void> = (r as Promise<Awaited<ReturnType<AdapterRegistration['submit']>>>).then((x) => handleAdapterResponse(domain, job, x), fail).finally(() => pending.delete(p));
        pending.add(p);
      } else handleAdapterResponse(domain, job, r as Awaited<ReturnType<AdapterRegistration['submit']>>);
    } catch (err) {
      fail(err);
    }
  };

  // ------------------------------------------------------------ observations
  const ingest = (raw: unknown): IngestResult => {
    const p = ObservationSchema.safeParse(raw);
    if (!p.success) return { status: 'invalid', key: '', reason: p.error.issues.map((i) => i.message).join('; ') };
    const obs: Observation = p.data;
    const key = observationKey(obs);
    const domainReg = registry.registrations.find((r) => (r.adapters ?? []).some((a) => a.id === obs.source));
    if (!domainReg) return { status: 'unverified_source', key, reason: `no registered adapter "${obs.source}"` };
    if (own(state.ledger.observations, key)) return { status: 'duplicate', key };
    const kind = registry.observationKind(domainReg.domain, obs.kind);
    if (!kind) return { status: 'unknown_kind', key, reason: `unregistered observation kind "${obs.kind}"` };
    const pp = kind.schema.safeParse(obs.payload);
    if (!pp.success) return { status: 'invalid', key, reason: pp.error.issues.map((i) => i.message).join('; ') };

    const last = own(state.ledger.lastSeq, obs.source);
    if (last !== undefined && obs.seq <= last) {
      journalLedgerOnly({ kind: 'observation.stale', observation: obs }, { observationKey: key });
      notify();
      return { status: 'stale', key, reason: `seq ${obs.seq} <= last applied ${last}` };
    }
    const linkedJob = obs.linkedJobId ? own(state.jobs, obs.linkedJobId) : undefined;
    const linkedCommandId = linkedJob?.commandId ?? (obs.linkedCommandId && own(state.ledger.commands, obs.linkedCommandId) ? obs.linkedCommandId : undefined);
    let effects: readonly Effect[];
    try {
      // The projector sees only links that resolve; unknown ids are dropped.
      const { linkedJobId: _j, linkedCommandId: _c, ...bare } = obs;
      const resolved: Observation = { ...bare, ...(linkedJob ? { linkedJobId: linkedJob.jobId } : {}), ...(linkedCommandId ? { linkedCommandId } : {}) };
      effects = kind.project(resolved, pp.data, makeView(state));
    } catch (err) {
      return { status: 'invalid', key, reason: `projector threw: ${(err as Error).message}` };
    }
    const v = validateEffects(effects, domainReg.domain, { observationKey: key, ...(linkedCommandId ? { commandId: linkedCommandId } : {}) });
    if ('error' in v) return { status: 'invalid', key, reason: v.error };
    const cause = { observationKey: key, ...(linkedCommandId ? { commandId: linkedCommandId } : {}) };
    const written = atomically(() => {
      emit({ kind: 'observation.applied', observation: obs, ...(linkedCommandId ? { linkedCommandId } : {}), ...(linkedJob ? { linkedJobId: linkedJob.jobId } : {}) }, cause);
      v.effects.forEach((e, i) => emit(e, cause, v.after[i]));
    });
    notify();
    // Not recorded, so the same (source, eventId) can be ingested again once storage works.
    if (!written.ok) return { status: 'storage_failed', key, reason: storageFailedReason() };
    return { status: 'applied', key };
  };

  // ------------------------------------------------------------ undo
  const undo = (undoId: string, targetId: string): DispatchResult => {
    asked = undefined;
    const canonical = canonicalJson({ undo: targetId });
    const existing = own(state.ledger.commands, undoId);
    if (existing) return existing.canonical === canonical ? recordedResult(existing) : reject(undoId, canonical, 'payload_mismatch', `id "${undoId}" already used`);
    const done = own(state.ledger.undos, undoId);
    if (done !== undefined) {
      return done === targetId
        ? { ok: true, replayed: true, outcome: { commandId: undoId, state: 'confirmed', source: 'Operator edit', jobIds: [] } }
        : reject(undoId, canonical, 'payload_mismatch', `undo id "${undoId}" already used for "${done}"`);
    }
    const rec = own(state.ledger.commands, targetId);
    if (!rec || rec.rejected || !rec.payload) return reject(undoId, canonical, 'not_undoable', `no accepted command "${targetId}"`);
    if (rec.undoneBy) return reject(undoId, canonical, 'not_undoable', `"${targetId}" was already undone`);
    if (rec.jobIds.length) return reject(undoId, canonical, 'not_undoable', `"${targetId}" submitted external work and cannot be undone`);
    const cap = registry.capability(rec.payload.domain, rec.payload.capability);
    if (!cap?.undo) return reject(undoId, canonical, 'not_undoable', cap?.undoable === false ? `"${cap.label}" is final: it cannot be undone` : `"${rec.payload.capability}" is not undoable`);
    const denied = authorize(cap);
    if (denied) return reject(undoId, canonical, 'unauthorized', denied);
    let eff: readonly Effect[] | string;
    try {
      eff = cap.undo({ commandId: targetId, command: rec.payload, args: rec.payload.args, view: makeView(state), derive: (s) => `${undoId}:${s}` });
    } catch (err) {
      return reject(undoId, canonical, 'invalid_effect', `undo threw: ${(err as Error).message}`);
    }
    if (typeof eff === 'string') return reject(undoId, canonical, 'not_undoable', eff);
    const v = validateEffects(eff, rec.payload.domain, { commandId: undoId });
    if ('error' in v) return reject(undoId, canonical, 'invalid_effect', v.error);
    const cause = { commandId: undoId };
    const written = atomically(() => {
      emit({ kind: 'command.undone', commandId: undoId, targetCommandId: targetId, actor: session.actor }, cause);
      v.effects.forEach((e, i) => emit(e, cause, v.after[i]));
    });
    if (!written.ok) return storageFailed(undoId);
    notify();
    return { ok: true, replayed: false, outcome: { commandId: undoId, state: 'confirmed', source: 'Operator edit', jobIds: [] } };
  };

  // ------------------------------------------------------------ engine driver handle (G-RTS-50, 51)
  /** Adds a mismatch once per (kind, tick, hash). Returns true when it was new, so callers notify once per call. */
  const flag = (domain: string, m: EngineMismatch): boolean => {
    const b = books.get(domain)!;
    if (b.mismatches.some((x) => x.kind === m.kind && x.tick === m.tick && x.actual === m.actual)) return false;
    b.mismatches = [...b.mismatches, m].slice(-20);
    return true;
  };
  const engineHandle = (domain: string): EngineHandle => {
    const reg = registry.byDomain.get(domain)!.engine!;
    const book = books.get(domain)!;
    let added = false;
    const check = (kind: EngineRecordKind, tick: number, hash: string): 'match' | 'mismatch' | 'unknown' => {
      const recorded = book.marks[kind].get(tick);
      if (recorded === undefined) return 'unknown';
      if (recorded === hash) return 'match';
      added = flag(domain, { kind, tick, recorded, actual: hash }) || added;
      return 'mismatch';
    };
    const settle = <T,>(r: T): T => {
      if (added) notify();
      added = false;
      return r;
    };
    return {
      domain,
      commit: (c: EngineCommit): DispatchResult => {
        const kind: EngineRecordKind = c.kind ?? 'sync';
        const capability = kind === 'sync' ? reg.sync : reg.snapshot;
        const commandId = `engine:${domain}:${kind}:${c.tick}`;
        if (!capability) return { ok: false, replayed: false, rejection: { commandId, code: 'unknown_capability', reason: `domain "${domain}" journals no ${kind}s`, domain } };
        if (check(kind, c.tick, c.hash) === 'mismatch')
          return settle({ ok: false, replayed: false, rejection: { commandId, code: 'payload_mismatch', reason: `the engine state at tick ${c.tick} differs from the journal`, domain, capability } });
        const r = dispatch({ commandId, domain, capability, entityIds: [], args: { tick: c.tick, hash: c.hash, ...(c.data !== undefined ? { data: c.data } : {}) }, tick: c.tick, origin: 'system' });
        if (r.ok && !r.replayed) noteMark(domain, kind, c.tick, c.hash);
        return r;
      },
      verify: (tick, hash) => {
        const s = check('sync', tick, hash);
        const n = check('snapshot', tick, hash);
        return settle(s === 'mismatch' || n === 'mismatch' ? 'mismatch' : s === 'match' || n === 'match' ? 'match' : 'unknown');
      },
      recorded: () =>
        (['sync', 'snapshot'] as const)
          .flatMap((kind) => [...book.marks[kind]].map(([tick, hash]): EngineMark => ({ kind, tick, hash })))
          .sort((a, b) => a.tick - b.tick || (a.kind === 'sync' ? -1 : 1)),
      health: () => {
        const ticks = (k: EngineRecordKind) => [...book.marks[k].keys()];
        const last = (k: EngineRecordKind) => ticks(k).reduce<number | undefined>((m, t) => (m === undefined || t > m ? t : m), undefined);
        const lastSync = last('sync');
        const lastSnapshot = last('snapshot');
        const bad = book.mismatches;
        return {
          domain,
          status: bad.length ? 'mismatch' : 'ok',
          syncs: book.marks.sync.size,
          snapshots: book.marks.snapshot.size,
          ...(lastSync !== undefined ? { lastSyncTick: lastSync } : {}),
          ...(lastSnapshot !== undefined ? { lastSnapshotTick: lastSnapshot } : {}),
          mismatches: [...bad],
          ...(bad.length ? { message: `The simulation no longer matches the saved game at tick ${bad[0]!.tick}. The saved state is kept; replay may differ from what you saw.` } : {}),
        };
      },
    };
  };
  const handles = new Map<string, EngineHandle>();
  for (const d of books.keys()) handles.set(d, engineHandle(d));

  // ------------------------------------------------------------ public instance
  const probe: Probe = {
    state: () => state,
    hash: () => authoredHash(state),
    fullHash: () => fullHash(state),
    journal: () => store.load(),
    stats: () => ({ ...stats }),
    outcome: (id) => {
      const rec = own(state.ledger.commands, id);
      return rec && !rec.rejected ? outcomeOf(rec) : undefined;
    },
    jobs: () => Object.values(state.jobs),
  };

  return {
    registry,
    probe,
    getState: () => state,
    view: () => makeView(state),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    getSession: () => session,
    setSession: (s) => {
      session = s;
      notify();
    },
    newCommandId: (prefix = 'cmd') => {
      for (;;) {
        const id = opts.ids ? opts.ids.next(prefix) : `${prefix}-${++idCounter}`;
        if (!own(state.ledger.commands, id) && !own(state.ledger.undos, id)) return id;
      }
    },
    dispatch,
    undo,
    ingest,
    replay: () => {
      restore();
      notify();
      return fullHash(state);
    },
    settled: async () => {
      while (pending.size) await Promise.all([...pending]);
    },
    engine: (domain) => handles.get(domain),
    engineHealth: () => [...handles.values()].map((h) => h.health()),
    storageHealth: () => {
      const h = store.health?.();
      const quarantined = h?.quarantined ?? 0;
      const message = h?.blocked ?? lastWriteError;
      const status = lastWriteError || h?.blocked ? 'failed' : quarantined > 0 || skipped > 0 ? 'quarantined' : 'ok';
      return { status, quarantined, unsavedRejections, ...(message ? { message } : {}), ...(h?.blocked ? { readOnly: true } : {}), ...(skipped ? { skipped } : {}) };
    },
  };
}
