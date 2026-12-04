# Stream ONT: resource ontology and AWS API research

Owns: `packages/domain-aws/src/ontology/**`, `docs/aws-resource-ontology.md`, `packages/domain-aws/assets/pipeline/index-cfn.mjs`, `packages/domain-aws/assets/registry/cfn-handlers.generated.json`, and rows added to `packages/domain-aws/assets/registry/aws-assets.json` (additive only).

## Goal
A capability-driven resource ontology: for each resource type, its visual identity, create/update configuration schema, supported operations (with honest support levels), lifecycle states, valid relations, spatial containment scope, IAM permissions, and discovery/reconciliation mechanism. Types and field meanings are in `src/world/contract.ts` (`ResourceTypeDef`, `OperationDef`, `RelationDef`, `DiscoveryDef`). Other streams are waiting on your exports.

## Deliver in two steps
**Step 1, within about 15 minutes, commit "ontology v0"** so WORLD, FILTER, RENDER and LIVE can build on it. From what you already know: `RESOURCE_TYPES` for the types below, with realistic operation tables, relations, scopes and zod create schemas (`.describe()` on every field = the form label; human validation messages). Exports from `src/ontology/index.ts`:
- `RESOURCE_TYPES`, `typeDef(cfnType)`, `opDef(cfnType, opId)`, `supportOf(cfnType, opId)`
- `ontologyTypeOf(archetype)`: maps the seeded base archetype ids in `src/ids.ts` `ARCH` (region, vpc, availability-zone, subnet, route53-alias, alb, listener, target-group, ec2-unit, rds-instance, asg, launch-template, s3-bucket, cloudfront-distribution, lambda-function) to a cfnType, and returns an unknown cfnType unchanged.
- `relationsOf(cfnType)`, `containersOf(cfnType)`, `typesByScope(scope)`
- `permissionsFor(cfnType, opId)`

**Step 2: verify against reality and amend.** Do not assume uniform CRUD. Read the CloudFormation registry schema of each type (handlers create/read/update/delete/list, primaryIdentifier, readOnlyProperties, createOnlyProperties, writeOnlyProperties). Public schema bundle: `https://schema.cloudformation.us-east-1.amazonaws.com/CloudformationSchema.zip` (download into `.tmp/cfn-schema/`, never commit it). Write `assets/pipeline/index-cfn.mjs` that unpacks it and emits `assets/registry/cfn-handlers.generated.json` for ONLY the types in the ontology (small file). Then make the ontology's `discovery.handlers`, `identifier`, `updatableProps` (= properties that are not createOnly/readOnly) and operation `support` agree with it, and add a test that fails when they drift. Also research and record: Cloud Control API behaviour (async `RequestToken`, `GetResourceRequestStatus`, progress events, `ListResources` pagination, resource models as JSON, update as JSON Patch, types not supported, throttling), and which of our operations are NOT possible through Cloud Control and need a service API (for example `autoscaling:TerminateInstanceInAutoScalingGroup`, `lambda:Invoke`, `ec2:StartInstances/StopInstances`, `s3:PutBucketNotificationConfiguration`).

## Types (minimum)
Real: `AWS::EC2::Instance`, `AWS::EC2::VPC`, `AWS::EC2::Subnet`, `AWS::EC2::LaunchTemplate`, `AWS::EC2::SecurityGroup`, `AWS::AutoScaling::AutoScalingGroup`, `AWS::Lambda::Function`, `AWS::Lambda::EventSourceMapping`, `AWS::S3::Bucket`, `AWS::RDS::DBInstance`, `AWS::ElasticLoadBalancingV2::LoadBalancer`, `...::Listener`, `...::TargetGroup`, `AWS::Route53::HostedZone`, `AWS::Route53::RecordSet`, `AWS::IAM::Role`, `AWS::CloudFront::Distribution`, `AWS::SQS::Queue`, `AWS::DynamoDB::Table`. Pseudo (`pseudo: true`): `AWS::Region` (scope global container of regions: use scope `region` with no containers) and `AWS::EC2::AvailabilityZone`.

Per type give: `assetId` (a row in `aws-assets.json`; add a row when v2.4 has a matching icon in `assets/registry/historical-2014.generated.json`, else `null`), family, scope and containers (S3 bucket and a Lambda without VPC config are region scope, NOT inside a VPC; Route 53, CloudFront, IAM are global scope; Instance is subnet scope; ALB spans subnets), lifecycle states reachable, operations. Operations to cover where they really exist:
- Instance: create (RunInstances / CC), update (instance type, tags), delete (terminate), start, stop, reboot.
- AutoScalingGroup: create, `set-desired-capacity` (autoscaling:SetDesiredCapacity; also an update of DesiredCapacity via CC), update (min, max), `terminate-instance` (TerminateInstanceInAutoScalingGroup with ShouldDecrementDesiredCapacity), delete.
- Lambda Function: create (needs role, runtime, handler, code), `update-configuration` (memory, timeout, env, runtime, description), invoke (test invoke), delete.
- S3 Bucket: create, update (versioning, encryption), connect trigger (event notification to a Lambda), delete (must be empty: a real prerequisite).
- RDS DBInstance: create, update (class, multi-AZ, backup retention), delete (skip final snapshot is a destructive option).
- LoadBalancer/Listener/TargetGroup: create/update/delete, register/deregister targets.
- RecordSet: change record (Route 53 is not in Cloud Control for records; say so, use `route53:ChangeResourceRecordSets`).
`support` per operation: `implemented` only where `src/live` can really perform it (Cloud Control generic create/update/delete for types whose schema declares those handlers; discovery/read for types with list+read); `simulated` where only the sandbox does it; `read-only`; `unsupported` with a `note` that says why. Ask LIVE via `.crew/aws-contract-requests.md` is not needed: LIVE implements Cloud Control generically, so a handler declared in the schema means `implemented`.

Relations (layers in contract): Instance -> Subnet (containment/network), Instance -> SecurityGroup (security), Instance <- ASG member-of (membership), TargetGroup -> Instance routes-to (traffic), Listener -> TargetGroup forwards-to, LoadBalancer -> Listener has-listener, RecordSet -> LoadBalancer alias-of (traffic), Lambda -> Role (security, cross-service), Lambda -> Subnet (network, only when VpcConfig), S3 Bucket -> Lambda triggers (invocation, cross-service), Lambda -> S3 Bucket / DynamoDB / RDS reads-from/writes-to (data; derived from env vars or recorded edges), EventSourceMapping: SQS/DynamoDB stream -> Lambda (invocation), ASG -> LaunchTemplate launched-from, DBInstance -> Subnet placed-in.

## Doc
`docs/aws-resource-ontology.md`: how the ontology works, the table of every type with handlers/identifier/support per operation (generated from your data by a script or kept in sync by a test), what Cloud Control can and cannot do, sources as links (never more than 30 consecutive words quoted), and the open questions.

## Tests
`src/ontology/*.test.ts`: every type has a registry asset or an explicit null; every relation target exists; every operation has permissions and a support level; destructive operations are marked; no fictional vocabulary; handlers file agrees with the ontology; `ontologyTypeOf` covers every `ARCH` id; the create schemas parse a valid sample and reject an invalid one with a human message.
