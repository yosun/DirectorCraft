/**
 * Visual identity of a resource type. `assetFor(cfnType)` asks the ontology (`typeDef(cfnType).assetId`) and the asset registry
 * (`src/assets/registry.ts`) and answers how the world draws it:
 *   sprite   a standing object on a ground pad;
 *   boundary a grouping drawn on the ground around its members, with the service emblem inside (Auto Scaling group, target group);
 *   plate    a small flat labelled plate attached next to its parent (listener, launch template). A type with no art at all is also a plate,
 *            carrying its service short name: `placeholder` is true, a clearly marked stand-in.
 * Types that are terrain (Region, VPC, Availability Zone, Subnet) are containers, not bodies.
 */
import { assetById, type FamilyId } from '../assets/registry';
import { typeDef } from '../ontology';
import type { Scope } from '../world/contract';
import { assetPack, type AssetPack } from './pack';
import { activeSpriteOf } from './sprites';
import { isContainerType } from './world';

export type Rep = 'sprite' | 'boundary' | 'plate';

export interface AssetSpec {
  readonly cfnType: string;
  readonly rep: Rep;
  /** Registry row, when the type has one. */
  readonly assetId: string | null;
  readonly family: FamilyId;
  /** No registry artwork for this type: drawn as a neutral plate with the service short name. */
  readonly placeholder: boolean;
  /** Service short name printed on a neutral body or a plate, e.g. "SQS". */
  readonly short: string;
  /** "SQS queue": what a screen reader hears and the floating "+ ..." text says. */
  readonly noun: string;
  readonly scope: Scope | undefined;
  /** The Amazon/AWS service that owns the type: two ends of a relation with different services cross a service boundary. */
  readonly service: string;
  /** Terrain, not a body. */
  readonly container: boolean;
}

const SHORT: Readonly<Record<string, string>> = {
  EC2: 'EC2',
  AutoScaling: 'ASG',
  ElasticLoadBalancingV2: 'ELB',
  ElasticLoadBalancing: 'ELB',
  RDS: 'RDS',
  S3: 'S3',
  Lambda: 'Lambda',
  SQS: 'SQS',
  SNS: 'SNS',
  DynamoDB: 'DynamoDB',
  IAM: 'IAM',
  CloudFront: 'CDN',
  Route53: 'R53',
  CloudWatch: 'CW',
  KMS: 'KMS',
};

/** `AWS::EC2::Instance` -> ["EC2", "Instance"]. Anything else is one segment. */
const segments = (cfnType: string): [string, string] => {
  const p = cfnType.split('::');
  return p.length >= 3 ? [p[1]!, p.slice(2).join('::')] : [cfnType, cfnType];
};
const spaced = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

const cache: Record<AssetPack, Map<string, AssetSpec>> = { industrial: new Map(), original: new Map(), historical: new Map(), 'classic-study': new Map() };

export function assetFor(cfnType: string): AssetSpec {
  const byType = cache[assetPack.get()];
  const hit = byType.get(cfnType);
  if (hit) return hit;
  const def = typeDef(cfnType);
  const row = def?.assetId ? assetById(def.assetId) : undefined;
  const [svc, res] = segments(cfnType);
  const drawn = !!row && row.representation !== 'none' && (row.representation === 'plate' || !!row.historical.image || !!activeSpriteOf(row.id));
  const rep: Rep = drawn ? (row!.representation as Rep) : 'plate';
  const short = SHORT[svc] ?? svc.slice(0, 6);
  const spec: AssetSpec = {
    cfnType,
    rep,
    placeholder: !drawn,
    assetId: row?.id ?? null,
    family: row?.family ?? def?.family ?? 'group',
    short,
    noun: row?.terms.singular ?? (def ? def.name : `${short} ${spaced(res).toLowerCase()}`),
    scope: def?.scope,
    service: def?.service ?? svc,
    container: isContainerType(cfnType),
  };
  byType.set(cfnType, spec);
  return spec;
}

/** The relation that gathers a boundary's members: Auto Scaling group <- member-of instances, target group -> routes-to targets. */
export const BOUNDARY_RELATION: Readonly<Record<string, { readonly type: string; readonly members: 'from' | 'to' }>> = {
  'autoscaling:group': { type: 'member-of', members: 'from' },
  'elb:target-group': { type: 'routes-to', members: 'to' },
};
