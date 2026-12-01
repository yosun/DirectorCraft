import { createFakeIdbFactory, JOURNAL_VERSION } from '@directorcraft/core';
import { SAVE_FORMAT, SAVE_VERSION } from '@directorcraft/domain-rts';
import { describe, expect, it } from 'vitest';
import { createHostDb } from './hostDb';
import type { RtsSession } from './registry';
import { cleanSlotName, deleteSlot, hashWarning, listSlots, loadSlot, MAX_SAVE_BYTES, MAX_SLOTS, readSaveFile, readSaveText, saveSlot, slotKey } from './saves';

const text = (o: object) => JSON.stringify(o);
const sess = { id: 'rts-fantasy', rulesetHash: 'abc123' };
const file = (o: object | string) => ({ size: typeof o === 'string' ? o.length : text(o).length, text: async () => (typeof o === 'string' ? o : text(o)) });
const good = { format: SAVE_FORMAT, version: SAVE_VERSION, domain: 'rts-fantasy', rulesetId: 'rts-fantasy', rulesetHash: 'abc123', journalVersion: JOURNAL_VERSION, events: [] };
/** Just enough of a session for the slot functions: the save text comes from `core.probe.journal()`. */
const fakeSession = (events: unknown[] = []): RtsSession =>
  ({ ...sess, core: { probe: { journal: () => events } }, handle: { runtime: { tick: () => 123 } } }) as unknown as RtsSession;

describe('save files: validation with plain-words, recoverable errors', () => {
  it('accepts a good file and warns (does not refuse) when the rules data differs', async () => {
    expect(await readSaveFile(file(good), sess)).toMatchObject({ ok: true });
    const r = await readSaveFile(file({ ...good, rulesetHash: 'zzz' }), sess);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.warning).toMatch(/different rules data/);
    expect(hashWarning({ rulesetHash: 'zzz' }, sess)).toMatch(/different rules data/);
    expect(hashWarning({ rulesetHash: 'abc123' }, sess)).toBeUndefined();
  });

  it.each([
    ['an empty file', { size: 0, text: async () => '' }, /empty/],
    ['a file over the size limit (the text is never read)', { size: MAX_SAVE_BYTES + 1, text: async () => { throw new Error('must not be read'); } }, /at most .* MB/],
    ['text that is not JSON', file('not json {'), /not a saved game/],
    ['JSON that is not a save', file({ hello: 1 }), /not a saved game/],
    ['a newer format version', file({ ...good, version: SAVE_VERSION + 1 }), /newer version/],
    ['another ruleset', file({ ...good, rulesetId: 'rts-scifi' }), /another game setting/],
    ['a damaged event', file({ ...good, events: [{ kind: 'nonsense' }] }), /not a saved game/],
    ['a file the browser cannot read', { size: 10, text: async () => { throw new Error('io'); } }, /could not read that file/],
  ])('refuses %s with a sentence', async (_n, f, re) => {
    const r = await readSaveFile(f, sess);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(re);
    expect(!r.ok && r.error).not.toMatch(/undefined|\[object|Error:|ZodError/);
  });

  it('a 5-million-entry hostile file is refused with a sentence, quickly (F-06, the saved-games loader)', async () => {
    const bomb = `{"format":"${SAVE_FORMAT}","version":${SAVE_VERSION},"domain":"rts-fantasy","rulesetId":"rts-fantasy","rulesetHash":"abc123","events":[${'{},'.repeat(4_999_999)}{}]}`;
    const t0 = performance.now();
    const r = await readSaveFile(file(bomb), sess);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/at most 100,000/);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it('readSaveText never throws', () => {
    for (const t of ['', 'null', '[]', '42', '{"format":"directorcraft-rts-save"}', '{"format":"directorcraft-rts-save","version":"x"}']) expect(readSaveText(t, sess).ok).toBe(false);
  });
});

describe('named save slots (G-RTS-64), kept in the host database', () => {
  const db = () => createHostDb(createFakeIdbFactory());

  it('cleans names: trims, folds white space, refuses empty and long ones', () => {
    expect(cleanSlotName('  Before   the\tattack ')).toEqual({ ok: true, value: 'Before the attack' });
    expect(cleanSlotName('   ')).toMatchObject({ ok: false });
    expect(cleanSlotName('x'.repeat(41))).toMatchObject({ ok: false, error: expect.stringMatching(/at most 40/) });
  });

  it('saves, lists newest first, loads back the same save, deletes', async () => {
    const d = db();
    const s = fakeSession([]);
    expect(await saveSlot(d, s, 'First', { replace: false, now: 1000 })).toEqual({ ok: true, name: 'First' });
    expect(await saveSlot(d, s, 'Second', { replace: false, now: 2000 })).toEqual({ ok: true, name: 'Second' });
    const l = await listSlots(d, 'rts-fantasy');
    expect(l.ok && l.slots.map((m) => m.name)).toEqual(['Second', 'First']);
    expect(l.ok && l.slots[0]).toMatchObject({ tick: 123, domain: 'rts-fantasy' });
    const back = await loadSlot(d, sess, 'first'); // names are not case sensitive
    expect(back).toMatchObject({ ok: true });
    expect(back.ok && back.save.format).toBe(SAVE_FORMAT);
    expect(await deleteSlot(d, 'rts-fantasy', 'First')).toEqual({ ok: true });
    const l2 = await listSlots(d, 'rts-fantasy');
    expect(l2.ok && l2.slots.map((m) => m.name)).toEqual(['Second']);
    expect(await loadSlot(d, sess, 'First')).toMatchObject({ ok: false, error: expect.stringMatching(/no longer in this browser/) });
  });

  it('an existing name is replaced only when the caller says so', async () => {
    const d = db();
    const s = fakeSession();
    await saveSlot(d, s, 'A', { replace: false, now: 1 });
    expect(await saveSlot(d, s, 'a', { replace: false, now: 2 })).toMatchObject({ ok: false, exists: true, error: expect.stringMatching(/already exists/) });
    expect(await saveSlot(d, s, 'a', { replace: true, now: 3 })).toMatchObject({ ok: true });
    const l = await listSlots(d, 'rts-fantasy');
    expect(l.ok && l.slots).toHaveLength(1);
    expect(l.ok && l.slots[0]!.savedAt).toBe(3);
  });

  it('keeps each domain separate and caps the number of slots', async () => {
    const d = db();
    const s = fakeSession();
    for (let i = 0; i < MAX_SLOTS; i++) expect((await saveSlot(d, s, `s${i}`, { replace: false, now: i })).ok).toBe(true);
    expect(await saveSlot(d, s, 'one more', { replace: false, now: 99 })).toMatchObject({ ok: false, error: expect.stringMatching(/Delete one first/) });
    const l = await listSlots(d, 'rts-scifi');
    expect(l.ok && l.slots).toHaveLength(0);
    expect(slotKey('rts-scifi', 'S0')).not.toBe(slotKey('rts-fantasy', 'S0'));
  });

  it('a full browser disk is reported in words and nothing half-written is listed', async () => {
    const idb = createFakeIdbFactory();
    const d = createHostDb(idb);
    const s = fakeSession();
    expect((await saveSlot(d, s, 'ok', { replace: false, now: 1 })).ok).toBe(true);
    idb.failNextWrites(1);
    const r = await saveSlot(d, s, 'too big', { replace: false, now: 2 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/no room left/) });
    const l = await listSlots(d, 'rts-fantasy');
    expect(l.ok && l.slots.map((m) => m.name)).toEqual(['ok']);
    expect(await loadSlot(d, sess, 'too big')).toMatchObject({ ok: false });
  });

  it('blocked storage (IndexedDB refuses to open) gives sentences, not exceptions', async () => {
    const broken = createHostDb({ open: () => { const r = { onerror: null, onsuccess: null, onupgradeneeded: null, onblocked: null, error: { name: 'SecurityError' } } as never; setTimeout(() => (r as { onerror: () => void }).onerror(), 0); return r; } } as never);
    expect(await listSlots(broken, 'rts-fantasy')).toMatchObject({ ok: false, error: expect.stringMatching(/could not be listed/) });
    expect(await saveSlot(broken, fakeSession(), 'x', { replace: false, now: 1 })).toMatchObject({ ok: false });
  });
});
