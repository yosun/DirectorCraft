import type { StorageLike } from '@directorcraft/core';
import { normalizeChord } from './keymap';

/** localStorage key of the player's surface settings (one entry for every domain; not part of any journal). */
export const SETTINGS_KEY = 'dc:settings';

export interface SettingsData {
  readonly keymap: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Alert sounds off. */
  readonly muted: boolean;
}

/**
 * The persisted remap and sound settings (G-RTS-73). Values are checked on load: anything that is not a known shape is dropped, a
 * file that cannot be read at all gives the defaults and a plain-words `problem`, and a failed write keeps the change for this
 * session and says so. Nothing here ever throws.
 */
export interface SurfaceSettings {
  get(): SettingsData;
  subscribe(fn: () => void): () => void;
  keymap(domain: string): Readonly<Record<string, string>>;
  setKey(domain: string, bindingId: string, chord: string): void;
  clearKey(domain: string, bindingId: string): void;
  resetKeys(domain: string): void;
  setMuted(muted: boolean): void;
  /** Plain words about a settings file that could not be read or written, or null. */
  problem(): string | null;
}

const EMPTY: SettingsData = { keymap: {}, muted: false };

function parse(raw: string | null): { data: SettingsData; problem: string | null } {
  if (raw === null) return { data: EMPTY, problem: null };
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('shape');
    const o = v as { keymap?: unknown; muted?: unknown };
    const keymap: Record<string, Record<string, string>> = {};
    if (o.keymap && typeof o.keymap === 'object' && !Array.isArray(o.keymap)) {
      for (const [domain, m] of Object.entries(o.keymap)) {
        if (domain === '__proto__' || !m || typeof m !== 'object' || Array.isArray(m)) continue;
        const clean: Record<string, string> = {};
        for (const [id, chord] of Object.entries(m)) {
          const n = typeof chord === 'string' && id !== '__proto__' ? normalizeChord(chord) : null;
          if (n) clean[id] = n;
        }
        if (Object.keys(clean).length) keymap[domain] = clean;
      }
    }
    return { data: { keymap, muted: o.muted === true }, problem: null };
  } catch {
    return { data: EMPTY, problem: 'Your saved key settings could not be read, so the standard keys are in use. Changing a key saves a fresh copy.' };
  }
}

export function createSettingsStore(storage?: StorageLike): SurfaceSettings {
  let raw: string | null = null;
  let readFailed = false;
  try {
    raw = storage?.getItem(SETTINGS_KEY) ?? null;
  } catch {
    readFailed = true;
  }
  const first = readFailed ? { data: EMPTY, problem: 'Saved settings are not available in this browser, so changes last until you close the page.' } : parse(raw);
  let data = first.data;
  let problem = first.problem;
  const listeners = new Set<() => void>();
  const commit = (next: SettingsData) => {
    data = next;
    try {
      storage?.setItem(SETTINGS_KEY, JSON.stringify({ v: 1, ...next }));
      if (problem?.startsWith('Your saved')) problem = null;
    } catch {
      problem = 'Your key settings could not be saved (the browser storage is full or blocked). They last until you close the page.';
    }
    listeners.forEach((l) => l());
  };
  const withDomain = (domain: string, m: Record<string, string>): SettingsData => {
    const keymap = { ...data.keymap };
    if (Object.keys(m).length) keymap[domain] = m;
    else delete keymap[domain];
    return { ...data, keymap };
  };
  return {
    get: () => data,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    keymap: (domain) => data.keymap[domain] ?? {},
    setKey(domain, id, chord) {
      const n = normalizeChord(chord);
      if (n) commit(withDomain(domain, { ...(data.keymap[domain] ?? {}), [id]: n }));
    },
    clearKey(domain, id) {
      const m = { ...(data.keymap[domain] ?? {}) };
      delete m[id];
      commit(withDomain(domain, m));
    },
    resetKeys: (domain) => commit(withDomain(domain, {})),
    setMuted: (muted) => commit({ ...data, muted }),
    problem: () => problem,
  };
}
