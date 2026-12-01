import type { CommandPayload, Core } from '@directorcraft/core';
import type { SurfaceCommand } from './contract';
import { commandLabel } from './logic';

/** One undone command that Redo can issue again (view state, never journaled). */
export interface RedoEntry {
  /** Id of the command this entry undid. Entities it created have ids `<commandId>:...`, which later redo entries may name. */
  readonly commandId: string;
  readonly label: string;
  readonly command: SurfaceCommand;
}

export type UndoPlan =
  | { readonly kind: 'undo'; readonly commandId: string; readonly label: string; readonly payload: CommandPayload }
  /** The last accepted command cannot be undone. Ctrl+Z does nothing and says why; it never skips past it (R-n). */
  | { readonly kind: 'blocked'; readonly label: string; readonly reason: string }
  | { readonly kind: 'none'; readonly reason: string };

/**
 * What Undo would do now (R-n): look at the LAST accepted command that has not been undone.
 * If it is undoable, undo it; if it is irreversible, stop and say why. Never skip past it.
 * Pure function of the journaled ledger, so it is the same after a reload.
 */
export function planUndo(core: Core, opts: { readonly skipSystem?: boolean } = {}): UndoPlan {
  const { commands } = core.getState().ledger;
  const ids = Object.keys(commands);
  for (let i = ids.length - 1; i >= 0; i--) {
    const rec = commands[ids[i]!]!;
    if (rec.rejected || !rec.payload || rec.undoneBy) continue;
    if (opts.skipSystem && rec.origin === 'system') continue;
    const cap = core.registry.capability(rec.payload.domain, rec.payload.capability);
    const label = commandLabel(cap, rec.payload.args, rec.payload.capability);
    if (rec.jobIds.length) return { kind: 'blocked', label, reason: `${label} already sent work outside the app, so it cannot be undone.` };
    if (!cap?.undo) return { kind: 'blocked', label, reason: `${label} is final: it cannot be undone.` };
    return { kind: 'undo', commandId: rec.commandId, label, payload: rec.payload };
  }
  return { kind: 'none', reason: 'Nothing to undo yet.' };
}

/** The command to re-issue for a redo: the stored resolved payload, with a fresh id chosen by the caller. */
export function redoEntryOf(core: Core, payload: CommandPayload, commandId: string): RedoEntry {
  const label = commandLabel(core.registry.capability(payload.domain, payload.capability), payload.args, payload.capability);
  return {
    commandId,
    label,
    command: {
      domain: payload.domain,
      capability: payload.capability,
      entityIds: [...payload.entityIds],
      ...(payload.target ? { target: payload.target } : {}),
      ...(payload.args !== undefined ? { args: payload.args } : {}),
      ...(payload.shotTime !== undefined ? { shotTime: payload.shotTime } : {}),
    },
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A redo issues the stored payload under a fresh command id, so what it creates gets new ids (`<id>:...`, from `derive`).
 * Entries still waiting on the redo stack may name those entities (a cue created by "Place at playhead" and later dragged).
 * Rewrite the old command id prefix to the new one in every string of the remaining entries (R-n: undo, redo, undo restores the same hash).
 */
export function remapRedoIds(entries: readonly RedoEntry[], from: string, to: string): RedoEntry[] {
  if (from === to) return [...entries];
  const re = new RegExp(`(?<![\\w-])${escapeRe(from)}:`, 'g');
  const walk = (v: unknown): unknown =>
    typeof v === 'string' ? v.replace(re, `${to}:`) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return entries.map((e) => ({ ...e, command: walk(e.command) as SurfaceCommand }));
}
