/** Skirmish AI (R5). R3 attaches it with `attachAi` on the engine setup; the engine registers the `ai` system itself. */
export { attachAi, type AttachAiOptions } from './setup';
export { aiSystem, createAiSystem, type AiSystemOptions, type AiTrace } from './system';
export { AiOptionsSchema, AI_DIFFICULTIES, AI_PERSONALITIES, type AiDifficulty, type AiPersonality, type AiOptions, type AiOptionsInput } from './options';
export { AI_EXT_KEY, AI_SCHEMA_VERSION, aiStateSchema, AiPlayerSchema, cheatLabel, readAi, type AiPlayer, type AiState } from './schema';
export { DIFFICULTY, PERSONALITY, resolveParams, type Params } from './difficulty';
export { BUILD_ORDERS, buildOrderFor, type BuildOrder, type Step, type Gate } from './buildorders';
export { seedAi, newAiPlayer, ensureAi } from './create';
