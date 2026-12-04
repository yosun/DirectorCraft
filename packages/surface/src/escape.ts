/**
 * Where Esc goes, first match wins (G-RTS-66): placement and armed commands, then menus and dialogs, then the overlay, then the
 * selection. Pure, so the order is one thing to read and test. `realtime` switches on the last two tiers; a plain surface stops at menus.
 */
export type EscTarget = 'placing' | 'armed' | 'form' | 'help' | 'keys' | 'confirm' | 'page' | 'overlay' | 'selection' | 'open-menu' | 'none';

export interface EscState {
  readonly placing: boolean;
  readonly armed: boolean;
  readonly formOpen: boolean;
  readonly helpOpen: boolean;
  readonly keysOpen: boolean;
  readonly confirming: boolean;
  readonly cardPage: boolean;
  readonly overlayOpen: boolean;
  readonly selectionCount: number;
  readonly realtime: boolean;
  /** The domain named an overlay to open when Esc has nothing else to do (the game menu). */
  readonly hasEscMenu: boolean;
}

export function escapeTarget(s: EscState): EscTarget {
  if (s.placing) return 'placing';
  if (s.armed) return 'armed';
  if (s.keysOpen) return 'keys';
  if (s.formOpen) return 'form';
  if (s.helpOpen) return 'help';
  if (s.realtime && s.confirming) return 'confirm';
  if (s.realtime && s.cardPage) return 'page';
  if (s.overlayOpen) return 'overlay';
  if (s.realtime && s.selectionCount > 0) return 'selection';
  if (s.realtime && s.hasEscMenu) return 'open-menu';
  return 'none';
}
