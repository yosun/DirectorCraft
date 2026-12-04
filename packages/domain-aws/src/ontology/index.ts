/**
 * Resource ontology (stream ONT). One `ResourceTypeDef` per CloudFormation type: identity, create schema, operations with honest
 * support levels, relations, containment scope, IAM permissions, discovery. Facts about the registry schema (handlers, identifier,
 * updatable properties) are checked against assets/registry/cfn-handlers.generated.json by cfn-handlers.test.ts.
 * Docs: docs/aws-resource-ontology.md.
 */
import cfnHandlers from '../../assets/registry/cfn-handlers.generated.json';
import type { Layer, OperationDef, RelationDef, ResourceTypeDef, Scope, Support } from '../world/contract';
import { autoScalingGroup, ec2Instance, eventSourceMapping, lambdaFunction, launchTemplate } from './compute';
import { dynamoTable, rdsInstance, s3Bucket, sqsQueue } from './data';
import { cloudFrontDistribution, hostedZone, iamRole, recordSet } from './global';
import { availabilityZone, listener, loadBalancer, region, securityGroup, subnet, targetGroup, vpc } from './network';

export const RESOURCE_TYPES: readonly ResourceTypeDef[] = [
  region,
  availabilityZone,
  vpc,
  subnet,
  securityGroup,
  ec2Instance,
  launchTemplate,
  autoScalingGroup,
  lambdaFunction,
  eventSourceMapping,
  s3Bucket,
  rdsInstance,
  loadBalancer,
  listener,
  targetGroup,
  hostedZone,
  recordSet,
  iamRole,
  cloudFrontDistribution,
  sqsQueue,
  dynamoTable,
];

const BY_TYPE: ReadonlyMap<string, ResourceTypeDef> = new Map(RESOURCE_TYPES.map((t) => [t.cfnType, t]));

export const typeDef = (cfnType: string): ResourceTypeDef | undefined => BY_TYPE.get(cfnType);
export const opDef = (cfnType: string, opId: string): OperationDef | undefined => BY_TYPE.get(cfnType)?.operations.find((o) => o.id === opId);
/** Support level of an operation; `unsupported` for an unknown type or operation, so a caller never has to special-case "not in the ontology". */
export const supportOf = (cfnType: string, opId: string): Support => opDef(cfnType, opId)?.support ?? 'unsupported';
export const relationsOf = (cfnType: string): readonly RelationDef[] => BY_TYPE.get(cfnType)?.relations ?? [];
export const containersOf = (cfnType: string): readonly string[] => BY_TYPE.get(cfnType)?.containers ?? [];
export const typesByScope = (scope: Scope): readonly ResourceTypeDef[] => RESOURCE_TYPES.filter((t) => t.scope === scope);
/** IAM actions the caller needs for an operation. Empty for an unknown type or operation. */
export const permissionsFor = (cfnType: string, opId: string): readonly string[] => opDef(cfnType, opId)?.permissions ?? [];
/** Relations of a type on one overlay layer. */
export const relationsOnLayer = (cfnType: string, layer: Layer): readonly RelationDef[] => relationsOf(cfnType).filter((r) => r.layer === layer);

/** The seeded base entities keep their old archetype ids (src/ids.ts ARCH). This maps them to a cfnType; an id that is already a cfnType (or unknown) comes back unchanged. */
const ARCHETYPE_TO_CFN: Readonly<Record<string, string>> = {
  region: 'AWS::Region',
  vpc: 'AWS::EC2::VPC',
  'availability-zone': 'AWS::EC2::AvailabilityZone',
  subnet: 'AWS::EC2::Subnet',
  'route53-alias': 'AWS::Route53::RecordSet',
  alb: 'AWS::ElasticLoadBalancingV2::LoadBalancer',
  listener: 'AWS::ElasticLoadBalancingV2::Listener',
  'target-group': 'AWS::ElasticLoadBalancingV2::TargetGroup',
  'ec2-unit': 'AWS::EC2::Instance',
  'rds-instance': 'AWS::RDS::DBInstance',
  asg: 'AWS::AutoScaling::AutoScalingGroup',
  'launch-template': 'AWS::EC2::LaunchTemplate',
  's3-bucket': 'AWS::S3::Bucket',
  'cloudfront-distribution': 'AWS::CloudFront::Distribution',
  'lambda-function': 'AWS::Lambda::Function',
};
export const ontologyTypeOf = (archetype: string): string => ARCHETYPE_TO_CFN[archetype] ?? archetype;

/**
 * What `ListResources` needs in its ResourceModel for this type, as alternatives (each a list of property names). Empty when list takes no filter.
 * From the registry schema: a listener is listed per load balancer, a record set per hosted zone.
 */
export const listRequiresOf = (cfnType: string): readonly (readonly string[])[] => (cfnHandlers.types as unknown as Record<string, { listRequires: string[][] } | undefined>)[cfnType]?.listRequires ?? [];
