/**
 * The fal.ai 3D-object service, as a vertical-neutral add-on. It implements `ObjectService` from `@directorcraft/shared` and is built
 * like the picture service (`imageService.ts`): same environment, same key handling, same policy check, same plain-words errors.
 *
 * Four routes, all through fal's queue (see objectModels.ts). Splats come first: image-to-splat answers in seconds.
 * - `text-splat`: FLUX.2 pro draws a picture (`drawPicture`), the person approves it, then Idol turns it into a splat.
 * - `image`: Idol, a picture of one object becomes a splat (PLY).
 * - `image-cutout`: SAM 3D Objects, a picture and the name of one object in it become a splat and, when fal sends one, a GLB.
 * - `text-mesh`: Hunyuan 3D 3.1 Pro, a description becomes a textured GLB.
 *
 * Nothing is called at import or construction. fal is reached only from `generate`, which a person's button press calls.
 * UNVERIFIED without a live key: every authenticated call end to end.
 */
import {
  connectAllows,
  memoryImageStore,
  pagePolicies,
  type GeneratedObjectFile,
  type ImageStore,
  type DraftRequest,
  type ObjectGenRequest,
  type ObjectKeySlot,
  type PictureDraft,
  type ObjectGenResult,
  type ObjectRoute,
  type ObjectRouteInfo,
  type ObjectService,
} from '@directorcraft/shared';
import { createIndexedDbStore, type ArtStore } from './cache';
import { CredentialError, createCredentialStore, type CredentialStore } from './credentials';
import { createFalClient, isFalError, type FalClient } from './fal';
import { FAL_IMAGE_PROBE_URLS, type FalImageEnv } from './imageService';
import { getModel, imageUrlsOf } from './models';
import {
  HunyuanOutputSchema,
  IdolOutputSchema,
  OBJECT_ENDPOINTS,
  OBJECT_IMAGE_MAX_BYTES,
  OBJECT_IMAGE_TYPES,
  OBJECT_PRICE_USD,
  PICTURE_PROMPT_SUFFIX,
  SAM_PROMPT_MAX,
  Sam3dOutputSchema,
  TEXT_PROMPT_MAX_BYTES,
  hunyuanInput,
  idolInput,
  sam3dInput,
  sam3dMeshUrl,
  toDataUri,
} from './objectModels';
import { LABEL_AI } from './types';

export const OBJECT_DB = 'directorcraft-objects';
export const FAL_OBJECT_BLOCKED_WORDS =
  "Making 3D objects needs network access to fal.ai, and this site's security policy blocks it. Run DirectorCraft on your own computer (pnpm dev), or ask the owner to allow fal.ai. Importing your own 3D files still works.";
const blockedHostWords = (hosts: readonly string[]) =>
  `This site's security policy blocked ${hosts.join(', ')}, which fal.ai uses for 3D objects. Ask the owner to allow that address, or run DirectorCraft on your own computer (pnpm dev). Importing your own 3D files still works.`;

const FLUX = 'fal-ai/flux-2-pro';

// typicalSeconds for Idol are an estimate (fal does not publish one; Sperid Labs quote under 2 s of GPU time, plus queue and download).
const ROUTES: readonly ObjectRouteInfo[] = [
  {
    route: 'text-splat',
    label: 'Text to 3D splat',
    modelLabel: 'FLUX.2 pro + Idol (fal.ai)',
    output: ['splat'],
    estimateUsd: OBJECT_PRICE_USD.idol,
    typicalSeconds: 20,
    note: 'Draws a picture of your object first; you approve it, then it becomes a 3D splat.',
    draft: { modelLabel: 'FLUX.2 pro (fal.ai)', estimateUsd: OBJECT_PRICE_USD.flux2Pro, typicalSeconds: 10 },
    keys: ['fal'],
  },
  {
    route: 'image',
    label: 'Picture to 3D splat',
    modelLabel: 'Idol (fal.ai)',
    output: ['splat'],
    estimateUsd: OBJECT_PRICE_USD.idol,
    typicalSeconds: 20,
    note: 'Best for a picture of one object; the background is removed for you.',
    keys: ['fal'],
  },
  {
    route: 'image-cutout',
    label: 'Pick an object out of a picture',
    modelLabel: 'SAM 3D Objects (fal.ai)',
    output: ['splat', 'mesh'],
    estimateUsd: OBJECT_PRICE_USD.sam3dObjects,
    typicalSeconds: 90,
    note: 'For a busy picture: you name the object to pick out, and you get a splat and a mesh.',
    keys: ['fal'],
  },
  {
    route: 'text-mesh',
    label: 'Text to 3D mesh',
    modelLabel: 'Hunyuan 3D 3.1 Pro (fal.ai)',
    output: ['mesh'],
    estimateUsd: OBJECT_PRICE_USD.textMesh,
    typicalSeconds: 150,
    note: 'Slower: builds a coloured mesh from a short description, for when you need triangles.',
    keys: ['fal'],
  },
];

// shortcut: a copy of imageService's private `storeOver`; share it if a third store needs it.
function storeOver(art: ArtStore | null): ImageStore {
  if (!art) return memoryImageStore();
  return {
    async get(k) {
      const e = await art.get(k);
      return e ? { bytes: e.bytes, meta: (e.meta as unknown as { extra?: Record<string, unknown> }).extra ?? {} } : undefined;
    },
    // The add-on's store keeps a fixed meta shape; the caller's own fields ride in `extra`.
    put: (k, v) => art.put({ key: k, bytes: v.bytes, meta: { model: String(v.meta['source'] ?? 'object'), costUsd: Number(v.meta['costUsd'] ?? 0), createdAt: Number(v.meta['createdAt'] ?? 0), extra: v.meta } as never }),
    delete: (k) => art.delete(k),
    keys: () => art.keys(),
  };
}

/** Lowercase letters, digits and hyphens from the words, at most 40 characters. */
export function objectSlug(prompt: string): string {
  const s = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
  return s || 'object';
}

const truncateChars = (s: string, max: number): string => Array.from(s).slice(0, max).join('').trim();

export interface FalObjectDeps {
  readonly credentials?: CredentialStore;
  readonly fal?: FalClient;
  readonly dbName?: string;
}

export function createFalObjectService(env: FalImageEnv, deps: FalObjectDeps = {}): ObjectService {
  const credentials = deps.credentials ?? createCredentialStore(env.keyStorage);
  const fal =
    deps.fal ??
    createFalClient({
      fetch: (u, i) => env.fetch(u, i),
      credentials,
      maxDownloadBytes: 150 * 1024 * 1024,
      defaultDeadlineMs: 12 * 60_000,
      requestTimeoutMs: 180_000,
      maxConcurrent: 2,
    });
  const art = env.indexedDB ? createIndexedDbStore({ factory: env.indexedDB, dbName: deps.dbName ?? OBJECT_DB }) : null;
  let access = { hasKey: credentials.hasKey(), remembered: credentials.isRemembered() };
  credentials.subscribe(() => {
    access = { hasKey: credentials.hasKey(), remembered: credentials.isRemembered() };
  });

  // Hosts of fal that the browser reported blocked (a policy the header check did not predict).
  const blocked = new Set<string>();
  env.document.addEventListener('securitypolicyviolation', (e) => {
    const v = e as Partial<SecurityPolicyViolationEvent>;
    if (!/connect-src|default-src/.test(v.violatedDirective ?? '')) return;
    try {
      const u = new URL(v.blockedURI ?? '');
      if (/(^|\.)fal\.(ai|run|media)$/.test(u.hostname) || /(^|\.)(storage\.googleapis\.com|cloudflarestorage\.com|amazonaws\.com)$/.test(u.hostname)) blocked.add(u.origin);
    } catch {
      /* not an address */
    }
  });

  async function blockedReason(): Promise<string | null> {
    const policies = await pagePolicies({ document: env.document, pageUrl: env.pageUrl, fetch: env.fetch });
    if (policies.some((p) => FAL_IMAGE_PROBE_URLS.some((u) => !connectAllows(p, u, env.pageUrl)))) return FAL_OBJECT_BLOCKED_WORDS;
    return blocked.size ? blockedHostWords([...blocked]) : null;
  }

  /** Plain-words checks that need no network. Returns the cleaned prompt. */
  function checkRequest(req: ObjectGenRequest): string {
    const prompt = req.prompt.trim();
    if (req.route === 'text-splat' && !req.image) throw new Error('Draw a picture and approve it first.');
    if (req.route === 'image' || req.route === 'image-cutout') {
      if (!req.image || req.image.bytes.length === 0) throw new Error('Choose a picture first.');
      if (!(OBJECT_IMAGE_TYPES as readonly string[]).includes(req.image.type)) throw new Error('Use a PNG, JPEG or WebP picture.');
      if (req.image.bytes.length > OBJECT_IMAGE_MAX_BYTES) throw new Error('Use a picture under 8 MB.');
      if (req.route === 'image') {
        if (Array.from(prompt).length > SAM_PROMPT_MAX) throw new Error(`Use a name under ${SAM_PROMPT_MAX} characters.`);
        return prompt;
      }
      if (!prompt) throw new Error('Say which object to pick out of the picture, for example "chair".');
      if (Array.from(prompt).length > SAM_PROMPT_MAX) throw new Error(`Name the object in fewer than ${SAM_PROMPT_MAX} characters.`);
      return prompt;
    }
    if (!prompt) throw new Error('Describe the object first.');
    if (new TextEncoder().encode(prompt).length > TEXT_PROMPT_MAX_BYTES) throw new Error('Use a shorter description (under 1,000 characters).');
    return prompt;
  }

  /** A decoration (preview picture) must not sink a finished object: a failed download is dropped, a cancel is not. */
  async function optionalDownload(url: string | undefined, req: ObjectGenRequest): Promise<Uint8Array | undefined> {
    if (!url) return undefined;
    try {
      return await fal.downloadImage(url, req.signal);
    } catch (e) {
      if (req.signal?.aborted || (isFalError(e) && e.kind === 'cancelled')) throw e;
      return undefined;
    }
  }

  async function runSam(imageUrl: string, prompt: string, req: ObjectGenRequest): Promise<{ splat: GeneratedObjectFile; mesh?: GeneratedObjectFile }> {
    req.onStatus?.("waiting in fal's queue");
    const { output } = await fal.runJson(OBJECT_ENDPOINTS.sam3dObjects, sam3dInput(imageUrl, truncateChars(prompt, SAM_PROMPT_MAX)), Sam3dOutputSchema, {
      signal: req.signal,
      onStatus: (s) => req.onStatus?.(s.status === 'IN_QUEUE' ? "waiting in fal's queue" : s.status === 'IN_PROGRESS' ? 'building the 3D object' : 'downloading'),
    });
    const slug = objectSlug(prompt);
    req.onStatus?.('downloading the splat');
    const splat: GeneratedObjectFile = { kind: 'splat', format: 'ply-splat', bytes: await fal.downloadImage(output.gaussian_splat.url, req.signal), fileName: `${slug}.ply` };
    const meshUrl = sam3dMeshUrl(output);
    if (!meshUrl) return { splat };
    req.onStatus?.('downloading the mesh');
    return { splat, mesh: { kind: 'mesh', format: 'glb', bytes: await fal.downloadImage(meshUrl, req.signal), fileName: `${slug}.glb` } };
  }

  const status = (req: ObjectGenRequest, working: string) => (s: { status: string }) =>
    req.onStatus?.(s.status === 'IN_QUEUE' ? "waiting in fal's queue" : s.status === 'IN_PROGRESS' ? working : 'downloading');

  async function runIdol(imageUrl: string, name: string, photo: boolean, req: ObjectGenRequest): Promise<{ splat: GeneratedObjectFile; seen?: Uint8Array | undefined }> {
    req.onStatus?.("waiting in fal's queue");
    const { output } = await fal.runJson(OBJECT_ENDPOINTS.idol, idolInput(imageUrl, photo), IdolOutputSchema, { signal: req.signal, onStatus: status(req, 'building the splat') });
    req.onStatus?.('downloading the splat');
    const bytes = await fal.downloadImage(output.model_mesh.url, req.signal);
    return { splat: { kind: 'splat', format: 'ply-splat', bytes, fileName: `${objectSlug(name)}.ply` }, seen: await optionalDownload(output.preprocessed_image?.url, req) };
  }

  async function run(req: ObjectGenRequest, prompt: string): Promise<ObjectGenResult> {
    const route: ObjectRoute = req.route;
    if (route === 'text-mesh') {
      req.onStatus?.("waiting in fal's queue");
      const { output } = await fal.runJson(OBJECT_ENDPOINTS.textMesh, hunyuanInput(prompt), HunyuanOutputSchema, {
        signal: req.signal,
        onStatus: (s) => req.onStatus?.(s.status === 'IN_QUEUE' ? "waiting in fal's queue" : s.status === 'IN_PROGRESS' ? 'building the 3D object' : 'downloading'),
      });
      req.onStatus?.('downloading the mesh');
      const bytes = await fal.downloadImage(output.model_glb.url, req.signal);
      const preview = await optionalDownload(output.thumbnail?.url, req);
      return { files: [{ kind: 'mesh', format: 'glb', bytes, fileName: `${objectSlug(prompt)}.glb` }], model: OBJECT_ENDPOINTS.textMesh, costUsd: OBJECT_PRICE_USD.textMesh, preview };
    }
    if (route === 'image') {
      const image = req.image!;
      const { splat, seen } = await runIdol(toDataUri(image.bytes, image.type), prompt || 'object', req.photo === true, req);
      return { files: [splat], model: OBJECT_ENDPOINTS.idol, costUsd: OBJECT_PRICE_USD.idol, preview: seen };
    }
    if (route === 'image-cutout') {
      const image = req.image!;
      const { splat, mesh } = await runSam(toDataUri(image.bytes, image.type), prompt, req);
      return { files: mesh ? [splat, mesh] : [splat], model: OBJECT_ENDPOINTS.sam3dObjects, costUsd: OBJECT_PRICE_USD.sam3dObjects };
    }
    // text-splat: the picture the person approved (drawn by `drawPicture`) becomes a splat.
    const image = req.image!;
    const { splat } = await runIdol(toDataUri(image.bytes, image.type), prompt, false, req);
    return { files: [splat], model: OBJECT_ENDPOINTS.idol, costUsd: OBJECT_PRICE_USD.idol, preview: image.bytes };
  }

  /** Plain words for an error from a call to fal (never the key). */
  function words(e: unknown): Error {
    if (blocked.size && !(isFalError(e) && e.kind === 'cancelled')) return new Error(blockedHostWords([...blocked]));
    if (isFalError(e)) return new Error(credentials.redact(e.message));
    const m = e instanceof Error ? e.message : '';
    return new Error(credentials.redact(m ? `Something went wrong: ${m}` : 'Something went wrong. Nothing was lost; try again.'));
  }

  async function drawPicture(req: DraftRequest): Promise<PictureDraft> {
    if (!credentials.hasKey() && !credentials.getProxyUrl()) throw new Error('Add your fal key first.');
    const prompt = req.prompt.trim();
    if (!prompt) throw new Error('Describe the object first.');
    try {
      req.onStatus?.('drawing the picture');
      const flux = getModel(FLUX);
      const { output } = await fal.run(FLUX, flux.build({ prompt: `${prompt}${PICTURE_PROMPT_SUFFIX}`, refs: [], aspect: '1:1' }), { signal: req.signal, onStatus: status({ ...req, route: 'text-splat' } as ObjectGenRequest, 'drawing the picture') });
      const url = imageUrlsOf(output)[0];
      if (!url) throw new Error('fal answered without a picture.');
      return { bytes: await fal.downloadImage(url, req.signal), type: 'image/png', prompt, modelLabel: 'FLUX.2 pro (fal.ai)', costUsd: OBJECT_PRICE_USD.flux2Pro };
    } catch (e) {
      throw words(e);
    }
  }

  async function generate(req: ObjectGenRequest): Promise<ObjectGenResult> {
    if (!credentials.hasKey() && !credentials.getProxyUrl()) throw new Error('Add your fal key first.');
    const prompt = checkRequest(req);
    try {
      return await run(req, prompt);
    } catch (e) {
      // A policy block shows up in the browser as a bare network error; the report that came with it names the address.
      throw words(e);
    }
  }

  const falKey: ObjectKeySlot = {
    id: 'fal',
    label: 'fal key',
    purpose: 'Draws pictures and makes 3D objects on fal.ai.',
    getUrl: 'https://fal.ai/dashboard/keys',
    access: () => access,
    saveKey(key, remember) {
      try {
        credentials.setKey(key, { remember });
        return null;
      } catch (e) {
        return e instanceof CredentialError ? e.message : 'The key could not be kept.';
      }
    },
    forgetKey: () => credentials.forgetKey(),
  };
  return {
    sourceLabel: LABEL_AI,
    routes: ROUTES,
    keys: [falKey],
    store: storeOver(art),
    subscribe: (fn) => credentials.subscribe(fn),
    blockedReason,
    drawPicture,
    checker: null,
    fixers: [],
    generate,
  };
}
