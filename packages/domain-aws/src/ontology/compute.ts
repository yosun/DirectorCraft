/** Compute types: EC2 instance and launch template, Auto Scaling group, Lambda function and event source mapping. */
import { z } from 'zod';
import { crud, custom, defineType, iamRoleArn, idOf, rel, tagList } from './build';

const ALL = ['create', 'read', 'update', 'delete', 'list'] as const;

const INSTANCE = 'AWS::EC2::Instance';
const SUBNET = 'AWS::EC2::Subnet';
const SG = 'AWS::EC2::SecurityGroup';
const ASG = 'AWS::AutoScaling::AutoScalingGroup';
const LT = 'AWS::EC2::LaunchTemplate';
const LAMBDA = 'AWS::Lambda::Function';
const ROLE = 'AWS::IAM::Role';

export const ec2Instance = defineType({
  cfnType: INSTANCE,
  service: 'Amazon EC2',
  name: 'EC2 instance',
  assetId: 'ec2:instance',
  family: 'compute',
  scope: 'subnet',
  containers: [SUBNET],
  identifier: ['InstanceId'],
  handlers: ALL,
  createSchema: z.object({
    ImageId: z
      .string()
      .regex(/^ami-[0-9a-f]{8,17}$/, 'Enter an AMI ID such as ami-0123456789abcdef0')
      .describe('Amazon Machine Image (AMI) ID'),
    InstanceType: z.string().min(1, 'Choose an instance type such as t3.micro').default('t3.micro').describe('Instance type'),
    SubnetId: idOf('subnet', 'subnet'),
    SecurityGroupIds: z.array(idOf('sg', 'security group')).default([]).describe('Security groups'),
    KeyName: z.string().optional().describe('Key pair name (optional)'),
    Tags: tagList,
  }),
  updatableProps: ['InstanceType', 'SecurityGroupIds', 'Tags', 'IamInstanceProfile', 'Monitoring'],
  lifecycle: ['pending', 'creating', 'available', 'updating', 'stopping', 'stopped', 'deleting', 'deleted', 'failed'],
  operations: [
    ...crud({
      noun: 'instance',
      handlers: ALL,
      updateNote: 'Changing the instance type needs the instance stopped; Cloud Control stops and restarts it as part of the update.',
      deleteNote: 'Terminates the instance. Its instance-store data and (by default) its root volume are deleted.',
    }),
    custom({ id: 'start', label: 'Start instance', api: 'ec2:StartInstances', permissions: ['ec2:StartInstances', 'ec2:DescribeInstances'], note: 'Not available through Cloud Control: it has no start action. Needs the EC2 API.' }),
    custom({ id: 'stop', label: 'Stop instance', api: 'ec2:StopInstances', permissions: ['ec2:StopInstances', 'ec2:DescribeInstances'], note: 'Not available through Cloud Control: it has no stop action. Needs the EC2 API.' }),
    custom({ id: 'reboot', label: 'Reboot instance', api: 'ec2:RebootInstances', permissions: ['ec2:RebootInstances', 'ec2:DescribeInstances'], reversible: false, note: 'Not available through Cloud Control. A reboot cannot be undone, but loses no stored data.' }),
  ],
  relations: [
    rel('placed-in', 'is in subnet', [SUBNET], 'SubnetId', 'containment'),
    rel('secured-by', 'uses security group', [SG], 'SecurityGroupIds', 'security'),
    rel('member-of', 'is a member of', [ASG], 'tag aws:autoscaling:groupName', 'membership'),
  ],
  cost: { model: 'hourly', defaultMonthlyUsd: 7.59 },
});

export const launchTemplate = defineType({
  cfnType: LT,
  service: 'Amazon EC2',
  name: 'Launch template',
  assetId: 'ec2:launch-template',
  family: 'compute',
  scope: 'region',
  containers: ['AWS::Region'],
  identifier: ['LaunchTemplateId'],
  handlers: ALL,
  createSchema: z.object({
    LaunchTemplateName: z.string().min(3, 'The name needs at least 3 characters').max(128).describe('Launch template name'),
    LaunchTemplateData: z
      .object({
        ImageId: z.string().regex(/^ami-[0-9a-f]{8,17}$/, 'Enter an AMI ID such as ami-0123456789abcdef0').describe('AMI ID'),
        InstanceType: z.string().min(1, 'Choose an instance type such as t3.micro').describe('Instance type'),
        SecurityGroupIds: z.array(idOf('sg', 'security group')).default([]).describe('Security groups'),
      })
      .describe('Instance configuration'),
  }),
  updatableProps: ['LaunchTemplateData', 'TagSpecifications'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'launch template',
    handlers: ALL,
    updateNote: 'An update creates a new launch template version; groups that use the "latest" version pick it up for new instances only.',
  }),
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const autoScalingGroup = defineType({
  cfnType: ASG,
  service: 'Amazon EC2 Auto Scaling',
  name: 'Auto Scaling group',
  assetId: 'autoscaling:group',
  family: 'compute',
  scope: 'vpc',
  containers: ['AWS::EC2::VPC'],
  identifier: ['AutoScalingGroupName'],
  handlers: ALL,
  createSchema: z
    .object({
      AutoScalingGroupName: z.string().min(1, 'Enter a name for the group').max(255).describe('Auto Scaling group name'),
      MinSize: z.number().int('Use a whole number').min(0, 'Minimum size cannot be negative').describe('Minimum size'),
      MaxSize: z.number().int('Use a whole number').min(0, 'Maximum size cannot be negative').describe('Maximum size'),
      DesiredCapacity: z.number().int('Use a whole number').min(0, 'Desired capacity cannot be negative').describe('Desired capacity'),
      VPCZoneIdentifier: z.array(idOf('subnet', 'subnet')).min(1, 'Choose at least one subnet').describe('Subnets'),
      LaunchTemplate: z
        .object({
          LaunchTemplateId: z.string().min(1, 'Choose a launch template').describe('Launch template'),
          Version: z.string().default('$Latest').describe('Launch template version'),
        })
        .describe('Launch template'),
      Tags: tagList,
    })
    .refine((v) => v.MinSize <= v.MaxSize, { message: 'Minimum size cannot be larger than maximum size', path: ['MinSize'] })
    .refine((v) => v.DesiredCapacity >= v.MinSize && v.DesiredCapacity <= v.MaxSize, { message: 'Desired capacity must be between the minimum and maximum size', path: ['DesiredCapacity'] }),
  updatableProps: ['MinSize', 'MaxSize', 'DesiredCapacity', 'LaunchTemplate', 'VPCZoneIdentifier', 'Tags', 'HealthCheckType', 'HealthCheckGracePeriod'],
  lifecycle: ['creating', 'available', 'updating', 'degraded', 'deleting', 'deleted', 'failed'],
  operations: [
    ...crud({
      noun: 'Auto Scaling group',
      handlers: ALL,
      deleteNote: 'Deleting the group terminates every instance in it.',
    }),
    custom({
      id: 'set-desired-capacity',
      label: 'Set desired capacity',
      api: 'autoscaling:SetDesiredCapacity',
      permissions: ['autoscaling:SetDesiredCapacity', 'autoscaling:DescribeAutoScalingGroups'],
      support: 'implemented',
      reversible: true,
      note: 'Live: a direct Auto Scaling call (autoscaling:SetDesiredCapacity, without waiting for the cooldown), so the app can report instances coming into service. It is not a Cloud Control update of DesiredCapacity.',
    }),
    custom({
      id: 'terminate-instance',
      label: 'Terminate instance in group',
      api: 'autoscaling:TerminateInstanceInAutoScalingGroup',
      permissions: ['autoscaling:TerminateInstanceInAutoScalingGroup', 'autoscaling:DescribeAutoScalingInstances'],
      destructive: true,
      reversible: false,
      note: 'Not available through Cloud Control. Choose whether desired capacity is lowered too (ShouldDecrementDesiredCapacity); if not, the group launches a replacement.',
    }),
  ],
  relations: [
    rel('launched-from', 'launches from', [LT], 'LaunchTemplate.LaunchTemplateId', 'membership'),
    rel('placed-in', 'spans subnets', [SUBNET], 'VPCZoneIdentifier', 'network'),
    rel('registers-with', 'registers instances with', ['AWS::ElasticLoadBalancingV2::TargetGroup'], 'TargetGroupARNs', 'traffic'),
  ],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const lambdaFunction = defineType({
  cfnType: LAMBDA,
  service: 'AWS Lambda',
  name: 'Lambda function',
  assetId: 'lambda:function',
  family: 'compute',
  scope: 'region',
  containers: ['AWS::Region'],
  identifier: ['FunctionName'],
  handlers: ALL,
  createSchema: z
    .object({
      FunctionName: z
        .string()
        .regex(/^[a-zA-Z0-9-_]{1,64}$/, 'Use 1 to 64 letters, numbers, hyphens or underscores')
        .describe('Function name'),
      Runtime: z.enum(['nodejs22.x', 'nodejs20.x', 'python3.13', 'python3.12', 'java21', 'dotnet8', 'ruby3.3', 'provided.al2023'], 'Choose a runtime').describe('Runtime'),
      Handler: z.string().min(1, 'Enter the handler, for example index.handler').describe('Handler'),
      Role: iamRoleArn,
      Code: z
        .object({
          ZipFile: z.string().optional().describe('Inline source (up to 4 MB)'),
          S3Bucket: z.string().optional().describe('Code bucket'),
          S3Key: z.string().optional().describe('Code object key'),
        })
        .refine((c) => Boolean(c.ZipFile) || (Boolean(c.S3Bucket) && Boolean(c.S3Key)), { message: 'Give inline source, or both a bucket and an object key' })
        .describe('Code'),
      MemorySize: z.number().int('Use a whole number').min(128, 'Memory is at least 128 MB').max(10240, 'Memory is at most 10240 MB').default(128).describe('Memory (MB)'),
      Timeout: z.number().int('Use a whole number').min(1, 'Timeout is at least 1 second').max(900, 'Timeout is at most 900 seconds').default(3).describe('Timeout (seconds)'),
      Description: z.string().max(256, 'Use at most 256 characters').optional().describe('Description'),
      Environment: z.object({ Variables: z.record(z.string(), z.string()).default({}).describe('Environment variables') }).optional().describe('Environment'),
      VpcConfig: z
        .object({
          SubnetIds: z.array(idOf('subnet', 'subnet')).min(1, 'Choose at least one subnet').describe('Subnets'),
          SecurityGroupIds: z.array(idOf('sg', 'security group')).min(1, 'Choose at least one security group').describe('Security groups'),
        })
        .optional()
        .describe('VPC (leave empty to run outside a VPC)'),
      Tags: tagList,
    }),
  updatableProps: ['MemorySize', 'Timeout', 'Environment', 'Runtime', 'Handler', 'Description', 'Role', 'Code', 'VpcConfig', 'Tags'],
  lifecycle: ['pending', 'creating', 'available', 'updating', 'failed', 'deleting', 'deleted'],
  operations: [
    ...crud({
      noun: 'function',
      handlers: ALL,
    }),
    custom({
      id: 'update-configuration',
      label: 'Update configuration',
      kind: 'update',
      api: 'cloudcontrol:UpdateResource',
      permissions: ['cloudformation:UpdateResource', 'cloudformation:GetResourceRequestStatus', 'lambda:UpdateFunctionConfiguration', 'lambda:GetFunction'],
      support: 'implemented',
      note: 'Memory, timeout, environment, runtime, handler and description. Direct API: lambda:UpdateFunctionConfiguration.',
    }),
    custom({
      id: 'invoke',
      label: 'Test invoke',
      api: 'lambda:Invoke',
      permissions: ['lambda:InvokeFunction'],
      reversible: false,
      note: 'Not available through Cloud Control. Runs the function code once; anything it writes is not undone.',
    }),
  ],
  relations: [
    rel('assumes', 'runs as', [ROLE], 'Role', 'security', true),
    rel('attached-to', 'attached to subnet', [SUBNET], 'VpcConfig.SubnetIds', 'network'),
    rel('secured-by', 'uses security group', [SG], 'VpcConfig.SecurityGroupIds', 'security'),
    rel('reads-from', 'reads from', ['AWS::S3::Bucket', 'AWS::DynamoDB::Table', 'AWS::RDS::DBInstance', 'AWS::SQS::Queue'], 'Environment.Variables (names and ARNs) or a recorded edge', 'data', true),
    rel('writes-to', 'writes to', ['AWS::S3::Bucket', 'AWS::DynamoDB::Table', 'AWS::RDS::DBInstance', 'AWS::SQS::Queue'], 'Environment.Variables (names and ARNs) or a recorded edge', 'data', true),
  ],
  cost: { model: 'usage', defaultMonthlyUsd: 0 },
});

export const eventSourceMapping = defineType({
  cfnType: 'AWS::Lambda::EventSourceMapping',
  service: 'AWS Lambda',
  name: 'Event source mapping',
  assetId: null,
  family: 'compute',
  scope: 'region',
  containers: ['AWS::Region'],
  identifier: ['Id'],
  handlers: ALL,
  createSchema: z.object({
    FunctionName: z.string().min(1, 'Choose the function that receives the events').describe('Function'),
    EventSourceArn: z
      .string()
      .regex(/^arn:aws[a-z-]*:(sqs|dynamodb|kinesis):/, 'Enter the ARN of an SQS queue, DynamoDB stream or Kinesis stream')
      .describe('Event source ARN'),
    BatchSize: z.number().int('Use a whole number').min(1, 'Batch size is at least 1').max(10000, 'Batch size is at most 10000').default(10).describe('Batch size'),
    Enabled: z.boolean().default(true).describe('Enabled'),
    StartingPosition: z.enum(['LATEST', 'TRIM_HORIZON']).optional().describe('Starting position (streams only)'),
  }),
  updatableProps: ['BatchSize', 'Enabled', 'FunctionName', 'MaximumBatchingWindowInSeconds'],
  lifecycle: ['creating', 'available', 'updating', 'stopped', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'event source mapping',
    handlers: ALL,
  }),
  relations: [
    rel('invokes', 'delivers events to', [LAMBDA], 'FunctionName', 'invocation', true),
    rel('polls', 'polls', ['AWS::SQS::Queue', 'AWS::DynamoDB::Table'], 'EventSourceArn', 'invocation', true),
  ],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});
