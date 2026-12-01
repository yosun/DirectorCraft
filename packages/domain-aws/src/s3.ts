import { z } from 'zod';
import type { EntityArchetypeRegistration, PlacementPreview, Point, StateView } from '@directorcraft/core';
import { art } from './art';
import { ARCH, DOMAIN, OP } from './ids';
import { SHORE, VPC_FOOTPRINT, WORLD, inRect, subnetAt } from './layout';

/**
 * S3 bucket name rules (R-j): 3-63 chars, lowercase letters, digits, hyphen, dot; alphanumeric at both ends; not IP-like.
 * Also rejects ".." and the prefixes and suffixes Amazon S3 reserves (RA1 L-8).
 */
const RESERVED_PREFIX = ['xn--', 'sthree-', 'amzn-s3-demo-'];
const RESERVED_SUFFIX = ['-s3alias', '--ol-s3', '.mrap', '--x-s3', '--table-s3'];
export function bucketNameProblem(name: string): string | null {
  if (name.length < 3 || name.length > 63) return 'bucket names are 3 to 63 characters long';
  if (!/^[a-z0-9.-]+$/.test(name)) return 'use only lowercase letters, digits, hyphens and dots';
  if (!/^[a-z0-9]/.test(name) || !/[a-z0-9]$/.test(name)) return 'bucket names start and end with a letter or digit';
  if (name.includes('..')) return 'bucket names cannot contain two adjacent dots';
  if (/\.-|-\./.test(name)) return 'bucket names cannot put a hyphen next to a dot';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return 'bucket names cannot look like an IP address';
  const prefix = RESERVED_PREFIX.find((p) => name.startsWith(p));
  if (prefix) return `bucket names cannot start with "${prefix}": Amazon S3 reserves it`;
  const suffix = RESERVED_SUFFIX.find((x) => name.endsWith(x));
  if (suffix) return `bucket names cannot end with "${suffix}": Amazon S3 reserves it`;
  return null;
}

export const BucketNameSchema = z
  .string({ error: 'Enter a bucket name' })
  .superRefine((v, ctx) => {
    const p = bucketNameProblem(v);
    if (p) ctx.addIssue({ code: 'custom', message: p });
  })
  .describe('Bucket name');

/** Configuration collected before placement (build palette). */
export const BucketParamsSchema = z.object({ name: BucketNameSchema });
/** Command args: the configured name plus where the icon stands on the map (tile units). */
export const CreateBucketArgsSchema = z.object({ name: BucketNameSchema, x: z.number({ error: 'Place the bucket on the map' }).finite(), y: z.number({ error: 'Place the bucket on the map' }).finite() });
export type CreateBucketArgs = z.infer<typeof CreateBucketArgsSchema>;

/** A name is taken by a live bucket or by a bucket whose creation job is still open. Deleting a bucket frees its name. */
export const duplicateBucket = (view: StateView, name: string): boolean =>
  view.entities({ archetype: ARCH.bucket }).some((b) => b.props['name'] === name) ||
  Object.values(view.state.jobs).some((j) => j.operation === OP.provisionBucket && (j.state === 'requested' || j.state === 'running') && (j.input as { name?: unknown } | null)?.name === name);

/** Placement is valid only on the regional services shore, outside the VPC footprint (R-j). */
export function previewBucket(point: Point, view: StateView, params: unknown): PlacementPreview {
  const sub = subnetAt(point);
  if (sub) return { valid: false, reason: `An S3 bucket is a regional service and cannot be placed inside subnet ${view.entity(sub)?.label ?? sub}` };
  if (inRect(point, VPC_FOOTPRINT)) return { valid: false, reason: 'S3 buckets do not live inside the VPC: place on the regional services shore' };
  if (!inRect(point, SHORE)) return { valid: false, reason: inRect(point, WORLD) ? 'Place the bucket on the regional services shore' : 'Outside the map' };
  const name = (params as { name?: unknown } | undefined)?.name;
  if (typeof name === 'string') {
    const problem = bucketNameProblem(name);
    if (problem) return { valid: false, reason: `Invalid bucket name: ${problem}` };
    if (duplicateBucket(view, name)) return { valid: false, reason: `Bucket name "${name}" is already taken` };
  }
  if (view.entities({ archetype: ARCH.bucket }).some((b) => Math.hypot(Number(b.props['x']) - point.x, Number(b.props['y']) - point.y) < 1)) {
    return { valid: false, reason: 'Another bucket stands here' };
  }
  return { valid: true };
}

export const bucketArchetype: EntityArchetypeRegistration = {
  id: ARCH.bucket,
  name: 'S3 Bucket',
  keywords: ['s3', 'bucket', 'storage', 'object storage', 'simple storage service'],
  art: art('s3-bucket'),
  paramsSchema: BucketParamsSchema,
  createCapability: 'create-bucket',
  placement: {
    kind: 'external',
    preview: previewBucket,
    toCommand: (point, params) => ({
      domain: DOMAIN,
      capability: 'create-bucket',
      entityIds: [],
      args: { name: (params as { name: string }).name, x: point.x, y: point.y },
      origin: 'viewport',
    }),
  },
};
