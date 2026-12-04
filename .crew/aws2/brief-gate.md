# Stream GATE: acceptance gate 2, proven with real input

You now own every AWS file (`packages/domain-aws/**`, `e2e/aws*.spec.ts`, `e2e/task-aws*.spec.ts`) because the other streams are finished; you also own `e2e/task-aws-gate.spec.ts` (new). Do not touch other domains' files. `packages/surface` and `packages/core`: only a one-line fix with a test, and say so in the done file. Port 5436, your own config in `.tmp/gate/`. Rules: `.crew/aws2/brief-common.md`. Read all `.crew/done-aw-*.md`, `docs/awscraft-architecture.md`, `.crew/aws-contract-requests.md` first.

## The gate (owner's words)
One continuous world in which a person can, **without leaving the board**:
1. Discover an existing infrastructure environment.
2. Locate resources through search and semantic filters.
3. Create an EC2 instance.
4. Modify an Auto Scaling group's desired capacity.
5. Create and configure a Lambda function.
6. Inspect relationships across service boundaries.
7. Preview and approve a destructive operation.
8. Observe asynchronous state changes.
9. Do all of the above on the board. Sandbox account (simulated); no real AWS.

## Deliver
`e2e/task-aws-gate.spec.ts`: ONE test per gate step plus one continuous end-to-end test that does 1 to 8 in order in a single page session (same page, no `page.goto` after the first), using **real pointer and keyboard input only** (`page.mouse`, `page.keyboard`), controls found by visible text, role or label (never `getByTestId`, never `evaluate` that dispatches or selects: `scripts/check-no-driving.test.mjs` must pass). Assertions read on-screen text; `window.__dc` may be read to assert. Cover at least:
- Start on a clean profile (empty storage). The first-run view tells the person what to do. Discover account; the summary shows regions, resource counts, cost and what was skipped.
- Search ("thumbnailer", or a tag value) flies the camera to the resource and selects it; the inspector shows its facts. A semantic filter (for example `env:prod health:critical`, then the preset "Critical or degraded") ghosts the rest without moving anything (assert body positions identical before and after via `data-anchor-x/y`), "N ghosted" with Show all; a selected or critical resource stays visible.
- Box-select several heterogeneous resources: the command card offers only commands valid for the whole set; a control group (Ctrl+1, then 1) recalls them after the filter changed.
- Create an EC2 instance from the Build palette (form validation text on a bad name; placement preview refuses a region shore with the AWS reason; valid placement in a subnet); watch it go creating -> available as the clock steps; it appears in the operations feed and its Auto Scaling or target-group relationship is absent (a standalone instance).
- Select an Auto Scaling group (not the seeded one, and the seeded one), Set desired capacity to N; "requested / desired / in service / healthy" and the "N of T ready" rule (only when T are in service); instances appear spatially inside the group boundary.
- Create a Lambda function from the palette on a region shore (and show that placing it inside a VPC plateau is refused with the AWS reason), configure memory, timeout and an environment variable from the inspector, test-invoke it.
- Inspect cross-service relationships: select a Lambda; the inspector lists its role, trigger bucket, data targets; clicking a relation flies the camera and selects the other end; overlays: toggle a layer and assert no body moved.
- Destructive: select an S3 bucket that has dependents (a Lambda trigger) and Delete: a change set appears with dependents (impact), monthly cost delta and "cannot be undone"; the resource is NOT deleted yet; Reject leaves everything; Approve runs it; the bucket goes deleting -> gone; its dependents show the broken relationship. Also a non-empty bucket delete shows `failed` with the reason and the bucket stays. Also Planning mode: the same Delete only proposes, nothing runs, the mode bar says so.
- The cost agent's proposal waits for a human: approve it or reject it.
- Mode bar: Live is not enterable here and says why in plain words; "Live AWS: not verified" is on screen wherever Live is mentioned.
- Reload mid-session: the world, selection, filter, mode and open change sets come back; a reload makes zero new jobs (read `window.__dc` journal/job counts).
- Zero page errors, zero cross-origin requests during the whole run.

## Fix what you find
Every failure that is not a bad test is a product defect: fix it in the owning file (commit separately, `fix(aws-gate): ...`, with a unit or e2e test) unless it needs a contract change (request) or is outside AWS. Do not weaken an assertion to pass. Look at screenshots (`.crew/screenshots/aws-gate-*.png`, one per gate step) with the image reader and fix visual problems you can see: overlapping labels, unreadable panels, clipped controls, a map shorter than 55% of the page at 1440x900.

## Measure (record numbers in the done file)
- Dev server and production build (`vite build` into `.tmp/gate/dist`, `vite preview` on 5436 with `VITE_DC_FIXTURE=1` NOT set): gzip size of the initial JS for the AWS route (budget 500 kB), time from navigation to first interaction (budget 2.5 s), time to discover the 110-resource account and render, frame cost at 110 and at 423 bodies, journal of 1,000 commands loads in under 1 s (`e2e/perf.spec.ts` has the pattern; write an AWS equivalent in `e2e/aws-perf.spec.ts`, run alone with one worker).
- axe zero serious/critical in both themes on the gate states (reuse `e2e/aws-ui-a11y.spec.ts`; add the gate states).
- Keyboard-only walk of the gate (extend `e2e/aws-ui-keyboard.spec.ts`).
- 1280x720 and 1024x768: no horizontal overflow, nothing overlapping.

Run the gate spec three times in a row on the dev server and once against the production build; report the flake rate.
Finish with `.crew/done-aw-gate.md`: pass/fail per gate step with the command and counts, every defect found and fixed, every defect left, numbers, and what you did not run.
