/**
 * Content-addressed cache and the ArtPack file format.
 *
 * The cache key is a SHA-256 of (model, prompt, negative prompt, reference image hashes, seed, params, attempt). It
 * never contains a URL (they expire) or any credential. Downloaded results are stored straight away, so a re-run
 * resumes from the cache and costs nothing for finished calls.
 */
import { z } from 'zod';
import { base64ToBytes, canonicalJson, sha256Hex, toDataUrl } from './hash';
import { PRICE_LABEL } from './models';
import { LABEL_AI, MIRROR_SOURCE, StyleGuideSchema, type Size, type StyleGuide } from './types';

export interface CacheMeta {
  readonly model: string;
  readonly requestId?: string | undefined;
  readonly seed?: number | undefined;
  /** Estimated cost of the call that produced it. */
  readonly costUsd: number;
  readonly createdAt: number;
  readonly sourceUrl?: string | undefined;
}
export interface CacheEntry {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly meta: CacheMeta;
}
export interface ArtStore {
  get(key: string): Promise<CacheEntry | undefined>;
  put(entry: CacheEntry): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export interface CacheKeyParts {
  readonly model: string;
  readonly prompt: string;
  readonly negativePrompt?: string | undefined;
  /** Content hashes of the reference images, in order (never URLs). */
  readonly refHashes: readonly string[];
  readonly seed?: number | undefined;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  /** Attempt number: only varies the key for models without a seed. */
  readonly attempt?: number | undefined;
}
export const cacheKey = (p: CacheKeyParts): string => sha256Hex(canonicalJson({ v: 1, ...p }));
export const bytesHash = (b: Uint8Array): string => sha256Hex(b);

export function createMemoryStore(): ArtStore {
  const m = new Map<string, CacheEntry>();
  return {
    get: (k) => Promise.resolve(m.get(k)),
    put(e) {
      m.set(e.key, { ...e, bytes: new Uint8Array(e.bytes) });
      return Promise.resolve();
    },
    delete(k) {
      m.delete(k);
      return Promise.resolve();
    },
    keys: () => Promise.resolve([...m.keys()].sort()),
    clear() {
      m.clear();
      return Promise.resolve();
    },
  };
}

// ------------------------------------------------------------------ IndexedDB over a minimal interface

/**
 * Callback and event types are `any` on purpose, as in core's `IdbFactoryLike` (`packages/core/src/store-idb.ts`): the DOM's
 * `IDBFactory` types its handlers with real event classes, and under `strictFunctionTypes` an `unknown` parameter makes it unassignable,
 * so a host had to cast (`indexedDB as unknown as IdbFactoryLike`, G-RTS-141). With `any` the real `indexedDB` is passed as it is.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface IdbRequestLike<T = unknown> {
  readonly result: T;
  readonly error: any;
  onsuccess: ((ev: any) => any) | null;
  onerror: ((ev: any) => any) | null;
}
export interface IdbObjectStoreLike {
  get(key: any): IdbRequestLike;
  put(value: any, key?: any): IdbRequestLike;
  delete(key: any): IdbRequestLike;
  getAllKeys(): IdbRequestLike<any[]>;
  clear(): IdbRequestLike;
}
export interface IdbTransactionLike {
  readonly error?: any;
  objectStore(name: string): IdbObjectStoreLike;
  oncomplete: ((ev: any) => any) | null;
  onerror: ((ev: any) => any) | null;
  onabort: ((ev: any) => any) | null;
}
export interface IdbDatabaseLike {
  transaction(store: string, mode: 'readonly' | 'readwrite'): IdbTransactionLike;
  createObjectStore(name: string): unknown;
  readonly objectStoreNames: { contains(name: string): boolean };
  close(): void;
}
export interface IdbOpenRequestLike extends IdbRequestLike<IdbDatabaseLike> {
  onupgradeneeded: ((ev: any) => any) | null;
  onblocked?: ((ev: any) => any) | null;
}
export interface IdbFactoryLike {
  open(name: string, version?: number): IdbOpenRequestLike;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export class CacheError extends Error {
  constructor() {
    super('The browser would not save this image on this device (storage may be full or blocked). The picture is kept for now but will be fetched again next time.');
    this.name = 'CacheError';
  }
}

interface StoredRecord {
  key: string;
  bytes: Uint8Array;
  meta: CacheMeta;
}

/**
 * IndexedDB-backed store. Nothing is opened until the first call. Failures surface as CacheError.
 * shortcut: no size cap or eviction; add least-recently-used pruning if a full template (hundreds of MB) must fit a quota.
 */
export function createIndexedDbStore(o: { factory: IdbFactoryLike; dbName?: string; storeName?: string }): ArtStore {
  const dbName = o.dbName ?? 'directorcraft-art';
  const storeName = o.storeName ?? 'images';
  let opening: Promise<IdbDatabaseLike> | undefined;
  const open = (): Promise<IdbDatabaseLike> =>
    (opening ??= new Promise<IdbDatabaseLike>((resolve, reject) => {
      const req = o.factory.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new CacheError());
      if ('onblocked' in req) req.onblocked = () => reject(new CacheError());
    }).catch((e: unknown) => {
      opening = undefined;
      throw e;
    }));

  /** Run one request in its own transaction and resolve on the request (reads) or on commit (writes). */
  async function call<T>(mode: 'readonly' | 'readwrite', f: (s: IdbObjectStoreLike) => IdbRequestLike<T>): Promise<T> {
    const db = await open().catch(() => {
      throw new CacheError();
    });
    return new Promise<T>((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, mode);
        const req = f(tx.objectStore(storeName));
        let value: T;
        req.onsuccess = () => {
          value = req.result;
          if (mode === 'readonly') resolve(value);
        };
        req.onerror = () => reject(new CacheError());
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(new CacheError());
        tx.onabort = () => reject(new CacheError());
      } catch {
        reject(new CacheError());
      }
    });
  }

  return {
    async get(key) {
      const r = (await call('readonly', (s) => s.get(key))) as StoredRecord | undefined;
      return r ? { key, bytes: new Uint8Array(r.bytes), meta: r.meta } : undefined;
    },
    async put(e) {
      await call('readwrite', (s) => s.put({ key: e.key, bytes: new Uint8Array(e.bytes), meta: e.meta } satisfies StoredRecord, e.key));
    },
    async delete(key) {
      await call('readwrite', (s) => s.delete(key));
    },
    async keys() {
      return ((await call('readonly', (s) => s.getAllKeys())) as unknown[]).map(String).sort();
    },
    async clear() {
      await call('readwrite', (s) => s.clear());
    },
  };
}

// ------------------------------------------------------------------ ArtPack

export const ART_PACK_FORMAT = 'directorcraft.art-pack';
export const ART_PACK_VERSION = 1;
const MAX_PACK_CHARS = 120_000_000;
const MAX_SLOT_CHARS = 8_000_000;

const PngDataUrl = z.string().max(MAX_SLOT_CHARS).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/, 'not a PNG data URL');
const SlotKey = z.string().min(1).max(200);

export const ArtPackSlotSchema = z.strictObject({
  /** Sprite strip: `frames` frames of `cell` size laid out left to right. */
  image: PngDataUrl,
  frames: z.number().int().min(1).max(32),
  cell: z.strictObject({ w: z.number().int().min(1).max(1024), h: z.number().int().min(1).max(1024) }),
  /** True when the sprite carries the magenta team-colour ramp. */
  team: z.boolean(),
  model: z.string().max(120),
  requestId: z.string().max(120).optional(),
  seed: z.number().int().optional(),
  costUsd: z.number().min(0).max(1000),
  /** True when it failed an automatic check and the person kept it anyway. */
  needsReview: z.boolean(),
});
export type ArtPackSlot = z.infer<typeof ArtPackSlotSchema>;

export const ArtPackManifestSchema = z.strictObject({
  format: z.literal(ART_PACK_FORMAT),
  version: z.literal(ART_PACK_VERSION),
  label: z.literal(LABEL_AI),
  createdAt: z.number().int().min(0),
  styleGuide: StyleGuideSchema,
  models: z.array(z.string().max(120)).max(40),
  /** Sum of the per-call price estimates. */
  costUsd: z.number().min(0).max(100000),
  costNote: z.string().max(200),
  anchor: PngDataUrl.optional(),
  slots: z.record(SlotKey, ArtPackSlotSchema).refine((r) => Object.keys(r).length <= 5000, 'too many slots'),
});
export type ArtPackManifest = z.infer<typeof ArtPackManifestSchema>;

/** What a renderer needs to draw a slot. `mirrored` means flip it horizontally (sw, w and nw come from se, e and ne). */
export interface ImageRef {
  readonly src: string;
  readonly frames: number;
  readonly cell: Size;
  readonly team: boolean;
  readonly mirrored: boolean;
  readonly label: typeof LABEL_AI;
}
/** The asset-swap contract: ask for a slot, get an image or undefined (then draw the placeholder). */
export type ArtLookup = (slotKey: string) => ImageRef | undefined;

export interface ArtPack {
  readonly manifest: ArtPackManifest;
  readonly lookup: ArtLookup;
  keys(): string[];
}

export class ArtPackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArtPackError';
  }
}

export function createArtPack(manifest: ArtPackManifest): ArtPack {
  const lookup: ArtLookup = (key) => {
    const direct = manifest.slots[key];
    const parts = key.split('/');
    const last = parts[parts.length - 1] ?? '';
    const srcDir = MIRROR_SOURCE[last];
    const mirroredKey = srcDir ? [...parts.slice(0, -1), srcDir].join('/') : undefined;
    const slot = direct ?? (mirroredKey ? manifest.slots[mirroredKey] : undefined);
    if (!slot) return undefined;
    return { src: slot.image, frames: slot.frames, cell: { w: slot.cell.w, h: slot.cell.h }, team: slot.team, mirrored: !direct, label: LABEL_AI };
  };
  return { manifest, lookup, keys: () => Object.keys(manifest.slots).sort() };
}

export interface PackSlotInput {
  /** PNG bytes of the sprite strip. */
  readonly png: Uint8Array;
  readonly frames: number;
  readonly cell: Size;
  readonly team: boolean;
  readonly model: string;
  readonly requestId?: string | undefined;
  readonly seed?: number | undefined;
  readonly costUsd: number;
  readonly needsReview: boolean;
}

/** Build the manifest object (not yet text). Models and total cost are derived from the slots. */
export function buildArtPackManifest(o: { styleGuide: StyleGuide; slots: Readonly<Record<string, PackSlotInput>>; anchorPng?: Uint8Array | undefined; createdAt: number; extraCostUsd?: number }): ArtPackManifest {
  const slots: Record<string, ArtPackSlot> = {};
  let cost = o.extraCostUsd ?? 0;
  const models = new Set<string>();
  for (const key of Object.keys(o.slots).sort()) {
    const s = o.slots[key]!;
    models.add(s.model);
    cost += s.costUsd;
    slots[key] = {
      image: toDataUrl(s.png),
      frames: s.frames,
      cell: { w: s.cell.w, h: s.cell.h },
      team: s.team,
      model: s.model,
      ...(s.requestId ? { requestId: s.requestId } : {}),
      ...(s.seed !== undefined ? { seed: s.seed } : {}),
      costUsd: Math.round(s.costUsd * 10000) / 10000,
      needsReview: s.needsReview,
    };
  }
  return ArtPackManifestSchema.parse({
    format: ART_PACK_FORMAT,
    version: ART_PACK_VERSION,
    label: LABEL_AI,
    createdAt: o.createdAt,
    styleGuide: o.styleGuide,
    models: [...models].sort(),
    costUsd: Math.round(cost * 10000) / 10000,
    costNote: PRICE_LABEL,
    ...(o.anchorPng ? { anchor: toDataUrl(o.anchorPng) } : {}),
    slots,
  });
}

/** Serialise for download. Refuses to write text that contains any of `secrets` (defence in depth: the key is never an input). */
export function serializeArtPack(m: ArtPackManifest, secrets: readonly (string | undefined)[] = []): string {
  const text = JSON.stringify(m);
  for (const s of secrets) if (s && s.length >= 6 && text.includes(s)) throw new ArtPackError('The export was stopped because it would have contained your key. Nothing was saved.');
  return text;
}

/** Parse and validate an ArtPack file. Only PNG data URLs are accepted: no remote links are ever followed. */
export function parseArtPack(text: string): ArtPack {
  if (text.length > MAX_PACK_CHARS) throw new ArtPackError('That file is too large to be an art pack.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ArtPackError('That file is not an art pack (it is not valid JSON).');
  }
  const r = ArtPackManifestSchema.safeParse(raw);
  if (!r.success) throw new ArtPackError('That file is not a DirectorCraft art pack, or it is from a newer version.');
  return createArtPack(r.data);
}

/** PNG bytes of one stored image (for hosts that decode a slot themselves). */
export const dataUrlBytes = (url: string): Uint8Array => base64ToBytes(url.slice(url.indexOf(',') + 1));
