/**
 * Arranged positions of bodies (`LayoutOverrides`): view state, saved per account in localStorage `dc:aws:layout`.
 * Dragging a body in Arrange mode writes here and dispatches NOTHING: the infrastructure does not change.
 * An override is pruned when its entity vanishes; corrupt storage reads as "nothing arranged" and is overwritten by the next save.
 */
import type { LayoutOverrides } from '../world/contract';

const KEY = 'dc:aws:layout';
type Saved = Record<string, Record<string, { x: number; y: number }>>;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function read(): { accounts: Map<string, LayoutOverrides>; recovered: boolean } {
  const accounts = new Map<string, LayoutOverrides>();
  let recovered = false;
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      const accs = parsed && typeof parsed === 'object' ? (parsed as { accounts?: unknown }).accounts : undefined;
      if (!accs || typeof accs !== 'object') throw new Error('shape');
      for (const [account, entries] of Object.entries(accs as Record<string, unknown>)) {
        if (!entries || typeof entries !== 'object') continue;
        const clean: Record<string, { x: number; y: number }> = Object.create(null);
        for (const [id, p] of Object.entries(entries as Record<string, unknown>)) {
          const q = p as { x?: unknown; y?: unknown } | null;
          if (q && finite(q.x) && finite(q.y)) clean[id] = { x: q.x, y: q.y };
        }
        accounts.set(account, clean);
      }
    }
  } catch {
    accounts.clear();
    recovered = true;
  }
  return { accounts, recovered };
}

let loaded = read();
const EMPTY: LayoutOverrides = Object.freeze({});
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function persist() {
  try {
    const out: Saved = {};
    for (const [account, o] of loaded.accounts) if (Object.keys(o).length) out[account] = { ...o };
    if (Object.keys(out).length) localStorage.setItem(KEY, JSON.stringify({ v: 1, accounts: out }));
    else localStorage.removeItem(KEY);
    loaded = { ...loaded, recovered: false };
  } catch {
    /* full or unavailable storage: the arrangement still holds for this session */
  }
}

export const layoutStore = {
  /** Overrides of one account. The same object until something changes, so it is cheap to compare. */
  get: (account: string): LayoutOverrides => loaded.accounts.get(account) ?? EMPTY,
  /** Move one body in memory (called on every pointer move while dragging). Call `commit` when the drag ends. */
  move(account: string, id: string, pos: { x: number; y: number }) {
    if (!finite(pos.x) || !finite(pos.y)) return;
    const cur = loaded.accounts.get(account) ?? EMPTY;
    loaded.accounts.set(account, { ...cur, [id]: { x: pos.x, y: pos.y } });
    emit();
  },
  commit: persist,
  /** "Reset layout": every body of the account back to where the layout engine put it. */
  reset(account: string) {
    if (!loaded.accounts.has(account)) return;
    loaded.accounts.delete(account);
    persist();
    emit();
  },
  /** Drop the overrides of entities that no longer exist. Returns how many were dropped. */
  prune(account: string, existing: ReadonlySet<string>): number {
    const cur = loaded.accounts.get(account);
    return cur ? this.drop(account, Object.keys(cur).filter((id) => !existing.has(id))) : 0;
  },
  /** Drop the overrides of these entities (they vanished from the world). Returns how many were dropped. */
  drop(account: string, ids: readonly string[]): number {
    const cur = loaded.accounts.get(account);
    if (!cur) return 0;
    const gone = new Set(ids.filter((id) => Object.hasOwn(cur, id)));
    if (!gone.size) return 0;
    loaded.accounts.set(account, Object.fromEntries(Object.entries(cur).filter(([id]) => !gone.has(id))));
    persist();
    emit();
    return gone.size;
  },
  /** Storage held something unreadable that was ignored. */
  recovered: (): boolean => loaded.recovered,
  count: (account: string): number => Object.keys(loaded.accounts.get(account) ?? EMPTY).length,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Re-read storage (tests, and a second tab). */
  reload() {
    loaded = read();
    emit();
  },
};
