import { z } from 'zod';
import { CommandPayloadSchema } from './command';
import { CommandRejectedSchema, OutcomeStateSchema, SourceLabelSchema } from './outcome';
import { JobSchema } from './job';
import { ObservationSchema } from './observation';

export const EntitySchema = z.object({
  id: z.string().min(1),
  archetype: z.string().min(1),
  domain: z.string().min(1),
  label: z.string().optional(),
  props: z.record(z.string(), z.unknown()),
  createdBy: z.string().optional(),
});
export type Entity = z.infer<typeof EntitySchema>;

/** First-class typed edge between stable entity IDs (INV-005). */
export const EdgeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  props: z.record(z.string(), z.unknown()).optional(),
});
export type Edge = z.infer<typeof EdgeSchema>;

/**
 * Effects: the authored state changes an executor/projector may emit. They are journaled as events.
 * `domain` effects carry a registered DomainEvent{domain,type,payload}; the domain's pure reducer applies them.
 */
export const EffectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('entity.created'), entity: EntitySchema }),
  z.object({ kind: z.literal('entity.updated'), entityId: z.string(), props: z.record(z.string(), z.unknown()) }),
  z.object({ kind: z.literal('entity.removed'), entityId: z.string() }),
  z.object({ kind: z.literal('edge.added'), edge: EdgeSchema }),
  z.object({ kind: z.literal('edge.removed'), edgeId: z.string() }),
  z.object({ kind: z.literal('job.updated'), jobId: z.string(), state: OutcomeStateSchema, reason: z.string().optional() }),
  z.object({ kind: z.literal('domain'), domain: z.string(), type: z.string(), payload: z.unknown() }),
]);
export type Effect = z.infer<typeof EffectSchema>;

/** Domain event as seen by a domain reducer. */
export interface DomainEvent {
  readonly domain: string;
  readonly type: string;
  readonly payload: unknown;
  readonly commandId?: string;
}

/** Why an event happened. Stamped by the core, not by executors. */
const CauseSchema = z.object({ commandId: z.string().optional(), observationKey: z.string().optional() }).optional();

const LifecycleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command.accepted'),
    commandId: z.string(),
    payload: CommandPayloadSchema,
    /** Canonical JSON of `payload`. Written by builds before journal v3; v3 omits it and the reducer recomputes it (same string, same hash). */
    canonical: z.string().optional(),
    actor: z.string(),
    origin: z.string().optional(),
    outcome: z.object({ state: OutcomeStateSchema, source: SourceLabelSchema, reason: z.string().optional() }),
  }),
  z.object({ kind: z.literal('command.rejected'), rejection: CommandRejectedSchema, canonical: z.string().optional(), actor: z.string(), origin: z.string().optional() }),
  z.object({ kind: z.literal('command.outcome'), commandId: z.string(), state: OutcomeStateSchema, source: SourceLabelSchema, reason: z.string().optional() }),
  z.object({ kind: z.literal('command.undone'), commandId: z.string(), targetCommandId: z.string(), actor: z.string() }),
  z.object({ kind: z.literal('job.submitted'), job: JobSchema }),
  z.object({ kind: z.literal('observation.applied'), observation: ObservationSchema, linkedCommandId: z.string().optional(), linkedJobId: z.string().optional() }),
  z.object({ kind: z.literal('observation.stale'), observation: ObservationSchema }),
]);

/** A journal entry: envelope + body. `seq` is the journal index, `at` the injected clock reading. */
export const JournalEventSchema = z.intersection(
  z.object({ seq: z.number().int().nonnegative(), at: z.number(), cause: CauseSchema }),
  z.union([LifecycleSchema, EffectSchema]),
);
export type JournalEvent = z.infer<typeof JournalEventSchema>;
export type LifecycleEvent = z.infer<typeof LifecycleSchema>;
