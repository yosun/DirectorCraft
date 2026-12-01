import { REASONS, REASON_CODES, reasonText } from './sim/reasons';
import type { EngineEvent } from './sim/state';

/**
 * Plain words for everything a player can be refused with (production bar X4). Two sources feed the screen:
 *  - the engine's `rejected` events and placement checks, with machine codes from `sim/reasons.ts` (`REASONS`);
 *  - the rejections of this domain's own capabilities (no game yet, wrong faction, nothing to carry out).
 * The engine table is the single source for engine codes. This file adds the rest and a total function over both.
 */

/** Reasons raised by this package's own capability checks, keyed by a short machine code. */
export const DOMAIN_REASONS = {
  'no-game': 'Start a skirmish first.',
  'game-over': 'The game is over.',
  'game-running': 'A game is already running in this save. Use Reset to begin a new one.',
  'not-your-side': 'That belongs to another player.',
  'not-your-faction': 'Your faction cannot use that.',
  'no-builder': 'Select a worker that can build this first.',
  'no-producer': 'Select a finished building that can do this first.',
  'no-target': 'Choose a place or a target for this order.',
  'bad-target': 'That target does not fit this order.',
  'bad-ids': 'Some selected things are not part of the game any more.',
  'nothing-to-do': 'Nothing selected can carry out this order.',
  'storage-failed': 'The game is paused because it could not be saved. Free some storage and press Try again.',
  'bad-save': 'That file is not a saved game of this program.',
  'wrong-ruleset': 'That saved game belongs to another game setting.',
  'save-version': 'That saved game was written by a newer version and cannot be read here.',
} as const;
export type DomainReasonCode = keyof typeof DOMAIN_REASONS;

/** Words that must never reach a player (X4). The reasons test scans every sentence for them. */
export const FORBIDDEN_WORDS: readonly string[] = ['no-op', 'ineligible', 'not_undoable', 'invalid_args', 'payload_mismatch', 'prerequisite_failed', 'undefined', 'NaN', '[object', 'Invalid input'];

export const isDomainReason = (code: string): code is DomainReasonCode => Object.hasOwn(DOMAIN_REASONS, code);

/** Plain words for any code this package can meet. An unknown code (a custom command's own reason) is returned as it is. */
export function reasonWords(code: string): string {
  if (isDomainReason(code)) return DOMAIN_REASONS[code];
  return reasonText(code);
}

/** The sentence for an engine `rejected` event, prefixed by what was refused ("Train: Not enough resources."). */
export function rejectedEventText(ev: Extract<EngineEvent, { type: 'rejected' }>): string {
  const what = ev.command.replace(/^custom:/, '').replace(/-/g, ' ');
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}: ${reasonWords(ev.reason)}`;
}

/** Every sentence this module can produce, for the coverage test: engine table first, then this package's. */
export function allReasonSentences(): readonly { code: string; text: string }[] {
  return [...REASON_CODES.map((code) => ({ code, text: REASONS[code] })), ...Object.entries(DOMAIN_REASONS).map(([code, text]) => ({ code, text }))];
}
