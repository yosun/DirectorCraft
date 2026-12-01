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
  type ArtPackManifest,
  type ArtStudioRequest,
  type FetchLike,
  type GenerateRequest,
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

export interface StudioDeps {
  readonly domain: string;
  readonly ruleset: Ruleset;
  readonly env: StudioEnv;
  readonly db: HostDb;
  /** Swaps the decoded pack behind the renderer (live), or back to placeholders with undefined. */
  readonly apply: (art: DecodedArt | undefined) => void;
  readonly packKey: string;
  /** Test seam: how strips are decoded. */
  readonly decode?: Parameters<typeof decodeParsed>[1];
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

  const pipeline = createPipeline({
    fal,
    codec: env.codec ?? createBrowserCodec(),
    store: createIndexedDbStore({ factory: env.indexedDB }),
    clock: { now: env.now },
    ids: { next: (() => { let n = 0; return () => `run-${++n}`; })() },
    onEvent: (e) => {
      status = reduceStatus(status, e);
      set({ status });
    },
  });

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
  async function blockedByPolicy(): Promise<boolean> {
    const policies = metaPolicies(env.document);
    try {
      const res = await env.fetch(env.pageUrl, { method: 'HEAD', cache: 'no-store' });
      const header = res.headers.get('content-security-policy');
      if (header) policies.push(header);
    } catch {
      /* the page itself could not be asked; the browser's own report below still catches a block */
    }
    return policies.some((p) => FAL_PROBE_URLS.some((u) => !connectAllows(p, u, env.pageUrl)));
  }

  // The browser reports a blocked call as an event; a block the header check missed (an unusual policy) is still explained in plain words.
  const onViolation = (e: Event): void => {
    const v = e as Partial<SecurityPolicyViolationEvent>;
    if (/connect-src|default-src/.test(v.violatedDirective ?? '') && /fal\.(run|ai|media)/.test(v.blockedURI ?? '')) set({ error: CSP_BLOCKED_WORDS });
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
    dispose: () => env.document.removeEventListener('securitypolicyviolation', onViolation),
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
      const p = await guard(() => pipeline.plan(request(req)));
      if (p) set({ plan: p });
    },
    estimateAnchors() {
      set({ error: null });
      try {
        set({ anchorPlan: pipeline.planAnchors({ style, seed: SEED, count: ANCHOR_COUNT, spendCapUsd }) });
      } catch (e) {
        set({ error: words(e, redact) });
      }
    },
    async generate(req, o) {
      set({ error: null });
      if (await blockedByPolicy()) return set({ error: CSP_BLOCKED_WORDS });
      status = initialStatus();
      const result = await guard(() => pipeline.run(request(req), o));
      if (!result) return;
      const fresh = await guard(() => pipeline.packFromResult(result, { style, ...(chosenAnchor ? { anchor: chosenAnchor } : {}) }));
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
      if (await blockedByPolicy()) return set({ error: CSP_BLOCKED_WORDS });
      const out: AnchorCandidate[] | undefined = await guard(() => pipeline.generateAnchors({ style, seed: SEED, count: ANCHOR_COUNT, spendCapUsd }, o));
      if (!out) return;
      anchorBytes = new Map(out.map((c) => [c.id, c.bytes]));
      set({ anchors: out.map((c) => ({ id: c.id, src: blobUrl(c.bytes) })), chosenAnchorId: undefined });
    },
    chooseAnchor(id) {
      chosenAnchor = anchorBytes.get(id);
      set({ chosenAnchorId: chosenAnchor ? id : undefined, plan: null });
    },
    cancel: () => pipeline.cancel(),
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
