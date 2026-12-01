import { createStorageStore, JOURNAL_VERSION, type EventStore, type StorageLike, type StoreHealth } from './store';
import { JournalEventSchema, type JournalEvent } from './schema';

/**
 * IndexedDB-backed EventStore (G-RTS-56).
 *
 * `EventStore` is synchronous (core appends inside a dispatch), IndexedDB is not. So the store is opened asynchronously, loads the whole
 * journal into memory once (`openIndexedDbStore`), and from then on appends are synchronous in memory and written behind: every
 * `appendBatch` is queued and a single transaction per drain writes the queued batches (each batch whole, so a command's events are never
 * split). A write that fails later cannot fail the dispatch that queued it. Instead the store sets `health().blocked`, and the NEXT
 * `appendBatch` throws, which core turns into a `storage_failed` rejection (the driver pauses on that). This is weaker than the
 * localStorage store, where the dispatch itself fails: the changes since the last successful drain (`unsaved()`) exist only in memory and are
 * lost on reload while the store is blocked. `flush()` resolves when everything queued is written (or the store is blocked);
 * call it on `pagehide` and in tests. `retry()` unblocks and writes again.
 *
 * Code against the minimal interfaces below; the real `indexedDB` satisfies them structurally and tests pass an in-memory fake
 * (`createFakeIdbFactory`). No timers and no globals are used.
 */

// ---------------------------------------------------------------- the part of IndexedDB we use
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface IdbRequestLike<T = unknown> {
  readonly result: T;
  readonly error: any;
  onsuccess: ((ev: any) => any) | null;
  onerror: ((ev: any) => any) | null;
}
export interface IdbOpenRequestLike extends IdbRequestLike<IdbDatabaseLike> {
  onupgradeneeded: ((ev: any) => any) | null;
  onblocked: ((ev: any) => any) | null;
}
export interface IdbObjectStoreLike {
  add(value: any): IdbRequestLike;
  put(value: any): IdbRequestLike;
  delete(key: any): IdbRequestLike;
  clear(): IdbRequestLike;
  get(key: any): IdbRequestLike<any>;
  getAll(): IdbRequestLike<any[]>;
}
export interface IdbTransactionLike {
  readonly error: any;
  oncomplete: ((ev: any) => any) | null;
  onerror: ((ev: any) => any) | null;
  onabort: ((ev: any) => any) | null;
  objectStore(name: string): IdbObjectStoreLike;
}
export interface IdbDatabaseLike {
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options?: { keyPath?: string; autoIncrement?: boolean }): unknown;
  transaction(stores: string | string[], mode: 'readonly' | 'readwrite'): IdbTransactionLike;
  close(): void;
}
export interface IdbFactoryLike {
  open(name: string, version?: number): IdbOpenRequestLike;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface IndexedDbStore extends EventStore {
  /** Resolves when every queued write has been stored, or the store is blocked. Never rejects. */
  flush(): Promise<void>;
  /** Clear the block and write again whatever is still queued (a transient failure, such as a full disk the user freed). */
  retry(): Promise<void>;
  /** Events accepted in memory that are not stored yet. */
  unsaved(): number;
  /**
   * The events accepted in memory that are not confirmed stored (queued or in a transaction that has not completed), oldest first.
   * A page that is leaving cannot wait for IndexedDB: the caller copies these somewhere synchronous and hands them back as
   * `IndexedDbOptions.recover` on the next open (G-RTS-182). Empty when a clear is still waiting to be written.
   */
  pending(): readonly JournalEvent[];
  /** True when this open copied a localStorage journal into IndexedDB. The caller may then remove the old key. The copy is never deleted by the store. */
  readonly migrated: boolean;
  /** How many events `IndexedDbOptions.recover` added on this open. */
  readonly recovered: number;
}

export interface IndexedDbOptions {
  /** Database name, one per journal (for example `dc:journal:rts-fantasy`). */
  readonly name: string;
  /**
   * An existing localStorage journal to adopt when the database is new and has never migrated. It is read through the same loader the
   * localStorage store uses (so v1, v2 and v3 journals and set-aside records behave identically) and copied in one transaction.
   */
  readonly legacy?: { readonly storage: StorageLike; readonly key: string };
  /**
   * Events a previous page copied out of `pending()` when it left. Those that continue the stored journal (the first has the next
   * `seq`, and each following one the next after it) are added and written; anything else is ignored, so a stale copy cannot change a journal.
   */
  readonly recover?: readonly unknown[];
}

const EVENTS = 'events';
const QUARANTINE = 'quarantine';
const META = 'meta';
const CHANGED_ELSEWHERE = 'the saved journal was changed in another browser tab (or reset there). Reload this tab to continue';

const reqOf = <T,>(r: IdbRequestLike<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const doneOf = (tx: IdbTransactionLike): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('the transaction was aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('the transaction failed'));
  });

const reasonOf = (err: unknown): string => {
  const e = err as { name?: string; message?: string } | undefined;
  if (e?.name === 'QuotaExceededError') return 'browser storage is full';
  if (e?.name === 'ConstraintError') return CHANGED_ELSEWHERE;
  return e?.message || e?.name || String(err);
};

/** Open (and if needed create and migrate) the journal database, load it into memory and return the store. Rejects only if IndexedDB cannot be opened or read. */
export async function openIndexedDbStore(idb: IdbFactoryLike, opts: IndexedDbOptions): Promise<IndexedDbStore> {
  const db = await new Promise<IdbDatabaseLike>((resolve, reject) => {
    const open = idb.open(opts.name, 1);
    open.onupgradeneeded = () => {
      const d = open.result;
      if (!d.objectStoreNames.contains(EVENTS)) d.createObjectStore(EVENTS, { keyPath: 'seq' });
      if (!d.objectStoreNames.contains(QUARANTINE)) d.createObjectStore(QUARANTINE, { autoIncrement: true });
      if (!d.objectStoreNames.contains(META)) d.createObjectStore(META, { keyPath: 'k' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('could not open IndexedDB'));
    open.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  });

  // ---- preload: one transaction reads, sets aside unreadable records, and migrates a localStorage journal if there is one
  let blocked: string | undefined;
  let migrated = false;
  const cache: JournalEvent[] = [];
  let quarantined = 0;
  {
    const tx = db.transaction([EVENTS, QUARANTINE, META], 'readwrite');
    const done = doneOf(tx);
    const events = tx.objectStore(EVENTS);
    const meta = tx.objectStore(META);
    const quarantine = tx.objectStore(QUARANTINE);
    const [records, version, flag, held] = await Promise.all([
      reqOf(events.getAll()),
      reqOf(meta.get('version')) as Promise<{ v: number } | undefined>,
      reqOf(meta.get('migrated')) as Promise<unknown>,
      reqOf(quarantine.getAll()),
    ]);
    quarantined = held.length;
    if (version && version.v > JOURNAL_VERSION) {
      blocked = `journal was written by a newer version (v${version.v}); this build reads up to v${JOURNAL_VERSION}`;
    } else {
      for (const rec of records) {
        const p = JournalEventSchema.safeParse(rec);
        if (p.success) cache.push(p.data);
        else {
          // Nothing is deleted: the record moves to the quarantine store so its seq is free and it can still be inspected.
          void events.delete((rec as { seq?: unknown })?.seq);
          void quarantine.add({ raw: JSON.stringify(rec) ?? 'undefined', reason: p.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ').slice(0, 300) });
          quarantined++;
        }
      }
      if (!version) void meta.put({ k: 'version', v: JOURNAL_VERSION });
      if (!cache.length && !records.length && !flag && opts.legacy) {
        const old = createStorageStore(opts.legacy.storage, opts.legacy.key).load();
        for (const e of old) void events.add(e);
        void meta.put({ k: 'migrated', from: opts.legacy.key, events: old.length });
        cache.push(...old);
        migrated = old.length > 0;
      }
    }
    await done;
  }

  // ---- write-behind
  type Op = { readonly t: 'add'; readonly events: readonly JournalEvent[] } | { readonly t: 'clear' };
  let queue: Op[] = [];
  /** The ops of the transaction in flight: not in `queue`, not confirmed stored. */
  let writing: Op[] = [];
  let running: Promise<void> | undefined;
  let unsaved = 0;
  /** True when `blocked` came from a failed write (retry may help), not from a newer journal version. */
  let writeFailed = false;

  const write = async (ops: readonly Op[]): Promise<void> => {
    const tx = db.transaction(EVENTS, 'readwrite');
    const done = doneOf(tx);
    const os = tx.objectStore(EVENTS);
    for (const op of ops) {
      if (op.t === 'clear') void os.clear();
      else for (const e of op.events) void os.add(e);
    }
    await done;
  };
  const pump = (): Promise<void> => {
    running ??= (async () => {
      try {
        while (queue.length && !blocked) {
          const ops = queue;
          queue = [];
          writing = ops;
          try {
            await write(ops);
            writing = [];
            unsaved = queue.reduce((n, o) => n + (o.t === 'add' ? o.events.length : 0), 0);
          } catch (err) {
            writing = [];
            queue = [...ops, ...queue];
            writeFailed = true;
            blocked = `could not save ${unsaved} recent change${unsaved === 1 ? '' : 's'} to this browser's storage: ${reasonOf(err)}`;
          }
        }
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  const schedule = (): void => void Promise.resolve().then(pump);

  const appendBatch = (batch: readonly JournalEvent[]): void => {
    if (blocked) throw new Error(`journal is read-only: ${blocked}`);
    if (!batch.length) return;
    cache.push(...batch);
    queue.push({ t: 'add', events: [...batch] });
    unsaved += batch.length;
    schedule();
  };

  // events a leaving page could not wait for (see `pending()`): only a clean continuation of what is stored is taken, and through the
  // normal write-behind, so a failure to store them blocks the store like any other write and never fails the open
  let recovered = 0;
  if (!blocked && opts.recover?.length) {
    const fresh: JournalEvent[] = [];
    let next = (cache[cache.length - 1]?.seq ?? -1) + 1;
    for (const raw of opts.recover) {
      const p = JournalEventSchema.safeParse(raw);
      if (!p.success) break;
      if (p.data.seq < next && !fresh.length) continue; // already stored: that write got through
      if (p.data.seq !== next) break;
      fresh.push(p.data);
      next++;
    }
    if (fresh.length) {
      appendBatch(fresh);
      recovered = fresh.length;
    }
  }

  return {
    append: (e) => appendBatch([e]),
    appendBatch,
    load: () => [...cache],
    clear() {
      cache.length = 0;
      queue = [{ t: 'clear' }];
      unsaved = 0;
      blocked = undefined;
      writeFailed = false;
      schedule();
    },
    health: (): StoreHealth => ({ quarantined, ...(blocked ? { blocked } : {}) }),
    flush: async () => {
      for (;;) {
        await Promise.resolve();
        if (running) await running;
        else if (queue.length && !blocked) await pump();
        else return;
      }
    },
    retry: () => {
      if (writeFailed) {
        writeFailed = false;
        blocked = undefined;
      }
      return pump();
    },
    unsaved: () => unsaved,
    pending: () => {
      const ops = [...writing, ...queue];
      return ops.some((o) => o.t === 'clear') ? [] : ops.flatMap((o) => (o.t === 'add' ? o.events : []));
    },
    migrated,
    recovered,
  };
}
