/**
 * The picture-drawing service contract. A vertical (a domain, an add-on or a widget) that wants generated pictures takes an
 * `ImageService` in its `register*()` options and never learns who draws them. The host composes a real one (apps/host builds the
 * fal.ai one from `@directorcraft/addon-art`) and hands it to the verticals that asked for it. A vertical without one still works:
 * it offers uploads, and its draw buttons say why they cannot run.
 *
 * Pure types and one in-memory store: no React, no DOM, no timers, no network. Calling `generate` is always a person's act
 * (a button), never something that happens on mount, on replay or on reload.
 */

export type ImageQuality = 'low' | 'medium' | 'high';
export const IMAGE_QUALITY_LABEL: Readonly<Record<ImageQuality, string>> = { low: 'Draft', medium: 'Standard', high: 'Best' };

export interface ImageRequest {
  /** What the picture is for, in a few words ("character design", "first frame"). Shown in status lines; never sent as a prompt. */
  readonly purpose: string;
  readonly prompt: string;
  /** PNG, JPEG or WebP bytes, in order: image 1 first. At least one for an edit model. */
  readonly images: readonly Uint8Array[];
  /** Transparent PNG of annotations over image 1 (same size as image 1), for models that take one. */
  readonly markup?: Uint8Array | undefined;
  readonly width: number;
  readonly height: number;
  readonly quality: ImageQuality;
  readonly signal?: AbortSignal | undefined;
  /** Plain-words progress ("waiting in the queue", "drawing", "downloading"). */
  readonly onStatus?: ((words: string) => void) | undefined;
}
export interface ImageResult {
  readonly bytes: Uint8Array;
  readonly model: string;
  /** Estimated dollars for this call (the provider's real charge can differ). */
  readonly costUsd: number;
}

export interface ImageAccess {
  readonly hasKey: boolean;
  /** True when the key is also saved in this browser, not only kept in memory. */
  readonly remembered: boolean;
}

export interface StoredImage {
  readonly bytes: Uint8Array;
  readonly meta: Readonly<Record<string, unknown>>;
}
/** Where a vertical keeps the pictures it approved (the host uses IndexedDB). */
export interface ImageStore {
  get(key: string): Promise<StoredImage | undefined>;
  put(key: string, image: StoredImage): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface ImageService {
  /** Model name shown beside the draw buttons, e.g. "GPT Image 2.6 Flare (fal.ai)". */
  readonly modelLabel: string;
  /** Label carried by every generated picture (status honesty), e.g. "AI generated (fal.ai)". */
  readonly sourceLabel: string;
  /** One store for every vertical; each takes its own slice with `scopeImageStore`. */
  readonly store: ImageStore;
  /** What the person's credential is called on screen, e.g. "fal key". */
  readonly keyLabel: string;
  /** Most pictures one request may carry as references (image 1 and the designs). */
  readonly maxImages: number;
  access(): ImageAccess;
  subscribe(fn: () => void): () => void;
  /** Keep a key (in memory; in this browser too when `remember`). Returns a plain-words problem, or null. */
  saveKey(key: string, remember: boolean): string | null;
  forgetKey(): void;
  /** Estimated dollars for one call. */
  estimateUsd(o: { width: number; height: number; quality: ImageQuality; refs: number }): number;
  /** Plain words when this page cannot reach the provider (its security policy blocks it), else null. Calls nothing outside the page. */
  blockedReason(): Promise<string | null>;
  /** Draw one picture. Rejects with an Error whose message is plain words (never the key). */
  generate(req: ImageRequest): Promise<ImageResult>;
}

/** In-memory store, for tests and for a vertical given no service (uploads then last until the tab closes). */
export function memoryImageStore(): ImageStore {
  const m = new Map<string, StoredImage>();
  return {
    get: (k) => Promise.resolve(m.get(k)),
    put(k, v) {
      m.set(k, v);
      return Promise.resolve();
    },
    delete(k) {
      m.delete(k);
      return Promise.resolve();
    },
    keys: () => Promise.resolve([...m.keys()].sort()),
  };
}

/** A view of `store` whose keys all start with `prefix`, so two verticals sharing one database never meet. */
export function scopeImageStore(store: ImageStore, prefix: string): ImageStore {
  return {
    get: (k) => store.get(prefix + k),
    put: (k, v) => store.put(prefix + k, v),
    delete: (k) => store.delete(prefix + k),
    keys: async () => (await store.keys()).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)),
  };
}
