import { createCore, createMemoryStore, createStorageStore, openIndexedDbStore, type Core, type EventStore, type IndexedDbStore, type StorageLike } from '@directorcraft/core';
import { importSave, mountRts, rtsHandleOf, sim, type SaveFile } from '@directorcraft/domain-rts';
import type { RegisterFactory } from '../domains';
import { seededIds } from '../ids';
import { createHostDb, type HostDb } from './hostDb';
import { requestRts, sessions, type RtsSession } from './registry';

/**
 * RTS glue that needs the game package (so it is its own lazy chunk): open the journal store, create the core, start and stop the game loop,
 * clear or fill the store for Reset and Load, restore the saved art pack. The page shell (App.tsx) calls these; React never runs a timer.
 */

/** The only label generated art may carry (plan section 1). Packs made by the studio and files imported into it say this. */
export const ART_LABEL = 'AI generated (fal.ai)';

export const journalKey = (id: string): string => `dc:journal:${id}`;
/** Where a leaving page copies the journal events IndexedDB has not confirmed yet (G-RTS-182). localStorage writes are synchronous, so they survive the page. */
export const tailKey = (id: string): string => `dc:journal-tail:${id}`;

type Env = Pick<Window, 'indexedDB' | 'localStorage'> & Partial<Pick<Window, 'addEventListener' | 'document'>>;

let hostDbs = new WeakMap<object, HostDb>();
/** The host's files database (save slots, art packs) for this window. Opens on first use. */
export function hostDbOf(win: Pick<Window, 'indexedDB'> = window): HostDb {
  let db = hostDbs.get(win);
  if (!db) hostDbs.set(win, (db = createHostDb(win.indexedDB)));
  return db;
}
export const resetHostDbsForTest = (): void => void (hostDbs = new WeakMap());

function safeLocalStorage(win: Pick<Window, 'localStorage'>): StorageLike | undefined {
  try {
    return win.localStorage;
  } catch {
    return undefined;
  }
}
const reasonOf = (err: unknown): string => {
  const e = err as { message?: string; name?: string } | null;
  return e?.message || e?.name || 'unknown error';
};

/**
 * IndexedDB journal with async preload (a 30 minute game is about 5 MB, more than localStorage holds). An existing localStorage journal is
 * adopted once. If IndexedDB cannot be opened the game falls back to localStorage (or memory) and says so in plain words.
 */
export async function openRtsStore(id: string, win: Env = window): Promise<{ store: EventStore; kind: RtsSession['storeKind']; idb?: IndexedDbStore; notice?: string }> {
  const ls = safeLocalStorage(win);
  const key = journalKey(id);
  let why: string;
  try {
    if (!win.indexedDB) throw new Error('this browser has no IndexedDB');
    const recover = readTail(ls, id);
    const idb = await openIndexedDbStore(win.indexedDB, { name: key, ...(ls ? { legacy: { storage: ls, key } } : {}), ...(recover ? { recover } : {}) });
    // the copy has been taken (or was not a continuation of the stored journal): either way it is not needed again once the store has written
    if (ls && recover) void idb.flush().then(() => (idb.health?.().blocked ? undefined : clearTail(ls, id)));
    if (idb.migrated && ls) {
      // The copy was written in the same transaction that opened the store, so the old text can go once it is confirmed on disk.
      void idb.flush().then(() => {
        if (!idb.health?.().blocked) {
          try {
            ls.removeItem(key);
          } catch {
            /* a blocked localStorage has nothing to remove */
          }
        }
      });
    }
    return { store: idb, kind: 'indexeddb', idb };
  } catch (err) {
    why = reasonOf(err);
  }
  const notice = `This browser would not open its game storage (${why}). The game is kept in smaller browser storage instead, so a long game may not fit and a full storage will pause it.`;
  return ls ? { store: createStorageStore(ls, key), kind: 'localstorage', notice } : { store: createMemoryStore(), kind: 'memory', notice: `${notice} Nothing can be saved in this browser, so closing the page ends the game.` };
}

/** Creates the core for one RTS domain on its journal store. The game loop is NOT started here: `mountSession` does that when the domain shows. */
export async function openRtsSession(id: string, register: RegisterFactory, win: Env = window): Promise<RtsSession> {
  const { store, kind, idb, notice } = await openRtsStore(id, win);
  const registration = register({ artLabel: ART_LABEL, edgeScroll: true });
  const core: Core = createCore({ registrations: [registration], clock: { now: () => Date.now() }, ids: seededIds(store), store });
  const handle = rtsHandleOf(registration);
  if (!handle) throw new Error('the RTS registration has no game behind it');
  handle.hooks.onNewSkirmish = () => requestRts({ type: 'new-skirmish', domain: id });
  handle.hooks.onLoadSave = (save) => requestRts({ type: 'load-save', domain: id, save });
  // The game panel's "Try again" runs this first, then the runtime's own retry (the page banner does both through `retryStorage`).
  handle.hooks.onRetryStorage = async () => void (await idb?.retry());
  const session: RtsSession = {
    id,
    core,
    registration,
    handle,
    store,
    storeKind: kind,
    ...(idb ? { idb } : {}),
    ...(notice ? { notice } : {}),
    rulesetHash: sim.rulesetHash(handle.runtime.ruleset),
    mounted: null,
  };
  sessions.set(id, session);
  installFlush(win);
  requestRts({ type: 'session-opened', domain: id });
  return session;
}

// ----------------------------------------------------------------------------------------------------------------- game loop

/** Starts the game loop for a shown domain: loads the game from the journal, runs on animation frames, pauses in a hidden tab. */
export function mountSession(s: RtsSession, win: Pick<Window, 'document' | 'requestAnimationFrame' | 'cancelAnimationFrame' | 'performance'> = window): void {
  if (s.mounted) return;
  s.mounted = mountRts(s.registration, s.core, win);
  void restoreArt(s);
}

/**
 * Stops the game loop. A domain that is no longer shown must not keep playing behind the other one. With `pause` the game is also paused in
 * the journal first, so coming back finds it paused and the player resumes it (a reload, by contrast, continues as it was).
 */
export function leaveSession(s: RtsSession, o: { pause: boolean }): void {
  const m = s.mounted;
  if (!m) return;
  if (o.pause) pauseIfRunning(s);
  s.mounted = null;
  m.dispose();
}

function pauseIfRunning(s: RtsSession): void {
  const rt = s.handle.runtime;
  if (rt.status().kind !== 'running' || rt.probe().paused) return;
  pauseCommand(s);
}

function pauseCommand(s: RtsSession): void {
  const tick = s.handle.runtime.tick();
  s.core.dispatch({ commandId: s.core.newCommandId('pause'), domain: s.id, capability: 'pause', entityIds: [], args: {}, origin: 'command-card', ...(tick !== undefined ? { tick } : {}) });
}

// ----------------------------------------------------------------------------------------------------------------- reset and load

/** Empties the journal store (Reset = a new session, R-m). Returns plain words when the store refused, else undefined. */
export async function clearSessionStore(s: RtsSession): Promise<string | undefined> {
  try {
    s.store.clear();
    await s.idb?.flush();
    const blocked = s.store.health?.().blocked;
    return blocked ? `The saved game could not be cleared: ${blocked}.` : undefined;
  } catch (err) {
    return `The saved game could not be cleared: ${reasonOf(err)}.`;
  }
}

/**
 * Replaces the journal with a loaded save. The caller has stopped the game loop and confirmed. Returns plain words on failure, and then the
 * previous game has been put back (a refused load never costs the game that was there).
 */
export async function replaceJournal(s: RtsSession, save: SaveFile): Promise<string | undefined> {
  const previous = s.store.load();
  const cleared = await clearSessionStore(s);
  if (cleared) return cleared;
  const putBack = async (why: string): Promise<string> => {
    try {
      s.store.clear();
      s.store.appendBatch(previous);
      await s.idb?.flush();
    } catch {
      return `${why} The game that was here could not be put back either; load it from a file or a saved game.`;
    }
    return `${why} The game you were playing is still here.`;
  };
  const r = importSave(s.store, save);
  if (!r.ok) return putBack(r.error);
  await s.idb?.flush();
  const blocked = s.store.health?.().blocked;
  return blocked ? putBack(`The loaded game could not be saved in this browser: ${blocked}.`) : undefined;
}

/** After the store accepted writes again: repeat the commit the game could not make. */
export async function retryStorage(s: RtsSession): Promise<void> {
  await s.idb?.retry();
  s.handle.runtime.retry();
}

// ----------------------------------------------------------------------------------------------------------------- flush on leaving

function readTail(ls: StorageLike | undefined, id: string): unknown[] | undefined {
  try {
    const raw = ls?.getItem(tailKey(id));
    const v: unknown = raw ? JSON.parse(raw) : undefined;
    return Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
function clearTail(ls: StorageLike, id: string): void {
  try {
    ls.removeItem(tailKey(id));
  } catch {
    /* nothing to remove from a blocked localStorage */
  }
}

/**
 * The page is leaving or hiding: IndexedDB cannot be waited for, and a transaction still open when the page goes can be lost, so the
 * events not confirmed stored are copied to localStorage, which is written synchronously. The next open takes them back (`recover`).
 * Called on `pagehide` and when the tab becomes hidden; with nothing pending it removes an older copy.
 */
export function saveTails(win: Pick<Window, 'localStorage'>): void {
  const ls = safeLocalStorage(win);
  if (!ls) return;
  sessions.forEach((s) => {
    const pending = s.idb?.pending() ?? [];
    try {
      if (pending.length) ls.setItem(tailKey(s.id), JSON.stringify(pending));
      else clearTail(ls, s.id);
    } catch {
      /* storage full: the write-behind may still get through, as before */
    }
  });
}

let flushInstalled = false;
function installFlush(win: Env): void {
  if (flushInstalled || !win.addEventListener) return;
  flushInstalled = true;
  const flushAll = (): void => {
    saveTails(win);
    sessions.forEach((s) =>
      void s.idb?.flush().then(() => {
        // stored after all (a page that stays, such as a hidden tab): the copy is stale and could only confuse a later open
        const ls = safeLocalStorage(win);
        if (ls && !s.idb!.pending().length) clearTail(ls, s.id);
      }),
    );
  };
  win.addEventListener('pagehide', flushAll);
  win.document?.addEventListener('visibilitychange', () => {
    if (win.document?.visibilityState === 'hidden') flushAll();
  });
}

// ----------------------------------------------------------------------------------------------------------------- art

const appliedArt = new WeakMap<RtsSession, { close(): void }>();
/** Puts decoded art behind the renderer (it swaps in on the next frame), freeing the previous pictures. `undefined` goes back to placeholders. */
export function applyArt(s: RtsSession, art: { readonly lookup: (slotId: string) => unknown; readonly recolour?: Parameters<RtsSession['handle']['setArt']>[1]; close(): void } | undefined): void {
  appliedArt.get(s)?.close();
  if (art) appliedArt.set(s, art);
  else appliedArt.delete(s);
  s.handle.setArt(art ? (art.lookup as Parameters<RtsSession['handle']['setArt']>[0]) : undefined, art?.recolour);
}

/** Puts the saved art pack of this domain (if any) behind the renderer. Nothing is loaded, and addon-art is not fetched, when there is none. */
export async function restoreArt(s: RtsSession, win: Pick<Window, 'indexedDB'> = window): Promise<void> {
  try {
    const text = await hostDbOf(win).text(artPackKey(s.id));
    if (!text) return;
    const { decodePack } = await import('./artPackAdapter');
    applyArt(s, await decodePack(text));
  } catch {
    /* a damaged or unreadable saved pack leaves the placeholders; the studio shows the reason when it is opened */
  }
}
export const artPackKey = (id: string): string => `artpack:${id}`;
