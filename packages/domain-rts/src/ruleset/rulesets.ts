import { rtsFantasy } from './data/rts-fantasy';
import { rtsScifi } from './data/rts-scifi';
import { RulesetSchema, type Ruleset } from './schema';

export const RULESET_IDS = ['rts-fantasy', 'rts-scifi'] as const;
export type RulesetId = (typeof RULESET_IDS)[number];

const INPUTS: Readonly<Record<RulesetId, unknown>> = { 'rts-fantasy': rtsFantasy, 'rts-scifi': rtsScifi };
const parsed = new Map<RulesetId, Ruleset>();

/** Validates unknown data against the ruleset schema (cross references included). Throws a ZodError. */
export const parseRuleset = (input: unknown): Ruleset => RulesetSchema.parse(input);

/** The validated, bundled ruleset. Parsed on first use, then cached. */
export function getRuleset(id: RulesetId): Ruleset {
  let r = parsed.get(id);
  if (!r) parsed.set(id, (r = parseRuleset(INPUTS[id])));
  return r;
}
