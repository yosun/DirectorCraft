# Done: AWSCraft stage 2, stream ONT

Status: complete. Both steps delivered. Live is "not verified": no AWS credentials in this build, nothing was run against a real account.

## Commits
- `d7393e4` ontology v0 (within the 15 minute window; typecheck and import check clean at that commit)
- `21d4253` handlers, identifiers and IAM actions from the CloudFormation registry schema, with a drift test
- `0bdc57a` registry rows and sprites for SQS queue, DynamoDB table, CloudFront distribution, IAM role
- `5900251` doc with generated tables, target registration through Cloud Control, doc sync test

## What changed
- `RESOURCE_TYPES`: 21 types (19 real, 2 pseudo: `AWS::Region`, `AWS::EC2::AvailabilityZone`). The 19 real ones are the list in the brief. Exports from `src/ontology/index.ts`: `RESOURCE_TYPES`, `typeDef`, `opDef`, `supportOf`, `ontologyTypeOf`, `relationsOf`, `containersOf`, `typesByScope`, `permissionsFor`, plus two additions: `relationsOnLayer(cfnType, layer)` and `listRequiresOf(cfnType)`.
- Spatial chain: Region > VPC (scope region) > Availability Zone (scope vpc) > Subnet (scope availability-zone) > Instance / DB instance (scope subnet). Security group, Auto Scaling group, load balancer, target group: scope vpc. Listener: scope vpc, inside its load balancer. S3, Lambda, SQS, DynamoDB, launch template, event source mapping: scope region, inside the Region (not a VPC). Route 53 zone, record set, IAM role, CloudFront: scope global, no region.
- `ontologyTypeOf` maps all 15 `ARCH` ids; an unknown id comes back unchanged.
- Create schemas use CloudFormation property names, so a parsed value is a valid Cloud Control desired state; every field has `.describe()` and human messages.
- IAM actions of Cloud Control operations come from the registry schema (added by `defineType`), not from hand-written lists.
- Registry: four rows added to `assets/registry/aws-assets.json` (`sqs:queue` image118, `dynamodb:table` image54, `cloudfront:distribution` image44, `iam:role` image85, the IAM product icon because the v2.4 role icon is EMF only). VPC, subnet, security group, event source mapping have no usable v2.4 PNG: `assetId: null`.

## Files
- `<repo>/packages/domain-aws/src/ontology/` : `index.ts build.ts compute.ts network.ts data.ts global.ts ontology.test.ts cfn-handlers.test.ts doc.test.ts`
- `<repo>/packages/domain-aws/assets/pipeline/index-cfn.mjs`
- `<repo>/packages/domain-aws/assets/registry/cfn-handlers.generated.json` (54 kB, 19 types)
- `<repo>/packages/domain-aws/assets/registry/aws-assets.json` (4 rows added)
- `<repo>/docs/aws-resource-ontology.md`
- Outside my ownership list, additive only, required by the registry validation: 8 new files `packages/domain-aws/assets/sprites/h2014-image{118,44,54,85}[.sil].png` and 4 new entries in `packages/domain-aws/assets/sprites/index.json`. Running `build-sprites.mjs` rewrote every existing sprite (different bytes on this machine); I restored those from git and kept only the new files. Existing sprite entries are unchanged.
- `<repo>/.crew/aws-contract-requests.md` created with two entries (left uncommitted: shared file).

## Findings that differ from the brief (read these)
1. **Route 53 records have Cloud Control handlers.** The `AWS::Route53::RecordSet` schema declares create, read, update, delete, list. Per the brief's own rule (declared handler means `implemented`) record operations are `implemented`, with a note "not verified against a real account". The brief said records are not in Cloud Control. I could not confirm either way without credentials (`describe-type` ProvisioningType not read). Identifier is four-part (`Name`, `HostedZoneId`, `Type`, `SetIdentifier`).
2. **Listener and RecordSet list need a parent** in the request model (`LoadBalancerArn`, `HostedZoneId`). Exposed as `listRequiresOf`. LIVE must list those per parent.
3. **Many create-only properties.** Instance `SubnetId` / `ImageId` / `KeyName`, DB `DBSubnetGroupName` / `MasterUsername`, names of ASG, function, bucket, target group `Port` / `Protocol` / `VpcId` / `TargetType`, security group `GroupDescription` and `GroupName`. Moving a resource to another subnet is a replacement. `InstanceType`, `SecurityGroupIds`, DB `Engine` / `MultiAZ` / `BackupRetentionPeriod`, ASG `LaunchTemplate` / `VPCZoneIdentifier` are conditionally create-only (counted as updatable).
4. The drift test caught three of my own v0 mistakes at once: `GroupDescription` listed as updatable, `Tags` on a hosted zone (the property is `HostedZoneTags`), and the record set identifier.
5. **Operations marked `implemented` through Cloud Control although the brief lists a service API:** `set-desired-capacity` (CC update of `DesiredCapacity`), `update-configuration` of a function, `register-targets` / `deregister-targets` (CC update of `Targets`). Each note names the direct API. Marked `simulated` (service API needed, no bridge adapter): instance `start`, `stop`, `reboot`; ASG `terminate-instance`; Lambda `invoke`; S3 `connect-trigger` (two calls: `lambda:AddPermission` then the bucket notification).
6. Write-only properties (for example `MasterUserPassword`) never come back from a read; the inspector must not expect them and the journal must not store them.

## Checks run (from the repo root, all after the last commit)
- `npx vitest run packages/domain-aws/src/ontology packages/domain-aws/src/assets` : 4 files, 96 tests passed (ontology 90: ontology.test 11, cfn-handlers.test 77, doc.test 2; assets 6). Run three times, 96/96 each time (flake rate 0 of 3).
- `pnpm -s check:imports` : `import rules ok`.
- `npx vitest run scripts/check-colors.test.mjs` : 4 passed.
- `pnpm -s --filter @directorcraft/domain-aws typecheck` : 6 errors, all in `src/render/*` (another stream's unfinished work, for example `src/render/engine.ts(5,10): Module './art' has no exported member 'BODY_BOX'`, `AwsIsoView.tsx(436,19)`). None in `src/ontology` or `src/assets`; it was clean at commits d7393e4 and 21d4253. Not fixed, per the rules.
- `node packages/domain-aws/assets/pipeline/index-cfn.mjs` re-run at the end: same output (deterministic; the file only changes when AWS changes a schema).

## Not run / not verified
- Nothing against real AWS. `ProvisioningType` of the 19 types, Cloud Control request-rate quotas and the real behaviour of RecordSet through Cloud Control are open (listed in the doc).
- Whole unit suite, e2e, production build: not run (not in scope for this stream).
- `src/live`, WORLD and RENDER do not consume the new exports yet; I did not check their code against the ontology.
- Zod create schemas parse-tested for 5 types (instance, ASG, function, bucket, DB instance) with a valid sample and 7 invalid cases; the other 14 are covered by the structural checks only (field names against the model, required fields, labels).

## Assumptions
- `reversible: true` for create/update means a counter-operation exists in AWS (delete, change back); delete and terminate are `reversible: false`; S3 update is `false` (versioning cannot be removed once enabled).
- `AWS::EC2::AvailabilityZone` has scope `vpc` and container VPC so the chain Region > VPC > AZ > Subnet holds. WORLD may place it differently; change both fields in `network.ts`.
- Costs are rough monthly defaults (instance 7.59, ALB 16.43, DB instance 12.41, hosted zone 0.5, usage types 0 to 1 USD).
- Family of IAM role is `group` until a `security` family exists (request made).
- `MinSize`/`MaxSize`/`DesiredCapacity` are numbers in the form and strings in CloudFormation; the Live bridge converts.

## Requests made
See `.crew/aws-contract-requests.md`: a `security` family; `listRequiresOf` for LIVE.

## Sources (links only; no long quotations)
Cloud Control user guide pages for [resource operations](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations.html), [update](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations-update.html), [list](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations-list.html), [requests](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-operations-manage-requests.html), [types](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/resource-types.html); API reference [ListResources](https://docs.aws.amazon.com/cloudcontrolapi/latest/APIReference/API_ListResources.html) and [ProgressEvent](https://docs.aws.amazon.com/cloudcontrolapi/latest/APIReference/API_ProgressEvent.html); schema bundle `https://schema.cloudformation.us-east-1.amazonaws.com/CloudformationSchema.zip` (kept in `.tmp/cfn-schema/`, not committed).
