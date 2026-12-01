import type { DomainHelp } from './contract';
import type { LastResult } from './viewState';

export type HintKind = 'idle' | 'selected' | 'armed' | 'placing' | 'result';
export interface Hint {
  readonly kind: HintKind;
  readonly text: string;
  /** Source label of the result being shown (INV-013). Empty for non-result hints. */
  readonly source: string;
}

export const GENERIC_IDLE = 'Click a unit, or drag a box to select. Shift-click adds.';
export const GENERIC_SELECTED = 'Right-click the map to send them there, or pick a command below.';

export interface HintInput {
  readonly selectionCount: number;
  /** A command waiting for a target click. */
  readonly armed: { readonly label: string; readonly prompt?: string; readonly pick: string } | null;
  /** Name of the archetype being placed, if a placement interaction is active. */
  readonly placing: string | null;
  /** The result to show until the selection changes, if any. */
  readonly result: LastResult | null;
  readonly help?: DomainHelp | undefined;
}

/** Ends a domain prompt as one sentence. Prompts may already end in '.', '?', '!' or '…', or in a stray ',' or ':'; the surface then adds its own text, so the join must never double the punctuation. */
export function endSentence(s: string): string {
  const t = s.replace(/[\s,;:]+$/, '');
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** Context hint bar text: pure function of view state (placing > armed > fresh result > selection > nothing). */
export function computeHint(i: HintInput): Hint {
  if (i.placing) return { kind: 'placing', text: `Placing ${i.placing}: move over the map to preview, click to place. Esc or right-click cancels.`, source: '' };
  if (i.armed) return { kind: 'armed', text: `${i.armed.label}: ${endSentence(i.armed.prompt ?? `click a ${i.armed.pick}`)} Esc to cancel.`, source: '' };
  if (i.result) {
    const r = i.result;
    return { kind: 'result', text: `${r.label}: ${r.state}${r.reason ? ` (${r.reason})` : ''}. Source: ${r.source}.`, source: r.source };
  }
  if (i.selectionCount > 0) return { kind: 'selected', text: `${i.selectionCount} selected. ${i.help?.selected ?? GENERIC_SELECTED}`, source: '' };
  return { kind: 'idle', text: i.help?.idle ?? GENERIC_IDLE, source: '' };
}
