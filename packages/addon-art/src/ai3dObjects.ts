/**
 * 3D objects through AI3D (api.ai3d.dev), splats first, with an intermediary picture the person approves:
 *
 *   text  -> Sana Sprint draws a picture (AI3D, about 8 s)
 *         -> a vision model checks it as input for picture-to-3D (Muse Ember on Meta Model API, about 5 s; optional)
 *         -> the person may have it fixed (FLUX.3 Klein edit on AI3D, Muse Image on Meta Model API, or GPT Image 2.6 on OpenAI)
 *         -> the person approves one version
 *         -> Idol or TripoSplat (AI3D) turns it into a Gaussian splat
 *   picture -> Idol or TripoSplat directly.
 *
 * Measured live on 2026-12-03 with the owner's keys: Sana Sprint 8.4 s; Muse Ember check 5.0 s; FLUX.3 Klein edit 7.6 s; Muse Image
 * 9.7 s; GPT Image 2.6 Flare (low) 6.6 s; Idol through Muna ("Real photo") 13.8 s and $0.01; Idol through the Hugging Face route
 * ("Synthetic") 87 s and $0.10; both returned a 262,144-splat binary PLY. TripoSplat answered 503 "model pricing is temporarily
 * unavailable" that day, so its button says what AI3D says.
 *
 * AI3D sends no cross-origin headers, so the page calls it through a path on its own site (`/ai3d` by default); the local dev and preview
 * servers forward that path (apps/host/vite.config.ts). Meta Model API and OpenAI accept browser calls (CORS) but the site's own security
 * policy must allow them. Keys are the person's own: kept in memory, in this browser only when asked, sent only to their own service.
 * Nothing runs at import or construction; every call is a person's button press.
 */
import type {
  DraftRequest,
  GeneratedObjectFile,
  ImageAccess,
  ImageStore,
  ObjectChoice,
  ObjectGenRequest,
  ObjectGenResult,
  ObjectImageInput,
  ObjectKeySlot,
  ObjectRouteInfo,
  ObjectService,
  PictureCheck,
  PictureDraft,
  PictureFixer,
} from '@directorcraft/shared';
import { memoryImageStore } from '@directorcraft/shared';
import { keyProblem, redact, type StorageLike } from './credentials';
import { systemClock } from './fal';
import { PICTURE_PROMPT_SUFFIX, toDataUri } from './objectModels';
import { objectSlug } from './objectService';

export const AI3D_OBJECT_PATH = '/ai3d';
export const AI3D_ORIGIN = 'https://api.ai3d.dev';
export const META_API = 'https://api.meta.ai/v1';
export const OPENAI_API = 'https://api.openai.com/v1';
/** Shared with AI Render's video step, so one AI3D key serves both. */
export const AI3D_KEY_STORAGE = 'directorcraft.addon-render.ai3d-key';
export const META_KEY_STORAGE = 'directorcraft.objects.meta-key';
export const OPENAI_KEY_STORAGE = 'directorcraft.objects.openai-key';

export const AI3D_MODELS = { draw: 'sana-sprint', klein: 'flux-3-klein-edit', idol: 'idol', triposplat: 'triposplat' } as const;
export const META_MODELS = { check: 'muse-ember-1.0', image: 'muse-image-1.0' } as const;
export const OPENAI_IMAGE_MODEL = 'gpt-image-2.6-flare';

/**
 * Estimated dollars, read 2026-12-03 from AI3D's /v2/billing/prices and the providers' pages. Sana Sprint reserves 2 megapixels at
 * $0.0025; FLUX.3 Klein edit reserves 2 at $0.009; Idol is $0.01 through Muna ("Real photo") and $0.10 otherwise; TripoSplat reserves
 * 30 Tripo credits at $0.01. Muse Ember and GPT Image are billed by tokens; the figures for them are rough estimates.
 */
export const AI3D_PRICE_USD = { draw: 0.005, check: 0.005, klein: 0.018, muse: 0.01, gpt: 0.02, idolFast: 0.01, idolRender: 0.1, triposplat: 0.3 } as const;

export const SPLAT_CHOICES: readonly ObjectChoice[] = [
  { id: 'idol-fast', label: 'Idol, fast', estimateUsd: AI3D_PRICE_USD.idolFast, typicalSeconds: 15, note: 'About 15 seconds. Works for photos and for drawn pictures.' },
  { id: 'idol-render', label: 'Idol, render mode', estimateUsd: AI3D_PRICE_USD.idolRender, typicalSeconds: 90, note: 'Tighter framing made for renders and drawn pictures; slower.' },
  { id: 'triposplat', label: 'TripoSplat', estimateUsd: AI3D_PRICE_USD.triposplat, typicalSeconds: 60, note: "Tripo's picture-to-splat model." },
];

// ------------------------------------------------------------------ keys

/** One bring-your-own key: in memory, and in this browser's storage only when asked. Never logged or put in a message. */
export function createKeySlot(o: { id: string; label: string; purpose: string; getUrl: string; storageName: string; storage?: StorageLike | undefined }): ObjectKeySlot & { get(): string | undefined; subscribe(fn: () => void): () => void } {
  const listeners = new Set<() => void>();
  const read = (): string | null => {
    try {
      return o.storage?.getItem(o.storageName) ?? null;
    } catch {
      return null;
    }
  };
  let key: string | undefined = read() ?? undefined;
  let remembered = key !== undefined;
  let access: ImageAccess = { hasKey: !!key, remembered };
  const emit = () => {
    access = { hasKey: !!key, remembered };
    listeners.forEach((l) => l());
  };
  return {
    id: o.id,
    label: o.label,
    purpose: o.purpose,
    getUrl: o.getUrl,
    access: () => access,
    get: () => key,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    saveKey(raw, remember) {
      const k = raw.trim();
      const bad = keyProblem(k);
      if (bad) return bad.replace('The key', `The ${o.label}`);
      key = k;
      remembered = false;
      let problem: string | null = null;
      try {
        if (remember && o.storage) {
          o.storage.setItem(o.storageName, k);
          remembered = true;
        } else o.storage?.removeItem(o.storageName);
      } catch {
        problem = `This browser would not save the ${o.label}; it stays in memory until you close the page.`;
      }
      emit();
      return problem;
    },
    forgetKey() {
      key = undefined;
      remembered = false;
      try {
        o.storage?.removeItem(o.storageName);
      } catch {
        /* nothing saved */
      }
      emit();
    },
  };
}

// ------------------------------------------------------------------ environment

export interface Ai3dObjectEnv {
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly keyStorage?: StorageLike | undefined;
  /** Where object files are kept (the host passes its IndexedDB store). */
  readonly store?: ImageStore | undefined;
  /** Where AI3D is reached from this page. Default `/ai3d`. */
  readonly ai3dBase?: string | undefined;
  readonly document?: Pick<Document, 'addEventListener'> | undefined;
  /** A fresh id for each AI3D job (its Idempotency-Key). The host supplies it; this module reads no randomness. */
  readonly newId: () => string;
  /** Waits between polls (tests pass an instant one). */
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
}

const realSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });

export const AI3D_NO_PATH_WORDS =
  'This page has no connection to AI3D. AI3D does not accept calls from web pages, so DirectorCraft reaches it through a path on its own server (/ai3d). Run DirectorCraft on your own computer (pnpm dev), or ask the owner to turn that path on. Importing your own 3D files still works.';

/** Plain words for an AI3D answer that is not a success. */
export function ai3dWords(status: number, detail: string, what: string): string {
  const d = detail.toLowerCase();
  if (status === 401) return 'AI3D did not accept the key. It may be wrong or revoked.';
  if (status === 402 || /credit|insufficient|balance/.test(d)) return 'The AI3D account has no credit left. Add credit on api.ai3d.dev and try again.';
  if (status === 403) return `AI3D refused this key for ${what}. The key needs write permission and must allow this model.`;
  if (status === 429) return 'AI3D is busy or the request limit was reached. Wait a moment and try again.';
  if (status === 503 && /pricing/.test(d)) return `AI3D cannot price ${what} right now, so it did not start. Try again shortly, or pick another model.`;
  if (status === 422 || status === 400) return `AI3D could not use this request for ${what}.`;
  if (status >= 500) return `AI3D had a problem on its side with ${what}. Try again shortly.`;
  return `AI3D answered ${status} for ${what}.`;
}

interface Ai3dArtifact {
  readonly name?: string;
  readonly role?: string;
  readonly content_type?: string;
  readonly download_url?: string;
}
interface Ai3dJob {
  readonly id?: string;
  readonly status?: string;
  readonly error?: unknown;
  readonly artifacts?: readonly Ai3dArtifact[];
}

const isAbort = (e: unknown) => e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');
const cancelled = () => new Error('Cancelled.');

// ------------------------------------------------------------------ the service

export interface Ai3dObjectService extends ObjectService {
  readonly ai3dKey: ReturnType<typeof createKeySlot>;
}

export function createAi3dObjectService(env: Ai3dObjectEnv): Ai3dObjectService {
  const base = (env.ai3dBase ?? AI3D_OBJECT_PATH).replace(/\/$/, '');
  const sleep = env.sleep ?? realSleep;
  const now = env.now ?? systemClock.now;
  const newId = () => env.newId().replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 100);
  const ai3dKey = createKeySlot({ id: 'ai3d', label: 'AI3D key', purpose: 'Draws the picture, fixes it with FLUX.3 Klein, and makes the 3D splat.', getUrl: 'https://api.ai3d.dev/v2/#api-keys-heading', storageName: AI3D_KEY_STORAGE, storage: env.keyStorage });
  const metaKey = createKeySlot({ id: 'meta', label: 'Meta Model API key', purpose: 'Optional: checks each picture with Muse Ember, and fixes it with Muse Image.', getUrl: 'https://dev.meta.ai/api-keys', storageName: META_KEY_STORAGE, storage: env.keyStorage });
  const openaiKey = createKeySlot({ id: 'openai', label: 'OpenAI key', purpose: 'Optional: fixes a picture with GPT Image 2.6.', getUrl: 'https://platform.openai.com/api-keys', storageName: OPENAI_KEY_STORAGE, storage: env.keyStorage });
  const slots = [ai3dKey, metaKey, openaiKey];
  const secrets = () => slots.map((k) => k.get());
  const clean = (m: string) => redact(m, secrets());

  // Hosts the browser reported blocked by this page's security policy.
  const blocked = new Set<string>();
  env.document?.addEventListener('securitypolicyviolation', (e) => {
    const v = e as Partial<SecurityPolicyViolationEvent>;
    try {
      const u = new URL(v.blockedURI ?? '');
      if (/(^|\.)(meta\.ai|openai\.com|ai3d\.dev)$/.test(u.hostname)) blocked.add(u.host);
    } catch {
      /* not an address */
    }
  });
  const networkWords = (host: string) =>
    blocked.has(host)
      ? `This site's security policy blocks ${host}. Ask the owner to allow it, or run DirectorCraft on your own computer (pnpm dev).`
      : `The browser could not reach ${host}. Check the connection and try again.`;

  // ---------------------------------------------------------------- AI3D

  function need(slot: ReturnType<typeof createKeySlot>): string {
    const k = slot.get();
    if (!k) throw new Error(`Add your ${slot.label} first.`);
    return k;
  }

  async function ai3d(path: string, init: RequestInit & { signal?: AbortSignal | undefined }, what: string): Promise<Response> {
    const key = need(ai3dKey);
    let res: Response;
    try {
      res = await env.fetch(`${base}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${key}` }, credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch (e) {
      if (init.signal?.aborted || isAbort(e)) throw cancelled();
      throw new Error(networkWords(new URL(AI3D_ORIGIN).host));
    }
    // A page without the /ai3d path answers with its own start page.
    if ((res.headers.get('content-type') ?? '').includes('text/html')) throw new Error(AI3D_NO_PATH_WORDS);
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 500);
      } catch {
        /* no body */
      }
      throw new Error(clean(ai3dWords(res.status, detail, what)));
    }
    return res;
  }
  const json = async <T,>(res: Response): Promise<T> => {
    try {
      return (await res.json()) as T;
    } catch {
      throw new Error('AI3D sent an answer that could not be read.');
    }
  };

  async function upload(image: ObjectImageInput, signal?: AbortSignal): Promise<string> {
    const form = new FormData();
    form.append('image', new Blob([image.bytes as unknown as BlobPart], { type: image.type }), `picture.${image.type.split('/')[1]}`);
    const j = await json<{ image_url?: string }>(await ai3d('/v2/uploads', { method: 'POST', body: form, signal }, 'the picture upload'));
    if (!j.image_url) throw new Error('AI3D did not return an address for the picture.');
    return j.image_url;
  }

  /** Submit one job and wait for it. Never submits twice: a job AI3D may have accepted is reported, not retried. */
  async function runJob(body: Record<string, unknown>, what: string, o: { signal?: AbortSignal | undefined; onStatus?: ((w: string) => void) | undefined; working: string; deadlineMs: number }): Promise<Ai3dJob> {
    o.onStatus?.("waiting in AI3D's queue");
    const sub = await json<Ai3dJob>(await ai3d('/v2/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `dc-${newId()}` }, body: JSON.stringify(body), signal: o.signal }, what));
    const id = sub.id;
    if (!id) throw new Error('AI3D did not return a job number.');
    const start = now();
    let job = sub;
    let wait = 1000;
    for (;;) {
      if (job.status === 'succeeded') return job;
      if (job.status === 'failed') {
        const why = typeof job.error === 'string' ? job.error : job.error && typeof job.error === 'object' ? String((job.error as { message?: unknown }).message ?? '') : '';
        throw new Error(clean(`AI3D could not finish ${what}${why ? `: ${why.slice(0, 200)}` : '.'}`));
      }
      if (job.status === 'submission_unknown') throw new Error(`AI3D may have started ${what} but did not confirm it (job ${id}). Check it on api.ai3d.dev before trying again; nothing was sent twice.`);
      if (now() - start > o.deadlineMs) throw new Error(`${what[0]!.toUpperCase()}${what.slice(1)} is taking longer than ${Math.round(o.deadlineMs / 60000)} minutes. The job (${id}) may still finish on AI3D and be billed; check it on api.ai3d.dev.`);
      o.onStatus?.(job.status === 'running' || job.status === 'processing' ? o.working : "waiting in AI3D's queue");
      try {
        await sleep(wait, o.signal);
      } catch {
        throw new Error(`Cancelled here. AI3D job ${id} may still finish and be billed; check it on api.ai3d.dev.`);
      }
      wait = Math.min(wait * 1.3, 4000);
      job = await json<Ai3dJob>(await ai3d(`/v2/jobs/${encodeURIComponent(id)}`, { method: 'GET', signal: o.signal }, what));
    }
  }

  /** An artifact's bytes. Its address is on api.ai3d.dev; it is fetched through this page's AI3D path with the key. */
  async function artifact(a: Ai3dArtifact, what: string, signal?: AbortSignal): Promise<Uint8Array> {
    const u = a.download_url ?? '';
    let path: string;
    try {
      const url = new URL(u, AI3D_ORIGIN);
      if (url.origin !== AI3D_ORIGIN) throw new Error('outside');
      path = url.pathname + url.search;
    } catch {
      throw new Error('AI3D named a download address that is not on api.ai3d.dev, so nothing was fetched.');
    }
    const res = await ai3d(path, { method: 'GET', signal }, what);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) throw new Error(`AI3D sent an empty file for ${what}.`);
    return bytes;
  }
  const pickArtifact = (job: Ai3dJob, test: (a: Ai3dArtifact) => boolean) => (job.artifacts ?? []).find(test);
  const isImage = (a: Ai3dArtifact) => a.role === 'image' || /^image\//.test(a.content_type ?? '') || /\.(png|jpe?g|webp)$/i.test(a.name ?? '');
  const isSplat = (a: Ai3dArtifact) => a.role === 'splat' || /\.(ply|splat)$/i.test(a.name ?? '');
  const imageType = (a: Ai3dArtifact, bytes: Uint8Array): ObjectImageInput['type'] =>
    bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : /webp/.test(a.content_type ?? '') || bytes[8] === 0x57 ? 'image/webp' : 'image/png';

  // ---------------------------------------------------------------- the picture: draw, check, fix

  async function drawPicture(req: DraftRequest): Promise<PictureDraft> {
    need(ai3dKey);
    const prompt = req.prompt.trim();
    if (!prompt) throw new Error('Describe the object first.');
    if (prompt.length > 3000) throw new Error('Use a shorter description (under 3,000 characters).');
    const job = await runJob(
      { model: AI3D_MODELS.draw, input: { prompt: `${prompt}${PICTURE_PROMPT_SUFFIX}`, image_size: 'square_hd', output_format: 'png' } },
      'the picture',
      { signal: req.signal, onStatus: req.onStatus, working: 'drawing the picture', deadlineMs: 3 * 60_000 },
    );
    const a = pickArtifact(job, isImage);
    if (!a) throw new Error('AI3D finished without a picture.');
    req.onStatus?.('downloading the picture');
    const bytes = await artifact(a, 'the picture', req.signal);
    return { bytes, type: imageType(a, bytes), prompt, modelLabel: 'Sana Sprint (AI3D)', costUsd: AI3D_PRICE_USD.draw };
  }

  const CHECK_PROMPT = (what: string) =>
    `You check pictures before a single-image-to-3D model turns them into a 3D Gaussian splat. The person asked for: "${what}".
A good picture shows exactly one whole object matching that description, fully in frame with a margin on every side (nothing cut off), centred, on a plain uncluttered background, evenly lit, with no text, watermark, frame, extra objects or people, and with a clear three-quarter or front view.
Reply with JSON only, no other text: {"ok": true|false, "problems": ["short plain sentence", ...], "fix": "one instruction for an image editor that would fix every problem, or an empty string"}. Use an empty problems list when ok is true.`;

  async function checkPicture(o: { image: ObjectImageInput; prompt: string; signal?: AbortSignal | undefined }): Promise<PictureCheck> {
    const key = need(metaKey);
    let res: Response;
    try {
      res = await env.fetch(`${META_API}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: o.signal,
        body: JSON.stringify({
          model: META_MODELS.check,
          messages: [{ role: 'user', content: [{ type: 'text', text: CHECK_PROMPT(o.prompt.slice(0, 600)) }, { type: 'image_url', image_url: { url: toDataUri(o.image.bytes, o.image.type) } }] }],
        }),
      });
    } catch (e) {
      if (o.signal?.aborted || isAbort(e)) throw cancelled();
      throw new Error(networkWords('api.meta.ai'));
    }
    if (!res.ok) throw new Error(res.status === 401 ? 'Meta Model API did not accept the key.' : res.status === 429 ? 'Meta Model API is busy; try the check again shortly.' : `Meta Model API answered ${res.status}; the picture was not checked.`);
    const body = (await res.json().catch(() => null)) as { choices?: { message?: { content?: unknown } }[] } | null;
    const text = String(body?.choices?.[0]?.message?.content ?? '');
    return { ...parseCheck(text), modelLabel: 'Muse Ember (Meta)', costUsd: AI3D_PRICE_USD.check };
  }

  const FIX_PROMPT = (what: string, instruction: string) =>
    `${instruction.trim() || 'Make this a clean input for 3D reconstruction.'} Keep it the same ${what}. One single object, the whole object in view and centred with a margin on every side, on a plain light grey background, soft even studio light, no other objects, no text.`;

  async function fixPicture(o: { image: ObjectImageInput; prompt: string; instruction: string; fixer: string; signal?: AbortSignal | undefined; onStatus?: ((w: string) => void) | undefined }): Promise<PictureDraft> {
    const prompt = FIX_PROMPT(o.prompt.slice(0, 600), o.instruction.slice(0, 1000));
    const done = (bytes: Uint8Array, type: ObjectImageInput['type'], modelLabel: string, costUsd: number): PictureDraft => ({ bytes, type, prompt: o.prompt, modelLabel, costUsd });
    if (o.fixer === 'klein') {
      need(ai3dKey);
      o.onStatus?.('sending the picture');
      const url = await upload(o.image, o.signal);
      const job = await runJob(
        { model: AI3D_MODELS.klein, image_url: url, input: { prompt, image_size: 'square_hd', output_format: 'png', enable_prompt_expansion: false } },
        'the fixed picture',
        { signal: o.signal, onStatus: o.onStatus, working: 'fixing the picture', deadlineMs: 3 * 60_000 },
      );
      const a = pickArtifact(job, isImage);
      if (!a) throw new Error('AI3D finished without a picture.');
      const bytes = await artifact(a, 'the fixed picture', o.signal);
      return done(bytes, imageType(a, bytes), 'FLUX.3 Klein edit (AI3D)', AI3D_PRICE_USD.klein);
    }
    if (o.fixer === 'muse') {
      const key = need(metaKey);
      o.onStatus?.('fixing the picture');
      const b64 = await imagesEdit(`${META_API}/images/edits`, 'api.meta.ai', 'Meta Model API', key, o.signal, {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: META_MODELS.image, prompt, images: [{ image_url: toDataUri(o.image.bytes, o.image.type) }], n: 1, output_format: 'png', size: '1024x1024' }),
      });
      return done(b64, 'image/png', 'Muse Image (Meta)', AI3D_PRICE_USD.muse);
    }
    if (o.fixer === 'gpt') {
      const key = need(openaiKey);
      o.onStatus?.('fixing the picture');
      const form = new FormData();
      form.append('model', OPENAI_IMAGE_MODEL);
      form.append('prompt', prompt);
      form.append('image', new Blob([o.image.bytes as unknown as BlobPart], { type: o.image.type }), `picture.${o.image.type.split('/')[1]}`);
      form.append('size', '1024x1024');
      form.append('quality', 'low');
      const b64 = await imagesEdit(`${OPENAI_API}/images/edits`, 'api.openai.com', 'OpenAI', key, o.signal, { body: form });
      return done(b64, 'image/png', 'GPT Image 2.6 Flare (OpenAI)', AI3D_PRICE_USD.gpt);
    }
    throw new Error('That fixer is not available.');
  }

  /** An OpenAI-style images/edits call that answers `{ data: [{ b64_json }] }`. */
  async function imagesEdit(url: string, host: string, name: string, key: string, signal: AbortSignal | undefined, init: { headers?: Record<string, string>; body: BodyInit }): Promise<Uint8Array> {
    let res: Response;
    try {
      res = await env.fetch(url, { method: 'POST', headers: { ...(init.headers ?? {}), Authorization: `Bearer ${key}` }, body: init.body, credentials: 'omit', referrerPolicy: 'no-referrer', signal });
    } catch (e) {
      if (signal?.aborted || isAbort(e)) throw cancelled();
      throw new Error(networkWords(host));
    }
    if (!res.ok) {
      const t = (await res.text().catch(() => '')).toLowerCase();
      if (res.status === 401) throw new Error(`${name} did not accept the key.`);
      if (res.status === 429 || /quota|billing|credit/.test(t)) throw new Error(`${name} refused for quota or rate limits. Check the account and try again.`);
      if (/safety|policy|moderation/.test(t)) throw new Error(`${name} refused this picture or instruction on content grounds. Reword the instruction and try again.`);
      throw new Error(`${name} answered ${res.status}; the picture was not fixed.`);
    }
    const body = (await res.json().catch(() => null)) as { data?: { b64_json?: string }[] } | null;
    const b64 = body?.data?.[0]?.b64_json;
    if (!b64) throw new Error(`${name} answered without a picture.`);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // ---------------------------------------------------------------- the splat

  const ROUTES: readonly ObjectRouteInfo[] = [
    {
      route: 'text-splat',
      label: 'Text to 3D splat',
      modelLabel: 'Sana Sprint picture, then Idol or TripoSplat (AI3D)',
      output: ['splat'],
      estimateUsd: SPLAT_CHOICES[0]!.estimateUsd,
      typicalSeconds: SPLAT_CHOICES[0]!.typicalSeconds,
      note: 'Draws a picture of your object first. You check it, fix it if needed, and approve it; then it becomes a 3D splat.',
      draft: { modelLabel: 'Sana Sprint (AI3D)', estimateUsd: AI3D_PRICE_USD.draw, typicalSeconds: 10 },
      choices: SPLAT_CHOICES,
      keys: ['ai3d'],
    },
    {
      route: 'image',
      label: 'Picture to 3D splat',
      modelLabel: 'Idol or TripoSplat (AI3D)',
      output: ['splat'],
      estimateUsd: SPLAT_CHOICES[0]!.estimateUsd,
      typicalSeconds: SPLAT_CHOICES[0]!.typicalSeconds,
      note: 'Best for a picture of one object; the background is removed for you.',
      choices: SPLAT_CHOICES,
      keys: ['ai3d'],
    },
  ];

  async function generate(req: ObjectGenRequest): Promise<ObjectGenResult> {
    if (req.route !== 'text-splat' && req.route !== 'image') throw new Error('AI3D does not make this kind of object here.');
    need(ai3dKey);
    const image = req.image;
    if (!image || !image.bytes.length) throw new Error(req.route === 'text-splat' ? 'Draw a picture and approve it first.' : 'Choose a picture first.');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type)) throw new Error('Use a PNG, JPEG or WebP picture.');
    if (image.bytes.length > 10 * 1024 * 1024) throw new Error('Use a picture under 10 MB.');
    const choice = SPLAT_CHOICES.find((c) => c.id === (req.choice ?? SPLAT_CHOICES[0]!.id));
    if (!choice) throw new Error('Pick Idol or TripoSplat.');
    req.onStatus?.('sending the picture');
    const url = await upload(image, req.signal);
    const body =
      choice.id === 'triposplat'
        ? { model: AI3D_MODELS.triposplat, image_url: url, input: { output_format: 'ply' } }
        : { model: AI3D_MODELS.idol, image_url: url, input: { mode: choice.id === 'idol-fast' ? 'Real photo' : 'Synthetic' } };
    const job = await runJob(body, 'the 3D splat', { signal: req.signal, onStatus: req.onStatus, working: 'building the splat', deadlineMs: 10 * 60_000 });
    const a = pickArtifact(job, isSplat);
    if (!a) throw new Error('AI3D finished without a splat file.');
    req.onStatus?.('downloading the splat');
    const bytes = await artifact(a, 'the 3D splat', req.signal);
    const ext = /\.splat$/i.test(a.name ?? '') ? 'splat' : 'ply';
    const name = req.prompt.trim() || 'object';
    const file: GeneratedObjectFile = { kind: 'splat', format: ext === 'splat' ? 'splat' : 'ply-splat', bytes, fileName: `${objectSlug(name)}.${ext}` };
    return { files: [file], model: `${String(body.model)}${choice.id === 'idol-render' ? ' (render mode)' : ''}`, costUsd: choice.estimateUsd, preview: image.bytes };
  }

  const fixers: readonly PictureFixer[] = [
    { id: 'klein', label: 'FLUX.3 Klein', modelLabel: 'FLUX.3 Klein edit (AI3D)', estimateUsd: AI3D_PRICE_USD.klein, key: 'ai3d' },
    { id: 'muse', label: 'Muse Image', modelLabel: 'Muse Image (Meta)', estimateUsd: AI3D_PRICE_USD.muse, key: 'meta' },
    { id: 'gpt', label: 'GPT Image 2.6', modelLabel: 'GPT Image 2.6 Flare (OpenAI)', estimateUsd: AI3D_PRICE_USD.gpt, key: 'openai' },
  ];

  const wrap = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    try {
      return await f(...a);
    } catch (e) {
      throw new Error(clean(e instanceof Error ? e.message : 'Something went wrong. Nothing was lost; try again.'));
    }
  };

  return {
    ai3dKey,
    sourceLabel: 'AI generated (AI3D)',
    routes: ROUTES,
    keys: slots,
    store: env.store ?? memoryImageStore(),
    subscribe(fn) {
      const offs = slots.map((s) => s.subscribe(fn));
      return () => offs.forEach((o) => o());
    },
    blockedReason: () => Promise.resolve(null),
    drawPicture: wrap(drawPicture),
    checker: { modelLabel: 'Muse Ember (Meta)', estimateUsd: AI3D_PRICE_USD.check, key: 'meta' },
    checkPicture: wrap(checkPicture),
    fixers,
    fixPicture: wrap(fixPicture),
    generate: wrap(generate),
  };
}

/** Read a checker's reply: JSON, perhaps inside a code fence or after some words. Anything unreadable is "not sure", never "ok". */
export function parseCheck(text: string): Pick<PictureCheck, 'ok' | 'problems' | 'fix'> {
  const m = /\{[\s\S]*\}/.exec(text);
  try {
    const j = JSON.parse(m ? m[0] : text) as { ok?: unknown; problems?: unknown; fix?: unknown };
    const problems = Array.isArray(j.problems) ? j.problems.map((p) => String(p).trim()).filter(Boolean).slice(0, 6) : [];
    const fix = typeof j.fix === 'string' && j.fix.trim() ? j.fix.trim().slice(0, 600) : undefined;
    return { ok: j.ok === true && problems.length === 0, problems, ...(fix ? { fix } : {}) };
  } catch {
    return { ok: false, problems: ['The checker gave an answer that could not be read. Look at the picture yourself.'] };
  }
}
