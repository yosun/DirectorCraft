/**
 * Bring-your-own fal.ai key handling (art-models.md section 4.6).
 *
 * - The key lives in memory. It is written to localStorage only when the user asks to remember it, under KEY_STORAGE_NAME.
 * - It is never logged, journalled, put in a URL, an error message, a cache key or an export. Every error path goes through `redact`.
 * - It is sent only to the fal queue and API hosts (KEY_HOSTS), never to the media CDN, never to a host a response names that is not on the list.
 * - Optional proxy: when set, requests go to the proxy, which adds the key itself, and no key is sent from the page.
 */

export const KEY_STORAGE_NAME = 'directorcraft.addon-art.fal-key';
export const PROXY_STORAGE_NAME = 'directorcraft.addon-art.fal-proxy-url';
/** Hosts that may receive `Authorization: Key ...`. Exact match. */
/** The add-on calls exactly these: the queue (jobs), rest (uploads) and api (the connection check). `fal.run`, the synchronous endpoint, is never called, so it is not here (F-07). */
export const KEY_HOSTS: readonly string[] = ['queue.fal.run', 'rest.fal.ai', 'api.fal.ai'];
/** Hosts the add-on downloads generated images from. The key is never sent to them. */
export const MEDIA_HOST_SUFFIX = 'fal.media';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type CredentialErrorCode = 'invalid_key' | 'invalid_proxy' | 'storage_unavailable';
const CREDENTIAL_TEXT: Record<CredentialErrorCode, string> = {
  invalid_key: 'That does not look like a fal key. Paste the whole key without spaces.',
  invalid_proxy: 'The proxy address must be an https:// address (http:// only for localhost) without a user name or password.',
  storage_unavailable: 'This browser would not let us save the key on this device. It stays in memory until you close the page.',
};
export class CredentialError extends Error {
  readonly code: CredentialErrorCode;
  constructor(code: CredentialErrorCode) {
    super(CREDENTIAL_TEXT[code]);
    this.name = 'CredentialError';
    this.code = code;
  }
}

/** Plain-words reason the key is unusable, or undefined when it looks fine. Never echoes the key. */
export function keyProblem(key: string): string | undefined {
  const k = key.trim();
  if (k.length < 8) return 'The key is too short.';
  if (k.length > 512) return 'The key is too long.';
  // eslint-disable-next-line no-control-regex -- reject control characters and whitespace anywhere in the secret
  if (/[\s\u0000-\u001f\u007f]/.test(k)) return 'The key contains spaces or hidden characters.';
  if (!/^[\x21-\x7e]+$/.test(k)) return 'The key contains characters that are not allowed.';
  return undefined;
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\bKey\s+[A-Za-z0-9_\-:.+/=]{8,}/g, 'Key [removed]'],
  [/\b(authorization|x-fal-key|fal_key|api[_-]?key)\b(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[removed]'],
];

/** Replace every trace of the given secrets (and anything shaped like a fal auth header) with a marker. */
export function redact(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 6) continue;
    const parts = new Set([s, encodeURIComponent(s), ...s.split(':').filter((p) => p.length >= 8)]);
    for (const p of parts) out = out.split(p).join('[removed]');
  }
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

const parseUrl = (u: string): URL | undefined => {
  try {
    return new URL(u);
  } catch {
    return undefined;
  }
};

/** Normalise and check a proxy address; throws CredentialError. Empty string means "no proxy". */
export function parseProxyUrl(raw: string): string | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  const u = parseUrl(t);
  const local = u && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
  if (!u || u.username || u.password || (u.protocol !== 'https:' && !(u.protocol === 'http:' && local))) throw new CredentialError('invalid_proxy');
  u.hash = '';
  return u.toString();
}

/** May the key be sent to this URL? https, no user info, host on KEY_HOSTS. Never the media CDN. */
export function hostAllowedForKey(url: string): boolean {
  const u = parseUrl(url);
  return !!u && u.protocol === 'https:' && !u.username && !u.password && KEY_HOSTS.includes(u.hostname);
}

/** Is this an image host we download from (https, `fal.media` or a subdomain)? */
export function isMediaUrl(url: string, extraSuffixes: readonly string[] = []): boolean {
  const u = parseUrl(url);
  if (!u || u.protocol !== 'https:' || u.username || u.password) return false;
  return [MEDIA_HOST_SUFFIX, ...extraSuffixes].some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`));
}

export interface CredentialStore {
  getKey(): string | undefined;
  hasKey(): boolean;
  /** True when the key is also saved in localStorage. */
  isRemembered(): boolean;
  /** Keep the key in memory; also in localStorage when `remember` is true. Throws CredentialError on a bad key. */
  setKey(key: string, opts?: { remember?: boolean }): { remembered: boolean };
  /** Forget the key everywhere: memory and localStorage. */
  forgetKey(): void;
  getProxyUrl(): string | undefined;
  setProxyUrl(url: string | undefined): void;
  /** Redact this store's key (and any key-shaped text) from `text`. */
  redact(text: string): string;
  subscribe(fn: () => void): () => void;
}

/** Credential store over an injected storage (pass `window.localStorage` in the browser; omit for memory only). */
export function createCredentialStore(storage?: StorageLike): CredentialStore {
  let key: string | undefined;
  let remembered = false;
  let proxy: string | undefined;
  const listeners = new Set<() => void>();
  const emit = (): void => listeners.forEach((f) => f());
  const safe = <T>(f: () => T): T | undefined => {
    try {
      return f();
    } catch {
      return undefined;
    }
  };

  const saved = storage ? safe(() => storage.getItem(KEY_STORAGE_NAME)) : null;
  if (saved && !keyProblem(saved)) {
    key = saved;
    remembered = true;
  }
  const savedProxy = storage ? safe(() => storage.getItem(PROXY_STORAGE_NAME)) : null;
  if (savedProxy) proxy = safe(() => parseProxyUrl(savedProxy));

  const store: CredentialStore = {
    getKey: () => key,
    hasKey: () => key !== undefined,
    isRemembered: () => remembered,
    setKey(next, opts) {
      const k = next.trim();
      if (keyProblem(k)) throw new CredentialError('invalid_key');
      key = k;
      remembered = false;
      if (opts?.remember && storage) {
        try {
          storage.setItem(KEY_STORAGE_NAME, k);
          remembered = true;
        } catch {
          emit();
          throw new CredentialError('storage_unavailable');
        }
      } else if (storage) safe(() => storage.removeItem(KEY_STORAGE_NAME));
      emit();
      return { remembered };
    },
    forgetKey() {
      key = undefined;
      remembered = false;
      if (storage) safe(() => storage.removeItem(KEY_STORAGE_NAME));
      emit();
    },
    getProxyUrl: () => proxy,
    setProxyUrl(url) {
      proxy = url === undefined ? undefined : parseProxyUrl(url);
      if (storage) safe(() => (proxy ? storage.setItem(PROXY_STORAGE_NAME, proxy) : storage.removeItem(PROXY_STORAGE_NAME)));
      emit();
    },
    redact: (text) => redact(text, [key]),
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
  // An accidental JSON.stringify or log of the store must not reveal the key.
  Object.defineProperty(store, 'toJSON', { value: () => ({ hasKey: key !== undefined, remembered }), enumerable: false });
  return store;
}
