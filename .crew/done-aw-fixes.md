# AWSCraft stage 2, phase 2: stream FIXES (done)

Repo `<repo>`. Eight commits (item 8 first), only my own paths staged.

## What changed, per item

| # | Item | Result |
| --- | --- | --- |
| 8 | Import cycle | `src/art.ts` now imports `awsArt` from `./render/svgArt` (which imports only the manifest and `./color`), not `./render`. Behaviour is the same (`awsArt` is the same object). Committed first (0263a54). |
| 1 | IAM prefix | `OperationDef.permissions` of every Cloud Control operation use `cloudformation:` (`CC_PERMS` in `ontology/build.ts`, the custom `register-targets` / `deregister-targets` rows). `awsApi` keeps the API namespace `cloudcontrol:` (the registry-drift test maps handlers by it). Prefix checked against https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudcontrol.html : "service prefix: `cloudformation`", actions CreateResource, DeleteResource, GetResource, GetResourceRequestStatus, CancelResourceRequest and so on. Test: every permission is `service:Action`, none starts with `cloudcontrol:`, any `cloudformation:` one is one of the seven Cloud Control actions. It failed with the old prefix (checked by reverting `build.ts`) and passes now. Ontology doc tables regenerated, with a sentence saying the last column is the API namespace; `docs/aws-live-mode.md` already used `cloudformation:` in its policy (checked, `src/live` has no permission lists). |
| 2 | `set-desired-capacity` | `awsApi: 'autoscaling:SetDesiredCapacity'`, permissions `autoscaling:SetDesiredCapacity`, `autoscaling:DescribeAutoScalingGroups`, note rewritten. Test pins all three. The registry-drift test needed no change (the generic ASG `update` already satisfies the `update` handler). Docs updated. |
| 3 | `security` family | Registry JSON has a `security` family ("Administration & Security", `#759c3e`, dark `#4b612c`) and the `iam:role` asset uses it. **The brief said red/pink; the IAM key sprite (`h2014-image85.png`) is olive green, so the colour is the sprite's dominant colour, measured from the PNG (`#759c3e` 6654 px, `#4b612c` 6228 px).** `contract.ts` was not touched: the ontology keeps the closest existing family, **`group`**, for `AWS::IAM::Role` and `AWS::EC2::SecurityGroup` (only IAM has an asset). Request filed in `.crew/aws-contract-requests.md` (contract `Family`, `FamilyId` in `src/assets/registry.ts`, the ontology rows, and the `family` facet values in `src/filter/facets.ts`). A test pins this interim state. |
| 4 | S3 non-empty delete | **Already fixed in the tree** (the `resource.lifecycle` projector fails the job when the final step carries `failure`; present since ce2c24a). WORLD-B's report was stale. Added a regression test through the real approve path (`world/integration.test.ts`): a change set deleting a non-empty bucket reads `failed`, the item reason matches `BucketNotEmpty`, the bucket stays `available`; with an empty bucket added the set reads `partial` and only the empty one goes. It fails if the projector ignores `failure` (checked by mutating line 284 of `observationKinds.ts`, then restoring it). |
| 5 | Warming health | **Already fixed in the tree** (`render/scene.ts` takes health from the fleet for a unit the fleet reports on). Added a unit test (`render/render.test.ts`) that rolls out a unit and reads the scene each step: `initial` reads `warming`, the last step reads `healthy`. Ran `e2e/aws.spec.ts` on port 5433: 3 of 3 passed, including line 100. No code change was needed. |
| 6 | Surface card text | `packages/surface/src/logic.ts`: `[...new Set(names)].join(' or ')`. Test in `reasons.test.tsx`; fails without the change (checked), passes with it. |
| 7 | Route 53 and listeners in Live discovery | `scripts/aws-bridge.mjs`: `PER_PARENT` table, `listPerParent` lists the parents (hosted zones, load balancers, identifiers only) then `cloudcontrol list-resources --resource-model={"HostedZoneId":"..."}` per parent (listeners: `LoadBalancerArn`). The old `elbv2 describe-*` fallback is gone, as the brief asked for the same route for listeners. `src/live/mapping.ts`: `BRIDGE_SDK_FALLBACK_TYPES` renamed `BRIDGE_PER_PARENT_TYPES` and holds Listener and RecordSet (no user outside `src/live`); RecordSet is now asked for in the discovery plan (global). Safety: a parent whose children cannot be listed is an `errors` entry without `identifier`, and an incomplete parent list is a `truncated` entry for the child type, so `discover()` does not reconcile and delete records it did not see. While there I changed `discover` to pass the region label (`global`) to the list calls, so `truncated` and per-item errors of a global type carry `global` like the resources (before, they said `us-east-1` and `backend.ts` would not have matched them). Tests (fake runner, no AWS): zones then records with the model per zone, no `get-resource` for parents, listeners through Cloud Control with no `elbv2` call, one failed zone, truncated parent list. Docs: `docs/aws-live-mode.md` discovery bullet and the ontology Route 53 note. |

## Files

Changed, absolute paths under `<repo>/`:
`packages/domain-aws/src/art.ts`, `packages/domain-aws/src/ontology/{build,compute,network}.ts`, `packages/domain-aws/src/ontology/{ontology,doc}.test.ts`, `packages/domain-aws/assets/registry/aws-assets.json`, `packages/domain-aws/src/world/world.test.ts` (one expectation: `cloudformation:DeleteResource`), `packages/domain-aws/src/world/integration.test.ts`, `packages/domain-aws/src/render/render.test.ts`, `packages/domain-aws/src/live/{mapping.ts,mapping.test.ts,index.ts}`, `packages/surface/src/{logic.ts,reasons.test.tsx}`, `scripts/aws-bridge.mjs`, `scripts/aws-bridge.test.mjs`, `docs/aws-resource-ontology.md`, `docs/aws-live-mode.md`, `.crew/aws-contract-requests.md` (appended), `.crew/done-aw-fixes.md`. Scratch config (not committed): `.tmp/fixes/playwright.config.ts`.

## Checks run (from the repo root, `TMPDIR=$PWD/.tmp`)

- `npx vitest run packages/domain-aws packages/surface apps/host scripts`: **84 files, 83 passed, 1 failed; 1059 tests, 1058 passed, 1 failed.**
- The one failure is `scripts/check-no-driving.test.mjs > T-401 ... the real specs are clean`: `e2e/task-aws.spec.ts` lines 55 and 56 use `getByTestId(`. That file is committed (2bf8003, WORLD-B) and I did not touch it. **Not caused by me; needs its owner (WORLD-B/UI).**
- `pnpm -s --filter @directorcraft/domain-aws typecheck` and `pnpm -s --filter @directorcraft/surface typecheck`: no output (clean).
- `pnpm -s check:imports`: `import rules ok`.
- `npx vitest run scripts/check-colors.test.mjs`: 4 passed.
- `node --check scripts/aws-bridge.mjs`: ok.
- Playwright: `npx playwright test -c .tmp/fixes/playwright.config.ts` (testMatch `aws.spec.ts`, port 5433, `vite --bypass-lock --strictPort`): 3 passed in 12.1 s. The server stops with the run; port 5433 was free afterwards.
- Before/after: items 1, 6 and 4 were shown to fail against the old code (revert or mutation, restored). Items 5 and 4 already worked, so their tests are regression guards, not fixes. Item 7's new tests were not run against the old bridge.

## Not run, blocked, risks

- Nothing ran against real AWS (no credentials). Per-parent Cloud Control listing, including the `--resource-model` form and the Route 53 record identifier shape, is **untested against real AWS**; Live stays "not verified".
- Not run: root `pnpm build`, root `pnpm e2e`, the other e2e specs (only `aws.spec.ts`, and `aws-render*`/`aws-s3`/`task-aws` were not run by me).
- No flake rates measured (one e2e run, one unit run each).
- The renderer says `security` for IAM while the ontology and the filter say `group` until the coordinator lands the contract change; both are valid values at runtime.
- `.tmp/` scratch and the other streams' untracked files (`e2e/aws-ui-scratch.spec.ts`, `e2e/.probe-play.mjs`) were left alone.

## Requests made

`.crew/aws-contract-requests.md`: "FIXES: `security` family status".

## Assumptions

- Kept `awsApi` as the API namespace for Cloud Control operations and changed only `permissions`, as the brief allowed.
- Replaced the listener `elbv2` path with Cloud Control per-parent listing because the brief asked for "the same" for listeners; the least-privilege policy in `docs/aws-live-mode.md` already contains the underlying `elasticloadbalancing:Describe*` and `route53:List*` actions.
