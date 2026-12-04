import {
  ALLOWED_MODEL_IDS,
  ArtPackError,
  ArtPackManifestSchema,
  DEFAULT_MODEL_PLAN,
  DEFAULT_STYLE_GUIDE,
  LABEL_AI,
  MODELS,
  PipelineError,
  StyleGuideSchema,
  createBrowserCodec,
  createCredentialStore,
  createFalClient,
  createIndexedDbStore,
  createHostedFalGateway,
  createPipeline,
  initialStatus,
  isFalError,
  modelsOfKind,
  parseArtPack,
  reduceStatus,
  serializeArtPack,
  slotSpecFromArtSlot,
  sniffMime,
  type AnchorCandidate,
  type AnchorPlan,
  type ArtLookup,
  type ArtPipeline,
  type ArtPackManifest,
  type ArtStudioRequest,
  type DrawSource,
  type FetchLike,
  type GenerateRequest,
  type HostedCharge,
  type IdbFactoryLike,
  type ImageCodec,
  type ModelChoice,
  type ModelChoiceView,
  type PipelineStatus,
  type Plan,
  type SlotSpec,
  type StepRole,
  type StorageLike,
  type StyleGuide,
} from '@directorcraft/addon-art';
import { enumerateArtSlots, type Ruleset } from '@directorcraft/domain-rts';
import { connectAllows, metaPolicies } from '../csp';
import type { AccountRuntime } from '../account/bridge';
import { decodeParsed, type DecodedArt } from './artPackAdapter';
import { storageErrorWords, type HostDb } from './hostDb';

/**
 * The host's side of the Art Studio: composes addon-art once per RTS domain and keeps its state outside React, so closing the drawer does not
 * stop a run. Nothing here calls the network when it is created, mounted or estimating: the first call to fal happens inside `generate` or
 * `generateAnchors`, which only the panel's Generate buttons reach, and only after the page's own security policy was checked.
 */

/** Said when the page's Content-Security-Policy would block fal.ai (owner decision G-RTS-90: the deployed policy stays as it is). */
export const CSP_BLOCKED_WORDS = "Art generation needs network access to fal.ai; this site's security policy blocks it. Run locally or ask the owner to allow queue.fal.run.";
const FAL_PROBE_URLS = ['https://queue.fal.run/', 'https://rest.fal.ai/'] as const;
/** Hosted drawing calls this site's own /api, and downloads finished pictures from fal's media host. */
const HOSTED_PROBE_URLS = ['https://v3.fal.media/'] as const;
export const CSP_HOSTED_BLOCKED_WORDS = "Hosted drawing needs to download pictures from fal's media host (fal.media); this site's security policy blocks it. Run locally with the account preview policy, or ask the owner to allow it.";
export const HOSTED_NOT_CONFIGURED_WORDS = 'Accounts are not configured in this build. Hosted drawing is off, and the Art Studio still works with your own fal key.';
const HOSTED_LOAD_TIMEOUT_MS = 20_000;

export const MAX_PACK_BYTES = 100 * 1024 * 1024;
const SEED = 1;
const ANCHOR_COUNT = 4;

export interface StudioEnv {
  readonly fetch: FetchLike;
  readonly indexedDB: IdbFactoryLike;
  readonly localStorage?: StorageLike | undefined;
  readonly document: Pick<Document, 'querySelectorAll' | 'addEventListener' | 'removeEventListener'>;
  readonly pageUrl: string;
  readonly codec?: ImageCodec | undefined;
  readonly now: () => number;
  readonly download: (name: string, text: string) => void;
}

/** How the studio reaches the account code. Absent: no Hosted choice is shown at all. */
export interface HostedAccess {
  /** False when this build has no publishable key. */
  readonly configured: boolean;
  /** Loads Clerk and the account code on first use (the page's lazy chunk) and resolves with its controller. */
  connect(): Promise<AccountRuntime>;
  /** Show the Account panel (sign in, buy credit). */
  openAccount(): void;
  /** Test seam: how long to wait for sign-in to load. */
  readonly loadTimeoutMs?: number | undefined;
}

export interface StudioDeps {
  readonly domain: string;
  readonly ruleset: Ruleset;
  readonly env: StudioEnv;
  readonly db: HostDb;
  /** Swaps the decoded pack behind the renderer (live), or back to placeholders with undefined. */
  readonly apply: (art: DecodedArt | undefined) => void;
  readonly packKey: string;
  /** Hosted generation. Leave out and the studio is the bring-your-own-key studio. */
  readonly hosted?: HostedAccess | undefined;
  /** Test seam: how strips are decoded. */
  readonly decode?: Parameters<typeof decodeParsed>[1];
}

export interface HostedState {
  readonly source: DrawSource;
  readonly available: boolean;
  readonly unavailableWhy: string | undefined;
  readonly phase: 'idle' | 'connecting' | 'ready' | 'failed';
  readonly signedIn: boolean;
  readonly balanceMicroUsd: number | undefined;
  readonly markup: number;
  readonly chargedMicroUsd: number;
  readonly freeRedraws: number;
  readonly problem: string | undefined;
}

export interface StudioState {
  readonly slots: readonly SlotSpec[];
  readonly style: StyleGuide;
  readonly hasKey: boolean;
  readonly keyRemembered: boolean;
  readonly proxyUrl: string | undefined;
  readonly modelChoices: readonly ModelChoiceView[];
  readonly spendCapUsd: number;
  readonly plan: Plan | null;
  readonly anchorPlan: AnchorPlan | null;
  readonly anchors: readonly { readonly id: string; readonly src: string }[];
  readonly chosenAnchorId: string | undefined;
  readonly status: PipelineStatus;
  readonly artLookup: ArtLookup | undefined;
  readonly packSlots: number;
  readonly error: string | null;
  /** Present only when the host offers hosted drawing. */
  readonly hosted: HostedState | undefined;
}

const ROLE_CHOICES: readonly { readonly role: StepRole; readonly label: string }[] = [
  { role: 'anchor', label: 'Style anchor' },
  { role: 'base', label: 'Unit and building first picture' },
  { role: 'strip', label: 'Animation strips' },
  { role: 'icon', label: 'Icons' },
  { role: 'terrain', label: 'Terrain tiles' },
];

/** An error whose text is already written for the person. */
class PlainError extends Error {}

const words = (e: unknown, redact: (t: string) => string): string => {
  if (e instanceof PlainError || e instanceof PipelineError || e instanceof ArtPackError || isFalError(e)) return redact(e.message);
  const m = e instanceof Error ? e.message : '';
  return redact(m ? `Something went wrong: ${m}` : 'Something went wrong. Nothing was lost; try again.');
};

/** The ruleset's art direction. The ruleset carries none (G-RTS-94), so the host writes it from the ruleset's own name and faction text. */
export function styleGuideFor(ruleset: Ruleset): StyleGuide {
  const factions = ruleset.factions.map((f) => `${f.name}: ${f.blurb}`).join(' ');
  return StyleGuideSchema.parse({ ...DEFAULT_STYLE_GUIDE, id: ruleset.id, name: ruleset.name, themeText: `Original art for ${ruleset.name}. ${factions}`.slice(0, 600) });
}

/** Maps the ruleset's art slots onto the add-on's structural slot spec, with the unit or building name as the role label. */
export function slotSpecsFor(ruleset: Ruleset): SlotSpec[] {
  const names = new Map<string, string>([...ruleset.units, ...ruleset.buildings].map((d) => [d.id, d.name]));
  const factions = new Map(ruleset.factions.map((f) => [f.id, f]));
  const resourceOf = new Map(ruleset.resources.map((r) => [r.nodeRole as string, r.name]));
  const terrain = new Map(ruleset.terrain.map((t) => [`terrain:${t.id}`, t.name]));
  return enumerateArtSlots(ruleset).slots.map((s) => {
    const f = factions.get(s.key.faction);
    const mapped = (f?.roles as Record<string, { def?: string } | undefined> | undefined)?.[s.key.subject]?.def;
    const role = (mapped && names.get(mapped)) ?? terrain.get(s.key.subject) ?? (resourceOf.has(s.key.subject) ? `${resourceOf.get(s.key.subject)} deposit` : undefined);
    return slotSpecFromArtSlot(s, { ...(role ? { role } : {}), ...(f ? { factionText: f.blurb.slice(0, 400) } : {}) });
  });
}

const blobUrl = (bytes: Uint8Array): string => {
  const mime = sniffMime(bytes);
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') return URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
};

export interface Studio {
  getState(): StudioState;
  subscribe(fn: () => void): () => void;
  /** Loads the saved pack (if any) into the state. Reads local files only. */
  start(): Promise<void>;
  dispose(): void;
  /** Choose who draws: the person's own key (default) or the hosted service. */
  setSource(source: DrawSource): Promise<void>;
  openAccount(): void;
  saveKey(key: string, remember: boolean): string | void;
  forgetKey(): void;
  setProxy(url: string): string | void;
  setModel(role: string, id: string): void;
  setSpendCap(usd: number): void;
  estimate(req: ArtStudioRequest): Promise<void>;
  estimateAnchors(): void;
  generate(req: ArtStudioRequest, o: { confirmed: boolean }): Promise<void>;
  generateAnchors(o: { confirmed: boolean }): Promise<void>;
  chooseAnchor(id: string): void;
  cancel(): void;
  exportPack(): void;
  importPack(file: { readonly size: number; text(): Promise<string> }): Promise<void>;
  /** Back to placeholder art: forgets the saved pack. */
  removePack(): Promise<void>;
}

export function createStudio(deps: StudioDeps): Studio {
  const { env, domain, ruleset } = deps;
  const credentials = createCredentialStore(env.localStorage);
  const fal = createFalClient({ fetch: (u, i) => env.fetch(u, i), credentials });
  const style = styleGuideFor(ruleset);
  const slots = slotSpecsFor(ruleset);
  const bySlotKey = new Map(slots.map((s) => [s.key, s]));
  let models: Partial<Record<StepRole, ModelChoice>> = {};
  let anchorBytes = new Map<string, Uint8Array>();
  let chosenAnchor: Uint8Array | undefined;
  let manifest: ArtPackManifest | undefined;
  let decoded: DecodedArt | undefined;
  let state: StudioState;
  let status = initialStatus();
  const listeners = new Set<() => void>();
  const redact = (t: string): string => credentials.redact(t);

  const pipelineBase = (prefix: string) => ({
    codec: env.codec ?? createBrowserCodec(),
    store: createIndexedDbStore({ factory: env.indexedDB }),
    clock: { now: env.now },
    ids: { next: (() => { let n = 0; return () => `${prefix}-${++n}`; })() },
    onEvent: (e: Parameters<typeof reduceStatus>[1]) => {
      status = reduceStatus(status, e);
      set({ status });
    },
  });
  const pipeline = createPipeline({ fal, ...pipelineBase('run') });

  // Hosted drawing (made on first use): the same pipeline over the platform's gateway. The cache keys it builds hold no user id or token.
  let source: DrawSource = 'own-key';
  let hostedPhase: HostedState['phase'] = 'idle';
  let hostedProblem: string | undefined;
  let chargedMicro = 0;
  let freeRedrawCount = 0;
  let creditOutWords: string | undefined;
  let runtime: AccountRuntime | undefined;
  let unsubAccount: (() => void) | undefined;
  let hostedPipeline: ArtPipeline | undefined;
  const hostedPipelineFor = (rt: AccountRuntime): ArtPipeline => {
    hostedPipeline ??= createPipeline({
      fal: createHostedFalGateway({
        gateway: rt.controller.client,
        fetch: (u, i) => env.fetch(u, i),
        onCharge: (c: HostedCharge) => {
          chargedMicro += c.quoteMicroUsd;
          if (c.freeRedraw) freeRedrawCount++;
          rt.controller.noteBalance(c.balanceMicroUsd);
          set();
        },
        onCreditOut: (m) => void (creditOutWords = m),
        onRefund: (r) => {
          chargedMicro = Math.max(0, chargedMicro - r.quoteMicroUsd);
          void rt.controller.refreshBalance();
          set();
        },
      }),
      ...pipelineBase('hosted'),
    });
    return hostedPipeline;
  };
  const active = (): ArtPipeline => (source === 'hosted' && runtime ? hostedPipelineFor(runtime) : pipeline);

  const choiceViews = (): ModelChoiceView[] =>
    ROLE_CHOICES.map(({ role, label }) => {
      const def = DEFAULT_MODEL_PLAN[role].primary;
      const kind = MODELS[def]?.kind ?? 't2i';
      const ids = modelsOfKind(kind).map((m) => m.id).filter((id) => ALLOWED_MODEL_IDS.includes(id));
      return { role, label, options: ids.map((id) => ({ id, label: MODELS[id]?.label ?? id })), value: models[role]?.primary ?? def };
    });

  let spendCapUsd = 5;
  let plan: Plan | null = null;
  let anchorPlan: AnchorPlan | null = null;
  let anchors: { id: string; src: string }[] = [];
  let chosenAnchorId: string | undefined;
  let error: string | null = null;

  const hostedState = (): HostedState | undefined => {
    if (!deps.hosted) return undefined;
    const acct = runtime?.controller.getState();
    let phase = hostedPhase;
    let problem = hostedProblem;
    if (phase === 'ready' && acct) {
      if (acct.auth === 'loading') phase = 'connecting';
      else if (acct.auth === 'failed') {
        phase = 'failed';
        problem = 'Sign-in could not load. Check the connection. The Art Studio with your own key still works.';
      } else if (acct.pricingStatus === 'error') {
        phase = 'failed';
        problem = acct.pricingError;
      } else if (acct.pricingStatus !== 'ready') phase = 'connecting';
    }
    return {
      source,
      available: deps.hosted.configured,
      unavailableWhy: deps.hosted.configured ? undefined : HOSTED_NOT_CONFIGURED_WORDS,
      phase,
      signedIn: acct?.auth === 'signedIn',
      balanceMicroUsd: acct?.balanceMicroUsd,
      markup: acct?.pricing?.markup ?? 2,
      chargedMicroUsd: chargedMicro,
      freeRedraws: freeRedrawCount,
      problem,
    };
  };

  const snapshot = (): StudioState => ({
    slots,
    style,
    hasKey: credentials.hasKey(),
    keyRemembered: credentials.isRemembered(),
    proxyUrl: credentials.getProxyUrl(),
    modelChoices: choiceViews(),
    spendCapUsd,
    plan,
    anchorPlan,
    anchors,
    chosenAnchorId,
    status,
    artLookup: decoded?.pack.lookup,
    packSlots: manifest ? Object.keys(manifest.slots).length : 0,
    error,
    hosted: hostedState(),
  });
  state = snapshot();
  const set = (patch: { [K in keyof StudioState]?: unknown } = {}): void => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'plan') plan = v as Plan | null;
      else if (k === 'anchorPlan') anchorPlan = v as AnchorPlan | null;
      else if (k === 'error') error = v as string | null;
      else if (k === 'spendCapUsd') spendCapUsd = v as number;
      else if (k === 'anchors') anchors = v as typeof anchors;
      else if (k === 'chosenAnchorId') chosenAnchorId = v as string | undefined;
    }
    state = snapshot();
    listeners.forEach((f) => f());
  };
  credentials.subscribe(() => set());

  /** Reads the page's policies without calling fal: `<meta>` policies, and the response header of this same page (one request to this site). */
  async function blockedByPolicy(probes: readonly string[] = FAL_PROBE_URLS): Promise<boolean> {
    const policies = metaPolicies(env.document);
    try {
      const res = await env.fetch(env.pageUrl, { method: 'HEAD', cache: 'no-store' });
      const header = res.headers.get('content-security-policy');
      if (header) policies.push(header);
    } catch {
      /* the page itself could not be asked; the browser's own report below still catches a block */
    }
    return policies.some((p) => probes.some((u) => !connectAllows(p, u, env.pageUrl)));
  }

  // The browser reports a blocked call as an event; a block the header check missed (an unusual policy) is still explained in plain words.
  const onViolation = (e: Event): void => {
    const v = e as Partial<SecurityPolicyViolationEvent>;
    if (/connect-src|default-src/.test(v.violatedDirective ?? '') && /fal\.(run|ai|media)/.test(v.blockedURI ?? '')) set({ error: source === 'hosted' ? CSP_HOSTED_BLOCKED_WORDS : CSP_BLOCKED_WORDS });
  };
  env.document.addEventListener('securitypolicyviolation', onViolation);

  const guard = async <T>(f: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await f();
    } catch (e) {
      set({ error: words(e, redact) });
      return undefined;
    }
  };

  /** Why a hosted batch cannot start now, in plain words; undefined when it can (or when the studio is not in hosted mode). */
  const hostedStopWords = (): string | undefined => {
    if (source !== 'hosted') return undefined;
    const h = hostedState();
    if (!h || h.phase !== 'ready') return 'Your account is not ready yet. Wait for it to load, or press Try again.';
    if (!h.signedIn) return 'Sign in under Account to draw with hosted generation.';
    if ((h.balanceMicroUsd ?? 0) <= 0) return 'You have no credit. Add credit under Account to draw with hosted generation.';
    return undefined;
  };

  const request = (req: ArtStudioRequest): GenerateRequest => {
    const chosen = req.slotKeys.map((k) => bySlotKey.get(k)).filter((s): s is SlotSpec => !!s);
    return {
      mode: req.mode,
      slots: chosen,
      style,
      seed: SEED,
      spendCapUsd,
      models,
      ...(chosenAnchor ? { anchor: chosenAnchor } : {}),
      ...(req.mode === 'freeform' ? { freeformPrompt: req.freeformPrompt ?? '' } : {}),
    };
  };

  async function persist(next: ArtPackManifest): Promise<void> {
    const text = serializeArtPack(next, [credentials.getKey()]);
    try {
      await deps.db.putWithText({ k: deps.packKey, domain, savedAt: env.now(), bytes: text.length }, text);
    } catch (e) {
      throw new PlainError(storageErrorWords(e));
    }
    const art = await decodeParsed(parseArtPack(text), deps.decode);
    manifest = next;
    decoded = art;
    deps.apply(art);
  }

  return {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    async start() {
      await guard(async () => {
        const text = await deps.db.text(deps.packKey);
        if (!text) return;
        const pack = parseArtPack(text);
        manifest = pack.manifest;
        decoded = await decodeParsed(pack, deps.decode);
        deps.apply(decoded);
        set();
      });
    },
    dispose: () => {
      env.document.removeEventListener('securitypolicyviolation', onViolation);
      unsubAccount?.();
    },
    async setSource(next) {
      if (next === 'own-key') {
        source = 'own-key';
        return set({ plan: null, anchorPlan: null, error: null });
      }
      if (!deps.hosted?.configured) return set({ error: HOSTED_NOT_CONFIGURED_WORDS });
      source = 'hosted';
      hostedPhase = 'connecting';
      hostedProblem = undefined;
      set({ plan: null, anchorPlan: null, error: null });
      try {
        runtime = runtime ?? (await deps.hosted.connect());
        unsubAccount ??= runtime.controller.subscribe(() => set());
        await runtime.controller.open();
        hostedPhase = 'ready';
        set();
        // Clerk may still be loading; if it never finishes, say so rather than wait for ever.
        const limit = deps.hosted.loadTimeoutMs ?? HOSTED_LOAD_TIMEOUT_MS;
        const rt = runtime;
        setTimeout(() => {
          if (source === 'hosted' && rt.controller.getState().auth === 'loading') {
            hostedPhase = 'failed';
            hostedProblem = "Sign-in could not load. This site's security policy or the network blocked the sign-in service. The Art Studio with your own fal key still works.";
            set();
          }
        }, limit);
      } catch (e) {
        hostedPhase = 'failed';
        hostedProblem = words(e, redact);
        set();
      }
    },
    openAccount: () => deps.hosted?.openAccount(),
    saveKey(key, remember) {
      try {
        credentials.setKey(key, { remember });
        set({ error: null });
      } catch (e) {
        return words(e, redact);
      }
    },
    forgetKey: () => credentials.forgetKey(),
    setProxy(url) {
      try {
        credentials.setProxyUrl(url.trim() === '' ? undefined : url);
        set();
      } catch (e) {
        return words(e, redact);
      }
    },
    setModel(role, id) {
      const r = role as StepRole;
      if (!MODELS[id] || !DEFAULT_MODEL_PLAN[r]) return;
      models = { ...models, [r]: { primary: id, fallbacks: DEFAULT_MODEL_PLAN[r].fallbacks.filter((f) => f !== id) } };
      set({ plan: null, anchorPlan: null });
    },
    setSpendCap: (usd) => set({ spendCapUsd: Number.isFinite(usd) && usd >= 0 ? usd : 5, plan: null, anchorPlan: null }),
    async estimate(req) {
      set({ error: null });
      const p = await guard(() => active().plan(request(req)));
      if (p) set({ plan: p });
    },
    estimateAnchors() {
      set({ error: null });
      try {
        set({ anchorPlan: active().planAnchors({ style, seed: SEED, count: ANCHOR_COUNT, spendCapUsd }) });
      } catch (e) {
        set({ error: words(e, redact) });
      }
    },
    async generate(req, o) {
      set({ error: null });
      const stopped = hostedStopWords();
      if (stopped) return set({ error: stopped });
      if (await blockedByPolicy(source === 'hosted' ? HOSTED_PROBE_URLS : FAL_PROBE_URLS)) return set({ error: source === 'hosted' ? CSP_HOSTED_BLOCKED_WORDS : CSP_BLOCKED_WORDS });
      status = initialStatus();
      chargedMicro = 0;
      freeRedrawCount = 0;
      creditOutWords = undefined;
      const pl = active();
      const result = await guard(() => pl.run(request(req), o));
      if (source === 'hosted') void runtime?.controller.refreshBalance();
      if (creditOutWords) set({ error: creditOutWords });
      if (!result) return;
      const fresh = await guard(() => pl.packFromResult(result, { style, ...(chosenAnchor ? { anchor: chosenAnchor } : {}) }));
      if (!fresh || !Object.keys(fresh.slots).length) {
        if (result.message) set({ error: redact(result.message) });
        return;
      }
      // Several runs add up: a new run replaces only the slots it drew.
      const merged = manifest
        ? ArtPackManifestSchema.parse({ ...manifest, createdAt: fresh.createdAt, models: [...new Set([...manifest.models, ...fresh.models])].sort(), costUsd: Math.round((manifest.costUsd + fresh.costUsd) * 10000) / 10000, slots: { ...manifest.slots, ...fresh.slots } })
        : fresh;
      await guard(() => persist(merged));
      set();
    },
    async generateAnchors(o) {
      set({ error: null });
      const stopped = hostedStopWords();
      if (stopped) return set({ error: stopped });
      if (await blockedByPolicy(source === 'hosted' ? HOSTED_PROBE_URLS : FAL_PROBE_URLS)) return set({ error: source === 'hosted' ? CSP_HOSTED_BLOCKED_WORDS : CSP_BLOCKED_WORDS });
      chargedMicro = 0;
      freeRedrawCount = 0;
      creditOutWords = undefined;
      const out: AnchorCandidate[] | undefined = await guard(() => active().generateAnchors({ style, seed: SEED, count: ANCHOR_COUNT, spendCapUsd }, o));
      if (source === 'hosted') void runtime?.controller.refreshBalance();
      if (creditOutWords) set({ error: creditOutWords });
      if (!out) return;
      anchorBytes = new Map(out.map((c) => [c.id, c.bytes]));
      set({ anchors: out.map((c) => ({ id: c.id, src: blobUrl(c.bytes) })), chosenAnchorId: undefined });
    },
    chooseAnchor(id) {
      chosenAnchor = anchorBytes.get(id);
      set({ chosenAnchorId: chosenAnchor ? id : undefined, plan: null });
    },
    cancel: () => active().cancel(),
    exportPack() {
      if (!manifest) return set({ error: 'There is no generated art to save yet.' });
      try {
        env.download(`${domain}-art-pack.json`, serializeArtPack(manifest, [credentials.getKey()]));
      } catch (e) {
        set({ error: words(e, redact) });
      }
    },
    async importPack(file) {
      set({ error: null });
      if (file.size > MAX_PACK_BYTES) return set({ error: 'That file is too large to be an art pack.' });
      await guard(async () => {
        const pack = parseArtPack(await file.text());
        await persist(pack.manifest);
        set();
      });
    },
    async removePack() {
      await guard(async () => {
        await deps.db.remove(deps.packKey);
        manifest = undefined;
        decoded = undefined;
        deps.apply(undefined);
        set();
      });
    },
  };
}

export { LABEL_AI };
