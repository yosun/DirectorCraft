/**
 * The sandbox AWS account 123456789012: a believable, fixed inventory of about 110 resources in two regions.
 * Deterministic: no clock, no Math.random. Every number is written down here or derived from a name through `stableHex`.
 *
 * The seeded base (ids in src/ids.ts) is the storefront in us-east-1. It is part of this inventory under its old entity ids
 * (see `entityIdOf`), so a discovery finds it already in the world and only adds what is not there.
 *
 * Sources of the figures: on-demand Linux prices in us-east-1 (hourly price x 730 h), rounded to cents; the rest are plausible round numbers.
 */
import type { Exposure, Health, Lifecycle, ResourceRecord } from './contract';
import { GLOBAL_REGION, ID, LEGACY_RESOURCES, SANDBOX_ACCOUNT_ID, legacyIdOf } from '../ids';
import { awsId, stableHex } from './stable';
import { layoutInventory } from './layout';
import { typeDef } from '../ontology';
import type { StorageClass, StorageCounts } from '../s3Storage';

export { SANDBOX_ACCOUNT_ID };
export const PRIMARY_REGION = 'us-east-1';
export const DR_REGION = 'us-west-2';
export const sandboxRegions: readonly string[] = [PRIMARY_REGION, DR_REGION];

/** Monthly USD for an EC2 instance type (Linux, on demand, us-east-1). A stopped instance keeps only its volume. */
export const INSTANCE_MONTHLY_USD: Readonly<Record<string, number>> = {
  't3.micro': 7.59,
  't3.small': 15.18,
  't3.medium': 30.37,
  't3.large': 60.74,
  'm5.large': 70.08,
  'm5.xlarge': 140.16,
  'm5.2xlarge': 280.32,
  'c5.xlarge': 124.1,
  'c5.2xlarge': 248.2,
  'r5.large': 91.98,
  'r5.xlarge': 183.96,
};
export const STOPPED_INSTANCE_MONTHLY_USD = 8;
/** Monthly USD for an RDS instance class, single AZ, instance only. Multi-AZ doubles it. */
export const DB_MONTHLY_USD: Readonly<Record<string, number>> = {
  'db.t3.micro': 12.41,
  'db.t3.small': 24.82,
  'db.t3.medium': 49.64,
  'db.m5.large': 124.83,
  'db.r5.xlarge': 365,
  'db.r5.2xlarge': 724,
};

const ARN_ELB = (region: string, tail: string) => `arn:aws:elasticloadbalancing:${region}:${SANDBOX_ACCOUNT_ID}:${tail}`;
export const roleArn = (name: string): string => `arn:aws:iam::${SANDBOX_ACCOUNT_ID}:role/${name}`;
export const functionArn = (region: string, name: string): string => `arn:aws:lambda:${region}:${SANDBOX_ACCOUNT_ID}:function:${name}`;

type Rel = readonly [type: string, key: string];
interface Def {
  readonly key: string;
  readonly cfnType: string;
  readonly region: string;
  /** Primary identifier; generated from the key when absent. */
  readonly id?: string;
  readonly name: string;
  readonly env?: string;
  readonly app?: string;
  readonly life?: Lifecycle;
  readonly health?: Health;
  readonly cost?: number;
  readonly util?: number;
  readonly exposure?: Exposure;
  readonly findings?: number;
  readonly config?: Record<string, unknown>;
  readonly objectStorageClasses?: StorageCounts;
  readonly rel?: readonly Rel[];
  readonly tags?: Record<string, string>;
  readonly x?: number;
  readonly y?: number;
}

const T = {
  region: 'AWS::Region',
  az: 'AWS::EC2::AvailabilityZone',
  vpc: 'AWS::EC2::VPC',
  subnet: 'AWS::EC2::Subnet',
  sg: 'AWS::EC2::SecurityGroup',
  instance: 'AWS::EC2::Instance',
  lt: 'AWS::EC2::LaunchTemplate',
  asg: 'AWS::AutoScaling::AutoScalingGroup',
  lambda: 'AWS::Lambda::Function',
  bucket: 'AWS::S3::Bucket',
  db: 'AWS::RDS::DBInstance',
  alb: 'AWS::ElasticLoadBalancingV2::LoadBalancer',
  listener: 'AWS::ElasticLoadBalancingV2::Listener',
  tg: 'AWS::ElasticLoadBalancingV2::TargetGroup',
  zone: 'AWS::Route53::HostedZone',
  record: 'AWS::Route53::RecordSet',
  role: 'AWS::IAM::Role',
  cf: 'AWS::CloudFront::Distribution',
  queue: 'AWS::SQS::Queue',
  table: 'AWS::DynamoDB::Table',
} as const;
export const CFN = T;

const legacy = (id: string): string => LEGACY_RESOURCES[id]!.resourceId;

function build(): readonly Def[] {
  const defs: Def[] = [];
  const add = (d: Def): void => {
    defs.push(d);
  };
  const E = PRIMARY_REGION;
  const W = DR_REGION;
  const AMI = 'ami-0c02fb55956c7d316';

  // ---------------------------------------------------------------- containers: regions, VPCs, zones, subnets
  add({ key: 'region.east', cfnType: T.region, region: E, id: E, name: E, config: { Name: E, primary: true }, life: 'available', health: 'healthy', x: 18.5, y: 0.6 });
  add({ key: 'vpc.east', cfnType: T.vpc, region: E, id: legacy(ID.vpc), name: 'Main VPC', env: 'prod', app: 'storefront', config: { CidrBlock: '10.0.0.0/16' }, rel: [['in', 'region.east']], x: 8, y: 1 });
  add({ key: 'az.east.a', cfnType: T.az, region: E, id: 'us-east-1a', name: 'AZ a', config: { ZoneName: 'us-east-1a' }, rel: [['part-of', 'vpc.east']] });
  add({ key: 'az.east.b', cfnType: T.az, region: E, id: 'us-east-1b', name: 'AZ b', config: { ZoneName: 'us-east-1b' }, rel: [['part-of', 'vpc.east']] });
  const sub = (key: string, region: string, id: string, name: string, az: string, tier: 'public' | 'private', cidr: string, vpc: string, zone: string) =>
    add({ key, cfnType: T.subnet, region, id, name, config: { CidrBlock: cidr, AvailabilityZone: az, MapPublicIpOnLaunch: tier === 'public', tier }, rel: [['part-of', vpc], ['in-zone', zone]] });
  sub('sn.east.a.pub', E, legacy(ID.subnetAPublic), 'Public subnet a', 'us-east-1a', 'public', '10.0.0.0/24', 'vpc.east', 'az.east.a');
  sub('sn.east.a.prv', E, legacy(ID.subnetAPrivate), 'Private subnet a', 'us-east-1a', 'private', '10.0.10.0/24', 'vpc.east', 'az.east.a');
  sub('sn.east.b.pub', E, legacy(ID.subnetBPublic), 'Public subnet b', 'us-east-1b', 'public', '10.0.1.0/24', 'vpc.east', 'az.east.b');
  sub('sn.east.b.prv', E, legacy(ID.subnetBPrivate), 'Private subnet b', 'us-east-1b', 'private', '10.0.11.0/24', 'vpc.east', 'az.east.b');

  add({ key: 'region.west', cfnType: T.region, region: W, id: W, name: W, config: { Name: W, primary: false }, life: 'available', health: 'healthy', x: 42.5, y: 0.6 });
  add({ key: 'vpc.west', cfnType: T.vpc, region: W, id: awsId('vpc', 'dr'), name: 'DR VPC', env: 'prod', app: 'storefront', config: { CidrBlock: '10.1.0.0/16' }, rel: [['in', 'region.west']], x: 32, y: 1 });
  add({ key: 'az.west.a', cfnType: T.az, region: W, id: 'us-west-2a', name: 'AZ a', config: { ZoneName: 'us-west-2a' }, rel: [['part-of', 'vpc.west']] });
  add({ key: 'az.west.b', cfnType: T.az, region: W, id: 'us-west-2b', name: 'AZ b', config: { ZoneName: 'us-west-2b' }, rel: [['part-of', 'vpc.west']] });
  sub('sn.west.a.pub', W, awsId('subnet', 'dr-a-pub'), 'DR public subnet a', 'us-west-2a', 'public', '10.1.0.0/24', 'vpc.west', 'az.west.a');
  sub('sn.west.a.prv', W, awsId('subnet', 'dr-a-prv'), 'DR private subnet a', 'us-west-2a', 'private', '10.1.10.0/24', 'vpc.west', 'az.west.a');
  sub('sn.west.b.pub', W, awsId('subnet', 'dr-b-pub'), 'DR public subnet b', 'us-west-2b', 'public', '10.1.1.0/24', 'vpc.west', 'az.west.b');
  sub('sn.west.b.prv', W, awsId('subnet', 'dr-b-prv'), 'DR private subnet b', 'us-west-2b', 'private', '10.1.11.0/24', 'vpc.west', 'az.west.b');

  // ---------------------------------------------------------------- IAM roles (global)
  const role = (name: string, app: string, env: string) =>
    add({ key: `role.${name}`, cfnType: T.role, region: GLOBAL_REGION, id: name, name, app, env, cost: 0, exposure: 'private', config: { RoleName: name, AssumeRolePolicyDocument: { Version: '2012-10-17' } } });
  role('storefront-lambda-role', 'storefront', 'prod');
  role('analytics-lambda-role', 'analytics', 'prod');
  role('internal-tools-lambda-role', 'internal-tools', 'prod');
  role('storefront-ec2-role', 'storefront', 'prod');
  role('analytics-ec2-role', 'analytics', 'prod');
  role('internal-tools-ec2-role', 'internal-tools', 'prod');
  add({ key: 'role.rds-monitoring-role', cfnType: T.role, region: GLOBAL_REGION, id: 'rds-monitoring-role', name: 'rds-monitoring-role', app: 'storefront', env: 'prod', cost: 0, exposure: 'private', findings: 1, config: { RoleName: 'rds-monitoring-role', Description: 'Allows RDS Enhanced Monitoring; attached policy is broader than needed' } });

  // ---------------------------------------------------------------- security groups
  const sg = (key: string, region: string, vpc: string, name: string, app: string, env: string, desc: string, findings = 0, exposure: Exposure = 'private') =>
    add({ key, cfnType: T.sg, region, id: awsId('sg', key), name, app, env, cost: 0, findings, exposure, config: { GroupName: name, GroupDescription: desc }, rel: [['placed-in', vpc]] });
  sg('sg.alb', E, 'vpc.east', 'storefront-alb-sg', 'storefront', 'prod', 'HTTPS from the internet to the load balancer', 0, 'public');
  sg('sg.web', E, 'vpc.east', 'storefront-web-sg', 'storefront', 'prod', 'Web tier: traffic from the load balancer only');
  sg('sg.db', E, 'vpc.east', 'storefront-db-sg', 'storefront', 'prod', 'Database: PostgreSQL from the web tier only');
  sg('sg.analytics', E, 'vpc.east', 'analytics-sg', 'analytics', 'prod', 'Analytics workers and warehouse access');
  sg('sg.tools', E, 'vpc.east', 'internal-tools-sg', 'internal-tools', 'prod', 'Internal tools; SSH is open to 0.0.0.0/0', 2, 'public');
  sg('sg.dr', W, 'vpc.west', 'storefront-dr-sg', 'storefront', 'prod', 'Disaster recovery web tier');

  // ---------------------------------------------------------------- launch templates and Auto Scaling groups
  const lt = (key: string, region: string, id: string, name: string, app: string, env: string, type: string) =>
    add({ key, cfnType: T.lt, region, id, name, app, env, cost: 0, exposure: 'private', config: { LaunchTemplateName: name, LaunchTemplateData: { InstanceType: type, ImageId: AMI } } });
  lt('lt.storefront', E, legacy(ID.launchTemplate), 'storefront-lt', 'storefront', 'prod', 't3.medium');
  lt('lt.staging', E, awsId('lt', 'staging'), 'storefront-staging-lt', 'storefront', 'staging', 't3.small');
  lt('lt.analytics', E, awsId('lt', 'analytics'), 'analytics-workers-lt', 'analytics', 'prod', 'c5.xlarge');
  lt('lt.tools', E, awsId('lt', 'tools'), 'internal-tools-lt', 'internal-tools', 'prod', 't3.small');
  lt('lt.dr', W, awsId('lt', 'dr'), 'storefront-dr-lt', 'storefront', 'prod', 't3.small');

  const asg = (key: string, id: string, name: string, app: string, env: string, min: number, max: number, desired: number, ltKey: string, subnets: string[], tg?: string) =>
    add({
      key, cfnType: T.asg, region: E, id, name, app, env, cost: 0, exposure: 'private', life: 'available', health: 'healthy',
      config: { AutoScalingGroupName: name, MinSize: min, MaxSize: max, DesiredCapacity: desired },
      rel: [['launched-from', ltKey], ...subnets.map((s): Rel => ['placed-in', s]), ...(tg ? [['registers-with', tg] as Rel] : [])],
    });
  asg('asg.storefront', legacy(ID.asg), 'storefront-asg', 'storefront', 'prod', 1, 4, 2, 'lt.storefront', ['sn.east.a.prv', 'sn.east.b.prv'], 'tg.storefront');
  asg('asg.staging', 'storefront-staging-asg', 'storefront-staging-asg', 'storefront', 'staging', 1, 3, 2, 'lt.staging', ['sn.east.a.prv', 'sn.east.b.prv'], 'tg.staging');
  asg('asg.analytics', 'analytics-workers-asg', 'analytics-workers-asg', 'analytics', 'prod', 2, 6, 4, 'lt.analytics', ['sn.east.a.prv', 'sn.east.b.prv']);
  asg('asg.tools', 'internal-tools-asg', 'internal-tools-asg', 'internal-tools', 'prod', 1, 2, 1, 'lt.tools', ['sn.east.a.prv'], 'tg.tools');

  // ---------------------------------------------------------------- EC2 instances
  interface Inst { key: string; id?: string; name: string; app: string; env: string; type: string; subnet: string; sgKey: string; util: number; asg?: string; life?: Lifecycle; health?: Health; findings?: number; exposure?: Exposure; region?: string }
  const inst = (i: Inst) => {
    const stopped = i.life === 'stopped';
    add({
      key: i.key, cfnType: T.instance, region: i.region ?? E, id: i.id ?? awsId('i', i.key), name: i.name, app: i.app, env: i.env,
      life: i.life ?? 'available', health: i.health ?? (stopped ? 'unknown' : 'healthy'),
      cost: stopped ? STOPPED_INSTANCE_MONTHLY_USD : INSTANCE_MONTHLY_USD[i.type]!, util: i.util, exposure: i.exposure ?? 'private', findings: i.findings ?? 0,
      config: { InstanceType: i.type, ImageId: AMI, AvailabilityZone: `${i.region ?? E}${i.subnet.includes('.b.') ? 'b' : 'a'}`, ...(i.asg ? { AutoScalingGroupName: i.asg } : {}) },
      rel: [['placed-in', i.subnet], ['secured-by', i.sgKey], ...(i.asg ? [['member-of', `asg.${i.asg}`] as Rel] : [])],
    });
  };
  inst({ key: 'i.web1', id: legacy(ID.unit1), name: 'storefront-web-1', app: 'storefront', env: 'prod', type: 't3.medium', subnet: 'sn.east.a.prv', sgKey: 'sg.web', util: 0.46, asg: 'storefront' });
  inst({ key: 'i.web2', id: legacy(ID.unit2), name: 'storefront-web-2', app: 'storefront', env: 'prod', type: 't3.medium', subnet: 'sn.east.b.prv', sgKey: 'sg.web', util: 0.52, asg: 'storefront' });
  inst({ key: 'i.stg1', name: 'storefront-staging-web-1', app: 'storefront', env: 'staging', type: 't3.small', subnet: 'sn.east.a.prv', sgKey: 'sg.web', util: 0.12, asg: 'staging' });
  inst({ key: 'i.stg2', name: 'storefront-staging-web-2', app: 'storefront', env: 'staging', type: 't3.small', subnet: 'sn.east.b.prv', sgKey: 'sg.web', util: 0.18, asg: 'staging' });
  ([['1', 'a', 0.71], ['2', 'b', 0.64], ['3', 'a', 0.83], ['4', 'b', 0.58]] as const).forEach(([n, az, util]) =>
    inst({ key: `i.an${n}`, name: `analytics-worker-${n}`, app: 'analytics', env: 'prod', type: 'c5.xlarge', subnet: `sn.east.${az}.prv`, sgKey: 'sg.analytics', util, asg: 'analytics' }));
  inst({ key: 'i.tools1', name: 'internal-tools-app-1', app: 'internal-tools', env: 'prod', type: 't3.small', subnet: 'sn.east.a.prv', sgKey: 'sg.tools', util: 0.2, asg: 'tools' });
  inst({ key: 'i.bastion', name: 'bastion-prod', app: 'internal-tools', env: 'prod', type: 't3.micro', subnet: 'sn.east.a.pub', sgKey: 'sg.tools', util: 0.02, exposure: 'public', findings: 1 });
  inst({ key: 'i.jenkins', name: 'jenkins-build', app: 'internal-tools', env: 'dev', type: 'm5.large', subnet: 'sn.east.b.prv', sgKey: 'sg.tools', util: 0, life: 'stopped' });
  inst({ key: 'i.dev1', name: 'dev-sandbox-1', app: 'internal-tools', env: 'dev', type: 't3.medium', subnet: 'sn.east.a.prv', sgKey: 'sg.tools', util: 0.02 });
  inst({ key: 'i.dev2', name: 'dev-sandbox-2', app: 'internal-tools', env: 'dev', type: 't3.medium', subnet: 'sn.east.b.prv', sgKey: 'sg.tools', util: 0.03 });
  inst({ key: 'i.dev3', name: 'dev-sandbox-3', app: 'internal-tools', env: 'dev', type: 't3.large', subnet: 'sn.east.a.prv', sgKey: 'sg.tools', util: 0, life: 'stopped' });
  inst({ key: 'i.dev4', name: 'dev-sandbox-4', app: 'internal-tools', env: 'dev', type: 't3.small', subnet: 'sn.east.b.prv', sgKey: 'sg.tools', util: 0.38 });
  inst({ key: 'i.notebook', name: 'analytics-notebook', app: 'analytics', env: 'dev', type: 'm5.xlarge', subnet: 'sn.east.a.prv', sgKey: 'sg.analytics', util: 0.24 });
  inst({ key: 'i.legacy', name: 'legacy-reports', app: 'internal-tools', env: 'prod', type: 't3.medium', subnet: 'sn.east.b.prv', sgKey: 'sg.tools', util: 0.91, life: 'degraded', health: 'critical', findings: 1 });
  inst({ key: 'i.canary', name: 'storefront-canary', app: 'storefront', env: 'staging', type: 't3.small', subnet: 'sn.east.a.prv', sgKey: 'sg.web', util: 0.09 });
  inst({ key: 'i.adhoc', name: 'analytics-adhoc', app: 'analytics', env: 'staging', type: 'r5.large', subnet: 'sn.east.b.prv', sgKey: 'sg.analytics', util: 0.31 });
  inst({ key: 'i.prep', name: 'data-prep-staging', app: 'analytics', env: 'staging', type: 'm5.large', subnet: 'sn.east.a.prv', sgKey: 'sg.analytics', util: 0.22 });
  inst({ key: 'i.dr1', name: 'storefront-dr-web-1', app: 'storefront', env: 'prod', type: 't3.small', subnet: 'sn.west.a.prv', sgKey: 'sg.dr', util: 0, life: 'stopped', region: W });
  inst({ key: 'i.dr2', name: 'storefront-dr-web-2', app: 'storefront', env: 'prod', type: 't3.small', subnet: 'sn.west.b.prv', sgKey: 'sg.dr', util: 0, life: 'stopped', region: W });

  // ---------------------------------------------------------------- load balancing
  const albId = (name: string, region: string) => ARN_ELB(region, `loadbalancer/app/${name}/${stableHex(name, 16)}`);
  const lb = (key: string, region: string, id: string, name: string, app: string, env: string, scheme: 'internet-facing' | 'internal', cost: number, util: number, subnets: string[], sgKey: string, health: Health = 'healthy') =>
    add({
      key, cfnType: T.alb, region, id, name, app, env, cost, util, exposure: scheme === 'internet-facing' ? 'public' : 'internal', health, life: 'available',
      config: { Scheme: scheme, Type: 'application' }, rel: [...subnets.map((s): Rel => ['placed-in', s]), ['secured-by', sgKey]],
    });
  lb('alb.storefront', E, legacy(ID.alb), 'storefront-alb', 'storefront', 'prod', 'internet-facing', 48.3, 0.44, ['sn.east.a.pub', 'sn.east.b.pub'], 'sg.alb');
  lb('alb.staging', E, albId('storefront-staging-alb', E), 'storefront-staging-alb', 'storefront', 'staging', 'internet-facing', 22.6, 0.05, ['sn.east.a.pub', 'sn.east.b.pub'], 'sg.alb');
  lb('alb.tools', E, albId('internal-tools-alb', E), 'internal-tools-alb', 'internal-tools', 'prod', 'internal', 22.6, 0.08, ['sn.east.a.pub', 'sn.east.b.pub'], 'sg.tools');
  lb('alb.dr', W, albId('storefront-dr-alb', W), 'storefront-dr-alb', 'storefront', 'prod', 'internet-facing', 22.6, 0, ['sn.west.a.pub', 'sn.west.b.pub'], 'sg.dr');
  const tg = (key: string, region: string, id: string, name: string, app: string, env: string, _vpc: string, targets: string[], health: Health = 'healthy', findings = 0) =>
    add({ key, cfnType: T.tg, region, id, name, app, env, cost: 0, exposure: 'internal', health, findings, life: 'available', config: { Port: 8080, Protocol: 'HTTP', TargetType: 'instance', HealthCheckPath: '/health' }, rel: targets.map((t): Rel => ['routes-to', t]) });
  tg('tg.storefront', E, legacy(ID.targetGroup), 'Target group', 'storefront', 'prod', 'vpc.east', ['i.web1', 'i.web2']);
  tg('tg.staging', E, ARN_ELB(E, `targetgroup/storefront-staging-tg/${stableHex('stg-tg', 16)}`), 'storefront-staging-tg', 'storefront', 'staging', 'vpc.east', ['i.stg1', 'i.stg2']);
  tg('tg.tools', E, ARN_ELB(E, `targetgroup/internal-tools-tg/${stableHex('tools-tg', 16)}`), 'internal-tools-tg', 'internal-tools', 'prod', 'vpc.east', ['i.tools1', 'i.legacy'], 'warning', 1);
  tg('tg.dr', W, ARN_ELB(W, `targetgroup/storefront-dr-tg/${stableHex('dr-tg', 16)}`), 'storefront-dr-tg', 'storefront', 'prod', 'vpc.west', []);
  const listener = (key: string, region: string, id: string, name: string, app: string, env: string, lbKey: string, tgKey: string, port: number, protocol: string) =>
    add({ key, cfnType: T.listener, region, id, name, app, env, cost: 0, exposure: 'internal', health: 'healthy', life: 'available', config: { Port: port, Protocol: protocol }, rel: [['forwards-to', tgKey]], tags: { lb: lbKey } });
  listener('l.storefront', E, legacy(ID.listener), 'Listener :443', 'storefront', 'prod', 'alb.storefront', 'tg.storefront', 443, 'HTTPS');
  listener('l.staging', E, ARN_ELB(E, `listener/app/storefront-staging-alb/${stableHex('storefront-staging-alb', 16)}/${stableHex('l-stg', 16)}`), 'Staging listener :443', 'storefront', 'staging', 'alb.staging', 'tg.staging', 443, 'HTTPS');
  listener('l.tools', E, ARN_ELB(E, `listener/app/internal-tools-alb/${stableHex('internal-tools-alb', 16)}/${stableHex('l-tools', 16)}`), 'Internal tools listener :80', 'internal-tools', 'prod', 'alb.tools', 'tg.tools', 80, 'HTTP');
  listener('l.dr', W, ARN_ELB(W, `listener/app/storefront-dr-alb/${stableHex('storefront-dr-alb', 16)}/${stableHex('l-dr', 16)}`), 'DR listener :443', 'storefront', 'prod', 'alb.dr', 'tg.dr', 443, 'HTTPS');

  // ---------------------------------------------------------------- data: RDS, S3, SQS, DynamoDB
  const db = (key: string, region: string, id: string, name: string, app: string, env: string, cls: string, multiAz: boolean, storage: number, util: number, cost: number, subnet: string, _sgKey: string, rels: Rel[] = [], health: Health = 'healthy') =>
    add({
      key, cfnType: T.db, region, id, name, app, env, cost, util, exposure: 'private', health, life: 'available',
      config: { Engine: 'postgres', DBInstanceClass: cls, MultiAZ: multiAz, BackupRetentionPeriod: 7, AllocatedStorage: storage }, rel: [['placed-in', subnet], ...rels],
    });
  db('db.storefront', E, legacy(ID.rds), 'storefront-db', 'storefront', 'prod', 'db.m5.large', true, 200, 0.46, 273.3, 'sn.east.b.prv', 'sg.db');
  db('db.analytics', E, 'analytics-warehouse', 'analytics-warehouse', 'analytics', 'prod', 'db.r5.2xlarge', false, 1000, 0.78, 875.4, 'sn.east.a.prv', 'sg.analytics');
  db('db.replica', W, 'storefront-db-replica', 'storefront-db-replica', 'storefront', 'prod', 'db.m5.large', false, 200, 0.31, 140.2, 'sn.west.a.prv', 'sg.dr', [['replica-of', 'db.storefront']]);

  const bucket = (name: string, region: string, app: string, env: string, cost: number, util: number, objectStorageClasses: Partial<Record<StorageClass, number>>, extra: { exposure?: Exposure; findings?: number; versioning?: boolean; triggers?: string[] } = {}) =>
    add({
      key: `s3.${name}`, objectStorageClasses, cfnType: T.bucket, region, id: name, name, app, env, cost, util, exposure: extra.exposure ?? 'private', findings: extra.findings ?? 0, life: 'available', health: 'healthy',
      config: { BucketName: name, VersioningConfiguration: { Status: extra.versioning ? 'Enabled' : 'Suspended' }, BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] } },
      rel: (extra.triggers ?? []).map((f): Rel => ['triggers', `fn.${f}`]),
    });
  bucket('storefront-assets-prod', E, 'storefront', 'prod', 62, 0.34, { STANDARD: 48 }, { exposure: 'public', findings: 1, versioning: true });
  bucket('storefront-uploads-prod', E, 'storefront', 'prod', 28, 0.21, { INTELLIGENT_TIERING: 96 }, { versioning: true, triggers: ['storefront-image-resizer'] });
  bucket('storefront-staging-assets', E, 'storefront', 'staging', 3, 0.04, { STANDARD: 1 });
  bucket('analytics-raw-data', E, 'analytics', 'prod', 180, 0.62, { STANDARD: 90, STANDARD_IA: 20, GLACIER: 10 }, { versioning: true, triggers: ['analytics-ingest'] });
  bucket('analytics-curated', E, 'analytics', 'prod', 95, 0.48, { STANDARD_IA: 32 }, { versioning: true });
  bucket('analytics-athena-results', E, 'analytics', 'prod', 6, 0.09, { GLACIER_IR: 24 });
  bucket('internal-tools-artifacts', E, 'internal-tools', 'prod', 12, 0.15, { GLACIER: 16 });
  bucket('dev-scratch', E, 'internal-tools', 'dev', 0.5, 0, {});
  bucket('storefront-dr-backups', W, 'storefront', 'prod', 41, 0.27, { DEEP_ARCHIVE: 72 }, { versioning: true });

  const queue = (name: string, app: string, env: string, cost: number, util: number, consumer?: string, health: Health = 'healthy') =>
    add({ key: `sqs.${name}`, cfnType: T.queue, region: E, id: name, name, app, env, cost, util, exposure: 'private', health, life: 'available', config: { QueueName: name, VisibilityTimeout: 30 }, rel: consumer ? [['invokes', `fn.${consumer}`]] : [] });
  queue('storefront-orders', 'storefront', 'prod', 2.4, 0.3, 'storefront-order-processor');
  queue('storefront-orders-dlq', 'storefront', 'prod', 0.4, 0.05, 'storefront-email-sender', 'warning');
  queue('internal-tools-notifications', 'internal-tools', 'prod', 0.6, 0.1, 'internal-tools-slack-notifier');
  queue('analytics-ingest-queue', 'analytics', 'prod', 3.1, 0.42);
  const table = (name: string, app: string, env: string, cost: number, util: number, consumer?: string) =>
    add({ key: `ddb.${name}`, cfnType: T.table, region: E, id: name, name, app, env, cost, util, exposure: 'private', health: 'healthy', life: 'available', config: { TableName: name, BillingMode: 'PAY_PER_REQUEST' }, rel: consumer ? [['invokes', `fn.${consumer}`]] : [] });
  table('storefront-carts', 'storefront', 'prod', 58, 0.36, 'storefront-cart-sync');
  table('storefront-sessions', 'storefront', 'prod', 24, 0.22);
  table('analytics-events', 'analytics', 'prod', 142, 0.57);
  table('internal-tools-config', 'internal-tools', 'prod', 1.2, 0.02);

  // ---------------------------------------------------------------- Lambda functions
  interface Fn { name: string; app: string; env: string; runtime: string; mem: number; timeout: number; role: string; cost: number; util: number; vpc?: string[]; sg?: string; reads?: string[]; writes?: string[]; life?: Lifecycle; health?: Health; findings?: number; region?: string; description?: string }
  const fn = (f: Fn) => {
    const region = f.region ?? E;
    const missing = f.life === 'failed';
    add({
      key: `fn.${f.name}`, cfnType: T.lambda, region, id: f.name, name: f.name, app: f.app, env: f.env, cost: f.cost, util: f.util, exposure: 'private',
      life: f.life ?? 'available', health: f.health ?? (missing ? 'critical' : 'healthy'), findings: f.findings ?? 0,
      config: {
        FunctionName: f.name, Runtime: f.runtime, Handler: 'index.handler', MemorySize: f.mem, Timeout: f.timeout, Role: roleArn(missing ? 'dev-webhook-role' : f.role), Description: f.description ?? `${f.name} (${f.app})`,
        Environment: { Variables: { STAGE: f.env, APP: f.app } },
        ...(f.vpc ? { VpcConfig: { SubnetIds: f.vpc, SecurityGroupIds: [f.sg ?? ''] } } : {}),
        ...(missing ? { StateReason: 'The role defined for the function cannot be assumed by Lambda.' } : {}),
      },
      rel: [
        ...(missing ? [] : [['assumes', `role.${f.role}`] as Rel]),
        ...(f.vpc ? f.vpc.map((s): Rel => ['attached-to', s]) : []),
        ...(f.vpc && f.sg ? [['secured-by', f.sg] as Rel] : []),
        ...(f.reads ?? []).map((r): Rel => ['reads-from', r]),
        ...(f.writes ?? []).map((r): Rel => ['writes-to', r]),
      ],
    });
  };
  fn({ name: 'storefront-image-resizer', app: 'storefront', env: 'prod', runtime: 'nodejs20.x', mem: 1024, timeout: 30, role: 'storefront-lambda-role', cost: 4.2, util: 0.18, reads: ['s3.storefront-uploads-prod'], writes: ['s3.storefront-assets-prod'] });
  fn({ name: 'storefront-order-processor', app: 'storefront', env: 'prod', runtime: 'python3.12', mem: 512, timeout: 60, role: 'storefront-lambda-role', cost: 38.5, util: 0.42, vpc: ['sn.east.a.prv', 'sn.east.b.prv'], sg: 'sg.web', writes: ['db.storefront', 'ddb.storefront-carts'] });
  fn({ name: 'storefront-cart-sync', app: 'storefront', env: 'prod', runtime: 'nodejs20.x', mem: 256, timeout: 15, role: 'storefront-lambda-role', cost: 9.7, util: 0.27, reads: ['ddb.storefront-carts'], writes: ['ddb.storefront-sessions'] });
  fn({ name: 'storefront-email-sender', app: 'storefront', env: 'prod', runtime: 'python3.12', mem: 256, timeout: 30, role: 'storefront-lambda-role', cost: 1.9, util: 0.06 });
  fn({ name: 'analytics-ingest', app: 'analytics', env: 'prod', runtime: 'python3.12', mem: 1024, timeout: 120, role: 'analytics-lambda-role', cost: 27.4, util: 0.55, reads: ['s3.analytics-raw-data'], writes: ['s3.analytics-curated', 'ddb.analytics-events'] });
  fn({ name: 'analytics-etl-nightly', app: 'analytics', env: 'prod', runtime: 'python3.12', mem: 3008, timeout: 900, role: 'analytics-lambda-role', cost: 64.8, util: 0.88, vpc: ['sn.east.a.prv', 'sn.east.b.prv'], sg: 'sg.analytics', reads: ['db.analytics'], writes: ['s3.analytics-curated'], health: 'critical', description: 'Nightly ETL: timing out since the last deploy' });
  fn({ name: 'analytics-report-gen', app: 'analytics', env: 'prod', runtime: 'nodejs20.x', mem: 512, timeout: 60, role: 'analytics-lambda-role', cost: 7.3, util: 0.14, reads: ['s3.analytics-curated'], writes: ['s3.analytics-athena-results'] });
  fn({ name: 'internal-tools-slack-notifier', app: 'internal-tools', env: 'prod', runtime: 'nodejs20.x', mem: 128, timeout: 10, role: 'internal-tools-lambda-role', cost: 0.6, util: 0.04 });
  fn({ name: 'internal-tools-cost-report', app: 'internal-tools', env: 'prod', runtime: 'python3.12', mem: 256, timeout: 120, role: 'internal-tools-lambda-role', cost: 1.1, util: 0.03, writes: ['s3.internal-tools-artifacts'] });
  fn({ name: 'internal-tools-config-loader', app: 'internal-tools', env: 'prod', runtime: 'nodejs20.x', mem: 128, timeout: 5, role: 'internal-tools-lambda-role', cost: 0.3, util: 0.02, reads: ['ddb.internal-tools-config'] });
  fn({ name: 'dev-legacy-webhook', app: 'internal-tools', env: 'dev', runtime: 'nodejs16.x', mem: 128, timeout: 10, role: 'internal-tools-lambda-role', cost: 0, util: 0, life: 'failed', findings: 1, description: 'Uses a runtime AWS no longer supports' });
  fn({ name: 'storefront-dr-failover', app: 'storefront', env: 'prod', runtime: 'python3.12', mem: 256, timeout: 60, role: 'storefront-lambda-role', cost: 0.8, util: 0.01, region: W, writes: ['s3.storefront-dr-backups'] });

  // ---------------------------------------------------------------- global: Route 53, CloudFront
  add({ key: 'cf.storefront', cfnType: T.cf, region: GLOBAL_REGION, id: 'E2STOREFRONT0A1', name: 'storefront-cdn', app: 'storefront', env: 'prod', cost: 71, util: 0.4, exposure: 'public', life: 'available', health: 'healthy', config: { DistributionConfig: { Enabled: true, Aliases: ['cdn.example.test'] } }, rel: [['routes-to', 'alb.storefront'], ['routes-to', 's3.storefront-assets-prod']] });
  add({ key: 'zone.example', cfnType: T.zone, region: GLOBAL_REGION, id: 'Z0123456789EXAMPLE', name: 'example.test', app: 'storefront', env: 'prod', cost: 0.5, exposure: 'public', life: 'available', health: 'healthy', config: { Name: 'example.test.' } });
  const record = (key: string, id: string, target: string, app: string, env: string) =>
    add({ key, cfnType: T.record, region: GLOBAL_REGION, id, name: id, app, env, cost: 0.4, exposure: 'public', life: 'available', health: 'healthy', config: { Name: id, Type: 'A', AliasTarget: { DNSName: target } }, rel: [['alias-of', target]] });
  record('r53.www', legacy(ID.alias), 'alb.storefront', 'storefront', 'prod');
  record('r53.api', 'api.example.test', 'alb.storefront', 'storefront', 'prod');
  record('r53.cdn', 'cdn.example.test', 'cf.storefront', 'storefront', 'prod');
  record('r53.tools', 'tools.example.test', 'alb.tools', 'internal-tools', 'prod');
  return defs;
}

/** ARN of the types whose primary identifier is not one. */
function arnOf(d: Def, id: string): string | undefined {
  switch (d.cfnType) {
    case T.role:
      return roleArn(id);
    case T.lambda:
      return functionArn(d.region, id);
    case T.bucket:
      return `arn:aws:s3:::${id}`;
    case T.queue:
      return `arn:aws:sqs:${d.region}:${SANDBOX_ACCOUNT_ID}:${id}`;
    case T.table:
      return `arn:aws:dynamodb:${d.region}:${SANDBOX_ACCOUNT_ID}:table/${id}`;
    case T.instance:
      return `arn:aws:ec2:${d.region}:${SANDBOX_ACCOUNT_ID}:instance/${id}`;
    case T.db:
      return `arn:aws:rds:${d.region}:${SANDBOX_ACCOUNT_ID}:db:${id}`;
    default:
      return undefined;
  }
}

/** Listener -> load balancer is a containment the ontology expresses as `has-listener` from the load balancer. Added from the listener's tag. */
function toRecords(defs: readonly Def[]): ResourceRecord[] {
  const idOf = new Map<string, string>();
  for (const d of defs) idOf.set(d.key, d.id ?? awsId('res', d.key));
  const typeOf = new Map(defs.map((d) => [d.key, d.cfnType]));
  const out: ResourceRecord[] = defs.map((d): ResourceRecord => {
    const tags: Record<string, string> = { Name: d.name, ...(d.env ? { Environment: d.env } : {}), ...(d.app ? { Application: d.app } : {}) };
    const regionKey = d.region === DR_REGION ? 'region.west' : 'region.east';
    // Regional services (S3, SQS, DynamoDB, Lambda, launch templates) are in their region, as the first palette's bucket always was.
    const inRegion: Rel[] = typeDef(d.cfnType)?.scope === 'region' && !typeDef(d.cfnType)?.pseudo ? [['in', regionKey]] : [];
    const rels = [...(d.rel ?? []), ...inRegion].map(([type, key]) => ({ type, to: idOf.get(key) ?? key, ...(typeOf.get(key) ? { toCfnType: typeOf.get(key)! } : {}) }));
    return {
      cfnType: d.cfnType,
      account: SANDBOX_ACCOUNT_ID,
      region: d.region,
      resourceId: idOf.get(d.key)!,
      name: d.name,
      ...(arnOf(d, idOf.get(d.key)!) ? { arn: arnOf(d, idOf.get(d.key)!)! } : {}),
      lifecycle: d.life ?? 'available',
      health: d.health ?? 'healthy',
      tags,
      config: d.config ?? {},
      ...(d.objectStorageClasses ? { objectStorageClasses: d.objectStorageClasses } : {}),
      ...(d.cost !== undefined ? { monthlyCostUsd: d.cost } : {}),
      ...(d.util !== undefined ? { utilization: d.util } : {}),
      exposure: d.exposure ?? 'private',
      findings: d.findings ?? 0,
      relations: rels,
      ...(d.x !== undefined ? { x: d.x } : {}),
      ...(d.y !== undefined ? { y: d.y } : {}),
    };
  }).map((r) => {
    // The seeded base keeps the place it always had.
    const seed = LEGACY_RESOURCES[legacyIdOf(r) ?? ''];
    return seed?.x !== undefined && seed.y !== undefined ? { ...r, x: seed.x, y: seed.y } : r;
  });
  // has-listener: load balancer -> its listeners (the listener names its load balancer in a private tag, removed here).
  const byKey = new Map(defs.map((d, i) => [d.key, i]));
  for (const d of defs) {
    const lbKey = d.tags?.['lb'];
    if (!lbKey) continue;
    const li = byKey.get(lbKey)!;
    out[li] = { ...out[li]!, relations: [...out[li]!.relations, { type: 'has-listener', to: idOf.get(d.key)!, toCfnType: T.listener }] };
  }
  return out;
}

let cached: readonly ResourceRecord[] | undefined;
/**
 * The inventory in a stable order, each record carrying its layout position (`x`, `y`) and, for containers, `config.rect`.
 * Frozen: a caller that wants to change a record copies it.
 */
export function sandboxInventory(): readonly ResourceRecord[] {
  if (!cached) {
    const base = toRecords(build());
    const lay = layoutInventory(base);
    cached = Object.freeze(base.map((r) => lay.apply(r)));
  }
  return cached;
}
