/**
 * AWSCraft world contract (stage 2). Types and a few pure helpers that every stream shares. It imports only zod, so the ontology,
 * the filter engine, the renderer, the UI and the live bridge can all depend on it without depending on each other.
 *
 * Owner: coordinator. A stream that needs a change asks in `.crew/aws-contract-requests.md`; it does not edit this file.
 * Design: docs/awscraft-architecture.md.
 */
import { z } from 'zod';
import { StorageCountsSchema, type StorageCounts } from '../s3Storage';

// ------------------------------------------------------------------ vocabulary
/** Sandbox: simulated account. Planning: changes are only proposed (dependency + cost preview), nothing is applied. Live: authorized operations on real AWS. */
export const MODES = ['sandbox', 'planning', 'live'] as const;
export type Mode = (typeof MODES)[number];

/** How far an operation really goes. `implemented` = runs against the real thing in this build; `simulated` = runs only against the sandbox; `read-only` = can be observed, not changed; `unsupported` = not offered. */
export const SUPPORT_LEVELS = ['implemented', 'simulated', 'read-only', 'unsupported'] as const;
export type Support = (typeof SUPPORT_LEVELS)[number];

export const LIFECYCLES = ['pending', 'creating', 'available', 'updating', 'degraded', 'stopping', 'stopped', 'deleting', 'deleted', 'failed', 'unknown'] as const;
export type Lifecycle = (typeof LIFECYCLES)[number];
export const HEALTHS = ['healthy', 'warning', 'critical', 'unknown'] as const;
export type Health = (typeof HEALTHS)[number];
export const EXPOSURES = ['public', 'internal', 'private', 'unknown'] as const;
export type Exposure = (typeof EXPOSURES)[number];

/** Where a resource type lives in the real AWS topology. A regional service is NOT inside a VPC; a global service is not inside a region. */
export const SCOPES = ['global', 'region', 'vpc', 'availability-zone', 'subnet'] as const;
export type Scope = (typeof SCOPES)[number];

/** Registry (assets/registry/aws-assets.json) family ids. */
export type Family = 'compute' | 'networking' | 'database' | 'storage' | 'group';

// ------------------------------------------------------------------ resource ontology (implemented by src/ontology)
export type OperationKind = 'create' | 'read' | 'update' | 'delete' | 'list' | 'custom';
export interface OperationDef {
  /** Stable id, e.g. "create", "set-desired-capacity", "terminate-instance". */
  readonly id: string;
  readonly kind: OperationKind;
  readonly label: string;
  readonly support: Support;
  /** Removes or irreversibly changes something. Always goes through preview + approval. */
  readonly destructive: boolean;
  /** An undo exists in AWS itself (for example stop <-> start). `false` means the UI must say it cannot be undone. */
  readonly reversible: boolean;
  /** The AWS API behind it, e.g. "lambda:CreateFunction" or "cloudcontrol:CreateResource". */
  readonly awsApi: string;
  /** IAM actions the caller needs. */
  readonly permissions: readonly string[];
  /** Why it is read-only or unsupported, shown on screen. */
  readonly note?: string;
}
export interface RelationDef {
  /** Edge type used in state (first-class typed edge): e.g. "member-of", "routes-to", "invokes", "reads-from". */
  readonly type: string;
  readonly label: string;
  /** CFN type names that may be the target. */
  readonly to: readonly string[];
  /** Where the relation comes from: a CFN property path, an API, or "edge" for one that only exists as an edge. */
  readonly derivedFrom: string;
  /** Crosses a service boundary (Lambda -> S3, ALB -> EC2...). The inspector flags these. */
  readonly crossService: boolean;
  /** Overlay layer it belongs to (see LAYERS). */
  readonly layer: Layer;
}
export const LAYERS = ['containment', 'network', 'membership', 'traffic', 'data', 'invocation', 'security'] as const;
export type Layer = (typeof LAYERS)[number];

export interface DiscoveryDef {
  readonly mechanism: 'cloudcontrol' | 'sdk' | 'cloudformation' | 'none';
  /** The list call, e.g. "cloudcontrol:ListResources" or "lambda:ListFunctions". */
  readonly listApi: string;
  /** CloudFormation registry handlers actually declared for the type (read from the schema, never assumed). */
  readonly handlers: readonly ('create' | 'read' | 'update' | 'delete' | 'list')[];
  readonly reconcile: 'poll' | 'event' | 'none';
}
export interface ResourceTypeDef {
  /** CloudFormation type name. This is the canonical id of a resource type everywhere (archetype id of new entities, Cloud Control TypeName). */
  readonly cfnType: string;
  /** Not a real CloudFormation type (Region, Availability Zone): a structural container the world needs. */
  readonly pseudo?: boolean;
  readonly service: string;
  readonly name: string;
  /** Row in assets/registry/aws-assets.json that gives it a visual identity; null = no artwork yet (drawn as a labelled plate). */
  readonly assetId: string | null;
  readonly family: Family;
  readonly scope: Scope;
  /** CFN types that may contain it spatially (VPC for Subnet, Subnet for Instance, Region for S3 Bucket...). Empty for the top level. */
  readonly containers: readonly string[];
  /** CFN primaryIdentifier property names. */
  readonly identifier: readonly string[];
  /** Configuration the user can set when creating. Doubles as the form definition (z.describe gives labels). */
  readonly createSchema: z.ZodType;
  /** Subset of properties that can change after creation. */
  readonly updatableProps: readonly string[];
  readonly lifecycle: readonly Lifecycle[];
  readonly operations: readonly OperationDef[];
  readonly relations: readonly RelationDef[];
  readonly discovery: DiscoveryDef;
  readonly cost: { readonly model: 'hourly' | 'monthly' | 'usage' | 'free'; readonly defaultMonthlyUsd: number };
}

// ------------------------------------------------------------------ the world entity convention (props every discovered/created resource carries)
/**
 * Entities of the AWS domain keep their existing shape (id, archetype, label, props). New resources use `archetype = cfnType`.
 * The seeded base entities keep their old archetype ids; `ontologyTypeOf()` in src/ontology maps them to a cfnType.
 * These props are the ONLY thing the filter engine, the renderer tints and the inspector read for cross-cutting facts.
 */
export interface WorldProps {
  readonly cfnType: string;
  readonly account: string;
  /** Region name, or "global" for a global service. */
  readonly region: string;
  /** Primary identifier as AWS reports it (instance id, function name, bucket name, ARN for others). */
  readonly resourceId: string;
  readonly arn?: string;
  readonly lifecycle: Lifecycle;
  readonly health: Health;
  /** From the tag `Environment` or `env`. */
  readonly environment?: string;
  /** From the tag `Application` or `app`, or the CloudFormation stack name. */
  readonly application?: string;
  readonly tags: Readonly<Record<string, string>>;
  readonly monthlyCostUsd?: number;
  readonly objectStorageClasses?: StorageCounts;
  /** 0..1 (CPU for compute, storage for databases, concurrency for functions...). */
  readonly utilization?: number;
  readonly exposure: Exposure;
  /** Open security findings. */
  readonly findings: number;
  /** Id of the change set currently operating on it, if any. */
  readonly operationId?: string;
  /** Agent that is operating on it or proposed a change, if any. */
  readonly agent?: string;
  /** Type-specific configuration (shape = the type's createSchema, plus read-only attributes). */
  readonly config: Readonly<Record<string, unknown>>;
  /** Layout tile, world coordinates. Layout only: dragging changes this view-state override, never the infrastructure. */
  readonly x: number;
  readonly y: number;
}

/** Containers (region, VPC, availability zone, subnet) carry the rectangle they occupy, in world tiles. The terrain is drawn from these. */
export interface ContainerProps {
  readonly rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** Stable entity id for a discovered resource: same resource, same id, in every session. */
export const resourceEntityId = (account: string, region: string, cfnType: string, resourceId: string): string => `${cfnType}|${account}|${region}|${resourceId}`;

// ------------------------------------------------------------------ discovery observation payload (journaled)
export const ResourceRecordSchema = z.object({
  cfnType: z.string().min(1),
  account: z.string().min(1),
  region: z.string().min(1),
  resourceId: z.string().min(1),
  name: z.string().min(1),
  arn: z.string().optional(),
  lifecycle: z.enum(LIFECYCLES),
  health: z.enum(HEALTHS).default('unknown'),
  tags: z.record(z.string(), z.string()).default({}),
  config: z.record(z.string(), z.unknown()).default({}),
  monthlyCostUsd: z.number().nonnegative().optional(),
  objectStorageClasses: StorageCountsSchema.optional(),
  utilization: z.number().min(0).max(1).optional(),
  exposure: z.enum(EXPOSURES).default('unknown'),
  findings: z.number().int().nonnegative().default(0),
  /** Relations as the backend saw them: { type, toResourceId, toCfnType?, toRegion? }. Projected into typed edges. */
  relations: z.array(z.object({ type: z.string(), to: z.string(), toCfnType: z.string().optional() })).default([]),
  /** Layout hint from a previous session or the backend; the layout engine decides when absent. */
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
});
export type ResourceRecord = z.infer<typeof ResourceRecordSchema>;

// ------------------------------------------------------------------ planning: change sets (implemented by src/world)
export interface PlanDependent {
  readonly entityId: string;
  readonly label: string;
  /** breaks = stops working; degrades = loses capacity or a route; orphans = left without its container/target; none = only informational. */
  readonly impact: 'breaks' | 'degrades' | 'orphans' | 'none';
  readonly via: string;
}
export interface PlanItem {
  readonly id: string;
  /** OperationDef.id */
  readonly operation: string;
  readonly cfnType: string;
  /** Entity the operation acts on; absent for a create. */
  readonly entityId?: string;
  readonly summary: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly destructive: boolean;
  readonly reversible: boolean;
  readonly support: Support;
  readonly dependents: readonly PlanDependent[];
  readonly costDeltaMonthlyUsd: number;
  readonly permissions: readonly string[];
  readonly warnings: readonly string[];
}
export const CHANGE_SET_STATES = ['proposed', 'approved', 'rejected', 'applying', 'applied', 'partial', 'failed'] as const;
export type ChangeSetState = (typeof CHANGE_SET_STATES)[number];
export interface ChangeSet {
  readonly id: string;
  /** "user" or "agent:<name>": an agent's proposal waits for a human exactly like a user's does. */
  readonly author: string;
  readonly mode: Mode;
  readonly state: ChangeSetState;
  readonly items: readonly PlanItem[];
  readonly totalCostDeltaMonthlyUsd: number;
}

// ------------------------------------------------------------------ semantic filters (implemented by src/filter)
export type Visibility = 'match' | 'context' | 'ghost';
export interface FilterDecision {
  readonly visibility: Visibility;
  /** Why it is shown regardless of the filter, if it is: "selected" | "pinned" | "critical" | "operation" | "agent". Empty when the filter alone decided. */
  readonly pinnedBy: readonly string[];
}
/** The world exposes this to the renderer; spatial positions and identities never change with the filter. */
export interface FilterView {
  decide(entityId: string): FilterDecision;
  /** Count of ghosted entities, shown as "N hidden by filter" with a one-click "Show all". */
  readonly ghosted: number;
  readonly active: boolean;
}
export const ALWAYS_VISIBLE_REASONS = ['selected', 'pinned', 'critical', 'operation', 'agent'] as const;

// ------------------------------------------------------------------ layout (view state)
/** Overrides from dragging bodies on the map. View state only: never journaled, never a command. */
export interface LayoutOverrides {
  readonly [entityId: string]: { readonly x: number; readonly y: number };
}

// ------------------------------------------------------------------ backend (implemented by src/world and src/live)
export interface BackendInfo {
  readonly id: 'simulated' | 'live-bridge';
  /** Source label on every result. Live is "Live AWS: not verified" until a real account returns an identifiable result. */
  readonly label: string;
  readonly modes: readonly Mode[];
  readonly verified: boolean;
}
