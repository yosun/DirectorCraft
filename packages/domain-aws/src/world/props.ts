/** Entity props of a resource record, and the part of them a later discovery may change (drift). Pure. */
import type { Entity } from '@directorcraft/core';
import { ID, entityIdOf } from '../ids';
import { typeDef } from '../ontology';
import type { ResourceRecord } from './contract';

type Props = Record<string, unknown>;

/** Canonical JSON (sorted keys) for comparing two prop values. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Props)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
export const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

const letterOf = (s: string): string => (s.endsWith('b') ? 'b' : 'a');

/** Props that mirror a CloudFormation property at the top level because older code reads them there (ASG limits, S3 and RDS edits). */
export const MIRRORS: Readonly<Record<string, string>> = { MinSize: 'min', MaxSize: 'max', MultiAZ: 'multiAz', BackupRetentionPeriod: 'backupRetentionDays', DBInstanceClass: 'instanceClass' };

/** The environment and application a record belongs to, from its tags. */
export const environmentOf = (tags: Readonly<Record<string, string>>): string | undefined => tags['Environment'] ?? tags['env'];
export const applicationOf = (tags: Readonly<Record<string, string>>): string | undefined => tags['Application'] ?? tags['app'];

/** The facts about a record that come from the account and can change from one discovery to the next. */
export function accountProps(rec: ResourceRecord): Props {
  const env = environmentOf(rec.tags);
  const app = applicationOf(rec.tags);
  return {
    cfnType: rec.cfnType,
    account: rec.account,
    region: rec.region,
    resourceId: rec.resourceId,
    ...(rec.arn ? { arn: rec.arn } : {}),
    lifecycle: rec.lifecycle,
    health: rec.health,
    ...(env ? { environment: env } : {}),
    ...(app ? { application: app } : {}),
    tags: rec.tags,
    ...(rec.monthlyCostUsd !== undefined ? { monthlyCostUsd: rec.monthlyCostUsd } : {}),
    ...(rec.utilization !== undefined ? { utilization: rec.utilization } : {}),
    exposure: rec.exposure,
    findings: rec.findings,
    config: rec.config,
    ...(rec.objectStorageClasses ? { objectStorageClasses: rec.objectStorageClasses } : {}),
    relations: rec.relations,
  };
}

/** Props of a new entity: the account facts, the descriptive props the inspector shows, and the top-level mirrors older code reads. */
export function newEntityProps(rec: ResourceRecord, origin: 'discovered' | 'created', at: { x?: number | undefined; y?: number | undefined }): Props {
  const def = typeDef(rec.cfnType);
  const cfg = rec.config as Props;
  const props: Props = {
    service: def?.service ?? rec.cfnType.split('::')[1] ?? rec.cfnType,
    resourceType: def?.name ?? rec.cfnType.split('::').at(-1) ?? rec.cfnType,
    parentService: def?.service ?? rec.cfnType.split('::')[1] ?? rec.cfnType,
    name: rec.name,
    ...accountProps(rec),
    origin,
    ...(at.x !== undefined && at.y !== undefined ? { x: at.x, y: at.y } : {}),
  };
  if (cfg['rect']) props['rect'] = cfg['rect'];
  for (const [cfn, top] of Object.entries(MIRRORS)) if (cfg[cfn] !== undefined) props[top] = cfg[cfn];
  switch (rec.cfnType) {
    case 'AWS::EC2::Subnet': {
      props['tier'] = cfg['tier'] ?? (cfg['MapPublicIpOnLaunch'] ? 'public' : 'private');
      if (cfg['CidrBlock']) props['cidr'] = cfg['CidrBlock'];
      break;
    }
    case 'AWS::EC2::VPC':
      if (cfg['CidrBlock']) props['cidr'] = cfg['CidrBlock'];
      break;
    case 'AWS::EC2::Instance': {
      const sn = rec.relations.find((r) => r.type === 'placed-in');
      if (sn) props['subnet'] = entityIdOf({ cfnType: 'AWS::EC2::Subnet', account: rec.account, region: rec.region, resourceId: sn.to });
      props['az'] = letterOf(String(cfg['AvailabilityZone'] ?? 'a'));
      props['weight'] = 1;
      break;
    }
    case 'AWS::AutoScaling::AutoScalingGroup':
      props['unitWeight'] = 1;
      break;
    default:
  }
  return props;
}

/** Keys a later discovery may change on an existing entity. Position, label and the descriptive props are never part of drift. */
const DRIFT_KEYS = ['arn', 'lifecycle', 'health', 'environment', 'application', 'tags', 'monthlyCostUsd', 'utilization', 'exposure', 'findings', 'config', 'relations', 'objectStorageClasses'] as const;
/** Keys a resource keeps from the session once an operation has changed it: the sandbox account is a seed, so what the session did wins. */
const SESSION_WINS: ReadonlySet<string> = new Set(['arn', 'lifecycle', 'health', 'config', 'relations']);

/** Only what differs between the entity and the record. Nothing when the entity is already as the record says. */
export function driftOf(ent: Pick<Entity, 'props'>, rec: ResourceRecord): Props {
  const next = accountProps(rec);
  const out: Props = {};
  const modified = ent.props['modified'] === true;
  for (const k of DRIFT_KEYS) {
    if (modified && SESSION_WINS.has(k)) continue;
    if (k === 'objectStorageClasses' && ent.props.objectInventoryModified === true) continue;
    if (k in next ? !same(next[k], ent.props[k]) : ent.props[k] !== undefined) out[k] = next[k] ?? null;
  }
  // The seeded base keeps its own descriptive props; an entity that never had the account props gains them all.
  for (const k of ['cfnType', 'account', 'region', 'resourceId'] as const) if (ent.props[k] !== next[k]) out[k] = next[k];
  const cfg = rec.config as Props;
  if (cfg['rect'] && !same(cfg['rect'], ent.props['rect']) && ent.props['rect'] === undefined) out['rect'] = cfg['rect'];
  if (ent.props['origin'] === undefined) out['origin'] = 'discovered';
  return out;
}

/** Is `id` the seeded Auto Scaling group? Old job inputs without an `asg` field mean it. */
export const isBaseAsg = (id: string): boolean => id === ID.asg;
