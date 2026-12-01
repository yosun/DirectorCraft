import { JournalEventSchema, type JournalEvent } from './schema';

/** What a store can report about itself. Core merges it with its own write status into StorageHealth. */
export interface StoreHealth {
  /** Records set aside because they failed validation or could not be parsed (kept, never deleted). */
  readonly quarantined: number;
  /** Set when the store refuses writes to protect data it cannot read (for example a journal from a newer app version). */
  readonly blocked?: string;
}

/** Append-only journal. One store per domain registration (R-i). */
export interface EventStore {
  append(event: JournalEvent): void;
  /** All-or-nothing: either every event is stored or none is, and an error is thrown. Core commits one command's events with one call. */
  appendBatch(events: readonly JournalEvent[]): void;
  load(): JournalEvent[];
  clear(): void;
  /** Optional. Absent means "nothing to report". */
  health?(): StoreHealth;
}

export function createMemoryStore(initial: readonly JournalEvent[] = []): EventStore {
  let events = [...initial];
  return {
    append: (e) => void events.push(e),
    appendBatch: (batch) => void events.push(...batch),
    load: () => [...events],
    clear: () => {
      events = [];
    },
  };
}

/** Minimal Storage shape (window.localStorage satisfies it). core never touches DOM globals. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Version written by this build. A journal with no version field (a bare array) is v1 and still loads.
 * v3: `command.accepted` events no longer carry `canonical` (recomputed from `payload` on load). A v2 journal loads unchanged and its
 * first write upgrades the envelope, so an older build that only reads up to v2 treats the upgraded journal as newer and stays read-only.
 */
export const JOURNAL_VERSION = 3;

const CHANGED_ELSEWHERE = 'the saved journal was changed in another browser tab (or reset there). Reload this tab to continue; changes made here since then were not saved';

/** Suffix of the key that receives records the store could not use. */
export const QUARANTINE_SUFFIX = ':quarantine';

interface QuarantinedRecord {
  readonly raw: string;
  readonly reason: string;
}

/**
 * localStorage-compatible store.
 * - Format v2: `{"version":2,"events":[...]}` under `key`. v1 (today's live format) is a bare JSON array and is read as is.
 * - A malformed record is moved to `${key}:quarantine` and the rest still load. Nothing is deleted.
 * - A journal with a newer version is not touched: the store goes read-only (`health().blocked`) so an old build cannot overwrite it.
 * - Every write is one setItem of the whole journal, so a batch is atomic. A failing setItem throws and leaves the cache unchanged.
 * - Appends are incremental: the envelope text we last wrote is kept and only the new events are serialised and spliced in before the
 *   closing `]}`, so the stored text is byte-identical to a full re-serialisation. The first write after a load (v1, or a journal
 *   with set-aside records) serialises the cache once to get a known baseline.
 * - Two tabs: before each write the stored text is compared with the text this store last read or wrote. If another tab changed it
 *   (an append, or a Reset that removed it), this store stops writing (`health().blocked`) so it can neither drop the other tab's events
 *   nor bring back a journal that was reset. The user reloads to continue. shortcut: refuse instead of merging by seq, because a merge
 *   would have to re-run reducers over events this tab never saw; upgrade if users routinely work in two tabs.
 * shortcut: one setItem still copies the whole text (a memcpy, ~0.1 ms per MB), and there is no size cap; move to per-record keys or IndexedDB if journals grow past ~5 MB.
 */
export function createStorageStore(storage: StorageLike, key: string): EventStore {
  const qKey = key + QUARANTINE_SUFFIX;
  let blocked: string | undefined;
  let quarantined: QuarantinedRecord[] = [];

  const readQuarantine = (): QuarantinedRecord[] => {
    try {
      const raw = storage.getItem(qKey);
      const arr: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x): x is QuarantinedRecord => !!x && typeof (x as QuarantinedRecord).raw === 'string') : [];
    } catch {
      return [];
    }
  };

  /** Keep rejected records. If they cannot be kept, refuse writes rather than overwrite them. */
  const quarantine = (found: QuarantinedRecord[]): void => {
    if (!found.length) return;
    const have = readQuarantine();
    const seen = new Set(have.map((q) => q.raw));
    const next = [...have, ...found.filter((q) => !seen.has(q.raw) && seen.add(q.raw))];
    quarantined = next;
    if (next.length === have.length) return;
    try {
      storage.setItem(qKey, JSON.stringify(next));
    } catch (err) {
      blocked = `could not save ${found.length} unreadable journal record(s): ${(err as Error)?.message ?? String(err)}`;
    }
  };

  /** The stored journal text this store last read or wrote (null = nothing was stored). Any other value at write time means another tab wrote. */
  let seenText: string | null = null;
  const read = (): JournalEvent[] => {
    quarantined = readQuarantine();
    const raw = storage.getItem(key);
    seenText = raw;
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      quarantine([{ raw, reason: 'journal is not valid JSON' }]);
      return [];
    }
    let records: unknown[];
    if (Array.isArray(parsed)) records = parsed; // v1
    else if (parsed && typeof parsed === 'object' && typeof (parsed as { version?: unknown }).version === 'number') {
      const env = parsed as { version: number; events?: unknown };
      if (env.version > JOURNAL_VERSION) {
        blocked = `journal was written by a newer version (v${env.version}); this build reads up to v${JOURNAL_VERSION}`;
        return [];
      }
      if (!Array.isArray(env.events)) {
        quarantine([{ raw, reason: 'journal envelope has no events array' }]);
        return [];
      }
      records = env.events;
    } else {
      quarantine([{ raw, reason: 'journal is neither an array nor a versioned envelope' }]);
      return [];
    }
    const out: JournalEvent[] = [];
    const bad: QuarantinedRecord[] = [];
    for (const rec of records) {
      const p = JournalEventSchema.safeParse(rec);
      if (p.success) out.push(p.data);
      else bad.push({ raw: JSON.stringify(rec) ?? 'undefined', reason: p.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ').slice(0, 300) });
    }
    quarantine(bad);
    return out;
  };

  const cache = read();
  /** The envelope text last written by this store; null until the first write. */
  let written: string | null = null;
  const appendBatch = (batch: readonly JournalEvent[]): void => {
    if (!blocked && storage.getItem(key) !== seenText) blocked = CHANGED_ELSEWHERE;
    if (blocked) throw new Error(`journal is read-only: ${blocked}`);
    if (!batch.length) return;
    const text =
      written === null
        ? JSON.stringify({ version: JOURNAL_VERSION, events: [...cache, ...batch] })
        : `${written.slice(0, -2)}${cache.length ? ',' : ''}${batch.map((e) => JSON.stringify(e)).join(',')}]}`;
    storage.setItem(key, text);
    written = seenText = text; // only after setItem succeeded
    cache.push(...batch);
  };
  return {
    append: (e) => appendBatch([e]),
    appendBatch,
    load: () => [...cache],
    clear() {
      cache.length = 0;
      written = null;
      blocked = undefined;
      storage.removeItem(key);
      seenText = null;
    },
    health: () => ({ quarantined: quarantined.length, ...(blocked ? { blocked } : {}) }),
  };
}
