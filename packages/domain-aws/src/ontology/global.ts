/** Global-scope types: Route 53 hosted zone and record set, IAM role, CloudFront distribution. */
import { z } from 'zod';
import { crud, defineType, rel, tagList } from './build';

const ALL = ['create', 'read', 'update', 'delete', 'list'] as const;
const LB = 'AWS::ElasticLoadBalancingV2::LoadBalancer';

export const hostedZone = defineType({
  cfnType: 'AWS::Route53::HostedZone',
  service: 'Amazon Route 53',
  name: 'Hosted zone',
  assetId: 'route53:hosted-zone',
  family: 'networking',
  scope: 'global',
  containers: [],
  identifier: ['Id'],
  handlers: ALL,
  createSchema: z.object({
    Name: z
      .string()
      .regex(/^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}\.?$/, 'Enter a domain name such as example.com')
      .describe('Domain name'),
    HostedZoneConfig: z.object({ Comment: z.string().max(256, 'Use at most 256 characters').optional().describe('Comment') }).optional().describe('Settings'),
    HostedZoneTags: tagList,
  }),
  updatableProps: ['HostedZoneConfig', 'HostedZoneTags'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'hosted zone',
    handlers: ALL,
    deleteNote: 'A hosted zone can only be deleted when it holds no records other than its NS and SOA records.',
  }),
  cost: { model: 'monthly', defaultMonthlyUsd: 0.5 },
});

export const recordSet = defineType({
  cfnType: 'AWS::Route53::RecordSet',
  service: 'Amazon Route 53',
  name: 'Record set',
  assetId: 'route53:alias-record',
  family: 'networking',
  scope: 'global',
  containers: ['AWS::Route53::HostedZone'],
  identifier: ['Name', 'HostedZoneId', 'Type', 'SetIdentifier'],
  handlers: ALL,
  createSchema: z
    .object({
      HostedZoneId: z.string().min(1, 'Choose the hosted zone').describe('Hosted zone'),
      Name: z.string().min(1, 'Enter the record name, for example www.example.com').describe('Record name'),
      Type: z.enum(['A', 'AAAA', 'CNAME', 'TXT', 'MX']).describe('Record type'),
      TTL: z.number().int('Use a whole number').min(0, 'TTL cannot be negative').max(2147483647).optional().describe('TTL (seconds, not used for alias records)'),
      ResourceRecords: z.array(z.string().min(1)).optional().describe('Values'),
      AliasTarget: z
        .object({ DNSName: z.string().min(1, 'Enter the DNS name of the target').describe('Alias target DNS name'), HostedZoneId: z.string().min(1).describe('Alias target hosted zone'), EvaluateTargetHealth: z.boolean().default(false).describe('Evaluate target health') })
        .optional()
        .describe('Alias target'),
    })
    .refine((r) => Boolean(r.AliasTarget) || (r.ResourceRecords?.length ?? 0) > 0, { message: 'Give the record values, or an alias target' }),
  updatableProps: ['TTL', 'ResourceRecords', 'AliasTarget'],
  lifecycle: ['available', 'updating', 'deleted', 'failed'],
  operations: crud({
    noun: 'record',
    handlers: ALL,
    labels: { update: 'Change record', list: 'Discover records' },
    updateNote: 'Cloud Control ends in route53:ChangeResourceRecordSets. Clients may keep the old value until its TTL ends. Not verified against a real account.',
    deleteNote: 'Names stop resolving after the TTL.',
  }),
  relations: [rel('alias-of', 'is an alias of', [LB, 'AWS::CloudFront::Distribution'], 'AliasTarget.DNSName', 'traffic', true)],
  cost: { model: 'monthly', defaultMonthlyUsd: 0 },
});

export const iamRole = defineType({
  cfnType: 'AWS::IAM::Role',
  service: 'AWS IAM',
  name: 'IAM role',
  assetId: 'iam:role',
  family: 'group',
  scope: 'global',
  containers: [],
  identifier: ['RoleName'],
  handlers: ALL,
  createSchema: z.object({
    RoleName: z.string().regex(/^[\w+=,.@-]{1,64}$/, 'Use 1 to 64 letters, numbers or + = , . @ - _').describe('Role name'),
    AssumeRolePolicyDocument: z.record(z.string(), z.unknown()).describe('Trust policy (JSON)'),
    ManagedPolicyArns: z.array(z.string().regex(/^arn:aws[a-z-]*:iam::(aws|\d{12}):policy\/.+$/, 'Enter a policy ARN')).default([]).describe('Managed policies'),
    Description: z.string().max(1000, 'Use at most 1000 characters').optional().describe('Description'),
    Tags: tagList,
  }),
  updatableProps: ['AssumeRolePolicyDocument', 'ManagedPolicyArns', 'Description', 'MaxSessionDuration', 'Policies', 'Tags'],
  lifecycle: ['available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'role',
    handlers: ALL,
    deleteNote: 'Anything that still uses the role (a function, an instance profile) fails to run once it is deleted.',
  }),
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const cloudFrontDistribution = defineType({
  cfnType: 'AWS::CloudFront::Distribution',
  service: 'Amazon CloudFront',
  name: 'CloudFront distribution',
  assetId: 'cloudfront:distribution',
  family: 'networking',
  scope: 'global',
  containers: [],
  identifier: ['Id'],
  handlers: ALL,
  createSchema: z.object({
    DistributionConfig: z
      .object({
        Enabled: z.boolean().default(true).describe('Enabled'),
        Origins: z.array(z.object({ Id: z.string().min(1, 'Name the origin').describe('Origin ID'), DomainName: z.string().min(1, 'Enter the origin domain name').describe('Origin domain name') })).min(1, 'Add at least one origin').describe('Origins'),
        DefaultCacheBehavior: z
          .object({ TargetOriginId: z.string().min(1, 'Choose the origin').describe('Origin'), ViewerProtocolPolicy: z.enum(['allow-all', 'redirect-to-https', 'https-only']).default('redirect-to-https').describe('Viewer protocol') })
          .describe('Default behaviour'),
        Comment: z.string().optional().describe('Comment'),
      })
      .describe('Distribution'),
    Tags: tagList,
  }),
  updatableProps: ['DistributionConfig', 'Tags'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'distribution',
    handlers: ALL,
    updateNote: 'Changes take several minutes to reach every edge location.',
    deleteNote: 'A distribution must be disabled and fully deployed before it can be deleted, which takes minutes.',
  }),
  relations: [rel('routes-to', 'fetches from', [LB, 'AWS::S3::Bucket'], 'DistributionConfig.Origins[].DomainName', 'traffic', true)],
  cost: { model: 'usage', defaultMonthlyUsd: 0 },
});
