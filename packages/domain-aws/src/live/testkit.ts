/** Test helpers for the live stream: minimal ontology type definitions (only what the mapping reads). Not shipped code. */
import { z } from 'zod';
import type { ResourceTypeDef } from '../world/contract';

/** A minimal type definition: only what the mapping reads. */
export function typeDef(cfnType: string, over: Partial<ResourceTypeDef> = {}): ResourceTypeDef {
  return {
    cfnType,
    service: cfnType.split('::')[1] ?? '',
    name: cfnType.split('::')[2] ?? '',
    assetId: null,
    family: 'compute',
    scope: 'region',
    containers: [],
    identifier: [],
    createSchema: z.object({}),
    updatableProps: [],
    lifecycle: ['available'],
    operations: [],
    relations: [],
    discovery: { mechanism: 'cloudcontrol', listApi: 'cloudcontrol:ListResources', handlers: ['create', 'read', 'update', 'delete', 'list'], reconcile: 'poll' },
    cost: { model: 'usage', defaultMonthlyUsd: 0 },
    ...over,
  };
}
const rel = (type: string, derivedFrom: string, to: string[], layer: 'network' | 'security' = 'network') => ({ type, label: type, to, derivedFrom, crossService: true, layer });

export const LAMBDA = typeDef('AWS::Lambda::Function', { identifier: ['FunctionName'], relations: [rel('in-subnet', 'VpcConfig.SubnetIds', ['AWS::EC2::Subnet']), rel('assumes-role', 'Role', ['AWS::IAM::Role'], 'security'), rel('triggers', 'lambda:ListEventSourceMappings', ['AWS::SQS::Queue']), rel('wired', 'edge', ['AWS::SQS::Queue'])] });
export const ASG = typeDef('AWS::AutoScaling::AutoScalingGroup', { relations: [rel('member-of-subnet', 'VPCZoneIdentifier', ['AWS::EC2::Subnet'])] });
export const INSTANCE = typeDef('AWS::EC2::Instance', { scope: 'subnet', relations: [rel('in-subnet', 'SubnetId', ['AWS::EC2::Subnet']), rel('uses-sg', 'SecurityGroupIds', ['AWS::EC2::SecurityGroup'])] });

