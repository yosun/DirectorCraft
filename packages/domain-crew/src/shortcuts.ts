import type { CommandShortcut, ShortcutContext, ShortcutResult } from '@directorcraft/surface';
import { OBJECTIVE_ID, crewOf, isCurrent, isRunnable, workerRefOf } from './model';
import { orderWorkers } from './workers';

const err = (error: string): ShortcutResult => ({ ok: false, error });

/** Document ref the user types (D2, u1) -> document id, or undefined when no such live document exists. */
const docIdOf = (ref: string, ctx: ShortcutContext): string | undefined => {
  const up = ref.toUpperCase();
  return Object.values(crewOf(ctx.view.state).documents).find((d) => !d.removed && (d.ref ?? d.id).toUpperCase() === up)?.id;
};

const queuedOf = (worker: string, ctx: ShortcutContext) =>
  crewOf(ctx.view.state).assignments.find((x) => isCurrent(x) && workerRefOf(x).toUpperCase() === worker && isRunnable(x, ctx.view.state));

/** Typed "command shortcuts" (a local phrase parser, not AI). Same dispatcher and payload as the click path. */
export const crewShortcuts: CommandShortcut[] = [
  {
    id: 'crew-assign',
    examples: ['assign group 1 to report', 'assign group 1 to report with D1 D2 D3'],
    parse: (text, ctx: ShortcutContext) => {
      const m = /^assign group (\d) to report(?: with ((?:[du]\d+[ ,]*)+))?$/i.exec(text.trim());
      if (!m) return null;
      const ids = ctx.group(Number(m[1]));
      if (!ids.length) return err(`Group ${m[1]} is empty. Select workers and press Ctrl+${m[1]} to save a group first.`);
      let documents: string[] | undefined;
      if (m[2]) {
        const refs = m[2].match(/[du]\d+/gi) ?? [];
        const found = refs.map((r) => docIdOf(r, ctx));
        const bad = refs.find((_, i) => !found[i]);
        if (bad) return err(`There is no document ${bad.toUpperCase()}. Check the Documents panel.`);
        documents = found as string[];
      }
      // The documents list pairs with the workers in creation order (W2 before W10), the order the command uses.
      return { ok: true, command: { capability: 'assign-documents', entityIds: orderWorkers(ids, ctx.view), target: { type: 'work-objective', id: OBJECTIVE_ID }, args: documents ? { documents } : {} } };
    },
  },
  {
    id: 'crew-reassign',
    examples: ['replace W2 with D4'],
    parse: (text, ctx) => {
      const m = /^(?:replace|reassign) (w\d+) (?:with|to) ([du]\d+)$/i.exec(text.trim());
      if (!m) return null;
      const worker = m[1]!.toUpperCase();
      const a = queuedOf(worker, ctx);
      const doc = docIdOf(m[2]!, ctx);
      if (!a) return err(`${worker} has no queued assignment to replace.`);
      if (!doc) return err(`There is no document ${m[2]!.toUpperCase()}. Check the Documents panel.`);
      return { ok: true, command: { capability: 'reassign-assignment', entityIds: [], args: { assignmentId: a.id, documentId: doc } } };
    },
  },
  {
    id: 'crew-cancel',
    examples: ['cancel W2'],
    parse: (text, ctx) => {
      const m = /^cancel (w\d+)$/i.exec(text.trim());
      if (!m) return null;
      const worker = m[1]!.toUpperCase();
      const a = queuedOf(worker, ctx);
      return a ? { ok: true, command: { capability: 'cancel-assignment', entityIds: [], args: { assignmentId: a.id } } } : err(`${worker} has no queued assignment to cancel.`);
    },
  },
  { id: 'crew-supply', examples: ['supply documents'], parse: (t) => (/^supply (?:fixture )?documents$/i.test(t.trim()) ? { ok: true, command: { capability: 'supply-documents', entityIds: [] } } : null) },
  { id: 'crew-run', examples: ['run queue'], parse: (t) => (/^run queue$/i.test(t.trim()) ? { ok: true, command: { capability: 'run-queue', entityIds: [], args: {} } } : null) },
  { id: 'crew-new-round', examples: ['start new round'], parse: (t) => (/^(?:start )?new round$/i.test(t.trim()) ? { ok: true, command: { capability: 'start-new-round', entityIds: [], args: {} } } : null) },
];
