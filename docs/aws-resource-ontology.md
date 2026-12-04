# AWSCraft resource ontology

Stage 2, stream ONT. Code: `packages/domain-aws/src/ontology/`. Contract types: `packages/domain-aws/src/world/contract.ts`.

## How it works

Every resource the world can draw, create, change or delete has one `ResourceTypeDef`, keyed by its CloudFormation type name (`AWS::EC2::Instance`). The definition holds:

- **Identity.** `assetId` points at a row of `assets/registry/aws-assets.json` (the 2014 Simple Icons v2.4 artwork). `null` means there is no v2.4 icon for it yet and the type is drawn as a labelled plate. VPC, subnet, security group, event source mapping, region and availability zone have no icon: the first two are terrain, the others are configuration objects or structure.
- **Where it lives.** `scope` (`global`, `region`, `vpc`, `availability-zone`, `subnet`) and `containers` (the types that may spatially contain it). An S3 bucket and a Lambda function are region scope, not inside a VPC. Route 53, CloudFront and IAM are global scope and stand outside every region. An instance is subnet scope. A load balancer, target group and Auto Scaling group are VPC scope, and the group is drawn as a boundary around its members.
- **Create form.** `createSchema` is a zod schema whose keys are the CloudFormation property names, so a parsed value is a valid Cloud Control desired state. Each field carries `.describe()` (its form label) and a human validation message.
- **Operations.** `operations[]` with a support level, an `awsApi`, the IAM actions the caller needs, and `destructive` / `reversible` flags. Operations are not uniform across types: stop, start, reboot, invoke, terminate-in-group and connect-trigger exist for one type only.
- **Relations.** `relations[]` with the overlay layer (`containment`, `network`, `membership`, `traffic`, `data`, `invocation`, `security`) and whether the edge crosses a service boundary.
- **Discovery.** `discovery.handlers` is what the registry schema declares, not an assumption.

Lookups, all from `src/ontology/index.ts`: `RESOURCE_TYPES`, `typeDef`, `opDef`, `supportOf` (an unknown type or operation answers `unsupported`), `relationsOf`, `relationsOnLayer`, `containersOf`, `typesByScope`, `permissionsFor`, `listRequiresOf`, and `ontologyTypeOf(archetype)` which maps the seeded base archetypes of `src/ids.ts` (for example `alb`, `s3-bucket`, `launch-template`) to a CloudFormation type and returns any other id unchanged.

### Support levels

| Level | Meaning in this build |
| --- | --- |
| `implemented` | The Live bridge performs it generically through Cloud Control, because the registry schema declares the handler. Live is still "not verified": no real account has returned an identifiable result. |
| `simulated` | Only the sandbox performs it. In Live it needs a service API call that the bridge does not have yet. |
| `read-only` | Can be observed, not changed. |
| `unsupported` | Not offered. The operation carries a `note` that says why. |

### Where the facts come from

`assets/pipeline/index-cfn.mjs` downloads the public CloudFormation registry schema bundle into `.tmp/cfn-schema/` (never committed) and writes `assets/registry/cfn-handlers.generated.json` for the ontology's own types only: handlers, primary identifier, read-only / create-only / conditional create-only / write-only properties, the updatable properties (neither create-only nor read-only), required properties, what `ListResources` needs in its model, and the IAM actions of each handler. Adding a type to the ontology and running the script again is the whole procedure.

`cfn-handlers.test.ts` fails when the ontology drifts from that file: handler list, identifier, an `updatableProps` entry that is create-only or read-only, a create-form field that is not a property of the model (or is read-only), a required property missing from the form, a Cloud Control operation offered without its handler (or a declared handler without an `implemented` operation), and missing IAM actions. `defineType` adds each handler's registry IAM actions to the Cloud Control operations, so those lists are not hand-written.

## Types and operations

The two tables below are generated from the ontology data. `doc.test.ts` fails when they are stale; refresh them with `UPDATE_ONTOLOGY_DOC=1 npx vitest run packages/domain-aws/src/ontology/doc.test.ts`.

<!-- ontology-tables:start -->

### Types

Handlers: C create, R read, U update, D delete, L list, as declared by the CloudFormation registry schema.

| Type | Scope | Inside | Identifier | Handlers | Registry asset |
| --- | --- | --- | --- | --- | --- |
| `AWS::Region` | region | none | `RegionName` | none (not a CloudFormation type) | none |
| `AWS::EC2::AvailabilityZone` | vpc | `EC2::VPC` | `ZoneName` | none (not a CloudFormation type) | none |
| `AWS::EC2::VPC` | region | `Region` | `VpcId` | CRUDL | none |
| `AWS::EC2::Subnet` | availability-zone | `EC2::AvailabilityZone` | `SubnetId` | CRUDL | none |
| `AWS::EC2::SecurityGroup` | vpc | `EC2::VPC` | `Id` | CRUDL | `ec2:security-group` |
| `AWS::EC2::Instance` | subnet | `EC2::Subnet` | `InstanceId` | CRUDL | `ec2:instance` |
| `AWS::EC2::LaunchTemplate` | region | `Region` | `LaunchTemplateId` | CRUDL | `ec2:launch-template` |
| `AWS::AutoScaling::AutoScalingGroup` | vpc | `EC2::VPC` | `AutoScalingGroupName` | CRUDL | `autoscaling:group` |
| `AWS::Lambda::Function` | region | `Region` | `FunctionName` | CRUDL | `lambda:function` |
| `AWS::Lambda::EventSourceMapping` | region | `Region` | `Id` | CRUDL | none |
| `AWS::S3::Bucket` | region | `Region` | `BucketName` | CRUDL | `s3:bucket` |
| `AWS::RDS::DBInstance` | subnet | `EC2::Subnet` | `DBInstanceIdentifier` | CRUDL | `rds:db-instance` |
| `AWS::ElasticLoadBalancingV2::LoadBalancer` | vpc | `EC2::VPC` | `LoadBalancerArn` | CRUDL | `elb:application-load-balancer` |
| `AWS::ElasticLoadBalancingV2::Listener` | vpc | `ElasticLoadBalancingV2::LoadBalancer` | `ListenerArn` | CRUDL | `elb:listener` |
| `AWS::ElasticLoadBalancingV2::TargetGroup` | vpc | `EC2::VPC` | `TargetGroupArn` | CRUDL | `elb:target-group` |
| `AWS::Route53::HostedZone` | global | none | `Id` | CRUDL | `route53:hosted-zone` |
| `AWS::Route53::RecordSet` | global | `Route53::HostedZone` | `Name`, `HostedZoneId`, `Type`, `SetIdentifier` | CRUDL | `route53:alias-record` |
| `AWS::IAM::Role` | global | none | `RoleName` | CRUDL | `iam:role` |
| `AWS::CloudFront::Distribution` | global | none | `Id` | CRUDL | `cloudfront:distribution` |
| `AWS::SQS::Queue` | region | `Region` | `QueueUrl` | CRUDL | `sqs:queue` |
| `AWS::DynamoDB::Table` | region | `Region` | `TableName` | CRUDL | `dynamodb:table` |

### Operations

Read and list operations are `implemented` wherever the schema declares the handler and are left out of this table. The last column is the API namespace; the IAM actions of a `cloudcontrol:` call use the prefix `cloudformation:` (`operations[].permissions`).

| Type | Operation | Support | Destructive | Reversible | API behind it |
| --- | --- | --- | --- | --- | --- |
| `AWS::EC2::VPC` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::EC2::VPC` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::EC2::VPC` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::EC2::Subnet` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::EC2::Subnet` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::EC2::Subnet` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::EC2::SecurityGroup` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::EC2::SecurityGroup` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::EC2::SecurityGroup` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::EC2::Instance` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::EC2::Instance` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::EC2::Instance` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::EC2::Instance` | `start` | simulated | no | yes | `ec2:StartInstances` |
| `AWS::EC2::Instance` | `stop` | simulated | no | yes | `ec2:StopInstances` |
| `AWS::EC2::Instance` | `reboot` | simulated | no | no | `ec2:RebootInstances` |
| `AWS::EC2::LaunchTemplate` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::EC2::LaunchTemplate` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::EC2::LaunchTemplate` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::AutoScaling::AutoScalingGroup` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::AutoScaling::AutoScalingGroup` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::AutoScaling::AutoScalingGroup` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::AutoScaling::AutoScalingGroup` | `set-desired-capacity` | implemented | no | yes | `autoscaling:SetDesiredCapacity` |
| `AWS::AutoScaling::AutoScalingGroup` | `terminate-instance` | simulated | yes | no | `autoscaling:TerminateInstanceInAutoScalingGroup` |
| `AWS::Lambda::Function` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::Lambda::Function` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::Lambda::Function` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::Lambda::Function` | `update-configuration` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::Lambda::Function` | `invoke` | simulated | no | no | `lambda:Invoke` |
| `AWS::Lambda::EventSourceMapping` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::Lambda::EventSourceMapping` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::Lambda::EventSourceMapping` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::S3::Bucket` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::S3::Bucket` | `update` | implemented | no | no | `cloudcontrol:UpdateResource` |
| `AWS::S3::Bucket` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::S3::Bucket` | `connect-trigger` | simulated | no | yes | `s3:PutBucketNotificationConfiguration` |
| `AWS::RDS::DBInstance` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::RDS::DBInstance` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::RDS::DBInstance` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::ElasticLoadBalancingV2::LoadBalancer` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::ElasticLoadBalancingV2::LoadBalancer` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::ElasticLoadBalancingV2::LoadBalancer` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::ElasticLoadBalancingV2::Listener` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::ElasticLoadBalancingV2::Listener` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::ElasticLoadBalancingV2::Listener` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::ElasticLoadBalancingV2::TargetGroup` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::ElasticLoadBalancingV2::TargetGroup` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::ElasticLoadBalancingV2::TargetGroup` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::ElasticLoadBalancingV2::TargetGroup` | `register-targets` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::ElasticLoadBalancingV2::TargetGroup` | `deregister-targets` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::Route53::HostedZone` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::Route53::HostedZone` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::Route53::HostedZone` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::Route53::RecordSet` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::Route53::RecordSet` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::Route53::RecordSet` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::IAM::Role` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::IAM::Role` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::IAM::Role` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::CloudFront::Distribution` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::CloudFront::Distribution` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::CloudFront::Distribution` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::SQS::Queue` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::SQS::Queue` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::SQS::Queue` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |
| `AWS::DynamoDB::Table` | `create` | implemented | no | yes | `cloudcontrol:CreateResource` |
| `AWS::DynamoDB::Table` | `update` | implemented | no | yes | `cloudcontrol:UpdateResource` |
| `AWS::DynamoDB::Table` | `delete` | implemented | yes | no | `cloudcontrol:DeleteResource` |

<!-- ontology-tables:end -->

## What the registry schema showed (corrections to assumptions)

- **Route 53 records have Cloud Control handlers.** The brief assumed they do not. The `AWS::Route53::RecordSet` schema declares create, read, update, delete and list, so the ontology marks them `implemented`. The type is not verified against a real account, and the identifier has four parts (`Name`, `HostedZoneId`, `Type`, `SetIdentifier`). Listing needs a hosted zone in the request model (`HostedZoneId` or `HostedZoneName`): Live discovery therefore lists the hosted zones first and then the records of each zone with `HostedZoneId` in the `ResourceModel` (listeners are listed the same way per load balancer with `LoadBalancerArn`). This is tested with a fake runner only (`scripts/aws-bridge.test.mjs`); no real call was made.
- **Listeners are listed per load balancer.** The listener list handler needs `LoadBalancerArn` (or `ListenerArns`) in the request model. Use `listRequiresOf(cfnType)`.
- **Create-only properties are many.** An instance cannot change its `SubnetId`, `ImageId` or `KeyName`; a DB instance cannot change its `DBSubnetGroupName` or `MasterUsername`; an Auto Scaling group cannot be renamed; a function cannot be renamed; a bucket cannot be renamed; a target group cannot change its `Port`, `Protocol`, `TargetType` or `VpcId`. Moving a resource to another subnet is therefore a replacement, not an update, and the plan must say so.
- **Conditional create-only.** `InstanceType` and `SecurityGroupIds` of an instance, `Engine`, `MultiAZ` and `BackupRetentionPeriod` of a DB instance, and `LaunchTemplate` and `VPCZoneIdentifier` of an Auto Scaling group are create-only only under some conditions. They count as updatable, and the update may interrupt or replace the resource.
- **Read-only state.** An instance's `State` is read-only in the model. Start and stop therefore cannot be a Cloud Control update.
- **Write-only properties** (for example `MasterUserPassword` of a DB instance) are accepted but never returned by a read. The inspector must not expect them back, and they must not be journaled.
- **Models use CloudFormation's own shapes.** For example `MinSize` of an Auto Scaling group is a string in CloudFormation. The create schema uses numbers for the form; the Live bridge converts them when it builds the desired state. This is the one place where the form and the model differ in type.

## Cloud Control API: what it does and what it cannot

Sources: [resource operations](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations.html), [updating](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations-update.html), [discovering](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations-list.html), [managing requests](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations-manage-requests.html), [resource types](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-types.html), [ListResources](https://docs.aws.amazon.com/cloudcontrolapi/latest/APIReference/API_ListResources.html), [ProgressEvent](https://docs.aws.amazon.com/cloudcontrolapi/latest/APIReference/API_ProgressEvent.html). Content was rephrased for compliance with licensing restrictions.

**Asynchronous requests.** Create, update and delete return a `ProgressEvent` at once; the work continues in the background. The event carries a `RequestToken`. Poll `GetResourceRequestStatus` with that token. The event reports an `OperationStatus` of `PENDING`, `IN_PROGRESS`, `SUCCESS`, `FAILED`, `CANCEL_IN_PROGRESS` or `CANCEL_COMPLETE`, plus `Operation`, `Identifier`, `TypeName`, `StatusMessage`, a `RetryAfter` time for the next poll, and a `ResourceModel` JSON string. Requests expire after seven days. `ListResourceRequests` returns the active ones and can filter by operation and status.

**World mapping.** `PENDING` / `IN_PROGRESS` map to `creating`, `updating` or `deleting` depending on `Operation`; `SUCCESS` maps to `available` (or `deleted`); `FAILED` maps to `failed` with the `StatusMessage` shown. `RetryAfter` is the polling interval. Each poll result is an observation, so replay never calls the backend.

**One operation at a time, no rollback.** Only one operation can run on a given resource. A single request can be several service calls and can fail half way; Cloud Control does not roll back. A partial failure is therefore a normal result of a change set. `CancelResourceRequest` works only for `PENDING` and `IN_PROGRESS` requests, stops further handler calls, and does not stop work already started downstream.

**Idempotency.** Create, update and delete take a client token. Send a fresh UUID per request and reuse it on a retry.

**Credentials.** By default Cloud Control uses a temporary session made from the caller's own credentials, valid for up to 24 hours. A service role (`RoleArn`) extends that to 36 hours. The caller needs the Cloud Control actions (IAM prefix `cloudformation:`, not `cloudcontrol:`: `cloudformation:CreateResource`, `UpdateResource`, `DeleteResource`, `GetResource`, `ListResources`, `GetResourceRequestStatus`, `CancelResourceRequest`, per the [service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudcontrol.html)) and the service actions listed under each handler in the schema (generated into `cfn-handlers.generated.json`).

**Resource models are JSON.** The desired state of a create is a JSON string of property values. Reads and list results return JSON strings.

**Update is a JSON Patch.** An update is an RFC 6902 patch document against the resource model, with paths relative to the model (for example `/DesiredCapacity`). Cloud Control reads the current state, applies the patch in order to get the desired state, then calls the update handler. A failed patch (including a failed `test` operation) changes nothing. A patch that touches a create-only property fails with `NotUpdatableException`. AWS advises against using it on resources that a CloudFormation stack manages.

**Listing.** `ListResources` takes `TypeName`, optional `ResourceModel`, and a `NextToken`; it returns `ResourceDescriptions` (identifier plus properties) and a `NextToken` that is null at the end. `MaxResults` is documented as reserved (1 to 100), so do not rely on it to size pages. For some types the properties are only a subset, so follow a list with `GetResource` for the full model. Some types need a filter in `ResourceModel` (listener, record set; see above).

**Errors the bridge must map.** `ThrottlingException`, `ResourceConflictException` (another operation is running on it), `NotUpdatableException`, `UnsupportedActionException`, `TypeNotFoundException`, `NotStabilizedException`, `ServiceLimitExceededException`, `InvalidRequestException`, `ResourceNotFoundException`, `AlreadyExistsException`, `GeneralServiceException`, and the 5xx handler failures. Throttling is returned as an error with HTTP status 400. The bridge should back off and retry throttled calls with the same client token. The request-rate quotas of Cloud Control were not looked up (open question).

**Types that are not supported.** The registry contains legacy "non-provisionable" types that Cloud Control cannot use. A type supports Cloud Control when `aws cloudformation describe-type` shows a `ProvisioningType` of `FULLY_MUTABLE` or `IMMUTABLE`. All 19 real types of the ontology declare create, read, update, delete and list handlers in the schema bundle. Their `ProvisioningType` was not read from a live account (no credentials in this build).

### What Cloud Control cannot do, and the service API it needs instead

| Operation | Why Cloud Control cannot | API |
| --- | --- | --- |
| Instance `start`, `stop`, `reboot` | The instance `State` is a read-only property; these are actions, not property changes. | `ec2:StartInstances`, `ec2:StopInstances`, `ec2:RebootInstances` |
| Auto Scaling group `terminate-instance` | An action on one member, with the `ShouldDecrementDesiredCapacity` choice. | `autoscaling:TerminateInstanceInAutoScalingGroup` |
| Lambda `invoke` | An action, not a property. | `lambda:Invoke` (IAM action `lambda:InvokeFunction`) |
| S3 `connect-trigger` | The bucket's `NotificationConfiguration` can be patched, but S3 must also be allowed to call the function, which is a separate resource (`lambda:AddPermission`). The two steps are one operation for a user. | `s3:PutBucketNotificationConfiguration` and `lambda:AddPermission` |

Auto Scaling `set-desired-capacity` is `implemented` as the direct call `autoscaling:SetDesiredCapacity` (permissions `autoscaling:SetDesiredCapacity` and `autoscaling:DescribeAutoScalingGroups`), not as a Cloud Control update: the Live bridge uses the service call so it can report instances coming into service. Operations that Cloud Control can express but that also have a direct API, and which the ontology marks `implemented` through Cloud Control: Lambda `update-configuration` (the update handler calls `lambda:UpdateFunctionConfiguration`), target group `register-targets` and `deregister-targets` (update of `Targets`; the direct calls are `elasticloadbalancing:RegisterTargets` and `DeregisterTargets`).

Prerequisites that the plan must show: an S3 bucket must be empty before delete (Cloud Control does not empty it); a VPC must have no subnets, gateways or instances; a subnet must have no instances; a target group that a listener forwards to cannot be deleted; a hosted zone must hold only its NS and SOA records; a CloudFront distribution must be disabled and deployed before delete. RDS delete with no final snapshot destroys the data.

## Open questions

1. Is `AWS::Route53::RecordSet` usable through a real Cloud Control call? The schema declares handlers; `describe-type` and a real call were not run.
2. What are the Cloud Control request-rate quotas, and what backoff does the bridge need? Not found in the pages read.
3. Family for IAM: the registry now has a `security` family (green, from the 2014 IAM key sprite) and the `iam:role` asset uses it, but `Family` in `contract.ts` does not include it yet, so `AWS::IAM::Role` and `AWS::EC2::SecurityGroup` keep `group` in the ontology (requested in `.crew/aws-contract-requests.md`).
4. Should the S3 trigger be split in two plan items (permission, then notification), with `AWS::Lambda::Permission` added to the ontology?
5. RDS final snapshot: the sandbox treats delete as "no snapshot"; the Live delete option (`SkipFinalSnapshot`, snapshot identifier) is not modelled in the create schema.
6. VPC, subnet and security group have no v2.4 artwork that fits (the deck has a VPC cloud group icon and an EMF subnet icon); they stay `null` and are drawn as terrain.
