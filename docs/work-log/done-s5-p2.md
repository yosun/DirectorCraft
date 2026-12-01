# S5 phase 2: AWS UI (done)

Scope: `packages/domain-aws/**`, `e2e/task-aws.spec.ts` (+ its config), the AWS expectations in `e2e/aws.spec.ts`. No surface, core, host, steering or docs edits. Requests: `docs/work-log/surface-requests.md` ("S5 (AWS), phase 2").

## What changed
- **Fleet controls (production-bar 4.3 items 1, 2).**
  - Reinforce: size 1 to 4 in the card's Options form (default 3 keeps the one-click demo; label "Reinforce to 3" unchanged).
  - Scale in: `surface-args` form with "Scale in to" and the sentence "This removes N units: the fleet goes from A to B. The units are terminated and cannot be brought back." plus the surface's "cannot be undone" line. Empty size removes one unit.
  - Terminate: form naming the selected unit and the new fleet size; the last unit is refused with "the fleet cannot go below 1 unit: this is the last one". There is no move command.
  - Queue rows read the real values ("Reinforce the fleet to 4 units", "Scale in the fleet to 1 unit", "Terminate EC2 unit 1", "Create database orders-db", "Edit bucket x: versioning Enabled", "Delete x") through `surface-queue-label`. `terminate` and `delete-resource` capture the entity name as an additive arg at issue time (resolveArgs), so the row still names it after it is gone.
  - Fleet panel: "Idle: no fleet change in progress", the objective label rule, "Reinforce to 4: running/confirmed" line, collapsed "Simulator steps (n)" list under the job, a permanent "cannot be undone" note.
- **Palette (item 3).** Bucket and RDS forms show human validation text from the schemas (name rules, "Enter a database name"). RDS placement preview: private subnets glow while placing; ghost reason text on the canvas and in a `role=status` line ("belongs in a private subnet", "private subnet of the VPC, not outside it", "Valid: private subnet"). Placement ids arrive without the `aws/` prefix; the renderer now handles both (RDS ghost used the generic art before). The palette closes after a place (surface).
- **Inspector (item 4).** Readable facts (`inspectorFields`), connections in words, and for palette-made resources: edit fields (bucket versioning and encryption; database Multi-AZ and backup retention) with "Save changes", and "Delete bucket…/Delete database…" with the confirm sentence, "Delete for good" and "Keep it". The same edit fields back the Edit cards (`surface-args`), Delete card shows the confirm text. The starter Storehouse cannot be edited or deleted (reason on the card).
- **Map camera (item 5).** Wheel zoom about the pointer, middle-button drag, on-screen Pan/Zoom/Reset view buttons (group "Map view", `data-zoom`), minimap click or drag jumps the camera and the minimap shows the visible frame. Zoom 1 to 4, clamped so land stays on screen. View state only (never journaled). While the camera moves the last terrain is blitted shifted/scaled and repainted exactly when it rests.
- **Name plates.** Laid out before painting: a plate that would cover another slides down. Checked by screenshot at 1280x720 and 1024x768 (`.tmp/s5-labels-*.png`): Gate/Target group/Listener are now separate; "Listener :443" and "Target group" stay close but readable.
- **Old e2e updated** for the new label rule: `e2e/aws.spec.ts` expects "2 healthy of 3 requested, 2 in service" right after Reinforce (spec text "2 of 3 ready" only at three in service). Help line still contains "Reinforce to 3" (help.spec).

## Files
New: `src/{argsUi.tsx,editors.tsx,queueLabels.ts}`, `src/render/{camera.ts,camera.test.ts}`, `e2e/task-aws.spec.ts`, `e2e/task-aws.playwright.config.ts`.
Changed: `src/{capabilities,index,panels.tsx,host.test}`, `src/render/{AwsIsoView.tsx,art.ts,iso.ts,minimap.ts}`, `e2e/aws.spec.ts`.

## Checks (this session, committed tree plus other streams' working-tree edits)
- `pnpm typecheck` (all packages, incl. e2e): no errors. `pnpm run check:imports`: ok.
- `npx vitest run` (whole repo): 51 files, 477 tests pass. `packages/domain-aws`: 133 tests (127 before this phase; +6 camera/minimap).
- Playwright, own config `e2e/task-aws.playwright.config.ts`, port 4005, `--strictPort`:
  - dev server: `task-aws.spec.ts` 10 tests, `--repeat-each 3` = 30/30, then `--repeat-each 2` = 20/20 after the terrain-cache change. Flake rate observed: 0 of 50 runs.
  - production build into `.tmp/s5-dist` (`S5_PROD=1 S5_ALL=1 ... -g "AWS|aws"`, workers 1, retries 0): 20/20 (10 task-aws, aws.spec 3, aws-s3 1, offline-and-theme AWS 5, help AWS 1). Playwright started and stopped the preview itself; no process left on 4005. Did not touch `apps/host/dist`, ports 5300/5301, or root `pnpm build/e2e`.
- No-driving rule: `task-aws.spec.ts` uses `page.mouse`, `page.keyboard`, role/label/text locators. It reads `window.__dc` (`aws()`, `stats()`, `state()`, `selection()`) and the renderer's `data-cam`/`data-zoom` attributes for assertions only.
- Frame times in headless Chromium with software rendering (not a 60 fps proof): idle 30 ms average; wheel zoom 27 ms; middle-drag pan 28 ms (52 ms before the terrain cache).

## Decisions
- Reinforce size control = the surface's Options form (kept the default 3 so the demo is one click). A panel-level stepper was not added.
- Scale in, Terminate, Edit and Delete cards always open a form (the form text is the confirmation); Edit/Delete are also in the inspector.
- Map bodies are found in tests by the renderer's `role="img"` markers ("EC2 unit: EC2 unit 1", "Auto Scaling barracks: ..."), clicked at their centre.

## Blocked / unrun / risks
- 60 fps pan and zoom not provable here (software rendering floor is ~30 ms/frame); no axe run, no keyboard-only walk (S2), no 390x844 check, no manual UX acceptance. Unrun by name: first-run gate for AWS (`e2e/first-run.spec.ts` is S7c's).
- At 1024x768 the surface layout hides the minimap and crowds the Commands card (surface layout; asks filed). The minimap jump test runs at 1280x720.
- Depends on S1's uncommitted `surface-queue-label` (contract.ts working tree) and `surface-args` (committed). If S1 renames it, `src/queueLabels.ts` needs the new name.
- Not done: step rows folding in the Queue (surface), result-line label (surface), axe/keyboard for the new map buttons beyond role+name (they are real buttons with labels).
