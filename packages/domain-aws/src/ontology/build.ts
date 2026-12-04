/**
 * Builders shared by the type definition files. Nothing here is AWS knowledge; it only keeps the tables short.
 * The AWS knowledge (handlers, identifiers, permissions) is in the type files and is checked against the CloudFormation
 * registry schema by `cfn-handlers.test.ts`.
 */
import { z } from 'zod';
import cfnHandlers from '../../assets/registry/cfn-handlers.generated.json';
import type { Family, Layer, Lifecycle, OperationDef, OperationKind, RelationDef, ResourceTypeDef, Scope, Support } from '../world/contract';

export type Handler = 'create' | 'read' | 'update' | 'delete' | 'list';
export const HANDLERS: readonly Handler[] = ['create', 'read', 'update', 'delete', 'list'];

const CC_API: Record<Handler, string> = {
  create: 'cloudcontrol:CreateResource',
  read: 'cloudcontrol:GetResource',
  update: 'cloudcontrol:UpdateResource',
  delete: 'cloudcontrol:DeleteResource',
  list: 'cloudcontrol:ListResources',
};
/**
 * Cloud Control runs the service calls with the caller's own credentials, so the caller needs these AND the underlying service
 * actions. The API namespace is `cloudcontrol` (CLI, SDK) but its IAM prefix is `cloudformation`
 * (https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudcontrol.html), so `awsApi` keeps the former and `permissions` use the latter. The underlying actions are added by `defineType` from the registry schema (assets/registry/cfn-handlers.generated.json).
 */
const CC_PERMS: Record<Handler, readonly string[]> = {
  create: ['cloudformation:CreateResource', 'cloudformation:GetResourceRequestStatus'],
  read: ['cloudformation:GetResource'],
  update: ['cloudformation:UpdateResource', 'cloudformation:GetResourceRequestStatus', 'cloudformation:GetResource'],
  delete: ['cloudformation:DeleteResource', 'cloudformation:GetResourceRequestStatus', 'cloudformation:GetResource'],
  list: ['cloudformation:ListResources'],
};
const CC_KIND: Record<Handler, OperationKind> = { create: 'create', read: 'read', update: 'update', delete: 'delete', list: 'list' };

export interface CrudSpec {
  /** Singular noun for labels: "instance", "bucket". */
  readonly noun: string;
  /** The handlers the CloudFormation registry declares for the type (checked against the schema bundle by a test). */
  readonly handlers: readonly Handler[];
  /** Label overrides, for example "Change record" for a record set update. */
  readonly labels?: Partial<Record<Handler, string>>;
  /** Flags for update/delete when the defaults (non destructive reversible update, destructive irreversible delete) do not fit. */
  readonly updateReversible?: boolean;
  readonly updateNote?: string;
  readonly deleteNote?: string;
  /** Operations to leave out (for example a pseudo or managed type that is never created by the user). */
  readonly skip?: readonly Handler[];
}

/** The generic Cloud Control operations of a type: offered as `implemented` exactly when the schema declares the handler. */
export function crud(spec: CrudSpec): OperationDef[] {
  const out: OperationDef[] = [];
  for (const h of HANDLERS) {
    if (spec.skip?.includes(h)) continue;
    const has = spec.handlers.includes(h);
    const label = spec.labels?.[h] ?? { create: `Create ${spec.noun}`, read: `Inspect ${spec.noun}`, update: `Update ${spec.noun}`, delete: `Delete ${spec.noun}`, list: `Discover ${spec.noun}s` }[h];
    out.push({
      id: h,
      kind: CC_KIND[h],
      label,
      support: has ? 'implemented' : 'unsupported',
      destructive: h === 'delete',
      reversible: h === 'delete' ? false : h === 'update' ? (spec.updateReversible ?? true) : true,
      awsApi: CC_API[h],
      permissions: CC_PERMS[h],
      ...(has
        ? h === 'update' && spec.updateNote
          ? { note: spec.updateNote }
          : h === 'delete' && spec.deleteNote
            ? { note: spec.deleteNote }
            : {}
        : { note: `The CloudFormation registry declares no ${h} handler for this type, so Cloud Control cannot ${h} it.` }),
    });
  }
  return out;
}

export interface CustomSpec {
  readonly id: string;
  readonly label: string;
  readonly api: string;
  readonly permissions: readonly string[];
  readonly kind?: OperationKind;
  readonly support?: Support;
  readonly destructive?: boolean;
  readonly reversible?: boolean;
  readonly note?: string;
}
/** An operation that Cloud Control cannot express and that needs a service API. Sandbox-only (`simulated`) until the Live bridge has an SDK adapter for it. */
export function custom(s: CustomSpec): OperationDef {
  return {
    id: s.id,
    kind: s.kind ?? 'custom',
    label: s.label,
    support: s.support ?? 'simulated',
    destructive: s.destructive ?? false,
    reversible: s.reversible ?? true,
    awsApi: s.api,
    permissions: s.permissions,
    ...(s.note ? { note: s.note } : {}),
  };
}

export const rel = (type: string, label: string, to: readonly string[], derivedFrom: string, layer: Layer, crossService = false): RelationDef => ({ type, label, to, derivedFrom, crossService, layer });

export interface TypeSpec {
  readonly cfnType: string;
  readonly pseudo?: boolean;
  readonly service: string;
  readonly name: string;
  readonly assetId: string | null;
  readonly family: Family;
  readonly scope: Scope;
  readonly containers: readonly string[];
  readonly identifier: readonly string[];
  readonly createSchema: z.ZodType;
  readonly updatableProps: readonly string[];
  readonly lifecycle: readonly Lifecycle[];
  readonly operations: readonly OperationDef[];
  readonly relations?: readonly RelationDef[];
  readonly handlers: readonly Handler[];
  /** Cloud Control discovers it when it declares list + read; otherwise the service SDK list call. */
  readonly listApi?: string;
  readonly reconcile?: 'poll' | 'event' | 'none';
  readonly cost: ResourceTypeDef['cost'];
}

const HANDLER_OF_API = new Map<string, Handler>(Object.entries(CC_API).map(([h, api]) => [api, h as Handler]));
const registry = (cfnType: string) => (cfnHandlers.types as unknown as Record<string, { handlerPermissions: Partial<Record<Handler, string[]>> } | undefined>)[cfnType];

/** An operation that goes through Cloud Control also needs the service actions the registry lists for that handler (what Cloud Control calls underneath). */
function withRegistryPermissions(cfnType: string, ops: readonly OperationDef[]): OperationDef[] {
  const perms = registry(cfnType)?.handlerPermissions ?? {};
  return ops.map((o) => {
    const h = HANDLER_OF_API.get(o.awsApi);
    return h ? { ...o, permissions: [...new Set([...o.permissions, ...(perms[h] ?? [])])] } : o;
  });
}

export function defineType(s: TypeSpec): ResourceTypeDef {
  const cc = s.handlers.includes('list') && s.handlers.includes('read');
  return {
    cfnType: s.cfnType,
    ...(s.pseudo ? { pseudo: true } : {}),
    service: s.service,
    name: s.name,
    assetId: s.assetId,
    family: s.family,
    scope: s.scope,
    containers: s.containers,
    identifier: s.identifier,
    createSchema: s.createSchema,
    updatableProps: s.updatableProps,
    lifecycle: s.lifecycle,
    operations: withRegistryPermissions(s.cfnType, s.operations),
    relations: s.relations ?? [],
    discovery: {
      mechanism: s.pseudo ? 'none' : cc ? 'cloudcontrol' : 'sdk',
      listApi: s.pseudo ? 'none' : (s.listApi ?? (cc ? 'cloudcontrol:ListResources' : 'none')),
      handlers: s.handlers,
      reconcile: s.reconcile ?? (s.pseudo ? 'none' : 'poll'),
    },
    cost: s.cost,
  };
}

// ------------------------------------------------------------------ form field helpers (z.describe() is the form label)
export const idOf = (prefix: string, label: string) =>
  z.string().regex(new RegExp(`^${prefix}-[0-9a-f]{8,17}$`), `Enter a ${label} ID such as ${prefix}-0123456789abcdef0`).describe(`${label[0]!.toUpperCase()}${label.slice(1)} ID`);
export const cidr = (label: string) =>
  z
    .string()
    .regex(/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/, 'Enter an IPv4 CIDR block such as 10.0.0.0/16')
    .describe(label);
export const tagList = z
  .array(z.object({ Key: z.string().min(1, 'A tag needs a key').describe('Tag key'), Value: z.string().describe('Tag value') }))
  .default([])
  .describe('Tags');
export const iamRoleArn = z
  .string()
  .regex(/^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/, 'Enter an IAM role ARN such as arn:aws:iam::123456789012:role/my-role')
  .describe('Execution role ARN');
