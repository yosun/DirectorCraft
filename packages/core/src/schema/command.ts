import { z } from 'zod';

/** Typed target. `type` names a registered target type (stage point and work objective are distinct types). */
export const TargetSchema = z.looseObject({ type: z.string().min(1) });
export type Target = z.infer<typeof TargetSchema>;

export const OriginSchema = z.enum(['command-card', 'viewport', 'widget', 'typed', 'sdk', 'model', 'system']);
export type Origin = z.infer<typeof OriginSchema>;

/** What a caller submits. `args` is unknown here and validated by the capability's registered Zod schema. */
export const CommandInputSchema = z.object({
  commandId: z.string().min(1),
  domain: z.string().min(1),
  capability: z.string().min(1),
  entityIds: z.array(z.string().min(1)).default([]),
  target: TargetSchema.optional(),
  args: z.unknown().optional(),
  /** Film commands that edit a timed action capture the shot time (INV-003). */
  shotTime: z.number().finite().optional(),
  /** Engine tick the command was issued at (INV-003). Real-time domains stamp it so replay re-applies the command at the same tick. Captured in the payload. */
  tick: z.number().int().nonnegative().optional(),
  /** How it was issued. Metadata only: excluded from the payload so click/typed/sdk/widget payloads compare equal. */
  origin: OriginSchema.optional(),
});
export type CommandInput = z.input<typeof CommandInputSchema>;

/**
 * The resolved, immutable payload captured at issue time (INV-003, INV-011).
 * Excludes commandId, timestamps, actor and origin. entityIds is a sorted unique set.
 */
export const CommandPayloadSchema = z.object({
  domain: z.string(),
  capability: z.string(),
  entityIds: z.array(z.string()),
  target: TargetSchema.optional(),
  args: z.unknown(),
  shotTime: z.number().optional(),
  tick: z.number().int().nonnegative().optional(),
});
export type CommandPayload = z.infer<typeof CommandPayloadSchema>;
