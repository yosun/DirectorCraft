/** Topology and traffic types: region, availability zone, VPC, subnet, security group, load balancer, listener, target group. */
import { z } from 'zod';
import { cidr, crud, custom, defineType, idOf, rel, tagList } from './build';

const ALL = ['create', 'read', 'update', 'delete', 'list'] as const;
const REGION = 'AWS::Region';
const AZ = 'AWS::EC2::AvailabilityZone';
const VPC = 'AWS::EC2::VPC';
const SUBNET = 'AWS::EC2::Subnet';
const INSTANCE = 'AWS::EC2::Instance';
const LB = 'AWS::ElasticLoadBalancingV2::LoadBalancer';
const LISTENER = 'AWS::ElasticLoadBalancingV2::Listener';
const TG = 'AWS::ElasticLoadBalancingV2::TargetGroup';

export const region = defineType({
  cfnType: REGION,
  pseudo: true,
  service: 'AWS Global Infrastructure',
  name: 'Region',
  assetId: null,
  family: 'group',
  scope: 'region',
  containers: [],
  identifier: ['RegionName'],
  handlers: [],
  createSchema: z.object({}),
  updatableProps: [],
  lifecycle: ['available'],
  operations: [],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const availabilityZone = defineType({
  cfnType: AZ,
  pseudo: true,
  service: 'AWS Global Infrastructure',
  name: 'Availability Zone',
  assetId: null,
  family: 'group',
  scope: 'vpc',
  containers: [VPC],
  identifier: ['ZoneName'],
  handlers: [],
  createSchema: z.object({}),
  updatableProps: [],
  lifecycle: ['available'],
  operations: [],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const vpc = defineType({
  cfnType: VPC,
  service: 'Amazon VPC',
  name: 'VPC',
  assetId: null,
  family: 'networking',
  scope: 'region',
  containers: [REGION],
  identifier: ['VpcId'],
  handlers: ALL,
  createSchema: z.object({
    CidrBlock: cidr('IPv4 CIDR block'),
    EnableDnsSupport: z.boolean().default(true).describe('DNS resolution'),
    EnableDnsHostnames: z.boolean().default(false).describe('DNS hostnames'),
    InstanceTenancy: z.enum(['default', 'dedicated']).default('default').describe('Instance tenancy'),
    Tags: tagList,
  }),
  updatableProps: ['EnableDnsSupport', 'EnableDnsHostnames', 'Tags'],
  lifecycle: ['pending', 'available', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'VPC',
    handlers: ALL,
    deleteNote: 'A VPC can only be deleted when no subnet, gateway or instance is left in it.',
  }),
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const subnet = defineType({
  cfnType: SUBNET,
  service: 'Amazon VPC',
  name: 'Subnet',
  assetId: null,
  family: 'networking',
  scope: 'availability-zone',
  containers: [AZ],
  identifier: ['SubnetId'],
  handlers: ALL,
  createSchema: z.object({
    VpcId: idOf('vpc', 'VPC'),
    CidrBlock: cidr('IPv4 CIDR block'),
    AvailabilityZone: z.string().min(1, 'Choose an Availability Zone such as us-east-1a').describe('Availability Zone'),
    MapPublicIpOnLaunch: z.boolean().default(false).describe('Assign public IPv4 addresses to new instances'),
    Tags: tagList,
  }),
  updatableProps: ['MapPublicIpOnLaunch', 'Tags'],
  lifecycle: ['pending', 'available', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'subnet',
    handlers: ALL,
    deleteNote: 'A subnet can only be deleted when it holds no instances or network interfaces.',
  }),
  relations: [rel('placed-in', 'is in VPC', [VPC], 'VpcId', 'containment')],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const securityGroup = defineType({
  cfnType: 'AWS::EC2::SecurityGroup',
  service: 'Amazon VPC',
  name: 'Security group',
  assetId: 'ec2:security-group',
  family: 'networking',
  scope: 'vpc',
  containers: [VPC],
  identifier: ['Id'],
  handlers: ALL,
  createSchema: z.object({
    GroupName: z.string().min(1, 'Enter a name for the security group').max(255).describe('Security group name'),
    GroupDescription: z.string().min(1, 'A description is required').max(255).describe('Description'),
    VpcId: idOf('vpc', 'VPC'),
    SecurityGroupIngress: z
      .array(
        z.object({
          IpProtocol: z.enum(['tcp', 'udp', 'icmp', '-1']).describe('Protocol'),
          FromPort: z.number().int().min(-1, 'Use a port from 0 to 65535').max(65535, 'Use a port from 0 to 65535').describe('From port'),
          ToPort: z.number().int().min(-1, 'Use a port from 0 to 65535').max(65535, 'Use a port from 0 to 65535').describe('To port'),
          CidrIp: cidr('Source CIDR block'),
        }),
      )
      .default([])
      .describe('Inbound rules'),
    Tags: tagList,
  }),
  updatableProps: ['SecurityGroupIngress', 'SecurityGroupEgress', 'Tags'],
  lifecycle: ['available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'security group',
    handlers: ALL,
    updateNote: 'Replacing the rule list can cut live connections; the sandbox does not model that.',
  }),
  relations: [rel('placed-in', 'is in VPC', [VPC], 'VpcId', 'containment')],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const loadBalancer = defineType({
  cfnType: LB,
  service: 'Elastic Load Balancing',
  name: 'Application Load Balancer',
  assetId: 'elb:application-load-balancer',
  family: 'networking',
  scope: 'vpc',
  containers: [VPC],
  identifier: ['LoadBalancerArn'],
  handlers: ALL,
  createSchema: z.object({
    Name: z.string().regex(/^[a-zA-Z0-9-]{1,32}$/, 'Use 1 to 32 letters, numbers or hyphens').describe('Load balancer name'),
    Type: z.enum(['application', 'network']).default('application').describe('Type'),
    Scheme: z.enum(['internet-facing', 'internal']).default('internet-facing').describe('Scheme'),
    Subnets: z.array(idOf('subnet', 'subnet')).min(2, 'Choose at least two subnets in different Availability Zones').describe('Subnets'),
    SecurityGroups: z.array(idOf('sg', 'security group')).default([]).describe('Security groups'),
    Tags: tagList,
  }),
  updatableProps: ['Subnets', 'SecurityGroups', 'LoadBalancerAttributes', 'Tags', 'IpAddressType'],
  lifecycle: ['pending', 'creating', 'available', 'updating', 'degraded', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'load balancer',
    handlers: ALL,
    deleteNote: 'Deleting the load balancer also deletes its listeners. Traffic to it stops at once.',
  }),
  relations: [
    rel('has-listener', 'has listener', [LISTENER], 'listeners of the load balancer', 'traffic'),
    rel('placed-in', 'spans subnets', [SUBNET], 'Subnets', 'network'),
    rel('secured-by', 'uses security group', ['AWS::EC2::SecurityGroup'], 'SecurityGroups', 'security'),
  ],
  cost: { model: 'hourly', defaultMonthlyUsd: 16.43 },
});

export const listener = defineType({
  cfnType: LISTENER,
  service: 'Elastic Load Balancing',
  name: 'Listener',
  assetId: 'elb:listener',
  family: 'networking',
  scope: 'vpc',
  containers: [LB],
  identifier: ['ListenerArn'],
  handlers: ALL,
  createSchema: z.object({
    LoadBalancerArn: z.string().regex(/^arn:aws[a-z-]*:elasticloadbalancing:/, 'Choose the load balancer this listener belongs to').describe('Load balancer'),
    Port: z.number().int('Use a whole number').min(1, 'Use a port from 1 to 65535').max(65535, 'Use a port from 1 to 65535').describe('Port'),
    Protocol: z.enum(['HTTP', 'HTTPS', 'TCP', 'TLS']).default('HTTP').describe('Protocol'),
    DefaultActions: z
      .array(z.object({ Type: z.literal('forward').describe('Action'), TargetGroupArn: z.string().min(1, 'Choose a target group').describe('Target group') }))
      .min(1, 'Add a default action')
      .describe('Default action'),
  }),
  updatableProps: ['Port', 'Protocol', 'DefaultActions', 'Certificates'],
  lifecycle: ['creating', 'available', 'updating', 'deleting', 'deleted', 'failed'],
  operations: crud({
    noun: 'listener',
    handlers: ALL,
  }),
  relations: [rel('forwards-to', 'forwards to', [TG], 'DefaultActions[].TargetGroupArn', 'traffic')],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});

export const targetGroup = defineType({
  cfnType: TG,
  service: 'Elastic Load Balancing',
  name: 'Target group',
  assetId: 'elb:target-group',
  family: 'networking',
  scope: 'vpc',
  containers: [VPC],
  identifier: ['TargetGroupArn'],
  handlers: ALL,
  createSchema: z.object({
    Name: z.string().regex(/^[a-zA-Z0-9-]{1,32}$/, 'Use 1 to 32 letters, numbers or hyphens').describe('Target group name'),
    TargetType: z.enum(['instance', 'ip', 'lambda']).default('instance').describe('Target type'),
    Protocol: z.enum(['HTTP', 'HTTPS', 'TCP']).default('HTTP').describe('Protocol'),
    Port: z.number().int('Use a whole number').min(1, 'Use a port from 1 to 65535').max(65535, 'Use a port from 1 to 65535').describe('Port'),
    VpcId: idOf('vpc', 'VPC'),
    HealthCheckPath: z.string().startsWith('/', 'The path starts with /').default('/').describe('Health check path'),
    Tags: tagList,
  }),
  updatableProps: ['HealthCheckPath', 'HealthCheckIntervalSeconds', 'HealthyThresholdCount', 'UnhealthyThresholdCount', 'Targets', 'TargetGroupAttributes', 'Tags'],
  lifecycle: ['available', 'updating', 'degraded', 'deleting', 'deleted', 'failed'],
  operations: [
    ...crud({
      noun: 'target group',
      handlers: ALL,
      deleteNote: 'A target group that a listener still forwards to cannot be deleted.',
    }),
    custom({
      id: 'register-targets',
      label: 'Register targets',
      api: 'cloudcontrol:UpdateResource',
      permissions: ['cloudformation:UpdateResource', 'cloudformation:GetResourceRequestStatus', 'elasticloadbalancing:RegisterTargets', 'elasticloadbalancing:DescribeTargetHealth'],
      support: 'implemented',
      note: 'Live: a Cloud Control update that adds to the Targets property. The direct API is elasticloadbalancing:RegisterTargets.',
    }),
    custom({
      id: 'deregister-targets',
      label: 'Deregister targets',
      api: 'cloudcontrol:UpdateResource',
      permissions: ['cloudformation:UpdateResource', 'cloudformation:GetResourceRequestStatus', 'elasticloadbalancing:DeregisterTargets', 'elasticloadbalancing:DescribeTargetHealth'],
      support: 'implemented',
      note: 'Live: a Cloud Control update that removes from the Targets property. The target drains connections for the deregistration delay. Direct API: elasticloadbalancing:DeregisterTargets.',
    }),
  ],
  relations: [rel('routes-to', 'routes to', [INSTANCE, 'AWS::Lambda::Function'], 'Targets (registered targets)', 'traffic', true)],
  cost: { model: 'free', defaultMonthlyUsd: 0 },
});
