/**
 * 3D objects through this site's own server (`/api/gen`, see infra/lambda/gen): the server holds the AI3D, Meta Model API and OpenAI keys,
 * so the person brings none, and the page only ever talks to its own origin. Same steps as the own-key service (`ai3dObjects.ts`):
 * Sana Sprint draws a picture, Muse Ember checks it, a fixer may redraw it, the person approves it, Idol or TripoSplat makes the splat.
 * The server applies a daily budget for the site and for each visitor, and says so in plain words when one is used up.
 *
 * `withHostedFallback` picks this service when the site's server answers, and the own-key service otherwise (local development, a copy
 * of the site without the server). Nothing runs at import or construction; the first look at the server happens when the Generate tab
 * asks (`blockedReason`).
 */
import type { DraftRequest, ImageStore, ObjectGenRequest, ObjectGenResult, ObjectImageInput, ObjectRouteInfo, ObjectService, PictureCheck, PictureDraft, PictureFixer } from '@directorcraft/shared';
import { memoryImageStore } from '@directorcraft/shared';
import { AI3D_PRICE_USD, SPLAT_CHOICES, imageTypeOf, isImageArtifact, isSplatArtifact } from './ai3dRequests';
import { objectSlug } from './objectService';
import { systemClock } from './fal';

export const HOSTED_BASE = '/api/gen';

export interface HostedStatus {
  readonly ok: true;
  readonly services: { readonly ai3d: boolean; readonly meta: boolean; readonly openai: boolean };
  readonly dailyBudgetUsd: number;
  readonly visitorDailyUsd: number;
  readonly spentTodayUsd: number;
}

export interface HostedEnv {
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly base?: string | undefined;
  readonly store?: ImageStore | undefined;
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
}

const b64 = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const unb64 = (s: string): Uint8Array => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const isAbort = (e: unknown) => e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');
const sleeper = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    void systemClock.sleep(ms, signal).then(resolve, reject);
  });

/** Largest picture the server accepts. */
export const HOSTED_MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export interface HostedObjectService extends ObjectService {
  /** Ask the server whether it is there and what it offers (one GET to this site). Null when it is not there. */
  status(): Promise<HostedStatus | null>;
}

export function createHostedObjectService(env: HostedEnv): HostedObjectService {
  const base = (env.base ?? HOSTED_BASE).replace(/\/$/, '');
  const sleep = env.sleep ?? sleeper;
  const now = env.now ?? systemClock.now;
  let known: HostedStatus | null | undefined;
  const listeners = new Set<() => void>();

  async function call(path: string, init: RequestInit & { signal?: AbortSignal | undefined }): Promise<Response> {
    let res: Response;
    try {
      res = await env.fetch(`${base}${path}`, { ...init, credentials: 'same-origin' });
    } catch (e) {
      if (init.signal?.aborted || isAbort(e)) throw new Error('Cancelled.');
      throw new Error('The browser could not reach this site. Check the connection and try again.');
    }
    if (res.ok) return res;
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `This site answered ${res.status}. Try again shortly.`);
  }
  const post = async <T,>(path: string, body: unknown, signal?: AbortSignal): Promise<T> =>
    (await (await call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })).json()) as T;
  const picture = (i: ObjectImageInput) => {
    if (i.bytes.length > HOSTED_MAX_IMAGE_BYTES) throw new Error('Use a picture under 4 MB.');
    return { type: i.type, data: b64(i.bytes) };
  };

  interface FileRef {
    readonly name: string;
    readonly role: string;
    readonly content_type: string;
    readonly token: string;
  }
  /** Wait for a job this server started, then download the file `pick` chooses. */
  async function finish(job: string, pick: (f: FileRef) => boolean, o: { what: string; working: string; signal?: AbortSignal | undefined; onStatus?: ((w: string) => void) | undefined; deadlineMs: number }): Promise<{ file: FileRef; bytes: Uint8Array }> {
    const start = now();
    let wait = 1000;
    o.onStatus?.('waiting in the queue');
    for (;;) {
      try {
        await sleep(wait, o.signal);
      } catch {
        throw new Error('Cancelled here. The job may still finish on the server.');
      }
      wait = Math.min(wait * 1.3, 4000);
      const j = (await (await call(`/jobs/${encodeURIComponent(job)}`, { method: 'GET', signal: o.signal })).json()) as { status: string; error?: string; files: FileRef[] };
      if (j.status === 'succeeded') {
        const file = j.files.find(pick);
        if (!file) throw new Error(`The server finished ${o.what} without a file.`);
        o.onStatus?.(`downloading ${o.what}`);
        const res = await call(`/files/${encodeURIComponent(file.token)}`, { method: 'GET', signal: o.signal });
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!bytes.length) throw new Error(`The server sent an empty file for ${o.what}.`);
        return { file, bytes };
      }
      if (j.status === 'failed') throw new Error(`AI3D could not finish ${o.what}${j.error ? `: ${j.error}` : '.'}`);
      if (j.status === 'submission_unknown') throw new Error(`AI3D may have started ${o.what} but did not confirm it. Nothing was sent twice; try again in a minute.`);
      if (now() - start > o.deadlineMs) throw new Error(`${o.what[0]!.toUpperCase()}${o.what.slice(1)} is taking longer than ${Math.round(o.deadlineMs / 60000)} minutes. Try again later.`);
      o.onStatus?.(j.status === 'running' || j.status === 'processing' || j.status === 'finalizing' ? o.working : 'waiting in the queue');
    }
  }
  const asImage = (f: { name?: string; role?: string; content_type?: string }) => isImageArtifact(f);
  const asSplat = (f: { name?: string; role?: string }) => isSplatArtifact(f);

  async function drawPicture(req: DraftRequest): Promise<PictureDraft> {
    const { job } = await post<{ job: string }>('/draw', { prompt: req.prompt }, req.signal);
    const { file, bytes } = await finish(job, asImage, { what: 'the picture', working: 'drawing the picture', signal: req.signal, onStatus: req.onStatus, deadlineMs: 3 * 60_000 });
    return { bytes, type: imageTypeOf(bytes, file.content_type), prompt: req.prompt.trim(), modelLabel: 'Sana Sprint (AI3D)', costUsd: AI3D_PRICE_USD.draw };
  }

  async function checkPicture(o: { image: ObjectImageInput; prompt: string; signal?: AbortSignal | undefined }): Promise<PictureCheck> {
    const r = await post<{ ok: boolean; problems: string[]; fix?: string }>('/check', { prompt: o.prompt, image: picture(o.image) }, o.signal);
    return { ok: r.ok, problems: r.problems, ...(r.fix ? { fix: r.fix } : {}), modelLabel: 'Muse Ember (Meta)', costUsd: AI3D_PRICE_USD.check };
  }

  const fixers: readonly PictureFixer[] = [
    { id: 'klein', label: 'FLUX.3 Klein', modelLabel: 'FLUX.3 Klein edit (AI3D)', estimateUsd: AI3D_PRICE_USD.klein, key: '' },
    { id: 'muse', label: 'Muse Image', modelLabel: 'Muse Image (Meta)', estimateUsd: AI3D_PRICE_USD.muse, key: '' },
    { id: 'gpt', label: 'GPT Image 2.6', modelLabel: 'GPT Image 2.6 Flare (OpenAI)', estimateUsd: AI3D_PRICE_USD.gpt, key: '' },
  ];

  async function fixPicture(o: { image: ObjectImageInput; prompt: string; instruction: string; fixer: string; signal?: AbortSignal | undefined; onStatus?: ((w: string) => void) | undefined }): Promise<PictureDraft> {
    const f = fixers.find((x) => x.id === o.fixer);
    if (!f) throw new Error('That fixer is not available.');
    o.onStatus?.('fixing the picture');
    const r = await post<{ job?: string; image?: { type: ObjectImageInput['type']; data: string } }>('/fix', { fixer: o.fixer, prompt: o.prompt, instruction: o.instruction, image: picture(o.image) }, o.signal);
    if (r.image) {
      const bytes = unb64(r.image.data);
      return { bytes, type: imageTypeOf(bytes, r.image.type), prompt: o.prompt, modelLabel: f.modelLabel, costUsd: f.estimateUsd };
    }
    if (!r.job) throw new Error('The server answered without a picture.');
    const { file, bytes } = await finish(r.job, asImage, { what: 'the fixed picture', working: 'fixing the picture', signal: o.signal, onStatus: o.onStatus, deadlineMs: 3 * 60_000 });
    return { bytes, type: imageTypeOf(bytes, file.content_type), prompt: o.prompt, modelLabel: f.modelLabel, costUsd: f.estimateUsd };
  }

  const routes: readonly ObjectRouteInfo[] = [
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
      keys: [],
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
      keys: [],
    },
  ];

  async function generate(req: ObjectGenRequest): Promise<ObjectGenResult> {
    if (req.route !== 'text-splat' && req.route !== 'image') throw new Error('This site does not make this kind of object.');
    const image = req.image;
    if (!image || !image.bytes.length) throw new Error(req.route === 'text-splat' ? 'Draw a picture and approve it first.' : 'Choose a picture first.');
    const choice = SPLAT_CHOICES.find((c) => c.id === (req.choice ?? SPLAT_CHOICES[0]!.id));
    if (!choice) throw new Error('Pick Idol or TripoSplat.');
    req.onStatus?.('sending the picture');
    const { job } = await post<{ job: string }>('/splat', { choice: choice.id, image: picture(image) }, req.signal);
    const { file, bytes } = await finish(job, asSplat, { what: 'the 3D splat', working: 'building the splat', signal: req.signal, onStatus: req.onStatus, deadlineMs: 10 * 60_000 });
    const ext = /\.splat$/i.test(file.name) ? 'splat' : 'ply';
    return {
      files: [{ kind: 'splat', format: ext === 'splat' ? 'splat' : 'ply-splat', bytes, fileName: `${objectSlug(req.prompt.trim() || 'object')}.${ext}` }],
      model: choice.id === 'triposplat' ? 'triposplat' : `idol${choice.id === 'idol-render' ? ' (render mode)' : ''}`,
      costUsd: choice.estimateUsd,
      preview: image.bytes,
    };
  }

  async function status(): Promise<HostedStatus | null> {
    try {
      const res = await env.fetch(`${base}/status`, { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return (known = null);
      const j = (await res.json()) as Partial<HostedStatus>;
      known = j.ok === true && j.services ? (j as HostedStatus) : null;
    } catch {
      known = null;
    }
    listeners.forEach((l) => l());
    return known;
  }

  return {
    sourceLabel: 'AI generated (AI3D)',
    routes,
    keys: [],
    store: env.store ?? memoryImageStore(),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async blockedReason() {
      const s = known === undefined ? await status() : known;
      if (!s) return 'This copy of DirectorCraft has no generation server.';
      if (!s.services.ai3d) return 'Generation is not set up on this site yet.';
      if (s.spentTodayUsd >= s.dailyBudgetUsd) return `Today's free generation budget for everyone ($${s.dailyBudgetUsd}) is used up. It starts again at midnight UTC.`;
      return null;
    },
    drawPicture,
    get checker() {
      return known && !known.services.meta ? null : { modelLabel: 'Muse Ember (Meta)', estimateUsd: AI3D_PRICE_USD.check, key: '' };
    },
    checkPicture,
    get fixers() {
      if (!known) return fixers;
      return fixers.filter((f) => (f.id === 'klein' ? known!.services.ai3d : f.id === 'muse' ? known!.services.meta : known!.services.openai));
    },
    fixPicture,
    generate,
    status,
    get notice() {
      return known ? `Free to try: this site pays, up to $${known.visitorDailyUsd} a day for each visitor and $${known.dailyBudgetUsd} a day in all. No key needed.` : undefined;
    },
  };
}

/**
 * The hosted service when this site's server answers, else `own` (the person's own keys). Decided once, on the first `blockedReason`
 * (the Generate tab asks when it opens); until then it behaves as `own`. Listeners hear the switch.
 */
export function withHostedFallback(hosted: HostedObjectService, own: ObjectService): ObjectService {
  let mode: 'unknown' | 'hosted' | 'own' = 'unknown';
  let probing: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const cur = (): ObjectService => (mode === 'hosted' ? hosted : own);
  const probe = () =>
    (probing ??= hosted.status().then((s) => {
      mode = s && s.services.ai3d ? 'hosted' : 'own';
      listeners.forEach((l) => l());
    }));
  const svc: ObjectService = {
    get sourceLabel() {
      return cur().sourceLabel;
    },
    get routes() {
      return cur().routes;
    },
    get keys() {
      return cur().keys;
    },
    get store() {
      return own.store;
    },
    subscribe(fn) {
      listeners.add(fn);
      const a = hosted.subscribe(fn);
      const b = own.subscribe(fn);
      return () => {
        listeners.delete(fn);
        a();
        b();
      };
    },
    async blockedReason() {
      await probe();
      return mode === 'hosted' ? hosted.blockedReason() : own.blockedReason();
    },
    drawPicture: (r) => (cur().drawPicture ? cur().drawPicture!(r) : Promise.reject(new Error('This kind of object starts from your own picture.'))),
    get checker() {
      return cur().checker ?? null;
    },
    checkPicture: (o) => (cur().checkPicture ? cur().checkPicture!(o) : Promise.reject(new Error('No picture checker is set up.'))),
    get fixers() {
      return cur().fixers ?? [];
    },
    fixPicture: (o) => (cur().fixPicture ? cur().fixPicture!(o) : Promise.reject(new Error('No fixer is set up.'))),
    generate: (r) => cur().generate(r),
    get notice() {
      return mode === 'hosted' ? hosted.notice : undefined;
    },
  };
  return svc;
}

