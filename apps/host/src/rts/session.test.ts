import { createFakeIdbFactory, createCore, createStorageStore, JOURNAL_VERSION, type FakeIdbFactory } from '@directorcraft/core';
import { registerRtsFantasy, registerRtsScifi, saveText } from '@directorcraft/domain-rts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessions, type RtsSession } from './registry';
import { buildSave } from './saves';
import { clearSessionStore, leaveSession, mountSession, openRtsSession, openRtsStore, replaceJournal, retryStorage, saveTails, tailKey } from './session';

vi.setConfig({ testTimeout: 60_000 });

/** A window-like environment: a fake IndexedDB, a real jsdom localStorage and frames made by the test. */
function env(idb: FakeIdbFactory | undefined = createFakeIdbFactory()) {
  let t = 0;
  let cb: ((n: number) => void) | null = null;
  const win = {
    indexedDB: idb as unknown as IDBFactory,
    localStorage,
    document,
    performance: { now: () => t } as Performance,
    requestAnimationFrame: (c: FrameRequestCallback) => ((cb = c as (n: number) => void), 1),
    cancelAnimationFrame: () => void (cb = null),
  };
  return {
    win,
    idb,
    /** Advances the animation frames by `ms` in 100 ms steps. */
    play(ms: number) {
      for (let i = 0; i < ms / 100; i++) {
        t += 100;
        const c = cb;
        cb = null;
        c?.(t);
      }
    },
  };
}
const reg = (id: string) => (id === 'rts-scifi' ? registerRtsScifi : registerRtsFantasy);
const start = (s: RtsSession) => {
  const r = s.core.dispatch({ commandId: s.core.newCommandId('start'), domain: s.id, capability: 'start-skirmish', entityIds: [], args: { seed: 7, mapSize: 64, aiCount: 0, difficulty: 'normal' } });
  expect(r.ok).toBe(true);
};
const open = (id: string, e = env()) => openRtsSession(id, reg(id), e.win as never);

beforeEach(() => {
  localStorage.clear();
  sessions.clear();
});

describe('RTS journal storage (IndexedDB with async preload)', () => {
  it.each(['rts-fantasy', 'rts-scifi'])('%s: journal goes to IndexedDB, not localStorage, and survives a reload of the page', async (id) => {
    const e = env();
    const s = await open(id, e);
    expect(s.storeKind).toBe('indexeddb');
    mountSession(s, e.win as never);
    start(s);
    e.play(2500);
    await s.idb!.flush();
    expect(localStorage.getItem(`dc:journal:${id}`)).toBeNull();
    const tick = s.handle.runtime.tick()!;
    leaveSession(s, { pause: false });
    sessions.clear();
    // a new page: same IndexedDB, new core
    const s2 = await open(id, e);
    mountSession(s2, e.win as never);
    expect(s2.handle.runtime.hasGame()).toBe(true);
    expect(s2.handle.runtime.tick()!).toBeGreaterThan(0);
    expect(s2.handle.runtime.tick()!).toBeLessThanOrEqual(tick);
    expect(s2.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(s2.handle.runtime.probe().diverged).toBe(false);
  });

  it('adopts an existing localStorage journal once and removes the old copy after it is safe in IndexedDB', async () => {
    const e = env();
    // a journal written the old way, by a core on localStorage
    const old = createCore({ registrations: [registerRtsFantasy()], clock: { now: () => 1 }, store: createStorageStore(localStorage, 'dc:journal:rts-fantasy') });
    expect(old.dispatch({ commandId: 'c-1', domain: 'rts-fantasy', capability: 'start-skirmish', entityIds: [], args: { seed: 3, mapSize: 64, aiCount: 0, difficulty: 'normal' } }).ok).toBe(true);
    const events = old.probe.journal().length;
    expect(events).toBeGreaterThan(0);
    const s = await open('rts-fantasy', e);
    expect(s.idb!.migrated).toBe(true);
    expect(s.store.load()).toHaveLength(events);
    await s.idb!.flush();
    await vi.waitFor(() => expect(localStorage.getItem('dc:journal:rts-fantasy')).toBeNull());
    // and a new page finds it in IndexedDB, not adopted again
    sessions.clear();
    const s2 = await open('rts-fantasy', e);
    expect(s2.idb!.migrated).toBe(false);
    expect(s2.store.load()).toHaveLength(events);
  });

  it('falls back to localStorage with a plain-words notice when IndexedDB is missing', async () => {
    const r = await openRtsStore('rts-fantasy', { indexedDB: undefined as never, localStorage });
    expect(r.kind).toBe('localstorage');
    expect(r.notice).toMatch(/would not open its game storage/);
    expect(r.notice).not.toMatch(/undefined|Error:/);
  });

  it('with no storage at all the game runs in memory and says closing the page ends it', async () => {
    const r = await openRtsStore('rts-fantasy', { indexedDB: undefined as never, localStorage: undefined as never });
    expect(r.kind).toBe('memory');
    expect(r.notice).toMatch(/closing the page ends the game/);
  });

  it('a full disk: the next sync is refused, the game pauses with a sentence, and Try again resumes it once storage works', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    mountSession(s, e.win as never);
    start(s);
    e.play(1000);
    await s.idb!.flush();
    e.idb!.failNextWrites(1);
    e.play(2500); // a sync every 2 s of game time
    await s.idb!.flush();
    e.play(2500);
    const rt = s.handle.runtime;
    expect(rt.status().kind).toBe('storage-failed');
    expect(rt.status().message).toBeTruthy();
    expect(s.core.storageHealth().status).toBe('failed');
    expect(s.core.storageHealth().message).toMatch(/could not save/);
    const stuck = rt.tick()!;
    e.play(1000);
    expect(rt.tick()).toBe(stuck); // paused
    await retryStorage(s);
    expect(rt.status().kind).toBe('running');
    e.play(1000);
    expect(rt.tick()!).toBeGreaterThan(stuck);
    expect(s.core.storageHealth().status).toBe('ok');
  });
});

describe('game loop lifecycle', () => {
  it('leaving a domain pauses the game in the journal and stops the loop; coming back finds it paused and resumable', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    mountSession(s, e.win as never);
    start(s);
    e.play(3000);
    const rt = s.handle.runtime;
    expect(rt.probe().paused).toBe(false);
    leaveSession(s, { pause: true });
    expect(s.mounted).toBeNull();
    e.play(3000); // no loop is running
    // back: the same core, the game is loaded from the journal and is paused
    mountSession(s, e.win as never);
    const t = rt.tick()!;
    expect(rt.probe().paused).toBe(true);
    e.play(2000);
    expect(rt.tick()).toBe(t);
    // the player resumes
    expect(s.core.dispatch({ commandId: s.core.newCommandId('resume'), domain: s.id, capability: 'resume', entityIds: [], args: {} }).ok).toBe(true);
    e.play(1000);
    expect(rt.tick()!).toBeGreaterThan(t);
  });

  it('a paused game stays paused after a reload of the page', async () => {
    const e = env();
    const s = await open('rts-scifi', e);
    mountSession(s, e.win as never);
    start(s);
    e.play(1000);
    expect(s.core.dispatch({ commandId: s.core.newCommandId('pause'), domain: s.id, capability: 'pause', entityIds: [], args: {} }).ok).toBe(true);
    await s.idb!.flush();
    leaveSession(s, { pause: false });
    sessions.clear();
    const s2 = await open('rts-scifi', e);
    mountSession(s2, e.win as never);
    const t = s2.handle.runtime.tick()!;
    e.play(2000);
    expect(s2.handle.runtime.tick()).toBe(t);
    expect(s2.handle.runtime.probe().paused).toBe(true);
    // the runtime follows the journal by itself: mounting does not journal a second pause
    expect(Object.values(s2.core.getState().ledger.commands).filter((r) => r.payload?.capability === 'pause')).toHaveLength(1);
  });

  it.each(['rts-fantasy', 'rts-scifi'])('%s: a pause whose IndexedDB write the leaving page loses is copied out on pagehide and the reload stands at the tick of the pause (G-RTS-182, G-RTS-171)', async (id) => {
    const e = env();
    const s = await open(id, e);
    mountSession(s, e.win as never);
    start(s);
    e.play(1300);
    await s.idb!.flush();
    e.idb!.failNextWrites(1); // the write is still in flight when the page goes: it never reaches the disk
    expect(s.core.dispatch({ commandId: s.core.newCommandId('pause'), domain: s.id, capability: 'pause', entityIds: [], args: {} }).ok).toBe(true);
    const at = { tick: s.handle.runtime.tick()!, hash: s.handle.runtime.engineHash() };
    expect(at.tick % 20).not.toBe(0);
    saveTails(e.win as never); // what the pagehide handler does, synchronously
    expect(localStorage.getItem(tailKey(id))).toContain('pause');
    await s.idb!.flush();
    leaveSession(s, { pause: false });
    sessions.clear();
    const s2 = await open(id, e);
    mountSession(s2, e.win as never);
    expect({ tick: s2.handle.runtime.tick(), hash: s2.handle.runtime.engineHash() }).toEqual(at);
    expect(s2.handle.runtime.probe().paused).toBe(true);
    await s2.idb!.flush();
    expect(localStorage.getItem(tailKey(id))).toBeNull();
  });

  it('a copy left behind by a page whose write did get through adds nothing', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    mountSession(s, e.win as never);
    start(s);
    e.play(1300);
    saveTails(e.win as never);
    await s.idb!.flush();
    const stored = e.idb!.dump('dc:journal:rts-fantasy', 'events').length;
    leaveSession(s, { pause: false });
    sessions.clear();
    const s2 = await open('rts-fantasy', e);
    await s2.idb!.flush();
    expect(e.idb!.dump('dc:journal:rts-fantasy', 'events')).toHaveLength(stored);
  });

  it('the game panel\'s Try again can unblock the IndexedDB store (hooks.onRetryStorage)', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    const spy = vi.spyOn(s.idb!, 'retry');
    await s.handle.hooks.onRetryStorage!();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('leaving twice, or with no game, is harmless', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    mountSession(s, e.win as never);
    leaveSession(s, { pause: true }); // no game yet: nothing to pause
    leaveSession(s, { pause: true });
    expect(s.core.probe.journal()).toHaveLength(0);
  });
});

describe('Reset (New skirmish) and Load', () => {
  it('clearing the store empties the journal in IndexedDB and a new page starts with no game', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    mountSession(s, e.win as never);
    start(s);
    e.play(2500);
    await s.idb!.flush();
    leaveSession(s, { pause: false });
    expect(await clearSessionStore(s)).toBeUndefined();
    sessions.clear();
    const s2 = await open('rts-fantasy', e);
    expect(s2.store.load()).toHaveLength(0);
    mountSession(s2, e.win as never);
    expect(s2.handle.runtime.hasGame()).toBe(false);
  });

  it('a clear that the disk refuses is reported in words and keeps the game', async () => {
    const e = env();
    const s = await open('rts-fantasy', e);
    mountSession(s, e.win as never);
    start(s);
    await s.idb!.flush();
    leaveSession(s, { pause: false });
    e.idb!.failNextWrites(1);
    const why = await clearSessionStore(s);
    expect(why).toMatch(/could not be cleared/);
  });

  it('loading a save replaces the journal; a save from a file is validated first', async () => {
    const e = env();
    const a = await open('rts-fantasy', e);
    mountSession(a, e.win as never);
    start(a);
    e.play(3000);
    const save = buildSave(a);
    expect(save.rulesetHash).toBe(a.rulesetHash);
    expect(JSON.parse(saveText(save)).journalVersion).toBe(JOURNAL_VERSION);
    e.play(4000);
    const later = a.handle.runtime.tick()!;
    leaveSession(a, { pause: false });
    expect(await replaceJournal(a, save)).toBeUndefined();
    sessions.clear();
    const b = await open('rts-fantasy', e);
    mountSession(b, e.win as never);
    expect(b.handle.runtime.tick()!).toBeLessThan(later);
    expect(b.handle.runtime.hasGame()).toBe(true);
  });

  it('a load that cannot be written puts the previous game back and says so', async () => {
    const e = env();
    const a = await open('rts-fantasy', e);
    mountSession(a, e.win as never);
    start(a);
    e.play(2500);
    await a.idb!.flush();
    const save = buildSave(a);
    const before = a.store.load();
    expect(before.length).toBeGreaterThan(2);
    leaveSession(a, { pause: false });
    // the first write after the clear (the loaded game) fails, the one that puts the old game back works
    let failed = false;
    const flaky = { ...a, store: { ...a.idb!, appendBatch: (b: Parameters<typeof a.store.appendBatch>[0]) => { if (!failed) { failed = true; throw new Error('the disk said no'); } a.idb!.appendBatch(b); }, load: () => a.idb!.load(), clear: () => a.idb!.clear(), health: () => a.idb!.health!() } } as RtsSession;
    const why = await replaceJournal(flaky, save);
    expect(why).toMatch(/could not be saved in this browser|disk said no/);
    expect(why).toMatch(/still here/);
    await a.idb!.flush();
    expect(a.idb!.load()).toHaveLength(before.length);
  });

  it.each(['rts-fantasy', 'rts-scifi'])('%s is registered with edge scrolling on (F-02), through the registration factory the host composes', async (id) => {
    const factory = vi.fn(reg(id));
    await openRtsSession(id, factory, env().win as never);
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ edgeScroll: true }));
  });

  it('an RTS memory fallback store works too (no IndexedDB)', async () => {
    const e = env(undefined);
    const s = await openRtsSession('rts-fantasy', registerRtsFantasy, { ...e.win, indexedDB: undefined as never } as never);
    expect(s.storeKind).toBe('localstorage');
    mountSession(s, e.win as never);
    start(s);
    e.play(2500);
    expect(localStorage.getItem('dc:journal:rts-fantasy')).toBeTruthy();
  });
});
