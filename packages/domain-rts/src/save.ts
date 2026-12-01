import { z } from 'zod';
import { JOURNAL_VERSION, JournalEventSchema, type Core, type EventStore, type JournalEvent } from '@directorcraft/core';
import { reasonWords } from './reasons-ui';

/**
 * A game as a file (R3): the whole journal of one RTS domain plus a header that says what it is, which ruleset it was played on and
 * which version of this format wrote it. Loading one is "fold the journal": the host writes the events into an empty store and mounts a
 * core on it, and the runtime resumes from the last snapshot like any reload (zero adapter calls, zero jobs).
 *
 * Compatibility (R-o): `version` is the shape of this file. A newer reader reads every older version; a file from a newer writer is
 * refused with a plain sentence, never half-read. The journal inside carries its own versions (events only gain optional fields).
 */

export const SAVE_FORMAT = 'directorcraft-rts-save';
export const SAVE_VERSION = 1;

export const SaveFileSchema = z.object({
  format: z.literal(SAVE_FORMAT),
  version: z.number().int().min(1),
  domain: z.string().min(1),
  rulesetId: z.string().min(1),
  rulesetHash: z.string().min(1),
  /** Journal envelope version of the writer (`JOURNAL_VERSION`), informational. */
  journalVersion: z.number().int().min(1).default(JOURNAL_VERSION),
  events: z.array(JournalEventSchema),
});
export type SaveFile = z.infer<typeof SaveFileSchema>;

export function exportSave(core: Pick<Core, 'probe'>, domain: string, rulesetHash: string): SaveFile {
  return { format: SAVE_FORMAT, version: SAVE_VERSION, domain, rulesetId: domain, rulesetHash, journalVersion: JOURNAL_VERSION, events: [...core.probe.journal()] as JournalEvent[] };
}

export const saveText = (save: SaveFile): string => JSON.stringify(save);
export const saveFileName = (domain: string): string => `${domain}-save.json`;

/** The biggest saved game the package reads. Same limit as the host's Saved games drawer (`apps/host/src/rts/saves.ts` `MAX_SAVE_BYTES`). */
export const MAX_SAVE_BYTES = 64 * 1024 * 1024;

const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;

/** Plain sentence when a file of `bytes` is empty or too big to be a saved game, else null. Check it BEFORE reading the file (`File.text()` reads all of it). */
export function saveSizeProblem(bytes: number): string | null {
  if (bytes === 0) return 'That file is empty.';
  if (bytes > MAX_SAVE_BYTES) return `That file is ${mb(bytes)}. Saved games here are at most ${mb(MAX_SAVE_BYTES)}, so it is probably not a saved game.`;
  return null;
}

/**
 * The most journal events a saved game may hold. A 33-minute game is about 2,250 events; this is 40 times that. The count is checked before
 * any event is validated, because validating millions of bogus entries builds one issue per entry and exhausts the heap (F-06).
 */
export const MAX_SAVE_EVENTS = 100_000;

export type ParsedSave = { readonly ok: true; readonly save: SaveFile; readonly warning?: string } | { readonly ok: false; readonly error: string };

/** Reads a save file. Never throws: a bad file is a sentence. `expect` is the domain the player is in. */
export function parseSave(text: string, expect: { readonly rulesetId: string; readonly rulesetHash: string }): ParsedSave {
  const size = saveSizeProblem(text.length);
  if (size) return { ok: false, error: size };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: reasonWords('bad-save') };
  }
  const head = raw as { format?: unknown; version?: unknown };
  if (head?.format !== SAVE_FORMAT) return { ok: false, error: reasonWords('bad-save') };
  if (typeof head.version === 'number' && head.version > SAVE_VERSION) return { ok: false, error: reasonWords('save-version') };
  // no schema text anywhere here: a path and a validator message are not words a player can use
  const damaged = { ok: false as const, error: `${reasonWords('bad-save')} Part of it is damaged or from another program.` };
  const events = (raw as { events?: unknown }).events;
  if (!Array.isArray(events)) return damaged;
  if (events.length > MAX_SAVE_EVENTS) return { ok: false, error: `That file holds ${events.length.toLocaleString('en-US')} records. A saved game here holds at most ${MAX_SAVE_EVENTS.toLocaleString('en-US')}, so it is probably not a saved game.` };
  const header = SaveFileSchema.omit({ events: true }).safeParse(raw);
  if (!header.success) return damaged;
  // one event at a time, and stop at the first damaged one: a file full of junk costs one check, not one zod issue per entry
  const good: JournalEvent[] = [];
  for (const e of events) {
    const r = JournalEventSchema.safeParse(e);
    if (!r.success) return damaged;
    good.push(r.data);
  }
  const data: SaveFile = { ...header.data, events: good };
  if (data.rulesetId !== expect.rulesetId) return { ok: false, error: reasonWords('wrong-ruleset') };
  const warning = data.rulesetHash !== expect.rulesetHash ? 'This game was saved with different rules data. It may not replay exactly; the saved record is kept as it is.' : undefined;
  return { ok: true, save: data, ...(warning ? { warning } : {}) };
}

/** Writes a save into an EMPTY store. Refuses a store that already holds a journal (Reset first): a save never merges into a game. */
export function importSave(store: Pick<EventStore, 'load' | 'appendBatch'>, save: SaveFile): { ok: true } | { ok: false; error: string } {
  if (store.load().length > 0) return { ok: false, error: reasonWords('game-running') };
  try {
    store.appendBatch(save.events);
  } catch (err) {
    return { ok: false, error: `${reasonWords('storage-failed')} ${err instanceof Error ? err.message : ''}`.trim() };
  }
  return { ok: true };
}

/** Browser download of a text file. Only called from a click handler; headless code never reaches it. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
