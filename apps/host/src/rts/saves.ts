import { JOURNAL_VERSION } from '@directorcraft/core';
import { parseSave, SAVE_FORMAT, SAVE_VERSION, saveText, type SaveFile } from '@directorcraft/domain-rts';
import type { HostDb, SlotMeta } from './hostDb';
import { storageErrorWords } from './hostDb';
import type { RtsSession } from './registry';
export { hashWarning } from './registry';

/**
 * Saved games for an RTS domain, built only from what the host has: the journal (one game per journal, G-RTS-124) written as the
 * package's save file, kept as a download or as a named copy in the host's files database. Loading a file or a slot replaces the journal
 * of that domain (the caller confirms first and stops the game loop); a save never merges into a running game.
 */

/** Saved games are the whole journal: a 30 minute game is about 5.5 MB (host-wiring section 4). This cap is for a file picked by hand. */
export const MAX_SAVE_BYTES = 64 * 1024 * 1024;
export const MAX_SLOTS = 20;
export const MAX_SLOT_NAME = 40;

export type Read = { readonly ok: true; readonly save: SaveFile; readonly warning?: string } | { readonly ok: false; readonly error: string };

/** The save file of the game as it is in the journal now. */
export function buildSave(s: RtsSession): SaveFile {
  return { format: SAVE_FORMAT, version: SAVE_VERSION, domain: s.id, rulesetId: s.id, rulesetHash: s.rulesetHash, journalVersion: JOURNAL_VERSION, events: [...s.core.probe.journal()] };
}

export const saveFileName = (domain: string, name?: string): string => `${domain}-${(name ?? 'save').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'save'}.json`;

const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;

/** Checks a file's size, then its text: version, domain and size first, ruleset hash last (a different hash is a warning the player decides on). */
export async function readSaveFile(file: { readonly size: number; text(): Promise<string> }, s: Pick<RtsSession, 'id' | 'rulesetHash'>): Promise<Read> {
  if (file.size === 0) return { ok: false, error: 'That file is empty.' };
  if (file.size > MAX_SAVE_BYTES) return { ok: false, error: `That file is ${mb(file.size)}. Saved games here are at most ${mb(MAX_SAVE_BYTES)}, so it is probably not a saved game.` };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, error: 'This browser could not read that file. Pick it again.' };
  }
  return readSaveText(text, s);
}

export function readSaveText(text: string, s: Pick<RtsSession, 'id' | 'rulesetHash'>): Read {
  const p = parseSave(text, { rulesetId: s.id, rulesetHash: s.rulesetHash });
  // parseSave appends the first schema issue in brackets for a damaged file ("(events.0.seq: Invalid input ...)"): that is for developers, not for the person (request H2-R3-2).
  return p.ok ? { ok: true, save: p.save, ...(p.warning ? { warning: p.warning } : {}) } : { ok: false, error: p.error.replace(/\s*\([^()]*\)\s*$/, '') };
}

// ----------------------------------------------------------------------------------------------------------------- named slots

export function cleanSlotName(raw: string): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, error: 'Type a name for the saved game first.' };
  if (name.length > MAX_SLOT_NAME) return { ok: false, error: `Names can be at most ${MAX_SLOT_NAME} letters. This one has ${name.length}.` };
  return { ok: true, value: name };
}

export const slotKey = (domain: string, name: string): string => `slot:${domain}:${name.toLowerCase()}`;
const prefixOf = (domain: string): string => `slot:${domain}:`;

export async function listSlots(db: HostDb, domain: string): Promise<{ ok: true; slots: SlotMeta[] } | { ok: false; error: string }> {
  try {
    return { ok: true, slots: (await db.list<SlotMeta>(prefixOf(domain))).sort((a, b) => b.savedAt - a.savedAt) };
  } catch (err) {
    return { ok: false, error: `Saved games could not be listed: ${storageErrorWords(err)}` };
  }
}

/** Saves the game as it is now under a name. An existing name is replaced only with `replace: true` (the caller asks first). */
export async function saveSlot(db: HostDb, s: RtsSession, rawName: string, o: { replace: boolean; now: number }): Promise<{ ok: true; name: string } | { ok: false; error: string; exists?: true }> {
  const n = cleanSlotName(rawName);
  if (!n.ok) return n;
  const name = n.value;
  const listed = await listSlots(db, s.id);
  if (!listed.ok) return listed;
  const k = slotKey(s.id, name);
  const exists = listed.slots.some((m) => m.k === k);
  if (exists && !o.replace) return { ok: false, error: `A saved game called "${name}" already exists.`, exists: true };
  if (!exists && listed.slots.length >= MAX_SLOTS) return { ok: false, error: `There are already ${MAX_SLOTS} saved games here. Delete one first.` };
  const text = saveText(buildSave(s));
  try {
    await db.putWithText({ k, domain: s.id, name, savedAt: o.now, tick: s.handle.runtime.tick() ?? 0, bytes: text.length } satisfies SlotMeta, text);
  } catch (err) {
    return { ok: false, error: storageErrorWords(err) };
  }
  return { ok: true, name };
}

export async function loadSlot(db: HostDb, s: Pick<RtsSession, 'id' | 'rulesetHash'>, name: string): Promise<Read> {
  let text: string | undefined;
  try {
    text = await db.text(slotKey(s.id, name));
  } catch (err) {
    return { ok: false, error: storageErrorWords(err) };
  }
  if (text === undefined) return { ok: false, error: `The saved game "${name}" is no longer in this browser.` };
  return readSaveText(text, s);
}

export async function deleteSlot(db: HostDb, domain: string, name: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await db.remove(slotKey(domain, name));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: storageErrorWords(err) };
  }
}
