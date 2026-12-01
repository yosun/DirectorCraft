import { z } from 'zod';

/**
 * What a setup says about one AI player, beside the faction and the difficulty the engine setup already carries. It lives in
 * `PlayerSetupSchema.ai` (so the journaled `start-skirmish` payload reproduces the AI exactly) and has no dependency on the sim,
 * so `sim/state.ts` can import it without a cycle.
 */

export const AI_DIFFICULTIES = ['easy', 'normal', 'hard'] as const;
export type AiDifficulty = (typeof AI_DIFFICULTIES)[number];

export const AI_PERSONALITIES = ['balanced', 'rusher', 'turtle', 'boomer'] as const;
export type AiPersonality = (typeof AI_PERSONALITIES)[number];

/**
 * The 'cheat' flags. Both are off unless a setup asks for them. `fog` lets the AI read enemy entities through the fog;
 * `incomePct` adds that percent of the AI's own gathering as free resources. The state label (`cheatLabel`) says so in words.
 */
export const AiCheatSchema = z.strictObject({
  fog: z.boolean().default(false),
  incomePct: z.int().min(0).max(300).default(0),
});

export const AiOptionsSchema = z.strictObject({
  personality: z.enum(AI_PERSONALITIES).default('balanced'),
  cheat: AiCheatSchema.optional(),
  /** Overrides of single difficulty parameters (see `difficulty.ts`; booleans are 0 or 1). For tuning and tests. */
  tune: z.record(z.string().max(32), z.int()).optional(),
});
export type AiOptions = z.infer<typeof AiOptionsSchema>;
export type AiOptionsInput = z.input<typeof AiOptionsSchema>;
