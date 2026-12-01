# S4 phase 2: Crew UI and e2e/task-crew.spec.ts (done)

Scope: `packages/domain-crew/**`, `e2e/task-crew.spec.ts`, `e2e/task-crew.playwright.config.ts`, plus the Crew edits to `e2e/crew.spec.ts`. No surface, core or host edits.

## Checks (run in this session)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | exit 0, 6 packages |
| `vitest --project domain-crew --project scripts` | 79 passed (crew 74: 29 old + 42 phase 1 + 3 phase 2; scripts 5, including `check-colors`) |
| `pnpm check:imports` | ok |
| `e2e/task-crew.spec.ts`, dev server, port 4004 | 14 passed (run 1 after fixing test mistakes) |
| same, production build `.tmp/s4-dist` + `vite preview` port 4004 | 14 passed, 3 runs in a row (0 flakes in 4 runs including dev) |
| `e2e/crew.spec.ts` (4 tests) | 4 passed on dev, 4 passed on the production build |
| `e2e/offline-and-theme.spec.ts` crew, theme, reload, shortcuts, offline tests | 16 passed on dev (whole file matched by `-g`; includes Film and AWS tests) |

Playwright ran only with `e2e/task-crew.playwright.config.ts` (port 4004, `--strictPort`, outputs in `.tmp/playwright-s4`, build in `.tmp/s4-dist`). Root `pnpm build` and `pnpm e2e` were not run and `apps/host/dist` was not written. Dev server used `--bypass-lock` (same as `aws.playwright.config.ts`) because another worker's Vite process held the project lock; the production build ran without it.

## First fix

`scripts/check-colors.test.mjs` failed on a hex colour in the print page (`report.ts`, `color:#111`). Removed it (the browser default is black on white). `check-colors` now passes.

## What changed

- **Map positions out of entity props.** Worker positions, creation number and short name moved to domain state (`workers`, event `worker-added` gains `x`,`y`); fixtures use the position table. Entity `props` are empty, so the generic inspector no longer shows `x`, `y`, `decoy` (F1-28). `Worker 4 (decoy)` is now `Worker 4`.
- **Crew work panel** (`work.tsx`): Assign box first (selected workers, one document select per worker, "Assign to report"; reason shown when nothing is selected, no documents, or the Report hall is selected). Progress line and bar ("Round 1: 2 done, 1 queued"), Run queue, Try Live Kiro with its reason always visible, Start new round with its reason, rows with state, source, reason, Cancel, Replace picker, Undo (for replace and cancel).
- **Documents panel** (`documents.tsx`): list of chips that open the document in full, Add document form (title, textarea, live byte counter against 20,480, file import), Remove with confirm, empty state with next steps, plain errors.
- **Workers panel** (`workers-panel.tsx`): add by name, Select button per worker (keyboard path), Remove with confirm and the reason when the worker has queued work.
- **Report panel** (`report-panel.tsx`): entries as cards (no raw Markdown), round selector once a round was archived, Copy Markdown, Save as .md, Print, and a full-size dialog (Markdown, Esc to close). Buttons are disabled with a visible reason when there is nothing to export.
- **Command-card forms** (`args-ui.tsx`, `surfaceArgs`): Assign documents (document picker per selected worker), Cancel, Reassign, Remove document, Add document, Add worker.
- **Map**: name plates show the short name plus a custom name (W5 Ada); the document badge shows the document's short name and "+N" for a second document.
- **Inspector**: task facts only; Report hall summary.
- **Empty states** have a next step (no raw `_..._`): report, documents, queue, inspector.
- Shortcuts, probes (`crewAssignments` now has `state`, `source`, `round`; new `crewProgress`) and panel order (Work, Report, Documents, Workers).

## e2e coverage (`e2e/task-crew.spec.ts`, 14 tests)

Add own document with error text and read in full; assign one, several, and a second document to one worker; cancel, replace, toolbar undo and redo, Ctrl+Z; demo cell (W1/D1, W2/D4, W3/D3, D2 absent) with the large report; copy, save as .md, print; start new round and read round 1; explanations (no documents, Report hall in selection, nothing queued, worker with queued work); Live Kiro denied row then local run; add, remove with confirm, undo a worker; inspector without internal fields; reload and continue with zero new jobs; keyboard-only assign; report readable at 1280x720 and 1024x768 with four rows (no horizontal overflow, dialog shows all rows without scrolling).

Real input: `page.mouse` and `page.keyboard` for map selection, clicks and typing in short fields; controls found by role, label or visible text. Not pointer or keyboard: `selectOption` for native selects, `fill` for the 20 KB text, `setViewportSize`. `window.__dc` is read only. One `getByTestId('inspector')` read for an assertion. A context init script stubs `window.print` for the Print test (no printer in headless).

## Decisions

- Panels use their own boxed section with a dialog for the large report rather than a taller side column: the side column is 280 px wide and scrolls, so a "full-height" report there would always clip at 720 px.
- The picker defaults to the first document the worker does not already hold, so "Assign to report" without choosing never fails on a duplicate.
- Panel Cancel, Replace and Undo buttons carry the assignment in their accessible name ("Cancel W2/D2").

## Not done, unrun, risks

- **Busy-worker explanation is not in e2e.** The Local simulator finishes at once, so no worker is ever busy in the browser. It is covered by a unit test (`reasons.workerBusy`, phase 1).
- **Keyboard test** reaches Select, Assign and Enter, but does not change the document with arrow keys (a closed select opens its list on macOS Chromium). The default document is used.
- **Surface requests** (not edited by me): hide capability cards that panels already cover (11 cards crowd the Commands box), `id` row shows `cmd-5:worker` for added workers, side column landmark. See `docs/work-log/surface-requests.md`, S4 phase 2.
- **`e2e/final-screenshots.spec.ts:72`** (not mine) still reads `getByTestId('crew-report')`, which now exists only inside the large-report dialog; it will fail until its owner opens the dialog or reads `crew-report-panel`. Not run.
- Axe, viewport matrix screenshots at 390 px, and the manual UX acceptance were not run (S2 and S7c). The 1024x768 and 1280x720 screenshots are in `.tmp/s4-crew-*.png`.
- Wheel zoom and pan on the Crew map were out of scope.
- The surface changed while I worked (S1 commits 4f55598 and later, uncommitted edits in the shared tree); results are for the tree as of the runs above.
