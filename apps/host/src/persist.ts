/**
 * Host preferences that survive a reload: the active domain and the theme (F1-37, X7).
 * One versioned key. Anything that does not parse, or names a domain/theme the host does not know, is ignored
 * field by field, so a stale or tampered value falls back to the default instead of breaking the page.
 * Selection is surface view state and is not stored here.
 */
export const HOST_PREFS_KEY = 'dc:host:v1';

export interface HostPrefs {
  readonly domain?: string;
  readonly theme?: string;
}

/** Pure: raw localStorage text -> the known-good subset of preferences. Never throws. */
export function parseHostPrefs(raw: string | null | undefined, domainIds: readonly string[], themeIds: readonly string[]): HostPrefs {
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  if (o.v !== 1) return {};
  return {
    ...(typeof o.domain === 'string' && domainIds.includes(o.domain) ? { domain: o.domain } : {}),
    ...(typeof o.theme === 'string' && themeIds.includes(o.theme) ? { theme: o.theme } : {}),
  };
}

export function readHostPrefs(storage: Pick<Storage, 'getItem'> | undefined, domainIds: readonly string[], themeIds: readonly string[]): HostPrefs {
  try {
    return parseHostPrefs(storage?.getItem(HOST_PREFS_KEY), domainIds, themeIds);
  } catch {
    return {};
  }
}

/** Best effort: a full or blocked storage must not break the UI (the journal's own failure is reported by the storage banner). */
export function writeHostPrefs(storage: Pick<Storage, 'setItem'> | undefined, prefs: { domain: string; theme: string }): void {
  try {
    storage?.setItem(HOST_PREFS_KEY, JSON.stringify({ v: 1, domain: prefs.domain, theme: prefs.theme }));
  } catch {
    /* shortcut: preference write failures are silent; only journal failures get a banner */
  }
}

// ------------------------------------------------------------------ per-domain view state (selection, playhead, open widgets)
/** Surface view state worth restoring after a reload. Groups have their own key (`dc:groups:<domain>`, written by the surface). */
export interface SavedView {
  readonly selection: readonly string[];
  readonly playhead: number;
  readonly openWidgets: readonly string[];
}
export const viewKey = (domain: string): string => `dc:view:${domain}`;

/** Pure: raw text -> a known-good view, or null. Wrong shapes and non-finite numbers are dropped field by field; never throws. */
export function parseSavedView(raw: string | null | undefined): SavedView | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 1) return null;
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
  const t = o.playhead;
  return { selection: strings(o.selection), playhead: typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : 0, openWidgets: strings(o.openWidgets) };
}
export function readSavedView(storage: Pick<Storage, 'getItem'> | undefined, domain: string): SavedView | null {
  try {
    return parseSavedView(storage?.getItem(viewKey(domain)));
  } catch {
    return null;
  }
}
/** Best effort: a full or blocked storage loses the selection on reload, never the journal (its failure has its own banner). */
export function writeSavedView(storage: Pick<Storage, 'setItem'> | undefined, domain: string, view: SavedView): void {
  try {
    storage?.setItem(viewKey(domain), JSON.stringify({ v: 1, ...view }));
  } catch {
    /* shortcut: view-state write failures are silent; upgrade if users report lost selections */
  }
}

/** The exact stored text of a domain's journal and its set-aside records, for an export made before a Reset or Start over (F-2, F-3). */
export function readRawStored(storage: Pick<Storage, 'getItem'> | undefined, domain: string): Record<string, string | null> {
  const get = (k: string): string | null => {
    try {
      return storage?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  return { journal: get(`dc:journal:${domain}`), quarantine: get(`dc:journal:${domain}:quarantine`) };
}

/** Saves text as a file through a temporary link. */
export function downloadText(filename: string, text: string, type = 'application/json'): void {
  const a = document.createElement('a');
  a.download = filename;
  const canBlob = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  a.href = canBlob ? URL.createObjectURL(new Blob([text], { type })) : `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (canBlob) setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Reset (R-m): forget everything stored for one domain. The journal's quarantine copy goes too: it belongs to the old session. */
export function clearDomainStorage(storage: Pick<Storage, 'removeItem'> | undefined, domain: string): void {
  for (const k of [`dc:journal:${domain}`, `dc:journal:${domain}:quarantine`, `dc:groups:${domain}`, `dc:camera:${domain}`, `dc:banner-seen:${domain}`, viewKey(domain)]) {
    try {
      storage?.removeItem(k);
    } catch {
      /* a blocked storage has nothing to clear */
    }
  }
}
