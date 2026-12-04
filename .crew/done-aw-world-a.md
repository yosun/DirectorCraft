# Done: AWSCraft stage 2, stream WORLD-A (the sandbox account, discovery, placement, lifecycle)

Commits (my paths only): `eb5e71d` (signature stubs, landed first so WORLD-B could code against them), `ce2c24a`, `ce2d9ee`, and the placement/wording fix after it. `git log --oneline` shows them as `feat(aws-world)` / `fix(aws-world)`.

## What changed
- **Entities now enter through observations.** One source `aws-sim-discovery` (observer adapter) with kinds `resource.discovered`, `resource.reconciled`, `resource.created`, `resource.lifecycle`, `resource.configured`, `resource.deleted`, `resource.invoked`, `resource.connected`. Projectors are idempotent: a second discovery of an unchanged account writes no entity or edge event (tested). Drift writes only the props that differ. The legacy bucket/RDS/fleet kinds are untouched; `resource.configured` and `resource.deleted` moved to the world kinds and still accept the legacy payloads.
- **Sandbox account** `123456789012` (`src/world/sandboxAccount.ts`): 110 resources, us-east-1 and us-west-2 plus the global strip; 22 EC2 instances, 12 Lambda functions, 9 S3 buckets, 3 RDS instances (one cross-region read replica), 4 Auto Scaling groups, 4 load balancers with listeners and target groups, SQS, DynamoDB, 7 IAM roles, 6 security groups, CloudFront, Route 53 zone and records, 5 launch templates. Environments prod/staging/dev, applications storefront/analytics/internal-tools, cost 0 to 875 USD/month per resource (total 3,360), utilisation, exposure, 3 critical, 1 degraded, 4 stopped, 1 failed, 7 with findings. Every relation is an ontology relation (checked by a test) or one of `in / part-of / in-zone / replica-of`.
- **Seeded base kept** under its old ids (`entityIdOf`, `LEGACY_RESOURCES` in `src/ids.ts`), relabelled `storefront-alb`, `storefront-asg`, `storefront-db`, `storefront-lt`, `storefront-web-1/2`. It carries the same account facts the discovery reports, so the first discovery only adds the rest. A fresh world is still the 17-entity starter; discovery is a user action.
- **Layout engine** `src/world/layout.ts`: `worldBounds`, `containerAt`, `previewPlacement` (reasons name the AWS rule), `freeSlot`, `layoutInventory`, `geometryAt`, `bodyNear`, `containerForRecord`. Order-independent, collision-free (min distance 0.9 tiles), us-east-1 coordinates unchanged.
- **Backend** `src/world/sandbox.ts`: `discoverJob`, `sandboxJob` (create, update, delete, start, stop, invoke, connect, register target), `advanceWorld`, `worldPending`, adapters. Asynchronous lifecycles live on the entity (`props.pending`), never in a module variable. Deterministic failures: Lambda role missing, non-empty S3 bucket, no capacity for p4/p5/u-/x2 instance types, S3 trigger across regions, wrong instance state, second delete.
- **Fleets of any Auto Scaling group**: `src/world/fleets.ts`, `src/sim.ts`, and the `fleet.desired / membership / target.health` projectors in `src/observations.ts`. Jobs without `asg` mean the seeded group. New members of the seeded group stay `ec2-unit` entities named `storefront-web-N`; other groups get `AWS::EC2::Instance` entities named after their members.
- `src/model.ts`: one plain archetype per ontology type; relationships accept both old archetype ids and cfnTypes; per-group fleet maximum; new relation types registered; seeds relabelled.
- LIVE's requests answered in the projectors (see `.crew/aws-contract-requests.md`, last section): reconciliation scope string, ARN relations, linked-job settling.

## Files (absolute)
- `<repo>/packages/domain-aws/src/ids.ts`, `model.ts`, `observations.ts`, `sim.ts`, `s3.ts`, `rds.ts`, `layout.ts` (comment only)
- `<repo>/packages/domain-aws/src/world/sandbox.ts`, `layout.ts`, `sandboxAccount.ts`, `observationKinds.ts`, `fleets.ts`, `props.ts`, `stable.ts`, `sandbox.test.ts`
- Tests I updated for the new vocabulary and shapes: `src/model.test.ts`, `src/deployment.test.ts`
- `<repo>/packages/domain-aws/src/fixtures/journal-v1.golden.hash.txt`
- `<repo>/.crew/aws-contract-requests.md` (appended)

## Golden journal re-recorded
Hash `0177e76ac47f2a` -> `05ba8e0218c34d`. Reason: the seeded entities' labels changed (the owner's vocabulary order) and they now carry the account facts (type, region, tags, cost, configuration, ARN). The journal file `journal-v1.golden.json` is untouched; the test still checks that it replays with zero submissions, 3 units, the old `reinforce` payload replays as the recorded command.

## Checks run (from the repo root, `TMPDIR=$PWD/.tmp`)
- `npx vitest run packages/domain-aws` -> 28 files, **519 tests passed** (includes WORLD-B's and the other streams' tests present in the tree at that time). Mine: `npx vitest run packages/domain-aws/src/world/sandbox.test.ts` -> **52 passed**.
- `pnpm -s --filter @directorcraft/domain-aws typecheck` -> no output (clean).
- `pnpm -s check:imports` -> `import rules ok`.
- `npx vitest run` (whole suite, once) -> 223 of 226 files, 2875 tests passed, **3 failed, none in my paths**: `scripts/check-colors.test.mjs` (`src/render/overlays.ts` literal colours, RENDER), `scripts/check-no-driving.test.mjs` (`e2e/task-aws.spec.ts`), `apps/platform-server/src/secrets.test.ts` (`scripts/aws-bridge.test.mjs:518`, LIVE).
- Flake rate: `sandbox.test.ts` run 6 times, 6 passes (no clock, no randomness; ids from a hash of the command id).
- Measured: a full discovery is 388 journal events, 316 KB, 22 ms (headless).

## Not run / not verified
- **No Playwright run.** Port 5431 is shared with WORLD-B, which owns the AWS e2e strings. The seeded positions, ids and archetypes are unchanged, so the flows should hold, but the labels and the extra props on the seeded entities are untested in a browser.
- The renderer, inspector and filter have not been exercised against discovered entities in a browser (RENDER, UI, FILTER own that).
- Live is not touched; nothing here claims anything about a real account.

## Assumptions and shortcuts (each is a comment or a test in the code)
- The sandbox account is a static seed: what a session did to a resource wins over a later discovery of it (`props.modified`), and a resource the session deleted or terminated is not brought back (`known` on the region entity, seeded with the base ids). Shortcut: no account state outside the journal.
- An Auto Scaling group created in the sandbox reports its desired capacity but launches no instances; Set desired capacity converges it (tested path for existing groups). Shortcut stated in `src/world/sandbox.ts` header; changing `DesiredCapacity` through update is refused (it is a fleet operation).
- A bucket "holds objects" when its utilisation is above 0 (`dev-scratch` is the empty one). Instance, Lambda, RDS and Auto Scaling group creation are modelled; every other type gets the generic create (resource appears `creating`, then `available`).
- Fleet-created members stand on the seeded subnet slots when free, else on the layout engine's slots; several new members in one observation would share the free slot (one joins per step today).
- The Region entity's `rect` is now its island (it used to be the shore). RENDER's `world.ts` already reads it that way.
- `replica-of` (RDS read replica) is not in the ontology; registered in `model.ts`, ONT may add it.

## Requests made
All in `<repo>/.crew/aws-contract-requests.md`, section "WORLD-A: what WORLD-B, UI, RENDER, FILTER and LIVE can rely on": pass `index` to `sandboxJob` per job, the `OpSpec.args` shapes read, the props the UI must not print, `readFleetOf` for `state.ts`/HUD (the HUD still reads the seeded group only), palette archetypes replace by id, LIVE should end a create job with `resource.lifecycle` `available`.
