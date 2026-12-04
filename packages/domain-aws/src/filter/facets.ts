/**
 * Facets: the questions a filter can ask about a resource. They read only `WorldProps` (src/world/contract.ts) and the entity's own
 * id and label. An entity without WorldProps (the seeded base before the world stream converts it) reads as `unknown` and never throws.
 */
import type { Entity } from '@directorcraft/core';
import * as ontology from '../ontology';
import { EXPOSURES, HEALTHS, LIFECYCLES, SCOPES, type ResourceTypeDef } from '../world/contract';
import { ACTIVE_LIFECYCLES, type FacetOp, type FacetValue } from './types';

export interface FacetDef {
  /** Canonical name used in the AST. */
  readonly key: string;
  /** Short name accepted and printed by the query language (`env`, `cost`). */
  readonly short?: string;
  readonly label: string;
  readonly type: 'string' | 'number' | 'boolean';
  /** What `name:value` means in the query language. */
  readonly defaultOp: 'eq' | 'contains';
  /** Closed set of values (shown as choices in the UI). */
  readonly values?: readonly string[];
  /** Value for an entity, or undefined when it does not carry the fact (reads as `unknown`). */
  readonly read: (e: Entity) => FacetValue | undefined;
}

type Rec = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The WorldProps part of an entity, or undefined for an entity that does not carry them. */
export function worldProps(e: Entity): Rec | undefined {
  return typeof e.props['cfnType'] === 'string' && e.props['cfnType'] !== '' ? (e.props as Rec) : undefined;
}
const tagsOf = (p: Rec): Rec => (p['tags'] && typeof p['tags'] === 'object' ? (p['tags'] as Rec) : {});
const ownTag = (tags: Rec, k: string): string | undefined => (Object.hasOwn(tags, k) ? str(tags[k]) : undefined);

// ------------------------------------------------------------------ type knowledge (family, service, scope)
let typeIndex: ReadonlyMap<string, ResourceTypeDef> | undefined;
let typeIndexSource: unknown;
/** The ontology's definition of a CloudFormation type, when the ontology stream has one. Looked up defensively: the filter works without it. */
function typeDef(cfnType: string): ResourceTypeDef | undefined {
  const all = (ontology as unknown as Rec)['RESOURCE_TYPES'] as readonly ResourceTypeDef[] | undefined;
  if (!Array.isArray(all)) return undefined;
  if (typeIndexSource !== all) {
    typeIndex = new Map(all.map((t) => [t.cfnType, t] as const));
    typeIndexSource = all;
  }
  return typeIndex!.get(cfnType);
}

/** "AWS::Lambda::Function" -> "Lambda". */
export const serviceOf = (cfnType: string): string | undefined => {
  const parts = cfnType.split('::');
  return parts.length >= 2 && parts[1] ? parts[1] : undefined;
};

// shortcut: a coarse fallback for types the ontology has not described yet; the ontology wins as soon as it has the type.
const NETWORK_EC2 = /^AWS::EC2::(VPC|Subnet|SecurityGroup|InternetGateway|NatGateway|RouteTable|Route|EIP|NetworkInterface|TransitGateway|NetworkAcl|VPCEndpoint)/;
const SERVICE_FAMILY: Record<string, string> = {
  ec2: 'compute', lambda: 'compute', ecs: 'compute', eks: 'compute', autoscaling: 'compute', batch: 'compute', apprunner: 'compute',
  elasticloadbalancing: 'networking', elasticloadbalancingv2: 'networking', route53: 'networking', cloudfront: 'networking', apigateway: 'networking', apigatewayv2: 'networking',
  rds: 'database', dynamodb: 'database', docdb: 'database', neptune: 'database', elasticache: 'database', redshift: 'database',
  s3: 'storage', efs: 'storage', fsx: 'storage', backup: 'storage',
};
function familyOf(cfnType: string): string | undefined {
  const def = typeDef(cfnType);
  if (def) return def.family;
  if (NETWORK_EC2.test(cfnType)) return 'networking';
  if (cfnType === 'AWS::EC2::Volume') return 'storage';
  const s = serviceOf(cfnType)?.toLowerCase();
  return s ? SERVICE_FAMILY[s] : undefined;
}
const GLOBAL_SERVICES = new Set(['route53', 'cloudfront', 'iam', 'organizations', 'shield']);
function scopeOf(cfnType: string): string | undefined {
  const def = typeDef(cfnType);
  if (def) return def.scope;
  const s = serviceOf(cfnType)?.toLowerCase();
  if (!s) return undefined;
  if (GLOBAL_SERVICES.has(s)) return 'global';
  if (cfnType === 'AWS::EC2::Subnet') return 'availability-zone';
  if (cfnType === 'AWS::EC2::Instance' || cfnType === 'AWS::RDS::DBInstance') return 'subnet';
  if (cfnType === 'AWS::ElasticLoadBalancingV2::LoadBalancer') return 'vpc';
  return 'region';
}

// ------------------------------------------------------------------ built-in facets
const world = (read: (p: Rec, e: Entity) => FacetValue | undefined) => (e: Entity): FacetValue | undefined => {
  const p = worldProps(e);
  return p ? read(p, e) : undefined;
};

const BUILTIN: readonly FacetDef[] = [
  { key: 'family', label: 'Service family', type: 'string', defaultOp: 'eq', values: ['compute', 'networking', 'database', 'storage', 'group'], read: world((p) => familyOf(String(p['cfnType']))) },
  { key: 'cfnType', short: 'type', label: 'Resource type', type: 'string', defaultOp: 'contains', read: world((p) => str(p['cfnType'])) },
  { key: 'service', label: 'Service', type: 'string', defaultOp: 'eq', read: world((p) => serviceOf(String(p['cfnType']))) },
  { key: 'account', label: 'Account', type: 'string', defaultOp: 'eq', read: world((p) => str(p['account'])) },
  { key: 'region', label: 'Region', type: 'string', defaultOp: 'eq', read: world((p) => str(p['region'])) },
  { key: 'environment', short: 'env', label: 'Environment', type: 'string', defaultOp: 'eq', read: world((p) => str(p['environment']) ?? ownTag(tagsOf(p), 'Environment') ?? ownTag(tagsOf(p), 'env')) },
  { key: 'application', short: 'app', label: 'Application', type: 'string', defaultOp: 'eq', read: world((p) => str(p['application']) ?? ownTag(tagsOf(p), 'Application') ?? ownTag(tagsOf(p), 'app')) },
  { key: 'lifecycle', label: 'Lifecycle', type: 'string', defaultOp: 'eq', values: LIFECYCLES, read: world((p) => str(p['lifecycle'])) },
  { key: 'health', label: 'Health', type: 'string', defaultOp: 'eq', values: HEALTHS, read: world((p) => str(p['health'])) },
  { key: 'monthlyCostUsd', short: 'cost', label: 'Monthly cost (USD)', type: 'number', defaultOp: 'eq', read: world((p) => num(p['monthlyCostUsd'])) },
  { key: 'utilization', short: 'util', label: 'Utilisation (0 to 1)', type: 'number', defaultOp: 'eq', read: world((p) => num(p['utilization'])) },
  { key: 'exposure', label: 'Exposure', type: 'string', defaultOp: 'eq', values: EXPOSURES, read: world((p) => str(p['exposure'])) },
  { key: 'findings', label: 'Open findings', type: 'number', defaultOp: 'eq', read: world((p) => num(p['findings'])) },
  { key: 'operation', label: 'Active operation', type: 'boolean', defaultOp: 'eq', read: world((p) => str(p['operationId']) !== undefined || ACTIVE_LIFECYCLES.has(String(p['lifecycle']))) },
  { key: 'agent', label: 'Agent', type: 'string', defaultOp: 'eq', read: world((p) => str(p['agent'])) },
  { key: 'scope', label: 'Scope', type: 'string', defaultOp: 'eq', values: SCOPES, read: world((p) => scopeOf(String(p['cfnType']))) },
  // Identity facets: available on every entity, with or without WorldProps.
  { key: 'name', label: 'Name', type: 'string', defaultOp: 'contains', read: (e) => str(e.label) ?? e.id },
  { key: 'id', label: 'Resource id', type: 'string', defaultOp: 'contains', read: (e) => str(worldProps(e)?.['resourceId']) ?? e.id },
  { key: 'arn', label: 'ARN', type: 'string', defaultOp: 'contains', read: world((p) => str(p['arn'])) },
];

const registry = new Map<string, FacetDef>(BUILTIN.map((f) => [f.key, f] as const));

/** Add a facet (a domain extension: "team", "data classification"). Returns a function that removes it again. Built-in facets can be replaced, not removed. */
export function registerFacet(def: FacetDef): () => void {
  const prev = registry.get(def.key);
  registry.set(def.key, def);
  return () => {
    if (registry.get(def.key) !== def) return;
    if (prev) registry.set(def.key, prev);
    else registry.delete(def.key);
  };
}

export const listFacets = (): readonly FacetDef[] => [...registry.values()];
export const TAG_PREFIX = 'tag:';

/** The facet a name refers to: a canonical name, a short name, or `tag:<key>`. */
export function resolveFacet(name: string): FacetDef | undefined {
  if (name.startsWith(TAG_PREFIX)) {
    const key = name.slice(TAG_PREFIX.length);
    if (!key) return undefined;
    return { key: name, label: `Tag ${key}`, type: 'string', defaultOp: 'eq', read: world((p) => ownTag(tagsOf(p), key)) };
  }
  const direct = registry.get(name);
  if (direct) return direct;
  const lower = name.toLowerCase();
  for (const f of registry.values()) if (f.key.toLowerCase() === lower || f.short?.toLowerCase() === lower) return f;
  return undefined;
}

/** Names the query language accepts, for the "unknown facet" message. */
export const knownFacetNames = (): string[] => [...[...registry.values()].map((f) => f.short ?? f.key), 'tag:<key>'];

/** Tag keys present in the world, for the Add filter popover. */
export function tagKeys(entities: readonly Entity[]): string[] {
  const out = new Set<string>();
  for (const e of entities) {
    const p = worldProps(e);
    if (p) for (const k of Object.keys(tagsOf(p))) out.add(k);
  }
  return [...out].sort();
}

/** Values of a facet that occur in the world (most frequent first), capped, for suggestions. */
export function facetValues(def: FacetDef, entities: readonly Entity[], limit = 30): string[] {
  const counts = new Map<string, number>();
  for (const e of entities) {
    const v = def.read(e);
    if (v !== undefined) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  }
  const seen = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
  const extra = (def.values ?? []).filter((v) => !counts.has(v));
  return [...seen, ...extra].slice(0, limit);
}

// ------------------------------------------------------------------ comparison
const lc = (v: FacetValue): string => String(v).toLowerCase();
const asNumber = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

function same(actual: FacetValue | undefined, wanted: FacetValue): boolean {
  if (actual === undefined) return lc(wanted) === 'unknown';
  if (typeof actual === 'number') return asNumber(wanted) === actual;
  if (typeof actual === 'boolean') return lc(wanted) === String(actual);
  return lc(actual) === lc(wanted);
}

/** Does `e` satisfy `facet(def, op, value)`? Missing facts never match a comparison and match only `unknown` for equality. */
export function facetMatches(def: FacetDef, e: Entity, op: FacetOp, value: FacetValue | readonly FacetValue[] | undefined): boolean {
  const actual = def.read(e);
  if (op === 'exists') return actual !== undefined && actual !== 'unknown' && actual !== false;
  if (value === undefined) return false;
  if (op === 'in') return (Array.isArray(value) ? (value as readonly FacetValue[]) : [value as FacetValue]).some((w) => same(actual, w));
  const w = Array.isArray(value) ? (value as readonly FacetValue[])[0]! : (value as FacetValue);
  switch (op) {
    case 'eq':
      return same(actual, w);
    case 'contains':
      return actual !== undefined && lc(actual).includes(lc(w));
    default: {
      const a = asNumber(actual);
      const b = asNumber(w);
      if (a === undefined || b === undefined) return false;
      return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
    }
  }
}
