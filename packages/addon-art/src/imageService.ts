/**
 * The fal.ai picture service, as a vertical-neutral add-on. It implements `ImageService` from `@directorcraft/shared`, so any vertical
 * that takes an `ImageService` in its `register*()` options can draw pictures with it, and none of them imports this package: the host
 * builds one service with `createFalImageService` and hands it to the verticals that asked for it.
 *
 * - Bring your own key: the fal key lives in memory, in this browser only when the person asks (`createCredentialStore`), and is sent
 *   only to fal's queue and upload hosts. It never reaches a log, an error message, a cache key or an export.
 * - Nothing is called at import or construction. fal is reached only from `generate`, which a person's button press calls.
 * - Before any call the page's own security policy is read (`blockedReason`). A block the policy check missed is caught from the
 *   browser's `securitypolicyviolation` report and named, so a host that is not allowed shows up as an address, not a vague network error.
 * - Approved pictures can be kept in IndexedDB (`store`), in a database of their own; each vertical scopes its keys.
 *
 * UNVERIFIED without a live key: that a call succeeds end to end, and which host fal's signed upload address is on (the policy check
 * names it if the page blocks it).
 */
import { connectAllows, memoryImageStore, pagePolicies, type ImageRequest, type ImageResult, type ImageService, type ImageStore } from '@directorcraft/shared';
import { createIndexedDbStore, type ArtStore, type IdbFactoryLike } from './cache';
import { CredentialError, createCredentialStore, type CredentialStore } from './credentials';
import { createFalClient, isFalError, type FalClient } from './fal';
import { FLARE_MODEL, type FalImageModel } from './flare';
import { imageUrlsOf } from './models';
import { LABEL_AI } from './types';

export const IMAGE_DB = 'directorcraft-images';
/** Where a request goes: the fal queue and upload host, and the picture host the results come back from. */
export const FAL_IMAGE_PROBE_URLS = ['https://queue.fal.run/', 'https://rest.fal.ai/', 'https://v3b.fal.media/'] as const;
export const FAL_BLOCKED_WORDS =
  "Drawing pictures needs network access to fal.ai, and this site's security policy blocks it. Run DirectorCraft on your own computer (pnpm dev), or ask the owner to allow fal.ai. Uploading your own pictures still works.";
const blockedHostWords = (hosts: readonly string[]) =>
  `This site's security policy blocked ${hosts.join(', ')}, which fal.ai uses for pictures. Ask the owner to allow that address, or run DirectorCraft on your own computer (pnpm dev). Uploading your own pictures still works.`;

export interface FalImageEnv {
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly indexedDB: IdbFactoryLike | undefined;
  /** Where a remembered key may be kept (the host passes the browser's persistent storage, or nothing to keep keys in memory only). */
  readonly keyStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  readonly document: Pick<Document, 'querySelectorAll' | 'addEventListener' | 'removeEventListener'>;
  readonly pageUrl: string;
}

function storeOver(art: ArtStore | null): ImageStore {
  if (!art) return memoryImageStore();
  return {
    async get(k) {
      const e = await art.get(k);
      return e ? { bytes: e.bytes, meta: (e.meta as unknown as { extra?: Record<string, unknown> }).extra ?? {} } : undefined;
    },
    // The add-on's store keeps a fixed meta shape; the caller's own fields ride in `extra`.
    put: (k, v) => art.put({ key: k, bytes: v.bytes, meta: { model: String(v.meta['source'] ?? 'image'), costUsd: Number(v.meta['costUsd'] ?? 0), createdAt: Number(v.meta['createdAt'] ?? 0), extra: v.meta } as never }),
    delete: (k) => art.delete(k),
    keys: () => art.keys(),
  };
}

const STATUS_WORDS: Readonly<Record<string, string>> = { IN_QUEUE: "waiting in fal's queue", IN_PROGRESS: 'drawing', COMPLETED: 'downloading' };

export interface FalImageDeps {
  readonly credentials?: CredentialStore;
  readonly fal?: FalClient;
  readonly model?: FalImageModel;
  readonly dbName?: string;
}

export function createFalImageService(env: FalImageEnv, deps: FalImageDeps = {}): ImageService {
  const model = deps.model ?? FLARE_MODEL;
  const credentials = deps.credentials ?? createCredentialStore(env.keyStorage);
  const fal = deps.fal ?? createFalClient({ fetch: (u, i) => env.fetch(u, i), credentials });
  const art = env.indexedDB ? createIndexedDbStore({ factory: env.indexedDB, dbName: deps.dbName ?? IMAGE_DB }) : null;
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
    if (policies.some((p) => FAL_IMAGE_PROBE_URLS.some((u) => !connectAllows(p, u, env.pageUrl)))) return FAL_BLOCKED_WORDS;
    return blocked.size ? blockedHostWords([...blocked]) : null;
  }

  async function generate(req: ImageRequest): Promise<ImageResult> {
    if (!credentials.hasKey() && !credentials.getProxyUrl()) throw new Error('Add your fal key first.');
    if (req.images.length < 1) throw new Error('Drawing needs at least one picture to start from.');
    if (req.images.length > model.maxImages) throw new Error(`${model.label} takes at most ${model.maxImages} pictures in one request.`);
    try {
      req.onStatus?.('sending the pictures');
      const urls: string[] = [];
      for (const b of req.images) urls.push(await fal.uploadReference(b, 'image/png'));
      const markupUrl = req.markup ? await fal.uploadReference(req.markup, 'image/png') : undefined;
      const input = model.build({ prompt: req.prompt, imageUrls: urls, markupUrl, width: req.width, height: req.height, quality: req.quality });
      const { output } = await fal.run(model.endpoint, input, { signal: req.signal, onStatus: (s) => req.onStatus?.(STATUS_WORDS[s.status] ?? s.status.toLowerCase()) });
      const url = imageUrlsOf(output)[0];
      if (!url) throw new Error('fal answered without a picture.');
      const bytes = await fal.downloadImage(url, req.signal);
      return { bytes, model: model.endpoint, costUsd: model.priceUsd({ width: req.width, height: req.height, quality: req.quality, refs: req.images.length + (req.markup ? 1 : 0) }) };
    } catch (e) {
      // A policy block shows up in the browser as a bare network error; the report that came with it names the address.
      if (blocked.size && !(isFalError(e) && e.kind === 'cancelled')) throw new Error(blockedHostWords([...blocked]));
      if (isFalError(e)) throw new Error(credentials.redact(e.message));
      const m = e instanceof Error ? e.message : '';
      throw new Error(credentials.redact(m ? `Something went wrong: ${m}` : 'Something went wrong. Nothing was lost; try again.'));
    }
  }

  return {
    modelLabel: model.label,
    keyLabel: 'fal key',
    sourceLabel: LABEL_AI,
    store: storeOver(art),
    maxImages: model.maxImages,
    access: () => access,
    subscribe: (fn) => credentials.subscribe(fn),
    saveKey(key, remember) {
      try {
        credentials.setKey(key, { remember });
        return null;
      } catch (e) {
        return e instanceof CredentialError ? e.message : 'The key could not be kept.';
      }
    },
    forgetKey: () => credentials.forgetKey(),
    estimateUsd: (o) => model.priceUsd(o),
    blockedReason,
    generate,
  };
}
