import type { IdbDatabaseLike, IdbFactoryLike, IdbRequestLike, IdbTransactionLike } from '@directorcraft/core';

/**
 * The host's own small IndexedDB database for things that are too big for localStorage and are not part of a journal:
 * named save slots (a journal as text) and the active art pack of a domain (megabytes of picture data).
 *
 * Two object stores, both with inline `k` keys: `meta` (small records, listed often) and `blobs` (`{k, text}`, read one at a time).
 * A slot writes both in ONE transaction, so a slot is never listed without its text. Nothing here is a journal and nothing authored
 * lives here: Reset (R-m) does not touch it, and a lost database costs the saved copies, never the running game.
 */

export const HOST_DB_NAME = 'dc:host:files';
const META = 'meta';
const BLOBS = 'blobs';

export interface SlotMeta {
  readonly k: string;
  readonly domain: string;
  readonly name: string;
  readonly savedAt: number;
  /** Engine tick of the last sync in the saved game, for the list. */
  readonly tick: number;
  readonly bytes: number;
}

export interface HostDb {
  /** Writes a record to `meta` and its text to `blobs` in one transaction. */
  putWithText(meta: { readonly k: string } & Record<string, unknown>, text: string): Promise<void>;
  /** Removes both. */
  remove(k: string): Promise<void>;
  /** Every meta record whose key starts with `prefix`. */
  list<T extends { readonly k: string }>(prefix: string): Promise<T[]>;
  text(k: string): Promise<string | undefined>;
}

/** The plain-words text for a failed write (full storage, blocked, private mode). */
export function storageErrorWords(err: unknown): string {
  const e = err as { name?: string; message?: string } | null;
  if (e?.name === 'QuotaExceededError') return 'This browser has no room left for saved files. Delete a saved game or free browser storage, then try again.';
  if (e?.name === 'InvalidStateError' || e?.name === 'SecurityError') return 'This browser is not letting this page keep saved files (private browsing or blocked storage).';
  return `This browser could not store the file${e?.message ? ` (${e.message})` : ''}.`;
}

const requestOf = <T>(r: IdbRequestLike<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage request failed'));
  });
const doneOf = (tx: IdbTransactionLike): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('storage transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('storage transaction was cancelled'));
  });

/** Opens lazily (first call), so nothing touches IndexedDB until a saved file or art pack is used. */
export function createHostDb(factory: IdbFactoryLike, name = HOST_DB_NAME): HostDb {
  let opening: Promise<IdbDatabaseLike> | undefined;
  const open = (): Promise<IdbDatabaseLike> =>
    (opening ??= new Promise<IdbDatabaseLike>((resolve, reject) => {
      const req = factory.open(name, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(META)) d.createObjectStore(META, { keyPath: 'k' });
        if (!d.objectStoreNames.contains(BLOBS)) d.createObjectStore(BLOBS, { keyPath: 'k' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('could not open IndexedDB'));
      req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
    }).catch((e: unknown) => {
      opening = undefined;
      throw e;
    }));

  return {
    async putWithText(meta, text) {
      const db = await open();
      const tx = db.transaction([META, BLOBS], 'readwrite');
      const done = doneOf(tx);
      void tx.objectStore(META).put(meta);
      void tx.objectStore(BLOBS).put({ k: meta.k, text });
      await done;
    },
    async remove(k) {
      const db = await open();
      const tx = db.transaction([META, BLOBS], 'readwrite');
      const done = doneOf(tx);
      void tx.objectStore(META).delete(k);
      void tx.objectStore(BLOBS).delete(k);
      await done;
    },
    async list<T extends { readonly k: string }>(prefix: string): Promise<T[]> {
      const db = await open();
      const all = (await requestOf(db.transaction(META, 'readonly').objectStore(META).getAll())) as T[];
      return all.filter((m) => typeof m?.k === 'string' && m.k.startsWith(prefix));
    },
    async text(k) {
      const db = await open();
      const rec = (await requestOf(db.transaction(BLOBS, 'readonly').objectStore(BLOBS).get(k))) as { text?: unknown } | undefined;
      return typeof rec?.text === 'string' ? rec.text : undefined;
    },
  };
}
