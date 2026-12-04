/**
 * View state of the filter: the current filter, the saved filters and the pinned resources. Never journaled, never authored, so a
 * filter or a pin never reaches a command or a backend. Persisted in localStorage (`dc:aws:filter`, `dc:aws:pins`); corrupt or full
 * storage is recoverable: the store falls back to defaults or to memory and says so in `notice`.
 *
 * The subscribe/get/set shape follows `mapView` in src/render/camera.ts.
 */
import type { StateView } from '@directorcraft/core';
import type { FilterDecision } from '../world/contract';
import { evaluate, type EvaluatedFilter, type WorldLike } from './engine';
import { parse, print } from './query';
import { NO_FILTER, isEmptyFilter, type Filter } from './types';

export const FILTER_KEY = 'dc:aws:filter';
export const PINS_KEY = 'dc:aws:pins';
export const MAX_PINS = 500;
const MAX_SAVED = 100;

type Kv = Pick<Storage, 'getItem' | 'setItem'>;
/** localStorage when the host has one (Node tests and private modes may not, or may throw on access). */
const browserStorage = (): Kv | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Tiny observable: get/set/subscribe. */
function observable<S>(initial: () => S) {
  let state: S | undefined;
  const listeners = new Set<() => void>();
  return {
    get: (): S => (state ??= initial()),
    set(next: S) {
      state = next;
      listeners.forEach((l) => l());
    },
    reset() {
      state = undefined;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

// ------------------------------------------------------------------ filter store
export interface SavedFilter {
  readonly id: string;
  readonly name: string;
  readonly filter: Filter;
  /** Order of creation, from a counter: there is no clock in view state either. */
  readonly createdSeq: number;
}
export interface FilterState {
  readonly filter: Filter;
  /** What is in the query box: the canonical text of `filter`, or what the user typed when it did not parse. */
  readonly text: string;
  readonly error: { readonly message: string; readonly at: number } | null;
  readonly saved: readonly SavedFilter[];
  readonly nextSeq: number;
  /** Plain-words problem with storage (unreadable data was reset, or it cannot be saved), or null. */
  readonly notice: string | null;
}

const EMPTY_STATE: FilterState = { filter: NO_FILTER, text: '', error: null, saved: [], nextSeq: 1, notice: null };

function readFilterState(kv: Kv | undefined): FilterState {
  if (!kv) return EMPTY_STATE;
  let raw: string | null;
  try {
    raw = kv.getItem(FILTER_KEY);
  } catch {
    return { ...EMPTY_STATE, notice: 'Saved filters could not be read from this browser, so none are shown.' };
  }
  if (raw === null) return EMPTY_STATE;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ...EMPTY_STATE, notice: 'Saved filters were unreadable and have been reset.' };
  }
  if (!isRecord(data)) return { ...EMPTY_STATE, notice: 'Saved filters were unreadable and have been reset.' };
  let dropped = 0;
  const saved: SavedFilter[] = [];
  for (const s of Array.isArray(data['saved']) ? data['saved'].slice(0, MAX_SAVED) : []) {
    if (!isRecord(s) || typeof s['id'] !== 'string' || typeof s['name'] !== 'string' || typeof s['text'] !== 'string' || typeof s['createdSeq'] !== 'number') {
      dropped++;
      continue;
    }
    const p = parse(s['text']);
    if (!p.ok) {
      dropped++;
      continue;
    }
    saved.push({ id: s['id'], name: s['name'], filter: p.filter, createdSeq: s['createdSeq'] });
  }
  const cur = typeof data['text'] === 'string' ? parse(data['text']) : null;
  if (!cur?.ok) dropped += data['text'] === undefined || data['text'] === '' ? 0 : 1;
  const filter = cur?.ok ? cur.filter : NO_FILTER;
  const maxSeq = saved.reduce((m, s) => Math.max(m, s.createdSeq), 0);
  const nextSeq = Math.max(typeof data['nextSeq'] === 'number' && Number.isFinite(data['nextSeq']) ? data['nextSeq'] : 1, maxSeq + 1);
  return { filter, text: print(filter), error: null, saved, nextSeq, notice: dropped ? `${dropped} saved ${dropped === 1 ? 'filter was' : 'filters were'} unreadable and dropped.` : null };
}

export function createFilterStore(storage: () => Kv | undefined = browserStorage) {
  const store = observable<FilterState>(() => readFilterState(storage()));
  const persist = (s: FilterState): FilterState => {
    const kv = storage();
    if (!kv) return s;
    try {
      kv.setItem(FILTER_KEY, JSON.stringify({ v: 1, text: print(s.filter), saved: s.saved.map((x) => ({ id: x.id, name: x.name, text: print(x.filter), createdSeq: x.createdSeq })), nextSeq: s.nextSeq }));
      return s.notice?.startsWith('Filters are not being saved') ? { ...s, notice: null } : s;
    } catch {
      return { ...s, notice: 'Filters are not being saved: browser storage is full or turned off. They stay for this visit.' };
    }
  };
  const commit = (s: FilterState) => store.set(persist(s));
  return {
    get: store.get,
    subscribe: store.subscribe,
    /** Forget the in-memory copy and read storage again (tests; another tab). */
    reload: store.reset,
    /** Use `filter` now. The query box shows its canonical text. */
    setFilter(filter: Filter) {
      commit({ ...store.get(), filter, text: print(filter), error: null });
    },
    /** The user edited the query box. A query that does not parse keeps the previous filter and reports the problem. */
    setQuery(text: string) {
      const r = parse(text);
      const s = store.get();
      if (r.ok) commit({ ...s, filter: r.filter, text, error: null });
      else store.set({ ...s, text, error: { message: r.error, at: r.at } });
    },
    /** Show everything again. Saved filters stay. */
    clear() {
      commit({ ...store.get(), filter: NO_FILTER, text: '', error: null });
    },
    /** Save the current filter under `name`. A filter with that name is replaced. Returns the saved filter, or null when there is nothing to save. */
    save(name: string): SavedFilter | null {
      const s = store.get();
      if (isEmptyFilter(s.filter) || s.saved.length >= MAX_SAVED) return null;
      const label = name.trim() || print(s.filter);
      const same = s.saved.find((x) => x.name === label);
      const entry: SavedFilter = same ? { ...same, filter: s.filter } : { id: `sf-${s.nextSeq}`, name: label, filter: s.filter, createdSeq: s.nextSeq };
      commit({ ...s, saved: same ? s.saved.map((x) => (x === same ? entry : x)) : [...s.saved, entry], nextSeq: same ? s.nextSeq : s.nextSeq + 1 });
      return entry;
    },
    remove(id: string) {
      const s = store.get();
      commit({ ...s, saved: s.saved.filter((x) => x.id !== id) });
    },
    apply(id: string): boolean {
      const f = store.get().saved.find((x) => x.id === id);
      if (!f) return false;
      commit({ ...store.get(), filter: f.filter, text: print(f.filter), error: null });
      return true;
    },
    dismissNotice() {
      store.set({ ...store.get(), notice: null });
    },
  };
}
export const filterStore = createFilterStore();

// ------------------------------------------------------------------ pin store
export interface PinState {
  /** In the order pinned. */
  readonly ids: readonly string[];
  readonly set: ReadonlySet<string>;
  readonly notice: string | null;
}
const pinState = (ids: readonly string[], notice: string | null = null): PinState => ({ ids, set: new Set(ids), notice });

function readPinState(kv: Kv | undefined): PinState {
  if (!kv) return pinState([]);
  let raw: string | null;
  try {
    raw = kv.getItem(PINS_KEY);
  } catch {
    return pinState([], 'Pins could not be read from this browser, so none are shown.');
  }
  if (raw === null) return pinState([]);
  try {
    const data: unknown = JSON.parse(raw);
    const list = isRecord(data) && Array.isArray(data['ids']) ? data['ids'] : null;
    if (!list) throw new Error('shape');
    const ids = [...new Set(list.filter((x): x is string => typeof x === 'string' && x !== ''))].slice(0, MAX_PINS);
    return pinState(ids, ids.length < list.length ? 'Some saved pins were unreadable and dropped.' : null);
  } catch {
    return pinState([], 'Pins were unreadable and have been reset.');
  }
}

export function createPinStore(storage: () => Kv | undefined = browserStorage) {
  const store = observable<PinState>(() => readPinState(storage()));
  /** Pinned ids that have been seen in the world: only those are dropped when they disappear (a pin from last session waits for discovery). */
  const seen = new Set<string>();
  const commit = (ids: readonly string[]) => {
    let notice: string | null = null;
    const kv = storage();
    if (kv) {
      try {
        kv.setItem(PINS_KEY, JSON.stringify({ v: 1, ids }));
      } catch {
        notice = 'Pins are not being saved: browser storage is full or turned off. They stay for this visit.';
      }
    }
    store.set(pinState(ids, notice));
  };
  const api = {
    get: store.get,
    subscribe: store.subscribe,
    reload: store.reset,
    isPinned: (id: string): boolean => store.get().set.has(id),
    pin(ids: readonly string[]) {
      const cur = store.get().ids;
      const add = ids.filter((i, k) => i !== '' && !store.get().set.has(i) && ids.indexOf(i) === k);
      if (add.length) commit([...cur, ...add].slice(0, MAX_PINS));
    },
    unpin(ids: readonly string[]) {
      const drop = new Set(ids);
      const cur = store.get().ids;
      if (cur.some((i) => drop.has(i))) commit(cur.filter((i) => !drop.has(i)));
    },
    /** Pin all of `ids` unless they are all pinned already, in which case unpin them. */
    toggle(ids: readonly string[]) {
      if (ids.length === 0) return;
      if (ids.every((i) => store.get().set.has(i))) api.unpin(ids);
      else api.pin(ids);
    },
    clear() {
      if (store.get().ids.length) commit([]);
    },
    /** Call with the ids that exist now. A pinned entity that was in the world and is gone is unpinned. */
    prune(existing: ReadonlySet<string>) {
      const cur = store.get().ids;
      for (const id of cur) if (existing.has(id)) seen.add(id);
      const keep = cur.filter((id) => existing.has(id) || !seen.has(id));
      for (const id of cur) if (!keep.includes(id)) seen.delete(id);
      if (keep.length !== cur.length) commit(keep);
    },
  };
  return api;
}
export const pinStore = createPinStore();

// ------------------------------------------------------------------ what the renderer and the entity list read
type ViewLike = WorldLike & { readonly state?: unknown };
let memo: { key: unknown; filter: Filter; sel: string; pins: PinState; result: EvaluatedFilter } | undefined;

/**
 * The current filter applied to `view`, with the selection and the pins. Memoised on the world state, the filter, the selection and the
 * pins, so calling it on every render costs nothing until one of them changes.
 */
export function currentFilterView(view: ViewLike | StateView, selection: readonly string[]): EvaluatedFilter {
  const v = view as ViewLike;
  const key = v.state ?? v;
  const filter = filterStore.get().filter;
  const pins = pinStore.get();
  const sel = selection.join('\u0000');
  if (memo && memo.key === key && memo.filter === filter && memo.pins === pins && memo.sel === sel) return memo.result;
  const result = evaluate(v, filter, { selection, pinned: pins.set });
  memo = { key, filter, sel, pins, result };
  return result;
}

/** One resource's decision under the current filter and pins (for the entity list and tooltips). */
export const visibilityOf = (view: ViewLike | StateView, selection: readonly string[], id: string): FilterDecision => currentFilterView(view, selection).decide(id);
