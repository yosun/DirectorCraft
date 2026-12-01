import { z } from 'zod';

/** INV-012: five distinct outcome states. */
export const OutcomeStateSchema = z.enum(['requested', 'running', 'confirmed', 'failed', 'unresolved']);
export type OutcomeState = z.infer<typeof OutcomeStateSchema>;

/** INV-013: every result carries a source label, e.g. "Local simulator", "Operator edit", "Live Kiro". */
export const SourceLabelSchema = z.string().min(1);

export const CommandOutcomeSchema = z.object({
  commandId: z.string(),
  state: OutcomeStateSchema,
  source: SourceLabelSchema,
  reason: z.string().optional(),
  jobIds: z.array(z.string()),
});
export type CommandOutcome = z.infer<typeof CommandOutcomeSchema>;

export const RejectionCodeSchema = z.enum([
  'invalid_envelope',
  'unknown_capability',
  'invalid_args',
  'invalid_target',
  'payload_mismatch',
  'ineligible',
  'prerequisite_failed',
  'unauthorized',
  'invalid_effect',
  'not_undoable',
  /** The journal write failed (storage full or unavailable). Nothing was recorded for the command id. */
  'storage_failed',
]);
export type RejectionCode = z.infer<typeof RejectionCodeSchema>;

/** A rejected command: no state change, no job, no adapter call (R-g). */
export const CommandRejectedSchema = z.object({
  commandId: z.string(),
  code: RejectionCodeSchema,
  reason: z.string(),
  issues: z.array(z.string()).optional(),
  /** Which capability was asked for, so a rejected row keeps its label after reload (additive; absent in old journals). */
  domain: z.string().optional(),
  capability: z.string().optional(),
});
export type CommandRejected = z.infer<typeof CommandRejectedSchema>;
