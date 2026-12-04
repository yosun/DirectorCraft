import { describe, expect, it } from 'vitest';
import { RESOURCE_TYPES } from '../ontology';
import { cloudControlToRecord, displayName, findTypeDef, lifecycleOf, planDiscovery, relationsOf, tagsOf, resolveTarget, valuesAtPath } from './mapping';
import { ASG, INSTANCE, LAMBDA, typeDef } from './testkit';

const ACCOUNT = '123456789012';
const rel2 = (type: string, derivedFrom: string, to: string[]) => ({ type, label: type, to, derivedFrom, crossService: false, layer: 'network' as const });

describe('cloudControlToRecord', () => {
  it('maps a Lambda function: config, tags, name, arn, lifecycle and relations from the ontology paths', () => {
    const rec = cloudControlToRecord(LAMBDA, {
      account: ACCOUNT,
      cfnType: LAMBDA.cfnType,
      region: 'us-east-1',
      identifier: 'orders-api',
      properties: {
        FunctionName: 'orders-api',
        Arn: 'arn:aws:lambda:us-east-1:123456789012:function:orders-api',
        State: 'Active',
        Role: 'arn:aws:iam::123456789012:role/service-role/orders-role',
        VpcConfig: { SubnetIds: ['subnet-a', 'subnet-b'], SecurityGroupIds: ['sg-1'] },
        Tags: [{ Key: 'Environment', Value: 'prod' }, { Key: 'Application', Value: 'storefront' }],
        MemorySize: 256,
      },
    });
    expect(rec).toMatchObject({
      cfnType: 'AWS::Lambda::Function',
      account: ACCOUNT,
      region: 'us-east-1',
      resourceId: 'orders-api',
      name: 'orders-api',
      arn: 'arn:aws:lambda:us-east-1:123456789012:function:orders-api',
      lifecycle: 'available',
      tags: { Environment: 'prod', Application: 'storefront' },
      health: 'unknown',
      exposure: 'unknown',
      findings: 0,
    });
    expect(rec.config).toMatchObject({ MemorySize: 256 });
    expect(rec.relations).toEqual([
      { type: 'in-subnet', to: 'subnet-a', toCfnType: 'AWS::EC2::Subnet' },
      { type: 'in-subnet', to: 'subnet-b', toCfnType: 'AWS::EC2::Subnet' },
      { type: 'assumes-role', to: 'orders-role', toCfnType: 'AWS::IAM::Role' },
    ]);
  });

  it('never invents cost or utilisation', () => {
    const rec = cloudControlToRecord(INSTANCE, { account: ACCOUNT, cfnType: INSTANCE.cfnType, region: 'us-east-1', identifier: 'i-0abc', properties: { InstanceType: 't3.micro', SubnetId: 'subnet-1' } });
    expect(rec.monthlyCostUsd).toBeUndefined();
    expect(rec.utilization).toBeUndefined();
    expect('monthlyCostUsd' in rec).toBe(false);
  });

  it('takes the name from the Name tag, then the Name property, then the identifier', () => {
    const mk = (properties: Record<string, unknown>) => cloudControlToRecord(INSTANCE, { account: ACCOUNT, cfnType: INSTANCE.cfnType, region: 'us-east-1', identifier: 'i-0abc', properties }).name;
    expect(mk({ Tags: [{ Key: 'Name', Value: 'storefront-web-1' }] })).toBe('storefront-web-1');
    expect(mk({ Name: 'plain' })).toBe('plain');
    expect(mk({})).toBe('i-0abc');
    expect(displayName({ Tags: { Name: 'map-style' } }, 'x')).toBe('map-style');
  });

  it('reads the Auto Scaling zone identifier whether it is a list or a comma separated string', () => {
    const list = relationsOf(ASG, { VPCZoneIdentifier: ['subnet-a', 'subnet-b'] });
    const text = relationsOf(ASG, { VPCZoneIdentifier: 'subnet-a,subnet-b' });
    expect(list.map((r) => r.to)).toEqual(['subnet-a', 'subnet-b']);
    expect(text).toEqual(list);
  });

  it('skips relation sources that are not property paths (an API name or "edge") and de-duplicates', () => {
    const rels = relationsOf(LAMBDA, { Role: 'r1', VpcConfig: { SubnetIds: ['s', 's'] } });
    expect(rels.map((r) => `${r.type}:${r.to}`)).toEqual(['in-subnet:s', 'assumes-role:r1']);
  });

  it('property paths: arrays of objects with [] and missing branches', () => {
    expect(valuesAtPath({ Rules: [{ Id: 'a' }, { Id: 'b' }, {}] }, 'Rules[].Id')).toEqual(['a', 'b']);
    expect(valuesAtPath({}, 'A.B.C')).toEqual([]);
    expect(valuesAtPath({ A: 5 }, 'A')).toEqual([]);
  });

  it('relation targets use the identifier the target itself is discovered with', () => {
    expect(resolveTarget('arn:aws:iam::1:role/path/to/r', ['AWS::IAM::Role'])).toEqual({ to: 'r', toCfnType: 'AWS::IAM::Role' });
    expect(resolveTarget('arn:aws:lambda:us-east-1:1:function:f:alias', ['AWS::Lambda::Function'])).toEqual({ to: 'f', toCfnType: 'AWS::Lambda::Function' });
    expect(resolveTarget('arn:aws:sqs:us-east-1:123456789012:jobs', ['AWS::SQS::Queue', 'AWS::DynamoDB::Table'])).toEqual({ to: 'https://sqs.us-east-1.amazonaws.com/123456789012/jobs', toCfnType: 'AWS::SQS::Queue' });
    expect(resolveTarget('arn:aws:dynamodb:us-east-1:1:table/orders/stream/2026', ['AWS::SQS::Queue', 'AWS::DynamoDB::Table'])).toEqual({ to: 'orders', toCfnType: 'AWS::DynamoDB::Table' });
    // a load balancer and a target group are identified by their ARN
    expect(resolveTarget('arn:aws:elasticloadbalancing:x:1:targetgroup/tg/1', ['AWS::ElasticLoadBalancingV2::TargetGroup'])).toEqual({ to: 'arn:aws:elasticloadbalancing:x:1:targetgroup/tg/1', toCfnType: 'AWS::ElasticLoadBalancingV2::TargetGroup' });
    expect(resolveTarget('subnet-1', ['AWS::EC2::Subnet'])).toEqual({ to: 'subnet-1', toCfnType: 'AWS::EC2::Subnet' });
    expect(resolveTarget('x', ['A', 'B'])).toEqual({ to: 'x' });
  });

  it('reads a relation from a tag ("tag aws:autoscaling:groupName") and ignores prose sources', () => {
    const def = typeDef('AWS::EC2::Instance', { relations: [rel2('member-of', 'tag aws:autoscaling:groupName', ['AWS::AutoScaling::AutoScalingGroup']), rel2('x', 'Environment.Variables (names and ARNs) or a recorded edge', ['AWS::S3::Bucket']), rel2('y', 'listeners of the load balancer', ['AWS::ElasticLoadBalancingV2::Listener'])] });
    expect(relationsOf(def, { Tags: [{ Key: 'aws:autoscaling:groupName', Value: 'web' }] })).toEqual([{ type: 'member-of', to: 'web', toCfnType: 'AWS::AutoScaling::AutoScalingGroup' }]);
    expect(relationsOf(def, {})).toEqual([]);
  });

  it('tags: list of Key/Value, map form, junk ignored', () => {
    expect(tagsOf({ Tags: [{ Key: 'a', Value: 'b' }, { Key: 'n', Value: 3 }, 'x'] })).toEqual({ a: 'b' });
    expect(tagsOf({ Tags: { a: 'b', n: 3 } })).toEqual({ a: 'b' });
    expect(tagsOf({})).toEqual({});
  });
});

describe('lifecycle from a status property', () => {
  it.each([
    [{ DBInstanceStatus: 'available' }, 'available'],
    [{ DBInstanceStatus: 'modifying' }, 'updating'],
    [{ DBInstanceStatus: 'creating' }, 'creating'],
    [{ State: 'Active' }, 'available'],
    [{ State: 'Pending' }, 'pending'],
    [{ State: { Name: 'stopped' } }, 'stopped'],
    [{ State: { Name: 'shutting-down' } }, 'stopping'],
    [{ Status: 'FAILED' }, 'failed'],
    [{ Status: 'something-new' }, 'unknown'],
    [{}, 'available'],
  ] as const)('%j -> %s', (props, expected) => {
    expect(lifecycleOf(props as Record<string, unknown>)).toBe(expected);
  });
});

describe('planDiscovery: nothing is dropped silently', () => {
  it('lists what Live can discover and gives a reason for each skipped type', () => {
    const plan = planDiscovery([
      LAMBDA,
      typeDef('AWS::IAM::Role', { scope: 'global' }),
      typeDef('AWS::EC2::Region', { pseudo: true }),
      typeDef('AWS::EC2::Route', { discovery: { mechanism: 'cloudcontrol', listApi: '', handlers: ['create', 'read'], reconcile: 'none' } }),
      typeDef('AWS::Foo::Bar', { discovery: { mechanism: 'none', listApi: '', handlers: [], reconcile: 'none' } }),
      typeDef('AWS::Xyz::Thing', { discovery: { mechanism: 'sdk', listApi: 'xyz:ListThings', handlers: [], reconcile: 'poll' } }),
      typeDef('AWS::ElasticLoadBalancingV2::Listener', { discovery: { mechanism: 'sdk', listApi: 'elbv2:DescribeListeners', handlers: [], reconcile: 'poll' } }),
    ]);
    expect(plan.types).toEqual([{ cfnType: 'AWS::Lambda::Function', global: false }, { cfnType: 'AWS::IAM::Role', global: true }, { cfnType: 'AWS::ElasticLoadBalancingV2::Listener', global: false }]);
    expect(plan.skipped.map((s) => s.cfnType)).toEqual(['AWS::EC2::Region', 'AWS::EC2::Route', 'AWS::Foo::Bar', 'AWS::Xyz::Thing']);
    for (const s of plan.skipped) expect(s.reason.length).toBeGreaterThan(10);
    expect(plan.skipped.find((s) => s.cfnType === 'AWS::Xyz::Thing')?.reason).toMatch(/does not implement/);
  });
});

describe('against the real ontology', () => {
  it('discovery plan: pseudo types and per-parent types are skipped with reasons; every other type is asked for; IAM, Route 53 and CloudFront are global', () => {
    const plan = planDiscovery(RESOURCE_TYPES);
    const asked = plan.types.map((t) => t.cfnType);
    expect(asked).toContain('AWS::Lambda::Function');
    expect(asked).toContain('AWS::ElasticLoadBalancingV2::Listener');
    expect(plan.types.find((t) => t.cfnType === 'AWS::IAM::Role')?.global).toBe(true);
    expect(plan.types.find((t) => t.cfnType === 'AWS::S3::Bucket')?.global).toBe(false);
    const skipped = Object.fromEntries(plan.skipped.map((s) => [s.cfnType, s.reason]));
    expect(asked).toContain('AWS::Route53::RecordSet'); // listed per hosted zone by the bridge
    expect(plan.types.find((t) => t.cfnType === 'AWS::Route53::RecordSet')?.global).toBe(true);
    expect(skipped['AWS::Route53::RecordSet']).toBeUndefined();
    for (const t of RESOURCE_TYPES.filter((x) => x.pseudo)) expect(skipped[t.cfnType], t.cfnType).toMatch(/structural container/);
    expect(asked.length + plan.skipped.length).toBe(RESOURCE_TYPES.length);
  });

  it('maps a Lambda function, an instance in an Auto Scaling group, and an event source mapping with the types the ontology defines', () => {
    const fn = cloudControlToRecord(typeDef2('AWS::Lambda::Function'), { account: ACCOUNT, cfnType: 'AWS::Lambda::Function', region: 'us-east-1', identifier: 'orders', properties: { FunctionName: 'orders', Role: 'arn:aws:iam::123456789012:role/orders-role', VpcConfig: { SubnetIds: ['subnet-a'], SecurityGroupIds: ['sg-1'] } } });
    expect(fn.relations).toEqual([
      { type: 'assumes', to: 'orders-role', toCfnType: 'AWS::IAM::Role' },
      { type: 'attached-to', to: 'subnet-a', toCfnType: 'AWS::EC2::Subnet' },
      { type: 'secured-by', to: 'sg-1', toCfnType: 'AWS::EC2::SecurityGroup' },
    ]);
    const inst = cloudControlToRecord(typeDef2('AWS::EC2::Instance'), { account: ACCOUNT, cfnType: 'AWS::EC2::Instance', region: 'us-east-1', identifier: 'i-1', properties: { SubnetId: 'subnet-a', Tags: [{ Key: 'aws:autoscaling:groupName', Value: 'web' }, { Key: 'Name', Value: 'web-1' }] } });
    expect(inst.name).toBe('web-1');
    expect(inst.relations).toEqual([
      { type: 'placed-in', to: 'subnet-a', toCfnType: 'AWS::EC2::Subnet' },
      { type: 'member-of', to: 'web', toCfnType: 'AWS::AutoScaling::AutoScalingGroup' },
    ]);
    const esm = cloudControlToRecord(typeDef2('AWS::Lambda::EventSourceMapping'), { account: ACCOUNT, cfnType: 'AWS::Lambda::EventSourceMapping', region: 'us-east-1', identifier: 'uuid-1', properties: { FunctionName: 'arn:aws:lambda:us-east-1:123456789012:function:orders', EventSourceArn: 'arn:aws:sqs:us-east-1:123456789012:jobs', State: 'Enabled' } });
    expect(esm.relations).toEqual([
      { type: 'invokes', to: 'orders', toCfnType: 'AWS::Lambda::Function' },
      { type: 'polls', to: 'https://sqs.us-east-1.amazonaws.com/123456789012/jobs', toCfnType: 'AWS::SQS::Queue' },
    ]);
    expect(esm.lifecycle).toBe('available');
  });
});

const typeDef2 = (cfnType: string) => {
  const d = findTypeDef(cfnType);
  if (!d) throw new Error(`the ontology has no ${cfnType}`);
  return d;
};
