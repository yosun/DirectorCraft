/**
 * Wire protocol between the browser and the local bridge (`scripts/aws-bridge.mjs`). The bridge is plain Node and imports nothing from here,
 * so its validators mirror these schemas by hand. `fixtures/protocol-cases.json` holds valid and invalid bodies and both sides are tested against it.
 */
import { z } from 'zod';
import { LIFECYCLES } from '../world/contract';

export const REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;
export const CFN_TYPE_RE = /^AWS::[A-Za-z0-9]{1,64}::[A-Za-z0-9]{1,64}$/;
const SAFE_TEXT_RE = /^[^\u0000-\u001f\u007f]+$/;

const Region = z.string().regex(REGION_RE, 'Not an AWS region name.');
/** A region of a resource: a real region, or "global" for IAM, Route 53, CloudFront. */
const ResourceRegion = z.union([Region, z.literal('global')]);
const CfnType = z.string().regex(CFN_TYPE_RE, 'Expected a CloudFormation type name such as AWS::Lambda::Function.');
const text = (max: number) => z.string().min(1).max(max).regex(SAFE_TEXT_RE, 'Control characters are not allowed.');
const Hash = z.string().regex(/^[a-f0-9]{64}$/);

// ------------------------------------------------------------------ requests
export const DiscoverRequestSchema = z.object({
  regions: z.array(Region).min(1).max(8),
  types: z.array(z.object({ cfnType: CfnType, global: z.boolean().optional() })).min(1).max(300),
});
export type DiscoverRequest = z.infer<typeof DiscoverRequestSchema>;

export const RefreshRequestSchema = z.object({ cfnType: CfnType, region: ResourceRegion, identifier: text(1024) });
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

/** `value` is required for add and replace (z.unknown() alone would make the key optional). */
const PatchValue = z.unknown().refine((v) => v !== undefined, 'value is required');
export const PatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('remove'), path: z.string().startsWith('/') }),
  z.object({ op: z.literal('add'), path: z.string().startsWith('/'), value: PatchValue }),
  z.object({ op: z.literal('replace'), path: z.string().startsWith('/'), value: PatchValue }),
]);

export const OPERATIONS = ['create', 'update', 'delete', 'set-desired-capacity'] as const;
export type LiveOperation = (typeof OPERATIONS)[number];

/** One change the app wants applied. The app computes dependents and cost; the bridge validates, hashes and enforces. */
export const OpSpecSchema = z
  .object({
    id: text(128),
    operation: z.enum(OPERATIONS),
    cfnType: CfnType,
    region: ResourceRegion,
    identifier: text(1024).optional(),
    desiredState: z.record(z.string(), z.unknown()).optional(),
    patch: z.array(PatchOpSchema).min(1).max(50).optional(),
    desiredCapacity: z.number().int().min(0).max(10000).optional(),
    costDeltaMonthlyUsd: z.number().finite().optional(),
  })
  .superRefine((v, ctx) => {
    const need = (cond: boolean, path: string, message: string) => { if (!cond) ctx.addIssue({ code: 'custom', path: [path], message }); };
    if (v.operation !== 'create') need(v.identifier !== undefined, 'identifier', `A ${v.operation} item needs the resource identifier.`);
    if (v.operation === 'create') need(v.desiredState !== undefined, 'desiredState', 'A create item needs desiredState.');
    if (v.operation === 'update') need(v.patch !== undefined, 'patch', 'An update item needs patch.');
    if (v.operation === 'set-desired-capacity') {
      need(v.cfnType === 'AWS::AutoScaling::AutoScalingGroup', 'cfnType', 'set-desired-capacity only applies to AWS::AutoScaling::AutoScalingGroup.');
      need(v.desiredCapacity !== undefined, 'desiredCapacity', 'set-desired-capacity needs desiredCapacity.');
    }
  });
export type BridgeOpSpec = z.infer<typeof OpSpecSchema>;

export const PlanRequestSchema = z.object({ mode: z.enum(['planning', 'live']), items: z.array(OpSpecSchema).min(1).max(50) }).superRefine((v, ctx) => {
  const seen = new Set<string>();
  for (const it of v.items) { if (seen.has(it.id)) ctx.addIssue({ code: 'custom', path: ['items'], message: `Duplicate item id "${it.id}".` }); seen.add(it.id); }
});
export type PlanRequest = z.infer<typeof PlanRequestSchema>;

export const ApplyRequestSchema = z.object({
  planHash: Hash,
  mode: z.literal('live'),
  confirmCost: z.boolean().optional(),
  items: z.array(z.object({ id: text(128), hash: Hash, confirmName: text(1024).optional() })).min(1).max(50),
});
export type ApplyRequest = z.infer<typeof ApplyRequestSchema>;

// ------------------------------------------------------------------ responses
export const IdentityResponseSchema = z.object({ profile: z.string(), accountMasked: z.string(), arnMasked: z.string(), writable: z.boolean(), maxMonthlyUsd: z.number() });
export type IdentityResponse = z.infer<typeof IdentityResponseSchema>;

export const CcResourceSchema = z.object({ cfnType: z.string(), region: z.string(), identifier: z.string(), properties: z.record(z.string(), z.unknown()) });
export type CcResource = z.infer<typeof CcResourceSchema>;

export const DiscoverErrorSchema = z.object({ cfnType: z.string(), region: z.string(), identifier: z.string().optional(), code: z.string(), message: z.string() });
export type DiscoverError = z.infer<typeof DiscoverErrorSchema>;

export const DiscoverResponseSchema = z.object({
  /** Full account id: the world keys entities by it. Everywhere else the bridge masks it. */
  account: z.string().regex(/^\d{12}$/),
  resources: z.array(CcResourceSchema),
  errors: z.array(DiscoverErrorSchema),
  truncated: z.array(z.object({ cfnType: z.string(), region: z.string(), reason: z.string() })),
});
export type DiscoverResponse = z.infer<typeof DiscoverResponseSchema>;

export const RefreshResponseSchema = z.object({ account: z.string().regex(/^\d{12}$/), resource: CcResourceSchema });
export type RefreshResponse = z.infer<typeof RefreshResponseSchema>;

export const PlanItemOutSchema = z.object({
  id: z.string(),
  hash: Hash,
  operation: z.enum(OPERATIONS),
  cfnType: z.string(),
  region: z.string(),
  identifier: z.string().optional(),
  destructive: z.boolean(),
  reversible: z.boolean(),
  requiresConfirmName: z.boolean(),
  warnings: z.array(z.string()),
  costDeltaMonthlyUsd: z.number(),
});
export const PlanResponseSchema = z.object({
  planHash: Hash,
  items: z.array(PlanItemOutSchema),
  totalCostDeltaMonthlyUsd: z.number(),
  maxMonthlyUsd: z.number(),
  requiresConfirmCost: z.boolean(),
  writable: z.boolean(),
  applicable: z.boolean(),
});
export type PlanResponse = z.infer<typeof PlanResponseSchema>;

export const ApplyResultSchema = z.object({
  id: z.string(),
  status: z.enum(['started', 'refused', 'failed']),
  token: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
});
export const ApplyResponseSchema = z.object({ planHash: Hash, results: z.array(ApplyResultSchema) });
export type ApplyResponse = z.infer<typeof ApplyResponseSchema>;
export type ApplyResult = z.infer<typeof ApplyResultSchema>;

export const OperationStatusSchema = z.object({
  token: z.string(),
  operation: z.enum(['create', 'update', 'delete']),
  cfnType: z.string(),
  region: z.string(),
  identifier: z.string().optional(),
  /** Cloud Control OperationStatus, or SUCCESS / IN_PROGRESS / FAILED for service calls. */
  status: z.string(),
  lifecycle: z.enum(LIFECYCLES),
  removed: z.boolean(),
  terminal: z.boolean(),
  message: z.string().optional(),
  errorCode: z.string().optional(),
  retryAfterMs: z.number().optional(),
});
export type OperationStatus = z.infer<typeof OperationStatusSchema>;

export const ErrorBodySchema = z.object({ error: z.object({ code: z.string(), message: z.string(), retryAfterMs: z.number().optional() }) });
