# Done: AWSCraft stage 2, stream GATE (acceptance gate 2, proven with real input)

The session was not bound to a work item (`work_brief` answered `not_bound`), so the dispatch message was the whole task and no `work_report` was sent. The session was cut off once by a gateway restart; the work resumed from git and the uncommitted spec edits (nothing was lost).

Live AWS: not verified. No AWS credentials in this build; everything below ran against the Local simulator (Sandbox account, simulated). Nothing reached AWS.

## Verdict per gate step (dev server, private port 5436)

Command for every row, from `<repo>/e2e` with `export TMPDIR=$PWD/../.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/../.playwright-browsers`:
`npx playwright test -c ../.tmp/gate/playwright.config.ts -g "<step>"` (the whole file is `e2e/task-aws-gate.spec.ts`; the private config `<repo>/.tmp/gate/playwright.config.ts` starts and stops its own server; `GATE_PROD=1` serves `vite build` output from `.tmp/gate/dist` with `vite preview`, VITE_DC_FIXTURE not set).

| Gate step | Test(s) | Result |
| --- | --- | --- |
| 1 Discover an environment (clean profile, first-run help, summary with regions, counts, cost, skipped) | `1 discover ...` | PASS |
| 2 Locate by search and filters (search flies and selects; `env:prod health:critical` and the "Critical or degraded" preset ghost without moving a body, `N ghosted`, Show all, selected and critical stay full strength; tag-value search lists every match; box-select of an EC2 instance and a DB instance offers only common commands; Ctrl+1 then 1 recalls after the filter changed) | 3 tests | PASS |
| 3 Create an EC2 instance (validation text, shore refuses with the AWS reason, creating then available as the clock steps, in the operations feed, standalone: no group or target group relationship) | `3 create ...` | PASS |
| 4 Set desired capacity (analytics-workers-asg 4 to 5, then the seeded storefront-asg 2 to 3; "4 healthy of 5 requested, 4 in service", no "N of T ready" until T are in service; new instance inside the group's span) | `4 set ...` | PASS |
| 5 Create and configure a Lambda (bad name text, VPC plateau refuses, shore accepts, memory 64 refused, 512 / 20 s / `STAGE=dev` saved, test invoke "status 200") | `5 create ...` | PASS |
| 6 Cross-service relationships (role, trigger bucket, data targets listed; clicking a relation flies and selects the other end; a layer toggle changes `data-layers` and moves no body) | `6 inspect ...` | PASS |
| 7 Destructive operation (change set shows dependents, monthly cost, "cannot be undone", nothing deleted; Reject leaves everything; Approve runs it, deleting then gone; the dependent shows the broken relationship; non-empty bucket fails with `BucketNotEmpty` and stays; Planning mode only proposes and says so; the cost agent's proposal waits and can be rejected or approved) | 4 tests | PASS |
| 8 Asynchronous state (creating, progress bar in the operations feed, available; with Auto-advance and without pressing Step; stop goes stopped) | `8 observe ...` | PASS |
| 9 Modes, reload (Live cannot be entered and says why; "Live AWS: not verified" on the Live tooltip and dialog; reload restores world, selection, filter, mode and the open change set, same state hash, zero commands, zero jobs, zero adapter calls) | 2 tests | PASS |
| 1 to 9 in one continuous session (one page, no `page.goto` after the first, all of the above in order) | `1 to 9 in one continuous session` | PASS |
| Window sizes (1440x900, 1280x720, 1024x768: no horizontal overflow, ten primary controls each in the window and not under anything else, map share) | 3 tests | PASS |

Every test also asserts zero page errors and zero requests to another origin (`beforeEach`/`afterEach`). `node scripts/check-no-driving.mjs` -> `check-no-driving: ok` (no `getByTestId`, no driving `evaluate`; `window.__dc` is only read).

## Runs and flake rate (19 tests per run)

- Dev run 1: 19 passed (2.9 m). Dev run 2: 18 passed, 1 failed (the continuous test hit my 240 s test timeout inside `page.screenshot` while the machine load average was about 40; I then raised that test's timeout to 480 s, no assertion changed). Dev run 3 (`SAVE_SCREENSHOTS=1`, load average falling from 27): 19 passed (4.3 m).
- Production build (`GATE_PROD=1`, `vite build` into `.tmp/gate/dist`): 19 passed (4.7 m).
- Flake rate: 1 failed execution in 76 (4 runs x 19), a load timeout, not an assertion. The 1 to 9 test takes 1.4 to 2 min on a quiet machine.
- The screenshots (`SAVE_SCREENSHOTS=1`): `.crew/screenshots/aws-gate-*.png`, one set per step plus `aws-gate-seq-*` from the continuous test. I looked at them (first view, discovered, search, filter, box select, placement refused, instance created, ASG, Lambda VPC refusal and invoke, relationships, change set preview, broken relationship, bucket not empty, Planning, agent proposal, creating, Live dialog, after reload, 1280x720 and 1024x768).

## Other suites run

| Suite | Command (config `.tmp/gate/playwright.config.ts`, `GATE_SPECS` regex) | Result |
| --- | --- | --- |
| Existing AWS e2e, dev | `(aws|aws-s3|task-aws|aws-ui|aws-ui-keyboard|aws-ui-a11y|aws-render)\.spec\.ts$` | 40 passed, 1 skipped (before the new a11y and keyboard tests) |
| Existing AWS e2e, production build | same, `GATE_PROD=1` | 40 passed, 1 skipped, 3 failed: the three `aws-render.spec.ts` scene/perf tests, which need the `?aws-scene` route that exists only on the dev server or a VITE_DC_FIXTURE=1 build. Expected, not a defect. |
| First-run, s1d, keyboard-walk, offline-and-theme, help, journal-recovery, AWS tests only | `--grep "AWS|aws"` | 19 passed |
| axe, both themes, 4 tests (the 2 existing panel walks and 2 new gate-state walks: filter ghosts, palette form with a validation message, failed change set, Planning proposal) | `aws-ui-a11y\.spec\.ts$` | 4 passed, zero serious or critical |
| Keyboard-only, 4 tests (3 existing plus new: Planning, proposal, cost agent, Live dialog with Escape) | `aws-ui-keyboard\.spec\.ts$` | 4 passed |
| Whole unit suite, once | `npx vitest run` | 231 files, 2952 passed, 1 skipped, 0 failed |
| Types and rules | `pnpm -s --filter @directorcraft/domain-aws typecheck`, `pnpm -s --filter @directorcraft/e2e typecheck`, `pnpm -s check:imports`, `npx vitest run scripts/check-colors.test.mjs` | clean, clean, `import rules ok`, 4 passed |

## Numbers (`e2e/aws-perf.spec.ts`, one worker; evidence in `.crew/evidence/aws-perf-dev.json`, `aws-perf-prod.json`, `aws-perf-prod-fixture.json`)

The machine was heavily loaded by other work (load average 20 to 40), so every time below is pessimistic.

| Measure | Budget | Dev | Production build |
| --- | --- | --- | --- |
| gzip JS, everything an AWSCraft visit loads | 500 kB | n/a | **549,539 B: FAIL** (421,545 before a domain is chosen + 127,994 for the AWS chunk) |
| gzip JS added by the AWS route alone | | n/a | 127,994 B |
| Navigation to first interaction (click a resource, inspector shows it), median of 5 cold contexts | 2.5 s | 568 ms (runs 2988, 568, 584, 516, 536) | 279 ms median (runs 2594, 268, 278, 292, 279) PASS. The first run of each batch pays the browser's GPU process start: 2.6 s on production, just over the budget, as `perf.spec.ts` documents. |
| Discover the 110-entity account until drawn (96 bodies; regions, VPCs, subnets are terrain), median of 3 | | 223 ms | 556 ms (first run 1,386 ms) |
| Frame time, 110 entities (96 bodies), wheel zoom and pan, default headless raster | | 60 fps, p95 16.7 ms, JS 1.4 ms/frame | 60 fps, p95 16.8 ms |
| same, swiftshader flags (software GL, recorded) | | 9.5 fps | 7.7 fps |
| Frame time, 423 bodies (acceptance scene), default raster | | 31.9 fps, p95 50 ms, JS 3.88 ms/frame (max 9) | 46.2 fps, p95 33.4 ms (fixture build) |
| same, swiftshader | | 5.8 fps | 3.2 fps |
| Journal of 1,000 commands, page load to a drawn board, median of 3 (2.4 MB journal, zero commands, jobs and adapter calls after load) | 1 s | 376 ms | 236 ms PASS |
| Same journal replayed in node (`journal-scale.test.ts`) | 1 s | | about 0.3 s, same state hash |

## Defects found and fixed (each with a test; commits `fe4278d`, `ff38af7`, `95415ca`, plus the test commits `26b1839`, `19a43cb`)

1. Name plates of a dense map overlapped each other (110 bodies): plates that still collide after sliding are now dropped, except the selection, critical and changing bodies (`render/AwsIsoView.tsx`). Tests: the gate spec screenshots; render unit tests pass.
2. After a discovery, a "+ type" caption floated over each of ~100 new bodies and piled up: captions only when 6 or fewer bodies arrive (`render/AwsIsoView.tsx`).
3. The placement line sat bottom-left behind the Build palette: moved bottom-right.
4. Lambda environment variables read back as raw JSON `{"Variables":{...}}` in the Configuration tab: now `KEY=value, ...` (`ui/InspectorPanel.tsx`; gate step 5).
5. Wording: "runs as role IAM role x" now "runs as IAM role x" (`ontology/compute.ts`, `model.ts`); "stops working: it its event trigger fires from it" now "is triggered by it" (`world/plan.ts`, test updated).
6. A deleted resource left no trace on its dependents: they now carry `props.broken` and the Relationships tab shows "S3 bucket x was deleted. Broken relationship: fn is triggered by x" with the impact (`world/observationKinds.ts`, `ui/InspectorPanel.tsx`; unit test in `world/sandbox.test.ts`; golden journal hash unchanged, additive).
7. A change set that waited for approval could sit below the fold of the side column: the panel now scrolls into view (`ui/ChangeSetsPanel.tsx`).
8. The "I understand this cannot be undone" tick was wiped by an effect that ran late on a busy page (the typed names and cost confirmation too): confirmations are now keyed by change set id, no effect (`ui/ChangeSetsPanel.tsx`; found by the continuous test).
9. The Live button's tooltip did not say "Live AWS: not verified": it does (`ui/ModeBar.tsx`, unit test extended).
10. Finished operations for stop, start and delete read "x changes state": now "Stopped x", "Started x", "Deleted x" (`ui/OperationsPanel.tsx`).
11. The inspector had no name for assistive tech and tests: it is a region "Selected resource" (`ui/InspectorPanel.tsx`).

## Defects and gaps left

- **Production JS budget fails (549,539 B gzip against 500 kB).** Cause is outside AWS: the host loads the default domain (FilmCraft, three.js) on first paint. The AWS chunk is 127,994 B. Request in `.crew/aws-contract-requests.md` ("GATE"). The assertion in `e2e/aws-perf.spec.ts` is kept strict, so that test fails on a production build until the host stops loading three.js eagerly.
- surface wording (request made, not edited): "Select a unit first", "Select an Auto Scaling Group or Auto Scaling group first", "Select a S3 Bucket first", "Select a Lambda Function or lambda-function first".
- Bodies overlap on a dense shore or plateau: clicking the centre of a marker can pick a neighbouring body (I hit this: the test now selects by search and asserts which bodies were picked). The layout engine (WORLD-A) places 76 resources of us-east-1 on a 12x10 plateau. Zooming helps; not changed.
- At 1280x720 the Minimap panel scrolls (second row of layer chips below the fold). At 1280x720 the map is 48% of the window height, at 1024x768 54%; only the 1440x900 case has a stated 55% bar (measured 56% by the UI stream, re-checked above 50%).
- The "N of T ready" banner over the seeded group stays tied to that group while another group is being changed (true, but easy to misread).
- The in-world objective banner and the relation captions ("member-of", "launched-from") can overlap on a crowded map.
- Live: nothing here touched a bridge. "Live AWS: not verified" stands.

## Not run

- Real AWS or the Live bridge (no credentials). A real GPU (frame numbers are headless CPU raster and software GL). Other browsers. 390x844 beyond the existing no-overflow check. `aws-render.spec.ts` scene tests against the fixture build (they passed on dev). The whole Playwright suite (`pnpm e2e`) was not run, per the brief.

## Files (absolute)

New: `<repo>/e2e/task-aws-gate.spec.ts`, `<repo>/e2e/aws-perf.spec.ts`, `<repo>/packages/domain-aws/src/journal-scale.test.ts`, `<repo>/.crew/evidence/aws-perf-{dev,prod,prod-fixture}.json`, `<repo>/.crew/screenshots/aws-gate-*.png`. Private, not committed: `<repo>/.tmp/gate/` (config, builds, journal).
Changed: `e2e/aws-ui-a11y.spec.ts`, `e2e/aws-ui-keyboard.spec.ts`, and under `packages/domain-aws/src/`: `render/AwsIsoView.tsx`, `ui/InspectorPanel.tsx`, `ui/ChangeSetsPanel.tsx`, `ui/ModeBar.tsx`, `ui/OperationsPanel.tsx`, `ui/ui.test.tsx`, `world/observationKinds.ts`, `world/plan.ts`, `world/world.test.ts`, `world/sandbox.test.ts`, `ontology/compute.ts`, `model.ts`. No file outside `packages/domain-aws` and `e2e` was edited; `packages/surface` and `packages/core` were not touched.
Requests appended (left uncommitted like the other streams'): `<repo>/.crew/aws-contract-requests.md`, section "GATE".

## Assumptions

- "The 110-resource account" is the 110 entities the header counts after discovery (104 resources the Account panel lists, plus 6 starter entities and containers); 96 of them are drawn bodies.
- The ASG "inside the boundary" check compares the new instance's anchor with the span of the group's other members plus 70 px, because the boundary is drawn around the members.
- The cost agent only proposes when idle dev instances exist, which the discovered account has.
- A sandbox bucket made from the palette is the "bucket with a Lambda trigger" for the approve path, because the two seeded buckets with triggers hold objects (so their delete correctly fails).

Skipped or not checked, and the main risk: the production JS budget fails for a reason outside the AWS files, and the frame and timing numbers come from a loaded machine and software rendering.
