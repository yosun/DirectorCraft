/** Stable ids, observation sources and fixture constants of the AWSCraft domain. */
import { resourceEntityId } from './world/contract';

export const DOMAIN = 'aws';

/** Unit weight is 1; the fleet maximum is 4 (spec: AWSCraft architecture fixture). */
export const UNIT_WEIGHT = 1;
export const FLEET_MAX = 4;
export const GRANT_CAPACITY_WRITE = 'aws:capacity:write';

/**
 * Adapter / observation source ids. Fleet desired size, in-service membership and target health are INDEPENDENT sources
 * (each keeps its own monotonic seq); `SIM` is the adapter that receives jobs. The three observers never receive jobs.
 */
export const SRC = {
  sim: 'aws-sim',
  /** Stage 2: discovery, reconciliation, lifecycle and every other world observation. One source, one monotonic seq. */
  discovery: 'aws-sim-discovery',
  /** Stage 2: the adapter that receives world jobs (create, update, delete, start, stop, invoke, connect). Its observations come from `discovery`. */
  world: 'aws-sim-world',
  fleet: 'aws-sim-fleet',
  membership: 'aws-sim-membership',
  health: 'aws-sim-health',
  provision: 'aws-sim-provision',
} as const;

export const KIND = {
  desired: 'fleet.desired',
  membership: 'fleet.membership',
  health: 'target.health',
  bucket: 'bucket.provisioned',
  rds: 'rds.provisioned',
  configured: 'resource.configured',
  deleted: 'resource.deleted',
  // Stage 2 (world layer). `configured` and `deleted` above are shared with the legacy payloads, which the same projectors still accept (R-o).
  discovered: 'resource.discovered',
  reconciled: 'resource.reconciled',
  lifecycle: 'resource.lifecycle',
  created: 'resource.created',
  invoked: 'resource.invoked',
  objectReclassified: 's3.object-reclassified',
  connected: 'resource.connected',
} as const;

export const OP = {
  /** The one capacity write: Set desired capacity and Terminate instance (and the legacy Reinforce and Scale in) all submit it (one open capacity job at a time, R-p). */
  setCapacity: 'setCapacity',
  advance: 'advance',
  provisionBucket: 'provisionBucket',
  provisionRds: 'provisionRds',
  configureResource: 'configureResource',
  deleteResource: 'deleteResource',
  /** Stage 2 world jobs, all received by SRC.world. */
  discover: 'discover',
  world: 'world',
} as const;

/** Operations that create, change or remove a resource through the provisioning source. */
export const RESOURCE_OPS: ReadonlySet<string> = new Set([OP.provisionBucket, OP.provisionRds, OP.configureResource, OP.deleteResource]);
/** Operations of the world adapter (SRC.world). */
export const WORLD_OPS: ReadonlySet<string> = new Set([OP.discover, OP.world]);

export const ARCH = {
  region: 'region',
  vpc: 'vpc',
  zone: 'availability-zone',
  subnet: 'subnet',
  alias: 'route53-alias',
  alb: 'alb',
  listener: 'listener',
  targetGroup: 'target-group',
  unit: 'ec2-unit',
  rds: 'rds-instance',
  asg: 'asg',
  launchTemplate: 'launch-template',
  bucket: 's3-bucket',
  distribution: 'cloudfront-distribution',
  /** Drawn by the renderer when present; no creation capability yet. */
  lambda: 'lambda-function',
} as const;

export const ID = {
  region: 'region-us-east-1',
  vpc: 'vpc-main',
  zoneA: 'az-a',
  zoneB: 'az-b',
  subnetAPublic: 'subnet-a-public',
  subnetAPrivate: 'subnet-a-private',
  subnetBPublic: 'subnet-b-public',
  subnetBPrivate: 'subnet-b-private',
  alias: 'route53-alias',
  alb: 'alb-gate',
  listener: 'alb-listener',
  targetGroup: 'target-group',
  unit1: 'ec2-1',
  unit2: 'ec2-2',
  rds: 'rds-storehouse',
  asg: 'asg-barracks',
  launchTemplate: 'launch-template',
} as const;

/** The two original EC2 instances (control group 1 in the demo). */
export const ORIGINAL_UNITS: readonly string[] = [ID.unit1, ID.unit2];

export const edgeId = (type: string, from: string, to: string): string => `${type}:${from}>${to}`;

// ------------------------------------------------------------------ the sandbox account and the seeded base (stage 2)
export const SANDBOX_ACCOUNT_ID = '123456789012';
/** Value of `props.region` for a global service (Route 53, CloudFront, IAM). */
export const GLOBAL_REGION = 'global';

/** Identity of a seeded base entity as the sandbox account knows it. The entity keeps its old id, so journals, e2e and the demo flow hold (R-o). */
export interface LegacyResource {
  readonly cfnType: string;
  readonly region: string;
  readonly resourceId: string;
  /** The label of the seeded entity and the `name` of its record. */
  readonly name: string;
  /** Where the seeded entity stands (tile units); containers other than the region and the VPC have none. */
  readonly x?: number;
  readonly y?: number;
}
const EAST = 'us-east-1';
const ALB_SUFFIX = 'app/storefront-alb/50dc6c495c0c9188';
export const LEGACY_RESOURCES: Readonly<Record<string, LegacyResource>> = {
  [ID.region]: { cfnType: 'AWS::Region', region: EAST, resourceId: EAST, name: EAST, x: 18.5, y: 0.6 },
  [ID.vpc]: { cfnType: 'AWS::EC2::VPC', region: EAST, resourceId: 'vpc-0a11b22c33d44e551', name: 'Main VPC', x: 8, y: 1 },
  [ID.zoneA]: { cfnType: 'AWS::EC2::AvailabilityZone', region: EAST, resourceId: 'us-east-1a', name: 'AZ a' },
  [ID.zoneB]: { cfnType: 'AWS::EC2::AvailabilityZone', region: EAST, resourceId: 'us-east-1b', name: 'AZ b' },
  [ID.subnetAPublic]: { cfnType: 'AWS::EC2::Subnet', region: EAST, resourceId: 'subnet-0a1000000000a0001', name: 'Public subnet a' },
  [ID.subnetAPrivate]: { cfnType: 'AWS::EC2::Subnet', region: EAST, resourceId: 'subnet-0a1000000000a0002', name: 'Private subnet a' },
  [ID.subnetBPublic]: { cfnType: 'AWS::EC2::Subnet', region: EAST, resourceId: 'subnet-0a1000000000b0001', name: 'Public subnet b' },
  [ID.subnetBPrivate]: { cfnType: 'AWS::EC2::Subnet', region: EAST, resourceId: 'subnet-0a1000000000b0002', name: 'Private subnet b' },
  [ID.alias]: { cfnType: 'AWS::Route53::RecordSet', region: GLOBAL_REGION, resourceId: 'www.example.test', name: 'www.example.test', x: 1, y: 6 },
  [ID.alb]: { cfnType: 'AWS::ElasticLoadBalancingV2::LoadBalancer', region: EAST, resourceId: `arn:aws:elasticloadbalancing:${EAST}:${SANDBOX_ACCOUNT_ID}:loadbalancer/${ALB_SUFFIX}`, name: 'storefront-alb', x: 4, y: 6 },
  [ID.listener]: { cfnType: 'AWS::ElasticLoadBalancingV2::Listener', region: EAST, resourceId: `arn:aws:elasticloadbalancing:${EAST}:${SANDBOX_ACCOUNT_ID}:listener/${ALB_SUFFIX}/f2f7dc8efc522ab2`, name: 'Listener :443', x: 5.2, y: 3.5 },
  [ID.targetGroup]: { cfnType: 'AWS::ElasticLoadBalancingV2::TargetGroup', region: EAST, resourceId: `arn:aws:elasticloadbalancing:${EAST}:${SANDBOX_ACCOUNT_ID}:targetgroup/storefront-tg/73e2d6bc24d8a067`, name: 'Target group', x: 6.3, y: 6 },
  [ID.unit1]: { cfnType: 'AWS::EC2::Instance', region: EAST, resourceId: 'i-0a1f3c5d7e9b20401', name: 'storefront-web-1', x: 9, y: 3.5 },
  [ID.unit2]: { cfnType: 'AWS::EC2::Instance', region: EAST, resourceId: 'i-0b2e4d6f8a1c30402', name: 'storefront-web-2', x: 9, y: 8.5 },
  [ID.rds]: { cfnType: 'AWS::RDS::DBInstance', region: EAST, resourceId: 'storefront-db', name: 'storefront-db', x: 12.5, y: 8.5 },
  [ID.asg]: { cfnType: 'AWS::AutoScaling::AutoScalingGroup', region: EAST, resourceId: 'storefront-asg', name: 'storefront-asg', x: 12, y: 3.5 },
  [ID.launchTemplate]: { cfnType: 'AWS::EC2::LaunchTemplate', region: EAST, resourceId: 'lt-0123456789abcdef0', name: 'storefront-lt', x: 12, y: 2 },
};
const LEGACY_BY_KEY: ReadonlyMap<string, string> = new Map(Object.entries(LEGACY_RESOURCES).map(([id, r]) => [`${r.cfnType}|${r.region}|${r.resourceId}`, id]));

/** The entity id of a resource of the sandbox account: the old id for a seeded base resource, `resourceEntityId` for everything else. */
export function entityIdOf(r: { cfnType: string; account: string; region: string; resourceId: string }): string {
  return (r.account === SANDBOX_ACCOUNT_ID ? LEGACY_BY_KEY.get(`${r.cfnType}|${r.region}|${r.resourceId}`) : undefined) ?? resourceEntityId(r.account, r.region, r.cfnType, r.resourceId);
}
/** The legacy entity id of a resource, or undefined when it is not part of the seeded base. */
export const legacyIdOf = (r: { cfnType: string; account: string; region: string; resourceId: string }): string | undefined => {
  const id = entityIdOf(r);
  return id in LEGACY_RESOURCES ? id : undefined;
};
