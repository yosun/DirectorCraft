# AWSCraft Live mode

Live mode lets AWSCraft discover and operate a real AWS account. It goes through a small local process, the **bridge**, that uses your own AWS CLI profile. The browser never holds credentials.

> **Status: Live AWS: not verified.** No AWS credentials existed while this was built. Every test uses a fake `aws` command runner, so no line of this has run against a real account. "Verified" is a runtime flag that becomes true only after a real account has answered an identity call and the owner has run a first discovery (see [Why `verified` is a session flag](#why-verified-is-a-session-flag)). Every claim below is marked **tested** (a test with a fake runner or fake client covers it), **documented** (taken from AWS documentation, not exercised) or **untested** (an assumption nobody has run).

## Three modes

| Mode | Bridge use | What can change |
| --- | --- | --- |
| Sandbox | never | The simulated account only. The live backend refuses to run in this mode (**tested**). |
| Planning | read-only: identity, discovery, plan previews | Nothing. Even a bridge started with `--allow-write` is not asked to apply (**tested**: the backend refuses before any call, and the bridge also requires `mode: "live"` in the apply request). |
| Live | everything the bridge allows | Only an approved change set whose plan hash matches, and only when the bridge was started with `--allow-write` (**tested**). |

There is no auto-apply by agents. An agent's change set is a plan like any other and waits for a human to approve it. The bridge cannot tell a person from an agent, so the approval step is the app's; the bridge enforces what it can see (hash, names, cost, account, mode).

## How the pieces fit

```
browser (AWSCraft)                    your machine                              AWS
 src/live/client.ts  --HTTP+token-->  scripts/aws-bridge.mjs  --execFile-->  aws CLI (your profile) --> Cloud Control, STS, ELBv2, Auto Scaling
 (no credentials)     127.0.0.1:8788   (no dependencies)         (argument array,
                                                                  never a shell)
```

- `scripts/aws-bridge.mjs` is plain Node with no dependencies and imports nothing from the TypeScript sources.
- `packages/domain-aws/src/live/` is the browser side: `protocol.ts` (zod schemas), `client.ts`, `mapping.ts` (Cloud Control resource to `ResourceRecord`), `translate.ts` (world plan item to bridge item), `backend.ts` (discovery, plan, apply, polling, adapters), `session.ts` (status and the `verified` flag).

## Run it

```
node scripts/aws-bridge.mjs --profile <name> [--port 8788] [--allow-write] [--origin <origin>]... [--max-monthly-usd 100]
```

| Flag | Meaning |
| --- | --- |
| `--profile <name>` | Required. A profile of your AWS CLI configuration. Letters, digits and `_ . @ + = , : -` only. |
| `--port 8788` | Port on `127.0.0.1`. If it is taken the bridge exits with an error; it never picks another port. |
| `--allow-write` | Allow `POST /v1/apply`. Without it every write endpoint answers 403 `read-only bridge`. |
| `--origin <origin>` | Allowed browser origin, repeatable, replaces the default `http://localhost:5173`. Exact origins only (no path, no wildcard). The deployed site is allowed only if you pass it, for example `--origin https://directorcraft.tech`. |
| `--max-monthly-usd 100` | Cost guard (see below). |

On start the bridge prints a one-time random token. Paste it into the app, or in code:

```ts
import { createBridgeClient, setLiveClient, refreshLiveStatus } from './live'; // packages/domain-aws/src/live (the package entry does not re-export it yet)
setLiveClient(createBridgeClient({ token }));   // default base URL http://127.0.0.1:8788
await refreshLiveStatus();                      // 'writable' | 'read-only' | 'unreachable'
```

`liveBackendAvailable()` returns true only after `setLiveClient`. `liveStatus()` returns `{ state, accountMasked?, verified, message? }` with `state` one of `not-configured | connected | unreachable | read-only | writable`. A new token is generated at every start, so a stale browser session gets "The bridge rejected the token".

## Safety design

| Rule | Where | Status |
| --- | --- | --- |
| Binds `127.0.0.1` only, explicit address, `exclusive`. A taken port fails. | `listen()` | **tested** (real socket on a free port; second bridge on the same port gets `EADDRINUSE`) |
| Every request needs `Authorization: Bearer <token>`; comparison is constant time. After 10 wrong tokens in a minute the bridge answers 429. | `handle()` | **tested** |
| `Origin` must be in `--origin`; `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding). A wrong origin gets 403 and no CORS header. Preflight is answered, including `Access-Control-Allow-Private-Network`. | `handle()` | **tested** |
| `aws` is run with `execFile` and an argument array, never a shell. Every value is passed as `--option=value`, so a value that starts with `-` cannot become an option. Profile, region and CloudFormation type are validated; identifiers may not contain control characters. | `execRunner`, `validate` | **tested** with hostile names (`"; touch /tmp/pwned; $(id) ...`, `--region=evil`) |
| Body limit 256 KB, 60 requests per second. | `handle()` | **tested** |
| Logs hold method, route, status and time. No headers, no bodies, no environment, no token. Operation tokens are logged as `:token`. | `log` | **tested** (grep test over logs and responses) |
| CLI error text is redacted (access keys, secret keys, session tokens, the bridge token) and cut to 500 characters. Property values that look like secrets (`*Password*`, `*Secret*`, `*Token*`, `*ApiKey*`, ... except names, ARNs and ids) and every Lambda environment variable value are replaced by `[redacted]` before they leave the bridge. | `redact`, `scrubProperties` | **tested** |
| Account pin: the first `sts get-caller-identity` pins the account id. A later change (for example another `aws sso login`) is refused with 409 until the bridge restarts. Checked on identity, discovery and apply. | `identity()` | **tested** |
| Read-only unless `--allow-write`. | `apply` | **tested** |
| Apply needs a plan: `POST /v1/plan` returns a hash per item and for the plan; apply sends those hashes back. An item whose hash does not match, or an unknown plan, is refused. Each plan item can be applied once. | `apply()` | **tested** |
| Destructive items (delete, or an update whose patch removes a property) need `confirmName` equal to the resource's display name or identifier, as recorded at discovery. | `apply()` | **tested** |
| The bridge refuses to delete or change a resource that it did not discover (or create) in this session. | `apply()` | **tested** |
| Cost guard: if the plan's total `costDeltaMonthlyUsd` is above `--max-monthly-usd` (default 100) apply needs `confirmCost: true`. The numbers come from the app's estimate; the guard stops mistakes, not a client that lies. | `planOf`, `apply()` | **tested** |
| Throttling: the bridge retries with backoff (0.5 s, 1 s, 2 s, 4 s), and a `RetryAfter` in a Cloud Control progress event is passed on as `retryAfterMs`. | `aws()`, `poll()` | **tested** |
| Partial failure: every apply item has its own result (`started`, `refused`, `failed`); one failure does not stop the others. | `apply()` | **tested** |

**Not enforced anywhere:** a person approving in the app is not checked by the bridge, and nothing stops someone who holds the token from calling `/v1/apply` directly with a valid plan. Treat the token like a password for the account the profile can change.

## Endpoints

All JSON. Schemas: `packages/domain-aws/src/live/protocol.ts`, mirrored by hand in `scripts/aws-bridge.mjs`; `packages/domain-aws/src/live/fixtures/protocol-cases.json` holds the shared valid and invalid bodies and both sides are tested against it (**tested**).

| Request | Does |
| --- | --- |
| `GET /v1/identity` | `sts get-caller-identity`. Returns the profile, the account id and ARN **masked to the last four digits**, `writable`, and the cost cap. |
| `POST /v1/discover {regions, types:[{cfnType, global?}]}` | For each type and region, Cloud Control `list-resources` (one page per call, `--starting-token` for the next, at most 50 pages), then `get-resource` for entries whose list result carries one property or none. Returns `{account, resources, errors, truncated}`. A type that fails is an entry in `errors`; the rest continues. The full account id is returned here because the world keys entities by it. Global types are queried once in `us-east-1` and reported as region `global`. |
| `POST /v1/refresh {cfnType, region, identifier}` | One `get-resource`. Used to read a resource back after an operation. |
| `POST /v1/plan {mode, items}` | Validates the items, returns a hash per item and for the plan, which items are destructive, the cost total and whether it needs `confirmCost`. Allowed on a read-only bridge. Dependents and cost estimates are computed by the app (`src/world/plan.ts`) and passed in. |
| `POST /v1/apply {planHash, mode:"live", confirmCost?, items:[{id, hash, confirmName?}]}` | Only with `--allow-write`. Starts each item and returns a token per item. |
| `GET /v1/operations/<token>` | Polls an operation the bridge started. |

Apply items are `create` (`cloudcontrol create-resource`, desired state as JSON), `update` (`update-resource`, JSON Patch), `delete` (`delete-resource`) and `set-desired-capacity` (`autoscaling set-desired-capacity --no-honor-cooldown`, a service call). Cloud Control calls carry a client token derived from the plan hash and item id, so a retry does not create twice.

### Operation status to lifecycle

| Cloud Control `OperationStatus` | `Operation` | Lifecycle in the world |
| --- | --- | --- |
| `PENDING` | any | `pending` |
| `IN_PROGRESS`, `CANCEL_IN_PROGRESS` | CREATE / UPDATE / DELETE | `creating` / `updating` / `deleting` |
| `SUCCESS` | CREATE, UPDATE | `available` (the app reads the resource back and ingests it as a discovery, so drift shows) |
| `SUCCESS` | DELETE | `deleted` and removed |
| `FAILED`, `CANCEL_COMPLETE` | any | `failed`, with the status message |

For `set-desired-capacity` the bridge reports `updating` with "N of M instances in service" until the group has exactly the desired number of instances, all `InService`, then `available`. All of this is **tested** with fake events; none of it has met a real `ProgressEvent`.

## What Live can and cannot do, per the ontology

The ontology (`src/ontology`, `docs/aws-resource-ontology.md`) says what each type supports. Live follows it.

- **Discovery.** Every non-pseudo type whose registry schema declares a list handler is listed through Cloud Control, except types that `listRequiresOf` says need a parent. `AWS::ElasticLoadBalancingV2::Listener` and `AWS::Route53::RecordSet` are listed per parent, because Cloud Control needs `LoadBalancerArn` or `HostedZoneId` in the `ResourceModel` of `ListResources`: the bridge lists the load balancers (or hosted zones) first, then calls `list-resources` once per parent with `--resource-model={"HostedZoneId":"..."}` (**tested** with the fake runner, never against real AWS). A parent whose children cannot be listed is an `errors` entry without an identifier, and a parent list that stops early is a `truncated` entry for the child type, so the app does not reconcile (and so does not delete) records or listeners it did not see. Records are reported in region `global`. `AWS::Region` and `AWS::EC2::AvailabilityZone` are structural containers, not AWS resources. The discovery result always carries a summary that lists every skipped type with its reason, every error, every incomplete type, and any resource of a type the ontology does not define (**tested**).
- **Create, update, delete.** Offered only where the ontology marks the operation `implemented`: the Cloud Control handlers the type declares. `toBridgeItem` (`translate.ts`) refuses anything else with the ontology's own note before a call is made, for example start, stop and reboot of an instance, terminating one instance of a group, invoking a function, and connecting an S3 trigger (**tested**). Numbers the form takes but CloudFormation holds as strings (Auto Scaling `MinSize`, `MaxSize`, `DesiredCapacity`, `Cooldown`) are converted (**tested**, hand-kept list).
- **Set desired capacity** is a service call, so the bridge can report instances coming into service. The ontology describes it the same way (`awsApi` `autoscaling:SetDesiredCapacity`, permissions `autoscaling:SetDesiredCapacity` and `autoscaling:DescribeAutoScalingGroups`).
- **What Live never knows and never invents:** monthly cost, utilisation, health, exposure, security findings. `monthlyCostUsd` stays `undefined`, health and exposure are `unknown`, findings are `0`, and the filter says "cost unknown". A resource that is listed and has no status property is `available`; an unrecognised status value is `unknown`.
- **Relations** come from `relations[].derivedFrom` when it is a property path (`VpcConfig.SubnetIds`, `Role`, `VPCZoneIdentifier`, `SubnetId`, `DistributionConfig.Origins[].DomainName`) or `tag <key>`. Prose sources ("listeners of the load balancer", "a recorded edge") are skipped. An ARN is converted to the identifier the target is discovered with (IAM role name, function name, SQS queue URL, DynamoDB table name, S3 bucket name); load balancer and target group ARNs stay ARNs because Cloud Control identifies them by ARN. A relation whose value is not a target identifier (a DB subnet group name, a CloudFront origin domain) becomes an edge that never finds its target, and is drawn nowhere (**tested** against the real ontology).

## Reconciliation and drift

`discover()` returns observations: `resource.discovered` per resource, then `resource.reconciled { scope, seen }` for each type and region that was listed **completely**. A type that failed or stopped at the page cap gets no reconcile, because an empty `seen` would delete everything the world knows about it (**tested**). The scope string is `<account>|<region>|<cfnType>` and `seen` holds entity ids (`resourceEntityId`). A resource that changed in AWS shows as a discovery of an existing entity (WORLD projects only the changed props). After an apply, a successful create or update is read back and ingested the same way.

A resource created through Live appears when Cloud Control reports success, because its identifier is only known then. A partially applied change set leaves each item in its own state; there is no rollback.

Followed operations live in memory. After a reload they are gone (replay makes no backend calls); a discovery brings the world back in line.

## IAM permissions

Cloud Control's IAM prefix is `cloudformation:`, not `cloudcontrol:` ([AWS documentation](https://docs.aws.amazon.com/cloudcontrolapi/latest/userguide/security.html) and the [service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudcontrol.html), checked while writing this). `sts:GetCallerIdentity` needs no permission. Cloud Control also calls the underlying services with your credentials, so each type needs the service actions its registry handlers declare.

**Read-only discovery** (the union of the list and read handler actions of the ontology's types from `assets/registry/cfn-handlers.generated.json`, plus the Cloud Control actions; `kms:Decrypt` and `managed-fleets:Get*`, which appear in some handler lists, are left out on purpose). **Untested:** the registry lists are a lower bound for a real call; an `AccessDenied` in a discovery `errors` entry names the missing action.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CloudControlRead",
      "Effect": "Allow",
      "Action": ["cloudformation:ListResources", "cloudformation:GetResource", "cloudformation:GetResourceRequestStatus"],
      "Resource": "*"
    },
    {
      "Sid": "ServiceReadForOntologyTypes",
      "Effect": "Allow",
      "Action": [
        "autoscaling:Describe*",
        "cloudfront:GetDistribution", "cloudfront:GetDistributionConfig", "cloudfront:ListDistributions", "cloudfront:ListTagsForResource",
        "dynamodb:DescribeContinuousBackups", "dynamodb:DescribeContributorInsights", "dynamodb:DescribeKinesisStreamingDestination", "dynamodb:DescribeTable", "dynamodb:DescribeTimeToLive", "dynamodb:GetResourcePolicy", "dynamodb:ListTables", "dynamodb:ListTagsOfResource",
        "ec2:DescribeAccountAttributes", "ec2:DescribeAvailabilityZones", "ec2:DescribeInstanceAttribute", "ec2:DescribeInstanceCreditSpecifications", "ec2:DescribeInstances", "ec2:DescribeInternetGateways", "ec2:DescribeLaunchTemplates", "ec2:DescribeNetworkAcls", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSecurityGroups", "ec2:DescribeSubnets", "ec2:DescribeVolumes", "ec2:DescribeVpcAttribute", "ec2:DescribeVpcEncryptionControls", "ec2:DescribeVpcs",
        "elasticloadbalancing:DescribeCapacityReservation", "elasticloadbalancing:DescribeListenerAttributes", "elasticloadbalancing:DescribeListeners", "elasticloadbalancing:DescribeLoadBalancerAttributes", "elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeTags", "elasticloadbalancing:DescribeTargetGroupAttributes", "elasticloadbalancing:DescribeTargetGroups", "elasticloadbalancing:DescribeTargetHealth",
        "iam:GetRole", "iam:GetRolePolicy", "iam:ListAttachedRolePolicies", "iam:ListRolePolicies", "iam:ListRoles",
        "lambda:GetEventSourceMapping", "lambda:GetFunction", "lambda:GetFunctionCodeSigningConfig", "lambda:GetFunctionRecursionConfig", "lambda:GetFunctionScalingConfig", "lambda:GetRuntimeManagementConfig", "lambda:ListEventSourceMappings", "lambda:ListFunctions", "lambda:ListTags",
        "rds:DescribeDBInstances",
        "route53:GetHostedZone", "route53:ListHostedZones", "route53:ListQueryLoggingConfigs", "route53:ListResourceRecordSets", "route53:ListTagsForResource",
        "s3:GetAccelerateConfiguration", "s3:GetAnalyticsConfiguration", "s3:GetBucketAbac", "s3:GetBucketCORS", "s3:GetBucketDefaultStorageClass", "s3:GetBucketLogging", "s3:GetBucketMetadataTableConfiguration", "s3:GetBucketNotification", "s3:GetBucketObjectLockConfiguration", "s3:GetBucketOwnershipControls", "s3:GetBucketPublicAccessBlock", "s3:GetBucketTagging", "s3:GetBucketVersioning", "s3:GetBucketWebsite", "s3:GetEncryptionConfiguration", "s3:GetIntelligentTieringConfiguration", "s3:GetInventoryConfiguration", "s3:GetLifecycleConfiguration", "s3:GetMetricsConfiguration", "s3:GetReplicationConfiguration", "s3:ListAllMyBuckets", "s3:ListBucket", "s3:ListTagsForResource",
        "sqs:GetQueueAttributes", "sqs:ListQueueTags", "sqs:ListQueues",
        "ssm:DescribeAssociation", "ssm:ListAssociations"
      ],
      "Resource": "*"
    }
  ]
}
```

**Write access** is a separate, larger decision. Add `cloudformation:CreateResource`, `cloudformation:UpdateResource`, `cloudformation:DeleteResource`, `autoscaling:SetDesiredCapacity` and `autoscaling:DescribeAutoScalingGroups`, plus the create, update and delete actions the registry lists for **only the types you want to change** (the ontology tables show them per operation). `iam:PassRole` is needed only if you give Cloud Control a role, which the bridge does not. Prefer a role that can change one environment and nothing else.

## A controlled account for the first run

1. Use an AWS account that holds nothing you care about (a new member account of your organization, or a new standalone account). Never the production account.
2. Set a budget alarm on that account before anything else.
3. Create an IAM Identity Center user, or an IAM role, with only the read-only policy above. Configure it: `aws configure sso --profile awscraft-lab`, then `aws sso login --profile awscraft-lab`. Check with `aws sts get-caller-identity --profile awscraft-lab`. If this fails the bridge will fail the same way.
4. Start the bridge read-only: `node scripts/aws-bridge.mjs --profile awscraft-lab`. Paste the token. Run a discovery in Planning mode. Look at the summary: errors name missing permissions.
5. Only when discovery looks right, create a second profile with write access to the types you will change, and start the bridge with `--allow-write --max-monthly-usd <small number>`.
6. When done: stop the bridge (Ctrl-C), `aws sso logout`, delete what you created.

## The deployed site needs infrastructure work first (owner only)

The deployed site's Content-Security-Policy is `connect-src 'self' blob:` (`infra/hosting.config.json`). A page served from directorcraft.tech cannot call `http://127.0.0.1:8788` until `connect-src` also allows it. That is an infrastructure change and belongs to the owner; this stream did not change it. Running the app locally (`pnpm dev`, origin `http://localhost:5173`) needs no change.

Two browser behaviours are **untested** and the owner should check them with a real browser once the policy allows it: whether `upgrade-insecure-requests` (also in that policy) leaves a loopback `http://127.0.0.1` request alone, as the Mixed Content specification says it should; and whether the browser asks for "local network access" permission before a public page may reach `127.0.0.1` (the bridge answers the `Access-Control-Request-Private-Network` preflight for this). Safari has blocked mixed-content requests to `localhost` in the past.

## Why `verified` is a session flag

`liveStatus().verified` is false at boot, in every test, and in every new session. It becomes true only when both hold: the bridge returned an identity (`accountMasked`), and a discovery in the same session returned an account whose last four digits match it. It resets when the client is cleared and when a later identity reports another account. Labels follow it: `Live AWS: not verified`, then `Live AWS`. This is deliberate: the label says a real account answered in front of its owner, not that the code compiles. The flag is not stored anywhere, so a journal cannot claim verification it did not witness.

## What is verified in this build

| Claim | Evidence |
| --- | --- |
| Bridge security rules above | `scripts/aws-bridge.test.mjs` (fake runner, one loopback socket) |
| Protocol schemas and the hand-written mirror agree | `protocol-cases.json` used by `client.test.ts` and `aws-bridge.test.mjs` |
| Mapping, discovery summary, reconcile rules, apply gating, polling, adapter, replay makes zero calls | `packages/domain-aws/src/live/*.test.ts` with a fake client |
| Anything against real AWS: output shapes of `aws cloudcontrol list-resources` with `--no-paginate --starting-token`, `get-resource`, `get-resource-request-status`, `create/update/delete-resource`, `autoscaling set-desired-capacity`, `elbv2 describe-*`; `aws` accepting `--option=value` for every option used; the IAM list above; browser access from the deployed origin | **Not verified.** The fixtures were written from the AWS CLI reference pages. |

## Known limits

- `get-resource` for sparse list entries runs one at a time; a large account is slow.
- Discovery stops at 50 pages per type and region and says so.
- Followed operations are not persisted.
- One account per bridge process (pinned), one profile.
- No `RoleArn`, no assume-role chaining flags; use a profile that does it.
- Route 53 record sets are not discovered. Instance start/stop, instance termination in a group, function invoke and S3 triggers are not offered.
- Cost deltas come from the app's estimate.
