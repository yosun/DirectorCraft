import { z } from 'zod';

/** A verified adapter observation. Applied exactly once, keyed by (source, eventId) (INV-012). */
export const ObservationSchema = z.object({
  source: z.string().min(1),
  eventId: z.string().min(1),
  /** Per-source monotonic sequence. A seq <= the last applied seq is stale: journaled, not projected (R-k). */
  seq: z.number().int().nonnegative(),
  kind: z.string().min(1),
  payload: z.unknown(),
  linkedCommandId: z.string().optional(),
  linkedJobId: z.string().optional(),
});
export type Observation = z.infer<typeof ObservationSchema>;

export const observationKey = (o: { source: string; eventId: string }): string => `${o.source}|${o.eventId}`;

export const IngestStatusSchema = z.enum(['applied', 'duplicate', 'stale', 'invalid', 'unknown_kind', 'unverified_source', 'storage_failed']);
export type IngestStatus = z.infer<typeof IngestStatusSchema>;
export interface IngestResult {
  readonly status: IngestStatus;
  readonly key: string;
  readonly reason?: string;
}
