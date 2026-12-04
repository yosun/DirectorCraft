import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ARCH } from '../ids';
import { SCOPES, SUPPORT_LEVELS } from '../world/contract';
import { AWS_ASSETS, FAMILIES } from '../assets/registry';
import { RESOURCE_TYPES, containersOf, listRequiresOf, ontologyTypeOf, opDef, permissionsFor, relationsOf, supportOf, typeDef, typesByScope } from './index';

const ids = new Set(AWS_ASSETS.map((a) => a.id));
const types = new Set(RESOURCE_TYPES.map((t) => t.cfnType));

describe('resource ontology', () => {
  it('has unique types, each with a registry asset or an explicit null', () => {
    expect(types.size).toBe(RESOURCE_TYPES.length);
    for (const t of RESOURCE_TYPES) if (t.assetId !== null) expect(ids.has(t.assetId), `${t.cfnType} names asset ${t.assetId}`).toBe(true);
  });
  it('only names containers and relation targets that exist in the ontology', () => {
    for (const t of RESOURCE_TYPES) {
      for (const c of t.containers) expect(types.has(c), `${t.cfnType} container ${c}`).toBe(true);
      for (const r of t.relations) for (const to of r.to) expect(types.has(to), `${t.cfnType} -> ${to}`).toBe(true);
    }
  });
  it('keeps regional services out of the VPC and global services outside every region', () => {
    expect(typeDef('AWS::S3::Bucket')).toMatchObject({ scope: 'region', containers: ['AWS::Region'] });
    expect(typeDef('AWS::Lambda::Function')?.scope).toBe('region');
    for (const t of ['AWS::Route53::HostedZone', 'AWS::CloudFront::Distribution', 'AWS::IAM::Role']) expect(typeDef(t)?.scope).toBe('global');
    expect(typeDef('AWS::EC2::Instance')).toMatchObject({ scope: 'subnet', containers: ['AWS::EC2::Subnet'] });
    expect(typeDef('AWS::Region')).toMatchObject({ pseudo: true, scope: 'region', containers: [] });
    expect(typesByScope('global').length).toBeGreaterThan(2);
    for (const t of RESOURCE_TYPES) expect(SCOPES).toContain(t.scope);
    expect(containersOf('nope')).toEqual([]);
  });
  it('gives every operation a support level, a label and IAM permissions; destructive operations are marked', () => {
    for (const t of RESOURCE_TYPES)
      for (const o of t.operations) {
        expect(SUPPORT_LEVELS, `${t.cfnType}/${o.id}`).toContain(o.support);
        expect(o.permissions.length, `${t.cfnType}/${o.id} permissions`).toBeGreaterThan(0);
        expect(o.label.length).toBeGreaterThan(0);
        if (o.support === 'unsupported' || o.support === 'read-only') expect(o.note, `${t.cfnType}/${o.id} needs a reason`).toBeTruthy();
        if (o.id === 'delete' || o.id === 'terminate-instance') expect(o.destructive, `${t.cfnType}/${o.id}`).toBe(true);
        if (o.destructive) expect(o.reversible, `${t.cfnType}/${o.id} destructive and reversible`).toBe(false);
      }
  });
  it('uses valid IAM actions: Cloud Control is `cloudformation:` (its API namespace is `cloudcontrol`)', () => {
    const CLOUD_CONTROL_ACTIONS = ['CreateResource', 'UpdateResource', 'DeleteResource', 'GetResource', 'ListResources', 'GetResourceRequestStatus', 'CancelResourceRequest'].map((a) => `cloudformation:${a}`);
    for (const t of RESOURCE_TYPES)
      for (const o of t.operations)
        for (const p of o.permissions) {
          expect(p, `${t.cfnType}/${o.id}`).toMatch(/^[a-z0-9-]+:[A-Za-z*]+$/);
          expect(p.startsWith('cloudcontrol:'), `${t.cfnType}/${o.id} has the API namespace ${p} as an IAM action`).toBe(false);
          if (p.startsWith('cloudformation:')) expect(CLOUD_CONTROL_ACTIONS, `${t.cfnType}/${o.id}`).toContain(p);
        }
    expect(permissionsFor('AWS::S3::Bucket', 'create')).toEqual(expect.arrayContaining(['cloudformation:CreateResource', 'cloudformation:GetResourceRequestStatus']));
    expect(permissionsFor('AWS::S3::Bucket', 'delete')).toContain('cloudformation:DeleteResource');
    expect(permissionsFor('AWS::ElasticLoadBalancingV2::TargetGroup', 'register-targets')).toContain('cloudformation:UpdateResource');
  });
  it('set-desired-capacity is the direct Auto Scaling call, not a Cloud Control update', () => {
    expect(opDef('AWS::AutoScaling::AutoScalingGroup', 'set-desired-capacity')).toMatchObject({
      support: 'implemented',
      awsApi: 'autoscaling:SetDesiredCapacity',
      permissions: ['autoscaling:SetDesiredCapacity', 'autoscaling:DescribeAutoScalingGroups'],
    });
    expect(opDef('AWS::AutoScaling::AutoScalingGroup', 'set-desired-capacity')!.note).not.toMatch(/Cloud Control update of DesiredCapacity\.? The direct/);
  });
  it('draws the IAM role in the registry `security` family (the ontology keeps `group` until contract.ts has the family)', () => {
    const fam = FAMILIES as unknown as Record<string, { label: string; color: string } | undefined>;
    expect(fam['security']).toMatchObject({ label: 'Administration & Security', color: '#759c3e' }); // the dominant colour of the 2014 IAM key sprite (h2014-image85.png)
    expect(AWS_ASSETS.find((a) => a.id === 'iam:role')!.family as string).toBe('security');
    expect(typeDef('AWS::IAM::Role')!.family).toBe('group');
  });
  it('does not assume uniform CRUD: operations come from the ontology, with service-API operations marked simulated', () => {
    expect(supportOf('AWS::EC2::Instance', 'stop')).toBe('simulated');
    expect(supportOf('AWS::EC2::Instance', 'create')).toBe('implemented');
    expect(supportOf('AWS::AutoScaling::AutoScalingGroup', 'terminate-instance')).toBe('simulated');
    expect(opDef('AWS::AutoScaling::AutoScalingGroup', 'terminate-instance')).toMatchObject({ destructive: true, awsApi: 'autoscaling:TerminateInstanceInAutoScalingGroup' });
    expect(supportOf('AWS::Route53::RecordSet', 'update')).toBe('implemented'); // the registry schema declares record handlers (the brief assumed none)
    expect(listRequiresOf('AWS::Route53::RecordSet')).toEqual([['HostedZoneId'], ['HostedZoneName']]);
    expect(listRequiresOf('AWS::ElasticLoadBalancingV2::Listener')).toEqual([['LoadBalancerArn'], ['ListenerArns']]);
    expect(permissionsFor('AWS::Lambda::Function', 'invoke')).toEqual(['lambda:InvokeFunction']);
    expect(supportOf('AWS::Nope::Type', 'create')).toBe('unsupported');
  });
  it('uses real AWS vocabulary only', () => {
    const text = JSON.stringify(RESOURCE_TYPES.map((t) => ({ ...t, createSchema: undefined }))).toLowerCase();
    for (const w of ['barracks', 'storehouse', 'blueprint', 'warcraft', 'starcraft']) expect(text).not.toContain(w);
    expect(text).not.toMatch(/\bunit\b/);
    expect(text).not.toMatch(/reinforce/);
  });
  it('maps every seeded archetype to a type in the ontology and passes unknown ids through', () => {
    for (const a of Object.values(ARCH)) expect(types.has(ontologyTypeOf(a)), `archetype ${a}`).toBe(true);
    expect(ontologyTypeOf('AWS::SQS::Queue')).toBe('AWS::SQS::Queue');
    expect(ontologyTypeOf('something-else')).toBe('something-else');
  });
  it('lists the relations the brief requires', () => {
    const has = (from: string, type: string, to: string) => relationsOf(from).some((r) => r.type === type && r.to.includes(to));
    expect(has('AWS::EC2::Instance', 'placed-in', 'AWS::EC2::Subnet')).toBe(true);
    expect(has('AWS::EC2::Instance', 'secured-by', 'AWS::EC2::SecurityGroup')).toBe(true);
    expect(has('AWS::EC2::Instance', 'member-of', 'AWS::AutoScaling::AutoScalingGroup')).toBe(true);
    expect(has('AWS::ElasticLoadBalancingV2::TargetGroup', 'routes-to', 'AWS::EC2::Instance')).toBe(true);
    expect(has('AWS::ElasticLoadBalancingV2::Listener', 'forwards-to', 'AWS::ElasticLoadBalancingV2::TargetGroup')).toBe(true);
    expect(has('AWS::ElasticLoadBalancingV2::LoadBalancer', 'has-listener', 'AWS::ElasticLoadBalancingV2::Listener')).toBe(true);
    expect(has('AWS::Route53::RecordSet', 'alias-of', 'AWS::ElasticLoadBalancingV2::LoadBalancer')).toBe(true);
    expect(has('AWS::Lambda::Function', 'assumes', 'AWS::IAM::Role')).toBe(true);
    expect(has('AWS::Lambda::Function', 'attached-to', 'AWS::EC2::Subnet')).toBe(true);
    expect(has('AWS::S3::Bucket', 'triggers', 'AWS::Lambda::Function')).toBe(true);
    expect(has('AWS::Lambda::Function', 'writes-to', 'AWS::S3::Bucket')).toBe(true);
    expect(has('AWS::Lambda::EventSourceMapping', 'invokes', 'AWS::Lambda::Function')).toBe(true);
    expect(has('AWS::SQS::Queue', 'invokes', 'AWS::Lambda::Function')).toBe(true);
    expect(has('AWS::AutoScaling::AutoScalingGroup', 'launched-from', 'AWS::EC2::LaunchTemplate')).toBe(true);
    expect(has('AWS::RDS::DBInstance', 'placed-in', 'AWS::EC2::Subnet')).toBe(true);
  });
});

describe('create schemas', () => {
  const sample: Record<string, unknown> = {
    'AWS::EC2::Instance': { ImageId: 'ami-0123456789abcdef0', SubnetId: 'subnet-0123456789abcdef0' },
    'AWS::AutoScaling::AutoScalingGroup': { AutoScalingGroupName: 'web', MinSize: 1, MaxSize: 4, DesiredCapacity: 2, VPCZoneIdentifier: ['subnet-0123456789abcdef0'], LaunchTemplate: { LaunchTemplateId: 'lt-1' } },
    'AWS::Lambda::Function': { FunctionName: 'resize', Runtime: 'nodejs22.x', Handler: 'index.handler', Role: 'arn:aws:iam::123456789012:role/resize', Code: { ZipFile: 'exports.handler = async () => 1' } },
    'AWS::S3::Bucket': { BucketName: 'my-bucket-123' },
    'AWS::RDS::DBInstance': { DBInstanceIdentifier: 'orders', Engine: 'postgres', MasterUsername: 'admin', MasterUserPassword: 'correct-horse', DBSubnetGroupName: 'main' },
  };
  it('parses a valid sample', () => {
    for (const [t, v] of Object.entries(sample)) expect(typeDef(t)!.createSchema.safeParse(v).success, t).toBe(true);
  });
  it('rejects invalid input with a human message', () => {
    const msg = (t: string, v: unknown) => {
      const r = typeDef(t)!.createSchema.safeParse(v);
      return r.success ? '' : r.error.issues.map((i) => i.message).join(' | ');
    };
    expect(msg('AWS::EC2::Instance', { ImageId: 'ubuntu', SubnetId: 'subnet-0123456789abcdef0' })).toContain('Enter an AMI ID such as ami-');
    expect(msg('AWS::S3::Bucket', { BucketName: 'My_Bucket' })).toContain('lowercase');
    expect(msg('AWS::AutoScaling::AutoScalingGroup', { ...(sample['AWS::AutoScaling::AutoScalingGroup'] as object), MinSize: 5 })).toContain('Minimum size cannot be larger than maximum size');
    expect(msg('AWS::AutoScaling::AutoScalingGroup', { ...(sample['AWS::AutoScaling::AutoScalingGroup'] as object), DesiredCapacity: 9 })).toContain('between the minimum and maximum');
    expect(msg('AWS::Lambda::Function', { ...(sample['AWS::Lambda::Function'] as object), MemorySize: 64 })).toContain('at least 128 MB');
    expect(msg('AWS::Lambda::Function', { ...(sample['AWS::Lambda::Function'] as object), Code: {} })).toContain('inline source');
    expect(msg('AWS::RDS::DBInstance', { ...(sample['AWS::RDS::DBInstance'] as object), MasterUserPassword: 'short' })).toContain('at least 8 characters');
  });
  it('labels every field of the create schemas through describe()', () => {
    const missing: string[] = [];
    const walk = (path: string, node: unknown) => {
      const n = node as { properties?: Record<string, { description?: string }>; items?: unknown };
      for (const [k, f] of Object.entries(n.properties ?? {})) {
        if (!f.description) missing.push(`${path}.${k}`);
        walk(`${path}.${k}`, f);
      }
      if (n.items) walk(`${path}[]`, n.items);
    };
    for (const t of RESOURCE_TYPES) walk(t.cfnType, z.toJSONSchema(t.createSchema, { io: 'input', unrepresentable: 'any' }));
    expect(missing).toEqual([]);
  });
});
