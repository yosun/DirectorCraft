import { z } from 'zod';
import { ARCH } from './ids';

/** Properties a created resource lets the user change, per archetype. Names, subnets and engines never change after creation. */
export const EDITABLE_PROPS: Readonly<Record<string, readonly string[]>> = {
  [ARCH.bucket]: ['versioning', 'encryption'],
  [ARCH.rds]: ['multiAz', 'backupRetentionDays'],
};

export const VERSIONING = ['Enabled', 'Suspended'] as const;
export const ENCRYPTION = ['SSE-S3', 'SSE-KMS'] as const;

/** Bucket edit: versioning and encryption only, never the name (R-s). Both optional; at least one must differ (prerequisite). */
export const EditBucketArgsSchema = z.object({
  versioning: z.enum(VERSIONING, { error: 'Choose Enabled or Suspended' }).optional().describe('Versioning'),
  encryption: z.enum(ENCRYPTION, { error: 'Choose SSE-S3 or SSE-KMS' }).optional().describe('Default encryption'),
});
export type EditBucketArgs = z.infer<typeof EditBucketArgsSchema>;

export const EditRdsArgsSchema = z.object({
  multiAz: z.boolean({ error: 'Choose on or off' }).optional().describe('Multi-AZ standby'),
  backupRetentionDays: z
    .number({ error: 'Enter a number of days' })
    .int('Backup retention is a whole number of days')
    .min(0, 'Backup retention cannot be negative')
    .max(35, 'Backups can be kept for at most 35 days')
    .optional()
    .describe('Backup retention (days)'),
});
export type EditRdsArgs = z.infer<typeof EditRdsArgsSchema>;

/** Only what actually changes, so an edit that repeats the current values is rejected with a reason instead of making a job. */
export function changedProps(current: Readonly<Record<string, unknown>>, wanted: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(wanted).filter(([, v]) => v !== undefined).filter(([k, v]) => current[k] !== v));
}
