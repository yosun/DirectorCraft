/**
 * Live backend: discovery and operations against a real AWS account through the local bridge (stream LIVE).
 *
 * Modes: Sandbox never touches the bridge. Planning may discover and plan (read-only); it can never apply. Live applies only an approved
 * plan whose hash matches. Replay and reload never reach this file: core submits to adapters only on a live dispatch.
 */
import { z } from 'zod';
import type { AdapterRegistration, Job, Observation } from '@directorcraft/core';
import { RESOURCE_TYPES } from '../ontology';
import type { BackendInfo, ResourceRecord, ResourceTypeDef } from '../world/contract';
import { BridgeError, type BridgeClient } from './client';
import { cloudControlToRecord, planDiscovery, type DiscoveryPlan } from './mapping';
import { LIVE_LABEL_UNVERIFIED, LIVE_LABEL_VERIFIED, LIVE_SRC, createObservationSource, entityIdOfRecord, reconcileScope, type ObservationSource } from './observations';
import type { ApplyResponse, ApplyResult, DiscoverError, OperationStatus, PlanRequest, PlanResponse } from './protocol';
import { getLiveClient, liveStatus, noteAccount, noteDiscovery, noteFailure, noteIdentity, recallPlan, rememberPlan, sessionAccount } from './session';
import { resourceEntityId } from '../world/contract';

export type LiveMode = 'planning' | 'live';

const requireMode = (mode: string, needs: readonly LiveMode[], what: string): void => {
  if (mode === 'sandbox') throw new Error(`Sandbox mode never uses the bridge, so it cannot ${what}. Switch to Planning or Live.`);
  if (!needs.includes(mode as LiveMode)) throw new Error(`${what[0]?.toUpperCase()}${what.slice(1)} needs ${needs.join(' or ')} mode; this is ${mode}.`);
};

export interface DiscoveryResult {
  readonly account: string;
  readonly records: readonly ResourceRecord[];
  /** `resource.discovered` per record, then `resource.reconciled` for every (type, region) that was listed completely. */
  readonly observations: readonly Observation[];
  readonly errors: readonly DiscoverError[];
  /** Types the ontology marks as not listable by Live, with the reason. Never dropped silently. */
  readonly skipped: DiscoveryPlan['skipped'];
  /** Resources of a type the ontology does not define. */
  readonly unmapped: readonly { cfnType: string; region: string; identifier: string }[];
  readonly truncated: readonly { cfnType: string; region: string; reason: string }[];
  /** Human-readable lines for the discovery summary. */
  readonly summary: readonly string[];
}

export interface TrackedOperation {
  readonly token: string;
  readonly entityId?: string;
  readonly jobId?: string;
}
interface Tracked extends TrackedOperation { lastLifecycle?: string; nextPollAt?: number; last?: OperationStatus }

export interface LiveBackendOptions {
  /** The ontology slice to discover. Default: every type in the ontology. */
  readonly types?: readonly ResourceTypeDef[];
  readonly seqStart?: number;
  readonly now?: () => number;
}

export interface LiveBackend {
  readonly info: BackendInfo;
  discover(opts: { mode: LiveMode; regions: readonly string[]; types?: readonly ResourceTypeDef[]; signal?: AbortSignal }): Promise<DiscoveryResult>;
  plan(items: PlanRequest['items'], mode: LiveMode): Promise<PlanResponse>;
  apply(opts: { mode: LiveMode; plan: PlanResponse; items: readonly { id: string; confirmName?: string }[]; confirmCost?: boolean; jobId?: string }): Promise<ApplyResponse>;
  /** Start following an operation the bridge started. */
  watch(token: string, meta?: { entityId?: string; jobId?: string }): void;
  /** Ask once; returns observations to ingest (lifecycle changes, a refreshed record on success). Empty when nothing changed. */
  pollOperation(token: string, signal?: AbortSignal): Promise<Observation[]>;
  /** Poll every followed operation that is due. Failures of one operation do not stop the others. */
  pollAll(): Promise<Observation[]>;
  pending(): readonly TrackedOperation[];
  lastStatus(token: string): OperationStatus | undefined;
}

const cache = new WeakMap<BridgeClient, LiveBackend>();

/** One backend per client, so the adapter and the UI stream share the same followed operations and sequence numbers. */
export function liveBackend(client: BridgeClient, opts: LiveBackendOptions = {}): LiveBackend {
  const hit = cache.get(client);
  if (hit) return hit;
  const made = build(client, opts);
  cache.set(client, made);
  return made;
}

function build(client: BridgeClient, opts: LiveBackendOptions): LiveBackend {
  const obs: ObservationSource = createObservationSource(opts.seqStart);
  const now = opts.now ?? (() => Date.now());
  const tracked = new Map<string, Tracked>();
  const guard = async <T>(p: Promise<T>): Promise<T> => { try { return await p; } catch (e) { noteFailure(e); throw e; } };

  const info: BackendInfo = {
    id: 'live-bridge',
    get label() { return liveStatus().verified ? LIVE_LABEL_VERIFIED : LIVE_LABEL_UNVERIFIED; },
    modes: ['planning', 'live'],
    get verified() { return liveStatus().verified; },
  };

  async function discover({ mode, regions, types = opts.types ?? RESOURCE_TYPES, signal }: Parameters<LiveBackend['discover']>[0]): Promise<DiscoveryResult> {
    requireMode(mode, ['planning', 'live'], 'discover resources');
    const byType = new Map(types.map((t) => [t.cfnType, t] as const));
    const plan = planDiscovery(types);
    const id = await guard(client.identity({ ...(signal ? { signal } : {}) }));
    noteIdentity(id);
    const resp = plan.types.length === 0
      ? { account: sessionAccount() ?? '', resources: [], errors: [], truncated: [] }
      : await guard(client.discover({ regions: [...regions], types: plan.types.map((t) => ({ cfnType: t.cfnType, ...(t.global ? { global: true } : {}) })) }, signal ? { signal } : {}));
    if (plan.types.length > 0) noteDiscovery(resp.account);
    const records: ResourceRecord[] = [];
    const unmapped: { cfnType: string; region: string; identifier: string }[] = [];
    for (const r of resp.resources) {
      const def = byType.get(r.cfnType);
      if (!def) { unmapped.push({ cfnType: r.cfnType, region: r.region, identifier: r.identifier }); continue; }
      records.push(cloudControlToRecord(def, { ...r, account: resp.account }));
    }
    records.sort((a, b) => (entityIdOfRecord(a) < entityIdOfRecord(b) ? -1 : 1));
    // A drift pass may only remove what it listed completely: a type that failed or was cut short is not reconciled.
    const failed = new Set([...resp.errors.filter((e) => e.identifier === undefined).map((e) => `${e.cfnType}|${e.region}`), ...resp.truncated.map((t) => `${t.cfnType}|${t.region}`)]);
    const observations: Observation[] = records.map((r) => obs.discovered(r));
    if (plan.types.length > 0) {
      for (const t of plan.types) {
        for (const region of t.global ? ['global'] : regions) {
          if (failed.has(`${t.cfnType}|${region}`)) continue;
          const seen = records.filter((r) => r.cfnType === t.cfnType && r.region === region).map(entityIdOfRecord);
          observations.push(obs.reconciled(reconcileScope(resp.account, region, t.cfnType), seen));
        }
      }
    }
    const summary = [
      `Discovered ${records.length} resource${records.length === 1 ? '' : 's'} of ${new Set(records.map((r) => r.cfnType)).size} type${new Set(records.map((r) => r.cfnType)).size === 1 ? '' : 's'} in ${regions.length} region${regions.length === 1 ? '' : 's'}.`,
      ...(plan.skipped.length ? [`${plan.skipped.length} type${plan.skipped.length === 1 ? '' : 's'} not discovered: ${plan.skipped.map((s) => `${s.cfnType} (${s.reason})`).join('; ')}`] : []),
      ...(resp.errors.length ? [`${resp.errors.length} error${resp.errors.length === 1 ? '' : 's'}: ${resp.errors.map((e) => `${e.cfnType} in ${e.region}${e.identifier ? ` ${e.identifier}` : ''}: ${e.message}`).join('; ')}`] : []),
      ...(resp.truncated.length ? [`Incomplete: ${resp.truncated.map((t) => `${t.cfnType} in ${t.region} (${t.reason})`).join('; ')}`] : []),
      ...(unmapped.length ? [`${unmapped.length} resource${unmapped.length === 1 ? '' : 's'} of a type the ontology does not define were returned and not shown.`] : []),
    ];
    return { account: resp.account, records, observations, errors: resp.errors, skipped: plan.skipped, unmapped, truncated: resp.truncated, summary };
  }

  async function plan(items: PlanRequest['items'], mode: LiveMode): Promise<PlanResponse> {
    requireMode(mode, ['planning', 'live'], 'plan changes');
    const p = await guard(client.plan({ mode, items: [...items] }));
    rememberPlan(p);
    return p;
  }

  function watch(token: string, meta: { entityId?: string; jobId?: string } = {}): void {
    tracked.set(token, { token, ...(meta.entityId ? { entityId: meta.entityId } : {}), ...(meta.jobId ? { jobId: meta.jobId } : {}) });
  }

  async function apply({ mode, plan: p, items, confirmCost, jobId }: Parameters<LiveBackend['apply']>[0]): Promise<ApplyResponse> {
    requireMode(mode, ['live'], 'apply changes');
    const st = liveStatus();
    if (st.state === 'read-only') throw new BridgeError('read-only', 'The bridge is read-only. Restart it with --allow-write to apply changes.');
    if (!p.applicable) throw new Error('This plan was made for Planning mode and cannot be applied. Plan it again in Live mode.');
    const chosen = items.map((i) => {
      const planned = p.items.find((x) => x.id === i.id);
      if (!planned) throw new Error(`Item "${i.id}" is not part of plan ${p.planHash.slice(0, 8)}.`);
      return { id: i.id, hash: planned.hash, ...(i.confirmName === undefined ? {} : { confirmName: i.confirmName }) };
    });
    const res = await guard(client.apply({ planHash: p.planHash, mode: 'live', ...(confirmCost ? { confirmCost: true } : {}), items: chosen }));
    for (const r of res.results) {
      if (r.status !== 'started' || !r.token) continue;
      const planned = p.items.find((x) => x.id === r.id);
      const account = sessionAccount();
      const entityId = planned?.identifier && account ? resourceEntityId(account, planned.region, planned.cfnType, planned.identifier) : undefined;
      watch(r.token, { ...(entityId ? { entityId } : {}), ...(jobId ? { jobId } : {}) });
    }
    return res;
  }

  async function pollOperation(token: string, signal?: AbortSignal): Promise<Observation[]> {
    const t = tracked.get(token);
    if (!t) return [];
    const st = await guard(client.operation(token, signal ? { signal } : {}));
    t.last = st;
    t.nextPollAt = st.retryAfterMs !== undefined ? now() + st.retryAfterMs : undefined;
    const link = t.jobId ? { linkedJobId: t.jobId } : {};
    const account = sessionAccount();
    const entityId = t.entityId ?? (st.identifier && account ? resourceEntityId(account, st.region, st.cfnType, st.identifier) : undefined);
    const out: Observation[] = [];
    if (!st.terminal) {
      if (entityId && st.lifecycle !== t.lastLifecycle) out.push(obs.lifecycle(entityId, st.lifecycle, link));
      t.lastLifecycle = st.lifecycle;
      return out;
    }
    tracked.delete(token);
    if (st.lifecycle === 'failed') return entityId ? [obs.lifecycle(entityId, 'failed', link)] : [];
    if (st.removed) return entityId ? [obs.lifecycle(entityId, 'deleted', link)] : [];
    // Success: read the resource back so the world shows what AWS reports now (a create appears here, an update shows its drift).
    const def = RESOURCE_TYPES.find((d) => d.cfnType === st.cfnType) ?? opts.types?.find((d) => d.cfnType === st.cfnType);
    try {
      if (!def || !st.identifier) throw new Error('no type definition or identifier to read back');
      const got = await guard(client.refresh({ cfnType: st.cfnType, region: st.region, identifier: st.identifier }, signal ? { signal } : {}));
      noteAccount(got.account);
      return [obs.discovered(cloudControlToRecord(def, { ...got.resource, account: got.account }), link)];
    } catch (e) {
      if (e instanceof BridgeError && (e.code === 'unreachable' || e.code === 'aborted')) { tracked.set(token, t); throw e; }
      return entityId ? [obs.lifecycle(entityId, 'available', link)] : [];
    }
  }

  async function pollAll(): Promise<Observation[]> {
    const out: Observation[] = [];
    for (const [token, t] of [...tracked]) {
      if (t.nextPollAt !== undefined && t.nextPollAt > now()) continue;
      try { out.push(...(await pollOperation(token))); } catch { /* the next poll retries; the status is on the session */ }
    }
    return out;
  }

  return {
    info,
    discover,
    plan,
    apply,
    watch,
    pollOperation,
    pollAll,
    pending: () => [...tracked.values()].map((t) => ({ token: t.token, ...(t.entityId ? { entityId: t.entityId } : {}), ...(t.jobId ? { jobId: t.jobId } : {}) })),
    lastStatus: (token) => tracked.get(token)?.last,
  };
}

// ------------------------------------------------------------------ the adapter core calls on a live dispatch
/** Input of a Live job: one item of a plan that the owner approved. */
export const LiveJobInputSchema = z.object({
  mode: z.literal('live'),
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  itemId: z.string().min(1),
  confirmName: z.string().min(1).optional(),
  confirmCost: z.boolean().optional(),
});
export type LiveJobInput = z.infer<typeof LiveJobInputSchema>;

export const NOT_CONFIGURED_REASON = 'Live AWS is not configured in this session. Start the bridge (node scripts/aws-bridge.mjs --profile <name> --allow-write) and paste its token.';

async function submitLive(job: Readonly<Job>): Promise<{ state: 'running' } | { state: 'failed'; reason: string }> {
  const client = getLiveClient();
  if (!client) return { state: 'failed', reason: NOT_CONFIGURED_REASON };
  const input = LiveJobInputSchema.safeParse(job.input);
  if (!input.success) return { state: 'failed', reason: 'The Live job input is not an approved plan item.' };
  const plan = recallPlan(input.data.planHash);
  if (!plan) return { state: 'failed', reason: 'This plan is not known in this session. Plan the change again, then approve it.' };
  try {
    const res = await liveBackend(client).apply({
      mode: 'live',
      plan,
      items: [{ id: input.data.itemId, ...(input.data.confirmName ? { confirmName: input.data.confirmName } : {}) }],
      ...(input.data.confirmCost ? { confirmCost: true } : {}),
      jobId: job.jobId,
    });
    const r: ApplyResult | undefined = res.results[0];
    if (r?.status === 'started') return { state: 'running' };
    return { state: 'failed', reason: r?.message ?? 'The bridge did not start the operation.' };
  } catch (e) {
    return { state: 'failed', reason: e instanceof Error ? e.message : 'The bridge call failed.' };
  }
}

/** The adapter that receives Live jobs, and the observer source that carries what the bridge reports back. */
export const liveAdapters: readonly AdapterRegistration[] = [
  { id: LIVE_SRC.live, get label() { return liveStatus().verified ? LIVE_LABEL_VERIFIED : LIVE_LABEL_UNVERIFIED; }, submit: (job) => submitLive(job) },
  { id: LIVE_SRC.observed, get label() { return liveStatus().verified ? LIVE_LABEL_VERIFIED : LIVE_LABEL_UNVERIFIED; }, submit: () => ({ state: 'unresolved', reason: `${LIVE_SRC.observed} is an observation source and accepts no jobs` }) },
];
