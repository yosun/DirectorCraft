/** Stable ids, observation sources and fixture constants of the AWSCraft domain. */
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
} as const;

export const OP = {
  /** The one capacity write: Reinforce, Scale in and Terminate all submit it (one open capacity job at a time, R-p). */
  setCapacity: 'setCapacity',
  advance: 'advance',
  provisionBucket: 'provisionBucket',
  provisionRds: 'provisionRds',
  configureResource: 'configureResource',
  deleteResource: 'deleteResource',
} as const;

/** Operations that create, change or remove a resource through the provisioning source. */
export const RESOURCE_OPS: ReadonlySet<string> = new Set([OP.provisionBucket, OP.provisionRds, OP.configureResource, OP.deleteResource]);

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

/** The two original EC2 units (control group 1 in the demo). */
export const ORIGINAL_UNITS: readonly string[] = [ID.unit1, ID.unit2];

export const edgeId = (type: string, from: string, to: string): string => `${type}:${from}>${to}`;
