import { z } from 'zod';
import { OutcomeStateSchema, SourceLabelSchema } from './outcome';

/** What an executor asks for. Tracked separately from the command (INV-012). */
export const JobRequestSchema = z.object({
  adapter: z.string().min(1),
  operation: z.string().min(1),
  input: z.unknown().optional(),
});
export type JobRequest = z.infer<typeof JobRequestSchema>;

export const JobSchema = z.object({
  jobId: z.string(),
  commandId: z.string(),
  adapter: z.string(),
  operation: z.string(),
  input: z.unknown(),
  state: OutcomeStateSchema,
  source: SourceLabelSchema,
  reason: z.string().optional(),
  /** Observation keys "source|eventId" applied to this job, in order. */
  observationKeys: z.array(z.string()),
});
export type Job = z.infer<typeof JobSchema>;
