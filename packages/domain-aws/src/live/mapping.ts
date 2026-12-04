/**
 * Cloud Control resource -> world `ResourceRecord`, generic over the ontology (`ResourceTypeDef`). No per-type code: everything a type needs
 * (identifier, relations and the property path each one comes from) is read from its definition.
 *
 * What Live never knows, and therefore never invents: monthly cost, utilisation, health, exposure, findings.
 */
import { RESOURCE_TYPES, listRequiresOf, typeDef as ontologyTypeDef } from '../ontology';
import { ResourceRecordSchema, type Lifecycle, type ResourceRecord, type ResourceTypeDef } from '../world/contract';
import type { CcResource } from './protocol';

/** Types Cloud Control lists only per parent, which the bridge lists parent by parent (see PER_PARENT in scripts/aws-bridge.mjs). */
export const BRIDGE_PER_PARENT_TYPES: ReadonlySet<string> = new Set(['AWS::ElasticLoadBalancingV2::Listener', 'AWS::Route53::RecordSet']);

export const findTypeDef = (cfnType: string): ResourceTypeDef | undefined => ontologyTypeDef(cfnType);

export type LiveResource = CcResource & { readonly account: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ------------------------------------------------------------------ tags and names
export function tagsOf(properties: Record<string, unknown>): Record<string, string> {
  const raw = properties['Tags'];
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const t of raw) {
      if (!isObj(t)) continue;
      const k = t['Key'] ?? t['key'];
      const v = t['Value'] ?? t['value'];
      if (typeof k === 'string' && typeof v === 'string') out[k] = v;
    }
  } else if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/** Mirrors `displayName` in scripts/aws-bridge.mjs (the bridge uses it to check the typed confirmation of a delete). */
export function displayName(properties: Record<string, unknown>, identifier: string): string {
  const tag = tagsOf(properties)['Name'];
  if (tag) return tag;
  const n = properties['Name'];
  return typeof n === 'string' && n ? n : identifier;
}

// ------------------------------------------------------------------ lifecycle from status properties
const STATUS_PATHS = ['State.Name', 'State', 'DBInstanceStatus', 'Status', 'StateValue', 'LifecycleState', 'InstanceStatus'] as const;
const STATUS_MAP: Record<string, Lifecycle> = {
  available: 'available', running: 'available', active: 'available', inservice: 'available', 'in-service': 'available', ok: 'available', ready: 'available', enabled: 'available', deployed: 'available', completed: 'available', attached: 'available', 'in-use': 'available',
  pending: 'pending',
  creating: 'creating', provisioning: 'creating', starting: 'creating', launching: 'creating', create_in_progress: 'creating',
  modifying: 'updating', updating: 'updating', update_in_progress: 'updating', reconfiguring: 'updating', 'backing-up': 'updating', rebooting: 'updating',
  stopping: 'stopping', 'shutting-down': 'stopping',
  stopped: 'stopped',
  deleting: 'deleting', terminating: 'deleting', delete_in_progress: 'deleting',
  deleted: 'deleted', terminated: 'deleted',
  failed: 'failed', error: 'failed', create_failed: 'failed', 'inaccessible-encryption-credentials': 'failed', 'incompatible-parameters': 'degraded',
  degraded: 'degraded', impaired: 'degraded',
};

const getPath = (v: unknown, path: string): unknown => path.split('.').reduce<unknown>((cur, seg) => (isObj(cur) ? cur[seg] : undefined), v);

/** Lifecycle from the first status property the type reports. A listed resource with no status property exists, so it is `available`; an unrecognised status is `unknown`. */
export function lifecycleOf(properties: Record<string, unknown>): Lifecycle {
  for (const p of STATUS_PATHS) {
    const v = getPath(properties, p);
    if (typeof v === 'string' && v) return STATUS_MAP[v.toLowerCase()] ?? 'unknown';
  }
  return 'available';
}

// ------------------------------------------------------------------ relations from property paths
const PATH_RE = /^[A-Za-z][A-Za-z0-9]*(?:\[\])?(?:\.[A-Za-z][A-Za-z0-9]*(?:\[\])?)*$/;

/** Values at a property path. `Foo[]` walks every element of an array. Strings that hold a comma separated list (an Auto Scaling group's VPCZoneIdentifier) are split. */
export function valuesAtPath(properties: unknown, path: string): string[] {
  let cur: unknown[] = [properties];
  for (const seg of path.split('.')) {
    const each = seg.endsWith('[]');
    const name = each ? seg.slice(0, -2) : seg;
    cur = cur.flatMap((c) => {
      const v = isObj(c) ? c[name] : undefined;
      return each && Array.isArray(v) ? v : [v];
    });
  }
  return cur.flatMap((v) => (Array.isArray(v) ? v : [v])).flatMap((v) => (typeof v === 'string' && v ? (v.includes(',') && !v.startsWith('arn:') ? v.split(',').map((x) => x.trim()) : [v]) : []));
}

interface ArnRule { readonly service: string; readonly resource: RegExp; readonly cfnType: string; readonly id: (m: RegExpExecArray, arn: { region: string; account: string }) => string }
/** Cloud Control identifies these types by something other than their ARN. A relation target must use the identifier the target itself is discovered with. */
const ARN_RULES: readonly ArnRule[] = [
  { service: 'iam', resource: /^role\/(?:.*\/)?([^/]+)$/, cfnType: 'AWS::IAM::Role', id: (m) => m[1]! },
  { service: 'lambda', resource: /^function:([^:]+)/, cfnType: 'AWS::Lambda::Function', id: (m) => m[1]! },
  { service: 'sqs', resource: /^([^:]+)$/, cfnType: 'AWS::SQS::Queue', id: (m, a) => `https://sqs.${a.region}.amazonaws.com/${a.account}/${m[1]}` },
  { service: 'dynamodb', resource: /^table\/([^/]+)/, cfnType: 'AWS::DynamoDB::Table', id: (m) => m[1]! },
  { service: 's3', resource: /^([^/]+)$/, cfnType: 'AWS::S3::Bucket', id: (m) => m[1]! },
];

export function resolveTarget(value: string, toCfnTypes: readonly string[]): { to: string; toCfnType?: string } {
  const declared = toCfnTypes.length === 1 ? toCfnTypes[0] : undefined;
  if (value.startsWith('arn:')) {
    const [, , service = '', region = '', account = '', ...rest] = value.split(':');
    const resource = rest.join(':');
    for (const r of ARN_RULES) {
      const m = r.service === service ? r.resource.exec(resource) : null;
      if (m && (toCfnTypes.length === 0 || toCfnTypes.includes(r.cfnType))) return { to: r.id(m, { region, account }), toCfnType: r.cfnType };
    }
  }
  return { to: value, ...(declared ? { toCfnType: declared } : {}) };
}

/** Values a relation source holds: a property path (`VpcConfig.SubnetIds`, `Origins[].DomainName`) or a tag (`tag aws:autoscaling:groupName`). Anything else (an API, "edge", prose) is not derivable from properties. */
function sourceValues(source: string, properties: Record<string, unknown>): string[] {
  const tag = /^tag (\S+)$/.exec(source);
  if (tag) { const v = tagsOf(properties)[tag[1]!]; return v ? [v] : []; }
  if (source === 'edge' || !PATH_RE.test(source)) return [];
  return valuesAtPath(properties, source);
}

export function relationsOf(typeDef: ResourceTypeDef, properties: Record<string, unknown>): ResourceRecord['relations'] {
  const out: ResourceRecord['relations'] = [];
  const seen = new Set<string>();
  for (const rel of typeDef.relations) {
    for (const v of sourceValues(rel.derivedFrom, properties)) {
      const t = resolveTarget(v, rel.to);
      const k = `${rel.type}|${t.to}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ type: rel.type, to: t.to, ...(t.toCfnType ? { toCfnType: t.toCfnType } : {}) });
    }
  }
  return out;
}

// ------------------------------------------------------------------ the mapping
function arnOf(typeDef: ResourceTypeDef, properties: Record<string, unknown>, identifier: string): string | undefined {
  const own = `${typeDef.cfnType.split('::')[2] ?? ''}Arn`;
  for (const k of ['Arn', own]) { const v = properties[k]; if (typeof v === 'string' && v.startsWith('arn:')) return v; }
  return identifier.startsWith('arn:') ? identifier : undefined;
}

/** Cloud Control resource -> record. Cost and utilisation stay undefined (never invented); health, exposure and findings are the schema defaults (unknown, unknown, 0). */
export function cloudControlToRecord(typeDef: ResourceTypeDef, cc: LiveResource): ResourceRecord {
  const properties = isObj(cc.properties) ? cc.properties : {};
  const arn = arnOf(typeDef, properties, cc.identifier);
  return ResourceRecordSchema.parse({
    cfnType: typeDef.cfnType,
    account: cc.account,
    region: cc.region,
    resourceId: cc.identifier,
    name: displayName(properties, cc.identifier),
    ...(arn ? { arn } : {}),
    lifecycle: lifecycleOf(properties),
    tags: tagsOf(properties),
    config: properties,
    relations: relationsOf(typeDef, properties),
  });
}

// ------------------------------------------------------------------ what to ask for, and what is skipped (and why)
export interface DiscoveryPlan {
  readonly types: readonly { readonly cfnType: string; readonly global: boolean }[];
  readonly skipped: readonly { readonly cfnType: string; readonly reason: string }[];
}

/** Decide, per ontology type, whether Live can list it. Nothing is dropped silently: every skipped type gets a reason. */
export function planDiscovery(types: readonly ResourceTypeDef[], listRequires: (cfnType: string) => readonly (readonly string[])[] = listRequiresOf): DiscoveryPlan {
  const ask: { cfnType: string; global: boolean }[] = [];
  const skipped: { cfnType: string; reason: string }[] = [];
  for (const t of types) {
    const note = t.operations.find((o) => o.kind === 'list' && o.note)?.note;
    if (t.pseudo) skipped.push({ cfnType: t.cfnType, reason: 'A structural container of the map, not an AWS resource.' });
    else if (t.discovery.mechanism === 'none') skipped.push({ cfnType: t.cfnType, reason: note ?? 'The ontology marks this type as not discoverable.' });
    else if (t.discovery.mechanism === 'cloudcontrol' && !t.discovery.handlers.includes('list')) skipped.push({ cfnType: t.cfnType, reason: note ?? 'Cloud Control cannot list it: the type declares no list handler.' });
    else if (BRIDGE_PER_PARENT_TYPES.has(t.cfnType)) ask.push({ cfnType: t.cfnType, global: t.scope === 'global' });
    else if (listRequires(t.cfnType).length > 0) skipped.push({ cfnType: t.cfnType, reason: `Cloud Control lists it only per parent (it needs ${listRequires(t.cfnType).map((alt) => alt.join(' + ')).join(' or ')}); the bridge has no per-parent listing for it yet.` });
    else if (t.discovery.mechanism === 'cloudcontrol') ask.push({ cfnType: t.cfnType, global: t.scope === 'global' });
    else skipped.push({ cfnType: t.cfnType, reason: note ?? `Discovery of this type needs ${t.discovery.mechanism === 'sdk' ? 'a service API call' : 'CloudFormation'} that the bridge does not implement yet.` });
  }
  return { types: ask, skipped };
}
