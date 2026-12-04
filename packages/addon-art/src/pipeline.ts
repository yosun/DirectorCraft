/**
 * Orchestration: style anchor -> per-role reference -> variants (facings, frames, stages) with the previous output as
 * reference. Seed policy, rejection criteria, retry budget, cost estimate before any call, progress events, cancel,
 * and resume from the content-addressed cache (art-models.md sections 6.7, 7, 9).
 *
 * Nothing here runs until `run` or `generateAnchors` is called. `plan` and `planAnchors` never touch the network.
 * The add-on stays out of core state: it appends nothing to any journal; the host decides what, if anything, to record.
 */
import { buildArtPackManifest, bytesHash, cacheKey, type ArtPackManifest, type ArtStore, type PackSlotInput } from './cache';
import type { ImageCodec } from './canvasAdapter';
import { isFalError, type FalError, type FalGateway } from './fal';
import { hash32, sha256Hex, toDataUrl } from './hash';
import { DEFAULT_BG_REMOVAL, DEFAULT_MODEL_PLAN, getModel, imageUrlsOf, PRICE_LABEL, seedOf, textOnlyModelFor, type ModelSpec, type ReferenceMode, type StepRole } from './models';
import { addOutline, applyPalette, chromaKey, estimateKeyColor, extractTeamMask, fitGroupToCell, labDist, packStrip, paletteFromImage, rgbToLab, splitGrid, teamPixelTest, type FitOptions } from './postprocess';
import { buildPrompt, chooseKeyColor, PromptError, type RefRole } from './prompts';
import { checkCellFrame, checkGroupConsistency, checkKeyedFrame, checkPaletteSize, checkReadability, checkTeamColour, checkTileable, combine, type CheckResult, type Reason } from './quality';
import { groupOf, MIRROR_SOURCE, parseHex, STORED_DIRECTIONS, type Direction, type Image, type Rgb, type SlotSpec, type StyleGuide } from './types';

// ------------------------------------------------------------------ public types

export interface ModelChoice {
  readonly primary: string;
  readonly fallbacks: readonly string[];
}

export interface GenerateOptions {
  /** Project seed: every call's seed is derived from it, the slot, the tile and the attempt. */
  readonly seed: number;
  /** Ask for confirmation when the estimate is above this many dollars. Default 5. */
  readonly spendCapUsd?: number;
  /** Attempts on the primary model per slot or tile (default 3), then one on each fallback. */
  readonly maxAttempts?: number;
  /** Groups drawn in parallel (default 2; the fal limiter still applies). */
  readonly concurrency?: number;
  /** Most reference images per call (default 3). */
  readonly maxRefs?: number;
  /** Colours in the shared palette (default 24). */
  readonly paletteColors?: number;
  /** Per-role model overrides. */
  readonly models?: Partial<Record<StepRole, ModelChoice>>;
  /** Per-model reference hand-off override. Data URIs are UNVERIFIED for every model, so the default is upload. */
  readonly referenceModes?: Readonly<Record<string, ReferenceMode>>;
  /** Try background removal on fal when the local key fails the checks (default true). */
  readonly bgFallback?: boolean;
  /** Multiplier on expected spend for retries (brief: 1.5). */
  readonly retryFactor?: number;
}

export interface GenerateRequest extends GenerateOptions {
  readonly mode: 'template' | 'freeform';
  readonly slots: readonly SlotSpec[];
  readonly style: StyleGuide;
  /** The approved style anchor image (PNG, JPEG or WebP bytes). Required in template mode. */
  readonly anchor?: Uint8Array | undefined;
  /** Freeform mode: the prompt text. */
  readonly freeformPrompt?: string | undefined;
}

export interface CostEstimate {
  /** Expected dollars: one call per tile or strip times the retry factor. An estimate, not a quote. */
  readonly usd: number;
  /** Worst case: every attempt and every fallback used (background-removal calls not included). */
  readonly maxUsd: number;
  readonly calls: number;
  readonly byModel: Readonly<Record<string, number>>;
  readonly label: string;
}
export interface PlanJob {
  readonly key: string;
  readonly role: StepRole;
  readonly model: string;
  readonly parts: number;
  /** True when the first attempt is already in the cache (counted as free). */
  readonly cached: boolean;
  readonly usd: number;
}
export interface Plan {
  readonly jobs: readonly PlanJob[];
  /** Slots drawn by flipping another (sw, w, nw). */
  readonly derived: readonly string[];
  readonly estimate: CostEstimate;
  readonly spendCapUsd: number;
  readonly requiresConfirmation: boolean;
  readonly warnings: readonly string[];
  /** Set when the run cannot start; plain words. */
  readonly blockedReason?: string;
}

export type SlotState = 'queued' | 'running' | 'cache-hit' | 'accepted' | 'rejected' | 'failed' | 'skipped' | 'cancelled' | 'derived';
export interface AttemptRecord {
  readonly model: string;
  readonly attempt: number;
  readonly seed?: number | undefined;
  readonly requestId?: string | undefined;
  readonly fromCache: boolean;
  readonly costUsd: number;
  readonly reasons: readonly Reason[];
  readonly rawHash: string;
}
export interface SlotResult {
  readonly key: string;
  readonly status: 'accepted' | 'rejected' | 'failed' | 'skipped' | 'cancelled';
  readonly cell: { readonly w: number; readonly h: number };
  /** Final frames: accepted, or the best rejected candidate. */
  readonly frames: readonly Image[];
  readonly team: boolean;
  readonly model: string;
  readonly requestId?: string | undefined;
  readonly seed?: number | undefined;
  readonly costUsd: number;
  readonly attempts: readonly AttemptRecord[];
  readonly reasons: readonly Reason[];
  /** Plain words for a failed, rejected or skipped slot. */
  readonly message?: string | undefined;
}

export type PipelineEvent =
  | { readonly type: 'plan'; readonly runId: string; readonly plan: Plan }
  | { readonly type: 'slot'; readonly key: string; readonly state: SlotState; readonly message?: string | undefined; readonly reasons?: readonly Reason[] | undefined; readonly attempt?: number | undefined; readonly model?: string | undefined }
  | { readonly type: 'spend'; readonly spentUsd: number; readonly budgetUsd: number }
  | { readonly type: 'budget-reached'; readonly spentUsd: number; readonly budgetUsd: number }
  | { readonly type: 'done'; readonly runId: string; readonly status: RunResult['status']; readonly spentUsd: number; readonly message?: string | undefined };

export interface RunResult {
  readonly status: 'complete' | 'cancelled' | 'stopped' | 'error';
  readonly slots: Readonly<Record<string, SlotResult>>;
  readonly spentUsd: number;
  readonly message?: string | undefined;
}

export class PipelineError extends Error {
  readonly code: 'busy' | 'needs_confirmation' | 'blocked';
  constructor(code: PipelineError['code'], message: string) {
    super(message);
    this.name = 'PipelineError';
    this.code = code;
  }
}

export interface PipelineDeps {
  readonly fal: FalGateway;
  readonly codec: ImageCodec;
  readonly store: ArtStore;
  readonly clock: { now(): number };
  /** Deterministic id source (no RNG), used for run ids in events. */
  readonly ids: { next(): string };
  readonly onEvent?: ((e: PipelineEvent) => void) | undefined;
}

// ------------------------------------------------------------------ status reducer (for the panel)

export interface SlotStatus {
  readonly state: SlotState;
  readonly message?: string | undefined;
  readonly reasons?: readonly Reason[] | undefined;
  readonly attempt?: number | undefined;
  readonly model?: string | undefined;
}
export interface PipelineStatus {
  readonly phase: 'idle' | 'running' | 'cancelling' | 'done' | 'cancelled' | 'stopped' | 'error';
  readonly slots: Readonly<Record<string, SlotStatus>>;
  readonly spentUsd: number;
  readonly budgetUsd?: number | undefined;
  readonly message?: string | undefined;
}
export const initialStatus = (): PipelineStatus => ({ phase: 'idle', slots: {}, spentUsd: 0 });

/** Fold one pipeline event into the status the panel shows. Pure. */
export function reduceStatus(s: PipelineStatus, e: PipelineEvent): PipelineStatus {
  switch (e.type) {
    case 'plan': {
      const slots: Record<string, SlotStatus> = {};
      for (const j of e.plan.jobs) slots[j.key] = { state: 'queued' };
      for (const k of e.plan.derived) slots[k] = { state: 'derived', message: 'Drawn by flipping the opposite facing.' };
      return { phase: 'running', spentUsd: 0, slots };
    }
    case 'slot':
      return { ...s, slots: { ...s.slots, [e.key]: { state: e.state, message: e.message, reasons: e.reasons, attempt: e.attempt, model: e.model } } };
    case 'spend':
      return { ...s, spentUsd: e.spentUsd, budgetUsd: e.budgetUsd };
    case 'budget-reached':
      return { ...s, spentUsd: e.spentUsd, budgetUsd: e.budgetUsd, message: 'Stopped: the spending limit was reached. Finished art is kept.' };
    case 'done':
      return { ...s, phase: e.status === 'complete' ? 'done' : e.status, spentUsd: e.spentUsd, message: e.message ?? s.message };
  }
}

// ------------------------------------------------------------------ pure helpers

const FACING_INDEX = (d: Direction): number => (d === 'none' ? -1 : STORED_DIRECTIONS.indexOf(d as (typeof STORED_DIRECTIONS)[number]));
const round4 = (n: number): number => Math.round(n * 10000) / 10000;
const STRIP_STATES = ['move', 'attack', 'harvest', 'die', 'cast'];

export function sniffMime(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return 'image/webp';
  return 'image/png';
}

/** seed = hash32(project seed, slot, tile, attempt). No RNG: the same inputs always give the same seed. */
export const deriveSeed = (projectSeed: number, slotKey: string, part: number, attempt: number): number => hash32(`${projectSeed}|${slotKey}|${part}|${attempt}`);

/** Row layout when the model takes `N:1`, otherwise a near-square grid (extra cells are ignored). */
export function stripLayout(model: ModelSpec, frames: number): { frames: number; cols: number; rows: number; aspect: string } {
  if (frames <= 1) return { frames: 1, cols: 1, rows: 1, aspect: '1:1' };
  if (model.aspects?.includes(`${frames}:1`)) return { frames, cols: frames, rows: 1, aspect: `${frames}:1` };
  const cols = Math.ceil(Math.sqrt(frames));
  return { frames, cols, rows: Math.ceil(frames / cols), aspect: '1:1' };
}

export function roleOf(slot: SlotSpec, isFirstIdle: boolean): StepRole {
  switch (slot.kind) {
    case 'icon': return 'icon';
    case 'portrait': return 'portrait';
    case 'terrain': return 'terrain';
    case 'freeform': return 'freeform';
    case 'node': return slot.state === 'idle' ? 'node' : slot.frames > 1 ? 'strip' : 'stage';
    case 'building': return slot.state === 'idle' ? 'building' : slot.frames > 1 ? 'strip' : 'stage';
    case 'unit':
      if (slot.state === 'idle') return isFirstIdle ? 'base' : 'direction';
      return STRIP_STATES.includes(slot.state) || slot.frames > 1 ? 'strip' : 'direction';
  }
}

export interface Job {
  readonly slot: SlotSpec;
  readonly role: StepRole;
  /** Independent calls per attempt: terrain tile variants. */
  readonly parts: number;
  /** Slot keys whose accepted image is a reference, nearest first. */
  readonly refSlots: readonly string[];
  /** The one dependency that must be accepted for this job to run. */
  readonly needs?: string | undefined;
}

/** Order the slots of each character or building so every job's references exist before it runs. */
export function buildJobs(slots: readonly SlotSpec[], mode: 'template' | 'freeform' = 'template'): { groups: Job[][]; derived: string[] } {
  if (mode === 'freeform') return { groups: slots.map((slot) => [{ slot, role: 'freeform' as const, parts: 1, refSlots: [] }]), derived: [] };
  const derived: string[] = [];
  const byGroup = new Map<string, SlotSpec[]>();
  for (const s of slots) {
    if (MIRROR_SOURCE[s.direction]) {
      derived.push(s.key);
      continue;
    }
    const g = groupOf(s);
    (byGroup.get(g) ?? byGroup.set(g, []).get(g)!).push(s);
  }
  const groups: Job[][] = [];
  for (const [, list] of [...byGroup.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const body = (s: SlotSpec): boolean => s.kind === 'unit' || s.kind === 'building' || s.kind === 'node';
    const idle = list.filter((s) => s.state === 'idle' && body(s)).sort((a, b) => FACING_INDEX(a.direction) - FACING_INDEX(b.direction));
    const base = idle[0];
    const jobs: Job[] = [];
    const done = new Set<string>();
    const emit = (slot: SlotSpec, refs: readonly (string | undefined)[], needs?: string): void => {
      if (done.has(slot.key)) return;
      done.add(slot.key);
      jobs.push({ slot, role: roleOf(slot, slot === base), parts: slot.kind === 'terrain' ? slot.frames : 1, refSlots: [...new Set(refs.filter((r): r is string => !!r))], needs });
    };
    idle.forEach((s, i) => (i === 0 ? emit(s, []) : emit(s, [idle[i - 1]!.key, base!.key], base!.key)));
    const idleFor = (s: SlotSpec): SlotSpec | undefined => idle.find((i) => i.direction === s.direction) ?? base;
    const rest = list.filter((s) => !done.has(s.key));
    const order = (a: SlotSpec, b: SlotSpec): number => STRIP_STATES.indexOf(a.state) - STRIP_STATES.indexOf(b.state) || a.state.localeCompare(b.state) || FACING_INDEX(a.direction) - FACING_INDEX(b.direction);
    for (const s of rest.filter(body).sort(order)) emit(s, [idleFor(s)?.key], idleFor(s)?.key);
    for (const s of rest.filter((x) => x.kind === 'icon')) emit(s, []);
    for (const s of rest.filter((x) => x.kind === 'portrait')) emit(s, [base?.key], base?.key);
    for (const s of rest.filter((x) => x.kind === 'terrain' || x.kind === 'freeform')) emit(s, []);
    groups.push(jobs);
  }
  return { groups, derived: derived.sort() };
}

interface RefItem {
  readonly role: RefRole;
  readonly bytes: Uint8Array;
  readonly hash: string;
}

/** Keep at most `cap` references. Priority: anchor, then the previous view, then the base pose; prompt order is restored. */
export function selectRefs<T extends { role: RefRole }>(items: readonly T[], cap: number): T[] {
  const prio: Record<RefRole, number> = { anchor: 0, previous: 1, base: 2 };
  const keep = new Set([...items].sort((a, b) => prio[a.role] - prio[b.role]).slice(0, Math.max(0, cap)));
  return items.filter((i) => keep.has(i));
}

const needsAnchorRef = (job: Job): boolean => job.role !== 'icon' && job.role !== 'terrain';
const kindUsesTeam = (s: SlotSpec): boolean => (s.kind === 'unit' || s.kind === 'building') && !['die', 'icon', 'portrait'].includes(s.state);

/** References for a job from what is known so far. `pending` marks a dependency that has no image yet (estimates only). */
function gatherRefs(job: Job, get: (key: string) => { bytes: Uint8Array; hash: string } | undefined, anchor: RefItem | undefined, pending: boolean): { items: RefItem[]; complete: boolean } {
  const items: RefItem[] = [];
  let complete = true;
  job.refSlots.forEach((k, i) => {
    const role: RefRole = i === 0 && job.refSlots.length > 1 && job.role !== 'base' ? 'previous' : 'base';
    const a = get(k);
    if (a) items.push({ role, bytes: a.bytes, hash: a.hash });
    else {
      complete = false;
      if (pending) items.push({ role, bytes: new Uint8Array(0), hash: 'pending' });
    }
  });
  if (anchor && needsAnchorRef(job)) items.push(anchor);
  return { items, complete };
}

// ------------------------------------------------------------------ pipeline

export interface AnchorRequest {
  readonly style: StyleGuide;
  readonly faction?: string | undefined;
  readonly factionText?: string | undefined;
  readonly seed: number;
  /** Candidates to draw (default 4). */
  readonly count?: number;
  readonly model?: ModelChoice | undefined;
  readonly spendCapUsd?: number | undefined;
}
export interface AnchorCandidate {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly model: string;
  readonly seed?: number | undefined;
  readonly requestId?: string | undefined;
  readonly costUsd: number;
}
export interface AnchorPlan {
  readonly count: number;
  readonly model: string;
  readonly estimate: CostEstimate;
  readonly spendCapUsd: number;
  readonly requiresConfirmation: boolean;
}

export interface ArtPipeline {
  planAnchors(req: AnchorRequest): AnchorPlan;
  generateAnchors(req: AnchorRequest, o: { confirmed: boolean }): Promise<AnchorCandidate[]>;
  plan(req: GenerateRequest): Promise<Plan>;
  run(req: GenerateRequest, o: { confirmed: boolean }): Promise<RunResult>;
  /** Stop scheduling, cancel in-flight fal requests, keep everything finished. */
  cancel(): void;
  packFromResult(result: RunResult, o: { style: StyleGuide; anchor?: Uint8Array | undefined; includeNeedsReview?: boolean }): Promise<ArtPackManifest>;
}

interface Built {
  readonly model: ModelSpec;
  readonly prompt: string;
  readonly negativePrompt?: string | undefined;
  readonly seed?: number | undefined;
  readonly aspect: string;
  readonly key: string;
  readonly layout?: ReturnType<typeof stripLayout> | undefined;
  readonly refs: readonly RefItem[];
  readonly usd: number;
}

/** Holds budget for one call: `commit` when it was billed, `release` when it failed. */
interface Hold {
  commit(): void;
  release(): void;
}
interface Ledger {
  readonly spent: number;
  readonly budgetHit: boolean;
  /** Throws BudgetReached when the call would exceed the budget. */
  hold(usd: number): Hold;
}
class BudgetReached extends Error {}

interface Ctx {
  readonly req: GenerateRequest;
  readonly signal: AbortSignal;
  readonly ledger: Ledger;
  readonly keyColor: Rgb;
  readonly anchor: RefItem | undefined;
  readonly palette: readonly Rgb[];
  readonly accepted: Map<string, { bytes: Uint8Array; hash: string; frames: readonly Image[] }>;
  fatal: FalError | undefined;
}

const FATAL_KINDS = ['auth', 'no_key', 'quota', 'blocked_host'];
const teamTest = teamPixelTest();

export function createPipeline(deps: PipelineDeps): ArtPipeline {
  const { fal, codec, store } = deps;
  let abort: AbortController | undefined;
  let busy = false;
  const emit = (e: PipelineEvent): void => deps.onEvent?.(e);

  const choiceFor = (req: GenerateOptions, role: StepRole): ModelChoice => req.models?.[role] ?? DEFAULT_MODEL_PLAN[role];
  const refModeOf = (req: GenerateOptions, m: ModelSpec): ReferenceMode => req.referenceModes?.[m.id] ?? m.referenceMode;
  const modelsToTry = (req: GenerateOptions, role: StepRole): string[] => {
    const c = choiceFor(req, role);
    return [...Array<string>(req.maxAttempts ?? 3).fill(c.primary), ...c.fallbacks];
  };

  /** Everything about one call except the network: prompt, seed, references, cache key, price. */
  function prepareCall(req: GenerateRequest, job: Job, modelId: string, attempt: number, part: number, refItems: readonly RefItem[], keyColor: Rgb): Built {
    let model = getModel(modelId);
    if (model.kind === 'edit' && refItems.length === 0) model = getModel(textOnlyModelFor(model.id));
    const refs = model.kind === 't2i' ? [] : selectRefs(refItems, Math.min(model.refCap, req.maxRefs ?? 3));
    const layout = job.role === 'strip' ? stripLayout(model, job.slot.frames) : undefined;
    const aspect = layout?.aspect ?? (job.role === 'anchor' ? '3:2' : job.slot.kind === 'icon' && model.aspects?.includes('5:4') ? '5:4' : '1:1');
    const built = buildPrompt({
      slot: job.slot, style: req.style, model, role: job.role, keyColor, refRoles: refs.map((r) => r.role), ...(layout ? { layout } : {}), ...(req.freeformPrompt !== undefined ? { freeform: req.freeformPrompt } : {}),
    });
    const seed = model.supportsSeed ? deriveSeed(req.seed, job.slot.key, part, attempt) : undefined;
    const negativePrompt = model.supportsNegative ? built.negativePrompt : undefined;
    const key = cacheKey({ model: model.id, prompt: built.prompt, negativePrompt, refHashes: refs.map((r) => r.hash), seed, params: { aspect }, attempt: model.supportsSeed ? undefined : attempt });
    return { model, prompt: built.prompt, negativePrompt, seed, aspect, key, layout, refs, usd: model.price({ refCount: refs.length, outputMp: 1 }) };
  }

  /** Call fal once (or hit the cache) and return the downloaded image bytes. Pays only on a real call. */
  async function callModel(b: Built, req: GenerateRequest, signal: AbortSignal, ledger: Ledger, redrawOf?: string): Promise<{ bytes: Uint8Array; requestId?: string | undefined; seed?: number | undefined; fromCache: boolean; costUsd: number }> {
    const hit = await store.get(b.key);
    if (hit) return { bytes: hit.bytes, requestId: hit.meta.requestId, seed: hit.meta.seed, fromCache: true, costUsd: 0 };
    const hold = ledger.hold(b.usd);
    try {
      const refUrls: string[] = [];
      for (const r of b.refs) refUrls.push(refModeOf(req, b.model) === 'data-uri' ? toDataUrl(r.bytes, sniffMime(r.bytes)) : await fal.uploadReference(r.bytes, sniffMime(r.bytes)));
      const input = b.model.build({ prompt: b.prompt, negativePrompt: b.negativePrompt, refs: refUrls, seed: b.seed, aspect: b.aspect, palette: req.style.palette.slice(0, 16).map(parseHex) });
      const { output, requestId } = await fal.run(b.model.id, input, redrawOf ? { signal, redrawOf } : { signal });
      hold.commit();
      const url = imageUrlsOf(output)[0]!;
      const bytes = await fal.downloadImage(url, signal);
      const seed = b.seed ?? seedOf(output);
      try {
        await store.put({ key: b.key, bytes, meta: { model: b.model.id, requestId, seed, costUsd: b.usd, createdAt: deps.clock.now(), sourceUrl: url } });
      } catch {
        /* a full or blocked cache must not lose the picture just paid for; it only means no resume for this call */
      }
      return { bytes, requestId, seed, fromCache: false, costUsd: b.usd };
    } catch (e) {
      hold.release();
      throw e;
    }
  }

  function newLedger(budgetUsd: number): Ledger {
    let spent = 0;
    let reserved = 0;
    let hit = false;
    return {
      get spent() { return spent; },
      get budgetHit() { return hit; },
      hold(usd) {
        if (spent + reserved + usd > budgetUsd + 1e-9) {
          hit = true;
          emit({ type: 'budget-reached', spentUsd: round4(spent), budgetUsd });
          throw new BudgetReached();
        }
        reserved += usd;
        let open = true;
        return {
          commit() {
            if (!open) return;
            open = false;
            reserved -= usd;
            spent += usd;
            emit({ type: 'spend', spentUsd: round4(spent), budgetUsd });
          },
          release() {
            if (!open) return;
            open = false;
            reserved -= usd;
          },
        };
      },
    };
  }

  // -------------------------------------------------------------- plan and estimate

  async function plan(req: GenerateRequest): Promise<Plan> {
    const spendCapUsd = req.spendCapUsd ?? 5;
    const { groups, derived } = buildJobs(req.slots, req.mode);
    const jobs = groups.flat();
    const warnings: string[] = [];
    let blockedReason: string | undefined;
    if (req.mode === 'freeform') {
      if (req.slots.length !== 1) blockedReason = 'Pick exactly one slot for a freeform picture.';
      else if ((req.freeformPrompt ?? '').trim().length < 3) blockedReason = 'Write a few words describing the art you want.';
      else if (!req.anchor) warnings.push('No style anchor is set, so this picture is drawn from words alone and may not match the rest.');
    } else if (!req.anchor) blockedReason = 'Choose a style anchor first. Every other picture copies its look.';
    else if (jobs.length === 0) blockedReason = 'No slots are selected.';
    if (derived.length) warnings.push(`${derived.length} mirrored facings are drawn by flipping, at no cost.`);
    if (!blockedReason) {
      try {
        for (const j of jobs) buildPrompt({ slot: j.slot, style: req.style, model: getModel(choiceFor(req, j.role).primary), role: j.role, keyColor: chooseKeyColor(req.style), ...(req.freeformPrompt !== undefined ? { freeform: req.freeformPrompt } : {}) });
      } catch (e) {
        if (!(e instanceof PromptError)) throw e;
        blockedReason = e.message;
      }
    }
    const empty: CostEstimate = { usd: 0, maxUsd: 0, calls: 0, byModel: {}, label: PRICE_LABEL };
    const priced = blockedReason ? { jobs: [] as PlanJob[], estimate: empty } : await estimate(req, jobs);
    return { jobs: priced.jobs, derived, estimate: priced.estimate, spendCapUsd, requiresConfirmation: priced.estimate.usd > spendCapUsd, warnings, ...(blockedReason ? { blockedReason } : {}) };
  }

  /** Walk the jobs in order. A job whose first attempt (all tiles) is cached costs nothing and its output feeds the next key. */
  async function estimate(req: GenerateRequest, jobs: readonly Job[]): Promise<{ jobs: PlanJob[]; estimate: CostEstimate }> {
    const anchor: RefItem | undefined = req.anchor ? { role: 'anchor', bytes: req.anchor, hash: bytesHash(req.anchor) } : undefined;
    const known = new Map<string, { bytes: Uint8Array; hash: string }>();
    const keyColor = chooseKeyColor(req.style);
    const factor = req.retryFactor ?? 1.5;
    const attempts = req.maxAttempts ?? 3;
    const byModel: Record<string, number> = {};
    const out: PlanJob[] = [];
    let usd = 0;
    let maxUsd = 0;
    let calls = 0;
    for (const job of jobs) {
      const list = modelsToTry(req, job.role);
      const { items, complete } = gatherRefs(job, (k) => known.get(k), anchor, true);
      const first = prepareCall(req, job, list[0]!, 1, 0, items, keyColor);
      let cached = false;
      if (complete) {
        cached = true;
        for (let p = 0; p < job.parts && cached; p++) {
          const hit = await store.get(prepareCall(req, job, list[0]!, 1, p, items, keyColor).key);
          if (!hit) cached = false;
          else if (p === 0) known.set(job.slot.key, { bytes: hit.bytes, hash: bytesHash(hit.bytes) });
        }
      }
      const jobUsd = cached ? 0 : round4(first.usd * job.parts * factor);
      if (!cached) {
        usd += jobUsd;
        const fallbackUsd = list.slice(attempts).reduce((s, id) => s + getModel(id).price({ refCount: first.refs.length, outputMp: 1 }), 0);
        maxUsd += (first.usd * attempts + fallbackUsd) * job.parts;
        calls += Math.ceil(job.parts * factor);
        byModel[first.model.id] = round4((byModel[first.model.id] ?? 0) + jobUsd);
      }
      out.push({ key: job.slot.key, role: job.role, model: first.model.id, parts: job.parts, cached, usd: jobUsd });
    }
    return { jobs: out, estimate: { usd: round4(usd), maxUsd: round4(maxUsd), calls, byModel, label: PRICE_LABEL } };
  }

  function planAnchors(req: AnchorRequest): AnchorPlan {
    const count = Math.max(1, Math.min(8, req.count ?? 4));
    const model = getModel((req.model ?? DEFAULT_MODEL_PLAN.anchor).primary);
    const usd = round4(model.price({ refCount: 0, outputMp: 1 }) * count);
    const cap = req.spendCapUsd ?? 5;
    return { count, model: model.id, estimate: { usd, maxUsd: usd, calls: count, byModel: { [model.id]: usd }, label: PRICE_LABEL }, spendCapUsd: cap, requiresConfirmation: usd > cap };
  }

  async function generateAnchors(req: AnchorRequest, o: { confirmed: boolean }): Promise<AnchorCandidate[]> {
    if (busy) throw new PipelineError('busy', 'Something is already being drawn. Wait for it or cancel it first.');
    const p = planAnchors(req);
    if (p.requiresConfirmation && !o.confirmed) throw new PipelineError('needs_confirmation', 'This costs more than your spending limit. Confirm to go ahead.');
    busy = true;
    abort = new AbortController();
    try {
      const slot: SlotSpec = { key: 'anchor', kind: 'freeform', state: 'idle', direction: 'none', size: { w: 64, h: 64 }, frames: 1, roleLabel: 'style sheet', styleGuideId: req.style.id, ...(req.faction ? { faction: req.faction } : {}), ...(req.factionText ? { factionText: req.factionText } : {}) };
      const pseudo: GenerateRequest = { mode: 'template', slots: [slot], style: req.style, seed: req.seed };
      const job: Job = { slot, role: 'anchor', parts: 1, refSlots: [] };
      const choice = req.model ?? DEFAULT_MODEL_PLAN.anchor;
      // Room for a fallback model that costs more than the primary, never more than twice the estimate.
      const ledger = newLedger(p.estimate.usd * 2);
      const out: AnchorCandidate[] = [];
      for (let i = 0; i < p.count; i++) {
        let failure: unknown;
        for (const id of [choice.primary, ...choice.fallbacks]) {
          try {
            const b = prepareCall(pseudo, job, id, i + 1, i, [], chooseKeyColor(req.style));
            const r = await callModel(b, pseudo, abort.signal, ledger);
            out.push({ id: sha256Hex(b.key).slice(0, 12), bytes: r.bytes, model: b.model.id, seed: r.seed, requestId: r.requestId, costUsd: r.costUsd });
            failure = undefined;
            break;
          } catch (e) {
            failure = e;
            if (e instanceof BudgetReached || (isFalError(e) && ['cancelled', 'content_policy', ...FATAL_KINDS].includes(e.kind))) break;
          }
        }
        if (failure) {
          if (out.length === 0 && isFalError(failure)) throw failure;
          break;
        }
      }
      return out;
    } finally {
      busy = false;
      abort = undefined;
    }
  }

  // -------------------------------------------------------------- one slot

  /** Raw generated image(s) to final cell frames, with every quality check. Deterministic given the inputs. */
  function processRaw(job: Job, raws: readonly Image[], layout: Built['layout'], ctx: Ctx, keyedAlready: boolean, base: readonly Image[] | undefined): { frames: Image[]; check: CheckResult; team: boolean } {
    const { slot } = job;
    const cell = slot.size;
    const checks: CheckResult[] = [];
    if (slot.kind === 'terrain') {
      const tiles = raws.map((r) => fitGroupToCell([r], cell, { mode: 'stretch', alphaCutoff: null }).frames[0]!);
      checks.push(...tiles.map((f) => checkTileable(f)), checkPaletteSize(tiles[0]!, { min: 4, max: 200 }));
      const pal = ctx.palette.length ? ctx.palette : paletteFromImage(tiles[0]!, ctx.req.paletteColors ?? 24);
      return { frames: tiles.map((f) => applyPalette(f, pal)), check: combine(...checks), team: false };
    }
    const parts = job.role === 'strip' && layout && layout.frames > 1 ? splitGrid(raws[0]!, layout.cols, layout.rows).slice(0, layout.frames) : [raws[0]!];
    let keyed: Image[] = parts;
    if (!keyedAlready) {
      const est = estimateKeyColor(raws[0]!);
      const nominal = rgbToLab(ctx.keyColor[0], ctx.keyColor[1], ctx.keyColor[2]);
      const key = est && labDist(rgbToLab(est[0], est[1], est[2]), nominal) < 30 ? est : ctx.keyColor;
      keyed = parts.map((p) => chromaKey(p, { key }).image);
      checks.push(...keyed.map((k) => checkKeyedFrame(k, { key })));
    }
    const place: FitOptions = slot.kind === 'unit' ? { mode: 'foot', footY: 0.92 } : slot.kind === 'building' || slot.kind === 'node' ? { mode: 'foot', footY: 0.94 } : { mode: 'center' };
    const fitted = fitGroupToCell(keyed, cell, place).frames;
    checks.push(checkPaletteSize(fitted[0]!, { min: 4, max: 80 }));
    const pal = ctx.palette.length ? ctx.palette : paletteFromImage(packStrip(fitted).image, ctx.req.paletteColors ?? 24, teamTest);
    const snapped = fitted.map((f) => applyPalette(f, pal, teamTest));
    const frames = slot.kind === 'portrait' ? snapped : snapped.map((f) => addOutline(f));
    checks.push(...frames.map((f) => checkCellFrame(f)));
    if (slot.kind === 'unit' || slot.kind === 'building' || slot.kind === 'node') checks.push(checkReadability(frames[0]!));
    checks.push(checkTeamColour(frames[0]!, { required: kindUsesTeam(slot) }));
    if (frames.length > 1 || base) checks.push(checkGroupConsistency(frames, base?.[0] ? { base: base[0] } : {}));
    return { frames, check: combine(...checks), team: frames.some((f) => extractTeamMask(f).count > 0) };
  }

  async function produceSlot(job: Job, ctx: Ctx): Promise<SlotResult> {
    const { slot } = job;
    const { req } = ctx;
    const attempts: AttemptRecord[] = [];
    const { items } = gatherRefs(job, (k) => ctx.accepted.get(k), ctx.anchor, false);
    // Compare silhouette area with the approved base pose only for the same character in the same frame size (not stages, icons, portraits or death).
    const comparable = slot.kind === 'unit' && (job.role === 'direction' || job.role === 'strip') && slot.state !== 'die';
    const baseFrames = comparable && job.needs ? ctx.accepted.get(job.needs)?.frames : undefined;
    const sequence = modelsToTry(req, job.role);
    type Candidate = { frames: Image[]; check: CheckResult; model: string; requestId?: string | undefined; seed?: number | undefined; team: boolean };
    const candidates: Candidate[] = [];
    let totalCost = 0;
    const result = (status: SlotResult['status'], message?: string, best?: Candidate): SlotResult => ({
      key: slot.key, status, cell: slot.size, frames: best?.frames ?? [], team: best?.team ?? false, model: best?.model ?? sequence[0]!, requestId: best?.requestId, seed: best?.seed,
      costUsd: round4(totalCost), attempts, reasons: best && status !== 'accepted' ? best.check.reasons : [], message,
    });

    let attemptNo = 0;
    // Request ids of the previous attempt's pictures, by part. A picture that came back but failed the automatic check is redrawn; hosted generation tells the server which one.
    let previousIds: (string | undefined)[] = [];
    for (const modelId of sequence) {
      if (ctx.signal.aborted) return result('cancelled', 'Cancelled.');
      attemptNo++;
      emit({ type: 'slot', key: slot.key, state: 'running', attempt: attemptNo, model: modelId });
      const raws: Image[] = [];
      const rawBytes: Uint8Array[] = [];
      const redrawOfPart = previousIds;
      const idsThisAttempt: (string | undefined)[] = [];
      previousIds = [];
      let attemptCost = 0;
      let fromCache = true;
      let meta: { requestId?: string | undefined; seed?: number | undefined } = {};
      let layout: Built['layout'];
      let usedModel = modelId;
      try {
        for (let p = 0; p < job.parts; p++) {
          const b = prepareCall(req, job, modelId, attemptNo, p, items, ctx.keyColor);
          layout = b.layout;
          usedModel = b.model.id;
          const r = await callModel(b, req, ctx.signal, ctx.ledger, redrawOfPart[p]);
          idsThisAttempt.push(r.fromCache ? undefined : r.requestId);
          attemptCost += r.costUsd;
          fromCache &&= r.fromCache;
          meta = { requestId: r.requestId, seed: r.seed };
          rawBytes.push(r.bytes);
          raws.push(await codec.decode(r.bytes, sniffMime(r.bytes)));
        }
      } catch (e) {
        totalCost += attemptCost;
        if (e instanceof BudgetReached) return result('skipped', 'Skipped: the spending limit was reached.');
        if (isFalError(e)) {
          if (e.kind === 'cancelled') return result('cancelled', 'Cancelled.');
          if (FATAL_KINDS.includes(e.kind)) {
            ctx.fatal = e;
            return result('failed', e.message);
          }
          if (e.kind === 'content_policy') return result('failed', e.message);
        }
        // Anything else (an undecodable image, a request the model's schema refuses) counts as a failed attempt; the next model gets its turn.
        attempts.push({ model: usedModel, attempt: attemptNo, fromCache: false, costUsd: round4(attemptCost), reasons: [], rawHash: '' });
        continue;
      }

      previousIds = idsThisAttempt;
      const rawHash = bytesHash(rawBytes[0]!);
      let processed = processRaw(job, raws, layout, ctx, false, baseFrames);
      const keyFail = processed.check.reasons.some((r) => r.code === 'background-leak' || r.code === 'soft-edges');
      if (!processed.check.pass && keyFail && req.bgFallback !== false && slot.kind !== 'terrain' && rawBytes.length === 1) {
        try {
          const bgModel = getModel(DEFAULT_BG_REMOVAL.primary);
          const call: Built = { model: bgModel, prompt: 'remove-background', aspect: '1:1', key: cacheKey({ model: bgModel.id, prompt: 'remove-background', refHashes: [rawHash] }), refs: [{ role: 'base', bytes: rawBytes[0]!, hash: rawHash }], usd: bgModel.price({ refCount: 1, outputMp: 1 }) };
          const bg = await callModel(call, req, ctx.signal, ctx.ledger);
          attemptCost += bg.costUsd;
          const again = processRaw(job, [await codec.decode(bg.bytes, sniffMime(bg.bytes))], layout, ctx, true, baseFrames);
          if (again.check.reasons.length < processed.check.reasons.length) processed = again;
        } catch (e) {
          if (isFalError(e) && e.kind === 'cancelled') {
            totalCost += attemptCost;
            return result('cancelled', 'Cancelled.');
          }
          /* background removal is optional: keep the local result (a spent-out budget lands here too) */
        }
      }
      totalCost += attemptCost;
      attempts.push({ model: usedModel, attempt: attemptNo, seed: meta.seed, requestId: meta.requestId, fromCache, costUsd: round4(attemptCost), reasons: processed.check.reasons, rawHash });
      const cand: Candidate = { ...processed, model: usedModel, ...meta };
      candidates.push(cand);
      emit({ type: 'slot', key: slot.key, state: fromCache ? 'cache-hit' : 'running', attempt: attemptNo, model: usedModel, reasons: processed.check.reasons });
      if (processed.check.pass) {
        ctx.accepted.set(slot.key, { bytes: rawBytes[0]!, hash: rawHash, frames: processed.frames });
        return result('accepted', undefined, cand);
      }
    }
    const best = [...candidates].sort((a, b) => a.check.reasons.length - b.check.reasons.length)[0];
    return best ? result('rejected', 'None of the attempts passed the automatic checks.', best) : result('failed', 'The picture could not be drawn. Nothing usable came back from fal.');
  }

  // -------------------------------------------------------------- run

  async function run(req: GenerateRequest, o: { confirmed: boolean }): Promise<RunResult> {
    if (busy) throw new PipelineError('busy', 'Something is already being drawn. Wait for it or cancel it first.');
    const p = await plan(req);
    if (p.blockedReason) throw new PipelineError('blocked', p.blockedReason);
    if (p.requiresConfirmation && !o.confirmed) throw new PipelineError('needs_confirmation', 'This costs more than your spending limit. Confirm to go ahead.');
    busy = true;
    abort = new AbortController();
    const { signal } = abort;
    // Without confirmation the spending limit is a hard stop; with it, the worst case the person agreed to.
    const ledger = newLedger(o.confirmed ? Math.max(p.spendCapUsd, p.estimate.maxUsd) : p.spendCapUsd);
    const runId = deps.ids.next();
    emit({ type: 'plan', runId, plan: p });
    const { groups } = buildJobs(req.slots, req.mode);
    const results: Record<string, SlotResult> = {};
    const skip = (job: Job, status: 'skipped' | 'cancelled', message: string): void => {
      results[job.slot.key] = { key: job.slot.key, status, cell: job.slot.size, frames: [], team: false, model: '', costUsd: 0, attempts: [], reasons: [], message };
      emit({ type: 'slot', key: job.slot.key, state: status, message });
    };
    try {
      const anchor: RefItem | undefined = req.anchor ? { role: 'anchor', bytes: req.anchor, hash: bytesHash(req.anchor) } : undefined;
      let palette: Rgb[] = [];
      if (req.anchor) {
        try {
          palette = paletteFromImage(chromaKey(await codec.decode(req.anchor, sniffMime(req.anchor)), { key: 'auto' }).image, req.paletteColors ?? 24, teamTest);
        } catch {
          /* an anchor we cannot decode still works as a reference; the palette then comes from each slot */
        }
      }
      const ctx: Ctx = { req, signal, ledger, keyColor: chooseKeyColor(req.style), anchor, palette, accepted: new Map(), fatal: undefined };
      const queue = [...groups];
      const worker = async (): Promise<void> => {
        for (let g = queue.shift(); g; g = queue.shift()) {
          for (const job of g) {
            if (signal.aborted) skip(job, 'cancelled', 'Cancelled.');
            else if (ctx.fatal) skip(job, 'skipped', 'Skipped because the run stopped.');
            else if (job.needs && !ctx.accepted.has(job.needs)) skip(job, 'skipped', 'Skipped: the picture this one is based on was not accepted.');
            else {
              const r = await produceSlot(job, ctx);
              results[job.slot.key] = r;
              emit({ type: 'slot', key: job.slot.key, state: r.status, message: r.message, reasons: r.reasons, model: r.model });
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, req.concurrency ?? 2) }, worker));
      const status: RunResult['status'] = signal.aborted ? 'cancelled' : ctx.fatal ? 'error' : ledger.budgetHit ? 'stopped' : 'complete';
      const message = ctx.fatal?.message ?? (status === 'stopped' ? 'Stopped: the spending limit was reached. Finished art is kept.' : undefined);
      emit({ type: 'done', runId, status, spentUsd: round4(ledger.spent), message });
      return { status, slots: results, spentUsd: round4(ledger.spent), message };
    } finally {
      busy = false;
      abort = undefined;
    }
  }

  async function packFromResult(result: RunResult, o: { style: StyleGuide; anchor?: Uint8Array | undefined; includeNeedsReview?: boolean }): Promise<ArtPackManifest> {
    const slots: Record<string, PackSlotInput> = {};
    for (const [key, r] of Object.entries(result.slots)) {
      if (r.frames.length === 0 || !(r.status === 'accepted' || (o.includeNeedsReview && r.status === 'rejected'))) continue;
      slots[key] = { png: await codec.encode(packStrip(r.frames).image), frames: r.frames.length, cell: r.cell, team: r.team, model: r.model, requestId: r.requestId, seed: r.seed, costUsd: r.costUsd, needsReview: r.status === 'rejected' };
    }
    return buildArtPackManifest({ styleGuide: o.style, slots, anchorPng: o.anchor, createdAt: deps.clock.now() });
  }

  return { planAnchors, generateAnchors, plan, run, cancel: () => abort?.abort(), packFromResult };
}
