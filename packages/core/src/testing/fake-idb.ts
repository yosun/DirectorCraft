import type { IdbDatabaseLike, IdbFactoryLike, IdbObjectStoreLike, IdbOpenRequestLike, IdbRequestLike, IdbTransactionLike } from '../store-idb';

/**
 * In-memory IndexedDB stand-in for tests (and host tests). Implements only what `openIndexedDbStore` uses, with the properties that matter:
 * asynchronous callbacks, one working copy per transaction that is applied only if the transaction completes (atomic), `add` on an existing
 * key fails with ConstraintError and aborts the transaction, and structured cloning of stored values.
 * `failNextWrites(n, name)` makes the next n readwrite transactions that contain a write abort with an error of that name (`QuotaExceededError`).
 */
export interface FakeIdbFactory extends IdbFactoryLike {
  /** Stored values of one object store, in key order (for assertions). */
  dump(db: string, store: string): unknown[];
  /** Replace what is stored, without going through a transaction (simulates another tab or an older build). */
  seed(db: string, store: string, values: readonly unknown[]): void;
  failNextWrites(n: number, name?: string): void;
  /** Number of readwrite transactions that completed. */
  readonly commits: () => number;
}

interface StoreDef { keyPath?: string; auto?: boolean }
interface Data { stores: Map<string, { def: StoreDef; rows: Map<unknown, unknown>; next: number }> }

const domError = (name: string, message: string): Error => Object.assign(new Error(message), { name });
const clone = <T,>(v: T): T => structuredClone(v);

export function createFakeIdbFactory(): FakeIdbFactory {
  const dbs = new Map<string, Data>();
  let failures = 0;
  let failName = 'QuotaExceededError';
  let commits = 0;
  const later = (f: () => void): void => void setTimeout(f, 0);
  const sorted = (rows: Map<unknown, unknown>): unknown[] => [...rows.entries()].sort(([a], [b]) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1)).map(([, v]) => v);

  const makeDb = (data: Data): IdbDatabaseLike => ({
    objectStoreNames: { contains: (n) => data.stores.has(n) },
    createObjectStore: (name, options) => void data.stores.set(name, { def: { ...(options?.keyPath ? { keyPath: options.keyPath } : {}), auto: !!options?.autoIncrement }, rows: new Map(), next: 1 }),
    close: () => undefined,
    transaction: (names, mode): IdbTransactionLike => {
      const list = typeof names === 'string' ? [names] : names;
      const work = new Map<string, { def: StoreDef; rows: Map<unknown, unknown>; next: number }>(
        list.map((n) => {
          const s = data.stores.get(n)!;
          return [n, { def: s.def, rows: new Map(s.rows), next: s.next }];
        }),
      );
      let error: Error | undefined;
      let wrote = false;
      let pending = 0;
      let finished = false;
      const tx: { error: unknown; oncomplete: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null; onabort: ((e: unknown) => void) | null; objectStore(n: string): IdbObjectStoreLike } = {
        get error() { return error; },
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (n) => {
          const st = work.get(n)!;
          const run = <T,>(isWrite: boolean, f: () => T): IdbRequestLike<T> => {
            if (finished) throw domError('TransactionInactiveError', 'the transaction is not active');
            if (isWrite) wrote = true;
            const r: { result: T; error: unknown; onsuccess: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null } = { result: undefined as T, error: undefined, onsuccess: null, onerror: null };
            pending++;
            try {
              r.result = f();
              later(() => { pending--; if (!error) r.onsuccess?.({}); });
            } catch (err) {
              error ??= err as Error;
              r.error = err;
              later(() => { pending--; r.onerror?.({}); });
            }
            return r as IdbRequestLike<T>;
          };
          const keyOf = (v: unknown): unknown => {
            if (st.def.keyPath) return (v as Record<string, unknown>)[st.def.keyPath];
            return st.def.auto ? st.next++ : undefined;
          };
          return {
            add: (v) => run(true, () => {
              const key = keyOf(v);
              if (st.rows.has(key)) throw domError('ConstraintError', `key ${String(key)} already exists`);
              st.rows.set(key, clone(v));
              return key;
            }),
            put: (v) => run(true, () => { const key = keyOf(v); st.rows.set(key, clone(v)); return key; }),
            delete: (k) => run(true, () => void st.rows.delete(k)),
            clear: () => run(true, () => void st.rows.clear()),
            get: (k) => run(false, () => clone(st.rows.get(k))),
            getAll: () => run(false, () => sorted(st.rows).map(clone)),
          };
        },
      };
      const settle = (): void => {
        if (finished) return;
        if (pending > 0) return later(settle);
        finished = true;
        if (!error && mode === 'readwrite' && wrote && failures > 0) {
          failures--;
          error = domError(failName, 'the fake disk is full');
        }
        if (error) {
          tx.onerror?.({});
          tx.onabort?.({});
          return;
        }
        if (mode === 'readwrite') {
          for (const [n, st] of work) {
            const real = data.stores.get(n)!;
            real.rows = st.rows;
            real.next = st.next;
          }
          commits++;
        }
        tx.oncomplete?.({});
      };
      later(settle);
      return tx;
    },
  });

  return {
    open: (name, version = 1): IdbOpenRequestLike => {
      const r: { result: IdbDatabaseLike; error: unknown; onsuccess: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null; onupgradeneeded: ((e: unknown) => void) | null; onblocked: ((e: unknown) => void) | null } = {
        result: undefined as unknown as IdbDatabaseLike, error: undefined, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null,
      };
      later(() => {
        let data = dbs.get(name);
        r.result = makeDb((data ??= { stores: new Map() }));
        if (!dbs.has(name)) {
          dbs.set(name, data);
          void version;
          r.onupgradeneeded?.({});
        }
        r.onsuccess?.({});
      });
      return r as IdbOpenRequestLike;
    },
    dump: (db, store) => sorted(dbs.get(db)?.stores.get(store)?.rows ?? new Map()).map(clone),
    seed: (db, store, values) => {
      const d = dbs.get(db) ?? { stores: new Map() };
      dbs.set(db, d);
      if (!d.stores.has('events')) {
        d.stores.set('events', { def: { keyPath: 'seq' }, rows: new Map(), next: 1 });
        d.stores.set('quarantine', { def: { auto: true }, rows: new Map(), next: 1 });
        d.stores.set('meta', { def: { keyPath: 'k' }, rows: new Map(), next: 1 });
      }
      const st = d.stores.get(store)!;
      st.rows = new Map(values.map((v) => [st.def.keyPath ? (v as Record<string, unknown>)[st.def.keyPath] : st.next++, clone(v)]));
    },
    failNextWrites: (n, name = 'QuotaExceededError') => {
      failures = n;
      failName = name;
    },
    commits: () => commits,
  };
}
