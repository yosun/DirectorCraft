# Done: stream WORLD-B (modes, change sets, capabilities, vocabulary)

Session was not bound to a work item (`work_brief` answered `not_bound`), so the dispatch message was the whole task and no `work_report` was sent.

## What changed

**Vocabulary (R-v).** "Reinforce to N" is `set-desired-capacity` (args `{ desiredCapacity }`, label "Set desired capacity to 3", any Auto Scaling group, up or down within the group's own MinSize..MaxSize read from the entity). The job is still `setCapacity` `{asg, size}` (plus `change: 'set-desired-capacity'`), so the fleet machinery and journals do not change. "Terminate unit" is `terminate-instance` ("Terminate instance in Auto Scaling group"). `reinforce`, `scale-in` and `terminate` stay registered with `card: false` and their old labels and behave exactly as before, so old journals and old callers work. Spec, parity test, help text, typed shortcut ("set desired capacity of storefront-asg to 3"), queue labels, args UIs, the Fleet panel and every AWS e2e string use the new words. Ruling R-v is in `.kiro/steering/rulings.md`.

**Modes (`src/world/mode.ts`, `AwsState.mode`).** `sandbox | planning | live`, authored by `set-mode` (and `set-mode-live`, which `requires` the grant `aws:live`; the core can only enforce a grant per capability). The state field is absent until first set, so the old golden hash holds. `selectMode`, `modeStatus`, `routeOperation`. Live is entered only when `src/live` has a client (`liveBackendAvailable()` now reads the live session; LIVE exported it), is labelled "Live AWS: not verified" unless the live session says verified, and in this build with no bridge token the reason is plain: "Live AWS is not available in this build: no bridge ... Live is not verified".

**Change sets (`src/world/plan.ts`, `route.ts`).** `planOf(view, specs, author, derive)` is pure and deterministic: dependents by walking typed edges (target group delete breaks the listener forward rule; terminate degrades the target group and the group capacity; subnet delete orphans instances; bucket delete breaks the Lambda trigger; role delete breaks the functions that run as it; stop degrades), `costDeltaMonthlyUsd` from `props.monthlyCostUsd` or the ontology default, permissions and support from the ontology, warnings (cannot be undone, bucket not empty, last instance in a group, below minimum size, Multi-AZ loss, group delete terminates N instances). State is event-authored (`change-set-proposed`, `change-set-state`, `change-set-discarded`); after approval the state is projected from the jobs (`applying | applied | partial | failed`) and `itemOutcomes` reports each item. Capabilities: `propose-change`, `approve-change-set`, `approve-capacity-change-set`, `reject-change-set`, `discard-change-set`. Replay re-derives everything from events and submits nothing (tested).

**Capabilities (`src/world/capabilities.ts`, registered from `index.ts`).** `discover-account`, `create-resource` with palette archetypes for EC2 instance and Lambda function (placement through WORLD-A's `previewPlacement`), `update-resource` (per-type forms validated against the ontology `updatableProps`; a test asserts every form key is updatable), `add-tag` (any mix of taggable types), `start-instance`, `stop-instance`, `invoke-lambda`, `connect-s3-trigger`, `register-target`, `delete-resource` (always a change set, any deletable type), `advance-simulator` (fleet first, else `advanceWorld`), `agent-propose-savings` (the cost agent: stops idle `dev` instances, marks `props.agent`, waits for a person). Selection rules decide the card (stop on instances only, set desired capacity on exactly one group, add-tag on any taggable mix). Every new capability's source label is "Local simulator (simulated)"; `CAPABILITY_NOTES` holds the description lines.

**Live approval.** In Live mode every mutating operation only proposes; approving needs the bridge `planHash` and, for a destructive item, the typed resource name; it builds one `aws-live` `apply` job per item. `liveAdapters` are registered. Nothing in this build reached AWS.

## Decisions to check

1. **Destructive operations propose; they are not rejected.** The brief says a destructive operation in the sandbox "is rejected with a plain reason, no state change". I read the rest of the brief (`propose-change` "used by the others", `delete-resource` "always a change set") as: `terminate-instance` and `delete-resource` create a change set when dispatched, never a job. Tested: zero jobs until approved. The cases that are rejected with a plain reason and an unchanged hash: approving twice, approving after reject, approving in Planning, approving a capacity change set with the plain approval, a second group size change while one is open, Live without a bridge, Live approval without a plan hash or typed name, a change set whose resource is gone. If you want the dispatch itself rejected instead, it is one `prerequisite` in `capabilities.ts`.
2. **Lowering desired capacity is not destructive** (reversible: set it back; AWS replaces nothing it did not remove). It runs at once in the sandbox with the "Cannot be undone" sentence on the form; the ontology (ONT) marks `set-desired-capacity` non-destructive and `terminate-instance` destructive, and I followed it.
3. **S3 bucket and RDS database stay on their legacy palette path** (`create-bucket`, `create-rds`, `edit-*`, archetypes `s3-bucket` and `rds-instance`), not on the generic `create-resource`. They obey the modes (sandbox runs at once, Planning and Live propose, approval builds the same legacy job) and delete goes through a change set. Moving them to the generic create is a one-line `createCapability` change once WORLD-A's generic `resource.created` covers their placement and names.
4. **The seeded starter base (ids in `ID`) cannot be edited or deleted** from the palette flows, as before (`createdResource`), even though WORLD-A now gives those entities a `cfnType`.
5. **`set-desired-capacity` has no custom args UI.** A custom UI makes the surface open a form on card click, which breaks "the card runs at once with 3". Its "Cannot be undone ... lowering the desired capacity terminates instances" sentence is the form warning.
6. **No capability carries `commandCard` metadata.** Any one makes the surface switch to the RTS grid card and drop every capability without it (found by the e2e run).
7. Approval is split in two capabilities because `CheckContext` has no grants (request filed).

## Files

Changed or created (absolute paths):
- `<repo>/packages/domain-aws/src/state.ts`, `labels.ts`, `capabilities.ts`, `index.ts`, `shortcuts.ts`, `queueLabels.ts`, `panels.tsx`, `argsUi.tsx`
- `<repo>/packages/domain-aws/src/world/mode.ts`, `plan.ts`, `capabilities.ts`, and `route.ts` (new; not in the brief's list, it holds the one routing rule and the job builders and could not live in the three listed files without an import cycle)
- Tests: `src/world/world.test.ts` (47), `src/world/integration.test.ts` (11, against the real WORLD-A simulator), `host.test.ts`, `capacity.test.ts`, `resources.test.ts`, `s3.test.ts` (updated for the new vocabulary and the change-set delete), `<repo>/apps/host/src/spec-text.test.tsx`
- `<repo>/DIRECTORCRAFT_SPEC.md`, `<repo>/.kiro/steering/rulings.md`
- e2e strings: `e2e/aws.spec.ts`, `task-aws.spec.ts`, `first-run.spec.ts`, `s1d.spec.ts`, `aws-helpers.ts`, and also (not in the list, same vocabulary) `keyboard-walk.spec.ts`, `offline-and-theme.spec.ts`, `help.spec.ts`, `journal-recovery.spec.ts`, `final-screenshots.spec.ts`, `perf.spec.ts`
- Appended to `<repo>/.crew/aws-contract-requests.md` (shared file, not committed by me)
- Private Playwright config: `<repo>/.tmp/world/aws.playwright.config.ts` (port 5431, not committed)

Commits: `5fc6a38`, `b5b2133`, `41b2c40`, `21784a2`, and the final commit of this stream (see `git log`).

The golden journal fixture and its hash were not changed by me (`journal-v1.golden.*` is WORLD-A's; the replay test passes).

## Checks run (exact commands, repo root, `export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`)

- `npx vitest run packages/domain-aws apps/host/src/spec-text.test.tsx` -> `Test Files 31 passed (31)`, `Tests 550 passed (550)`.
- My own files: `npx vitest run packages/domain-aws/src/world/world.test.ts packages/domain-aws/src/world/integration.test.ts` -> 58 passed, three runs in a row (no flake seen).
- `pnpm -s --filter @directorcraft/domain-aws typecheck` -> no output (clean).
- `pnpm -s check:imports` -> `import rules ok`.
- `npx vitest run scripts/check-colors.test.mjs` -> `Tests 4 passed (4)` (it failed on RENDER's `overlays.ts` earlier in the session and passed on the last run; not my files).
- Playwright, private config on port 5431, dev server started and stopped by the runner: from `e2e/`, `npx playwright test -c ../.tmp/world/aws.playwright.config.ts` with `WORLD_SPECS` selecting the specs.
  - `(aws|aws-s3)\.spec\.ts$` plus `task-aws.spec.ts`: 14 passed.
  - `(first-run|keyboard-walk)\.spec\.ts$ --grep AWS`: 7 passed.
  - The first broad run (all `aws*.spec.ts`, `s1d`, `first-run`, `keyboard-walk`, `offline-and-theme`, `help`, `journal-recovery` filtered by `AWS|aws`) passed 30 and failed 3 which I then fixed (one of them, `aws.spec.ts` health "warming", also fixed itself when RENDER/WORLD-A landed).   - `(s1d|offline-and-theme|help|journal-recovery)\.spec\.ts$ --grep "AWS|aws"`: 12 passed (re-run after the last edits).

## Not run, blocked, or open

- Production-build e2e (`AWS_PREVIEW`), axe in both themes, performance budgets: not run (GATE's).
- `aws-render.spec.ts` (RENDER's perf test) failed in the first broad run (400 bodies, frame rate in swiftshader); not mine, not re-run.
- Live: nothing reached AWS. The Live job shape is tested only up to the adapter being called; `liveBackend().plan` is the UI's step and is not wired anywhere yet.
- Visible wart pending a surface fix (request filed, no stream owns `packages/surface`): the disabled-card reason reads "Select an EC2 Instance or EC2 Instance first" because both `ec2-unit` and `AWS::EC2::Instance` are selectable and the surface does not de-duplicate their names.
- WORLD-A bug found (request filed): deleting an S3 bucket that holds objects confirms the job instead of failing it (`observationKinds.ts` resource.lifecycle projector). Partial failure is tested with an instance create AWS refuses (`p4d.*`) instead.
- Untested: the inspector's delete preview lines and confirm button (covered only by the e2e delete flow, which passes); `agent` marks cleared on discard (tested on reject).
- Shortcuts taken: `liveBackendAvailable` only checks that a client is configured; one group size change at a time (R-p) is global, not per group, until the fleet machinery runs several groups at once.

## Assumptions

- ONT's operation ids are the contract (`create`, `update`, `update-configuration`, `delete`, `start`, `stop`, `invoke`, `connect-trigger`, `register-targets`, `set-desired-capacity`, `terminate-instance`); `register-targets` is mapped to WORLD-A's `register-target` in `route.ts`.
- `ASG` min/max/desired for a discovered group are read from `config.MinSize/MaxSize/DesiredCapacity`; for the seeded group from `props.min/max` and the domain state.

## Requests made

See the section "WORLD-B: what WORLD-B sends WORLD-A, and three things WORLD-B found" in `.crew/aws-contract-requests.md` (argument shapes, the S3 delete bug, the surface name de-duplication, core grants in `CheckContext`, `commandCard` pitfall, the Live approval arguments).

Skipped or not checked, and the main risk: Live approval and the dedupe fix are the two things a reviewer should look at first; the rest is covered by tests that ran.
