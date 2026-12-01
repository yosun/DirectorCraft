import type { CommandInput, Core, DispatchResult } from '@directorcraft/core';
import { planUndo, redoEntryOf, remapRedoIds, type RedoEntry } from './history';

/**
 * Headless Undo / Redo with the same rules as the surface (R-n), for tests that run random edit chains in a domain.
 * Redo re-issues the stored payload under a fresh id and rewrites ids that later entries took from the old command id.
 */
export function createHistoryDriver(core: Core) {
  let redoStack: RedoEntry[] = [];
  return {
    get redoDepth() {
      return redoStack.length;
    },
    dispatch(cmd: Omit<CommandInput, 'commandId'>): DispatchResult {
      const res = core.dispatch({ ...cmd, commandId: core.newCommandId('cmd') });
      if (res.ok) redoStack = [];
      return res;
    },
    /** null when nothing can be undone (empty or the last command is final). */
    undo(): DispatchResult | null {
      const plan = planUndo(core);
      if (plan.kind !== 'undo') return null;
      const res = core.undo(core.newCommandId('undo'), plan.commandId);
      if (res.ok) redoStack = [...redoStack, redoEntryOf(core, plan.payload, plan.commandId)];
      return res;
    },
    /** null when the redo stack is empty. */
    redo(): DispatchResult | null {
      const top = redoStack.at(-1);
      if (!top) return null;
      const res = core.dispatch({ ...top.command, commandId: core.newCommandId('cmd') });
      if (res.ok) redoStack = remapRedoIds(redoStack.slice(0, -1), top.commandId, res.outcome.commandId);
      return res;
    },
  };
}
