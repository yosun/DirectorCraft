# S1d done: open surface/core requests landed and adopted (single writer, shared tree)

Commits: 885ec1e (code), ef7cc73 (unit tests), plus the final commit named in the work report (e2e, film hint, docs).

## Shipped
Core (`packages/core/src/registry/types.ts`, additive): `CapabilityRegistration.describe?(args)`, `irreversible?: string`, `card?: false`.
Surface (`packages/surface`):
- `describe` used by the result line, queue rows (`logic.commandLabel`), undo note and redo label. A `surface-queue-label` sentence still wins in the queue.
- `irreversible`: "Cannot be undone" tag on the card, full sentence in the card title, the arm banner and the command form (X5).
- `card: false` hides the card (right-click, panels, typed input, SDK unaffected).
- Consecutive `advance-simulator` rows fold into `<details data-testid="queue-steps">` "N simulator steps" (collapsed). One fixed capability id in `DirectorSurface.tsx` (shortcut comment: add a flag when a second domain needs it).
- Renderer wrapped in `<Suspense fallback={null}>`.
- Playhead probe: capabilities a widget registers with `needsPlayhead` are probed with the playhead as `shotTime` (`explainEligibility(..., shotTime)`) and armed from the card with `needsPlayhead`.
- `.dc-side` is `role="complementary"` with a name.
- Drag from a selected entity to the map: pointer machine `carries(id)` + `drop` action; `drop` runs the right-click path when some pick capability has a target there, else box-selects as before.
- `surfaceInspector({hideGrid, displayId})` resource; `SurfaceRendererProps.minimapCanvas?()`.
Domains:
- AWS: `irreversible` from `IRREVERSIBLE_NOTE`, `describe` via `capacityLabel` (reinforce, scale-in, terminate); inspector grid hack removed (CSS lines deleted, `inspector({hideGrid:true})`); minimap selector hack REMOVED (renderer uses `minimapCanvas()`); static label "Reinforce to 3" kept.
- Crew: `irreversible` on Run queue and Start new round; `card:false` on supply-documents, remove-document, remove-worker, reassign-assignment, cancel-assignment; inspector `displayId` shows W5 instead of `cmd-5:worker`.
- Film: nothing irreversible; hint text now mentions dragging a selected performer.
Docs: `docs/contracts/surface-contract.md` section "S1d". `docs/work-log/surface-requests.md` and `core-requests.md` not edited (surface-requests.md had another stream's uncommitted edit); items resolved: S5 p1 1-5, S5 p2 1-4 (minimap via prop; `minimap.onPoint` not built), S4 p2 2-3, S3 p1 1 and 4, S3 p2 1. Not done: core `label` on `entity.updated`, S5 p2 5 (card layout at 1024x768), S4 p1 2 (arrays in `surface-args`, S4 solved locally).

## Checks (all run in this session)
- `pnpm typecheck`: exit 0, no errors.
- `pnpm test`: 54 files, 502 tests passed. New: hooks.test.tsx 12, aws surface-hooks 3, crew surface-hooks 3, core registration 1, pointer carry 3 (the 483-test run before the new files already had the 3 pointer tests).
- `pnpm check:imports`: "import rules ok".
- Dev e2e, one run, own config `e2e/s1d.playwright.config.ts`, port 4031, `--bypass-lock`, TMPDIR/PLAYWRIGHT_BROWSERS_PATH project-local: `cd e2e && npx playwright test -c s1d.playwright.config.ts` -> 53 passed (s1d 4, help 4, final-screenshots 3, task-film 9, task-aws, task-crew, a11y incl. axe). Earlier run had 2 failures, both fixed: task-aws scale-in expected the old generic sentence (now asserts the capability's own sentence) and my config lacked clipboard permissions for task-crew (added).
- Build: `vite build --outDir ../../.tmp/s1d-dist` completed (chunk-size warning only). `apps/host/dist` untouched.

## Specs changed
- New `e2e/s1d.spec.ts` (4 real-input tests: drag selected performer to a point; irreversible label on Reinforce card and form; folded simulator steps; Crew Run queue label and off-card capabilities), `e2e/s1d.playwright.config.ts`.
- `e2e/final-screenshots.spec.ts:72` now reads `crew-report-panel`.
- `e2e/task-aws.spec.ts:135` asserts the capability's irreversible sentence.
- help.spec Film hint text: no failure reproduced (4/4 pass before and after); Film hint text updated for the drag, assertions on "Right-click anywhere on the floor" still hold.

## BLOCKED / unrun / failed
- Failed: none in the final run.
- BLOCKED: none (df: 24 GiB free).
- Unrun: production-build e2e (not requested; built only), root `pnpm e2e`, `pnpm build` into apps/host/dist (forbidden here), viewport/perf/manual UX acceptance.
- Known limits: fold keys on the fixed id `advance-simulator`; drag-carry is covered end to end only for Film (AWS/Crew have unit tests for the machine and surface); a right-click on a `needsPlayhead` capability still runs without shotTime (only card/widget arming adds it).
