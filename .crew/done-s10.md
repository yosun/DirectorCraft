# S10 done: RA1 findings fixed, final gates run

Date 2026-11-29. Commits (own paths only, in order): `81813c3` H-1 + M-1, `7f29685` M-3 + M-4 + M-2 measurement, `928165b` cheap Lows + `e2e/s10-ra1.spec.ts`, `304c612` stock-message fix, `3f2b912` form-card disable rule + e2e follow-ups, `f8f073a` fixture placement test point.
Other streams committed to the same tree while this ran (RTS: `593869c`, `ef8d23f`, `772bd2c`, untracked `packages/core/src/ledger-scale.test.ts`). I did not touch or commit those.

## RA1 findings

| ID | Result | Fix | Tests (fail before / pass after unless noted) |
|---|---|---|---|
| H-1 redo chain | **Fixed** | Redo stack entries remember the id of the command they undid. When a redo re-issues a payload under a fresh id, ids that later entries took from the old command id (`cmd-2:perf-1:cue`) are rewritten to the new id (`packages/surface/src/history.ts` `remapRedoIds`, used by `DirectorSurface.redoLast`). `createHistoryDriver` (surface export) runs the same rules headless. | `packages/domain-film/src/redo.test.ts` (RA1 chain + property over 150 random edit/undo/redo chains: every redo accepted, redo-all = state before the undos, undo-all = start hash), `packages/domain-crew/src/redo.test.ts` (property, same: undo, redo, undo returns to the same visible state). Both fail with `remapRedoIds` disabled (checked), pass with it. e2e repro `e2e/s10-ra1.spec.ts` "H-1" passes (run after the fix only; the failure before the fix is shown by the unit/property tests, not by the e2e). |
| H-1 side find | **Fixed** | The property test found a second defect: an edit of the first cue's position (`move-waypoint` on cue 0) lost its undo start because the S9 F-5 seed-start correction read the start from the edit itself. `cues-set` now carries `edited: true` for waypoint edits and the reducer skips the correction then (additive field, old journals replay unchanged; golden fixtures still pass). | Same property test. |
| M-1 quick-assign 5 workers / 4 docs | **Fixed** | `assign-documents` has `resolveArgs`: with no documents list the i-th worker gets the i-th live document and cycles past the last (`cycleDocuments`); the `documents-exist` check uses the same default, so the form no longer shows a hidden D5. Old payloads without `documents` replay from their stored events. A worker's duplicate (same worker + document) is still rejected as before. | `crew.p1.test.ts` "more workers than documents..."; e2e `s10-ra1` "M-1 and M-3" (5 workers, right-click Report, 5 rows, W5/D1, no "not available" text). |
| M-3 visible progress | **Fixed (display)** | `usePacedStates` in `domain-crew/src/work.tsx`: each queue row walks requested, running, then its observed end state, one rung per 450 ms, rows 150 ms apart. State is never ahead of the real state, never invents an end state (unresolved/failed skip "running"), starts at the real state for a row first seen finished (reload). `data-state` stays the real state; `data-shown` and the text are the paced one. Progress counts and bar use the paced states. | `paced.test.tsx` (5 tests, fake timers); e2e `s10-ra1` "M-1 and M-3" sees `running` then 5 `confirmed`. |
| M-4 keyboard | **Fixed** | Help is `aria-modal`, takes focus ("Got it"), Tab/Shift+Tab stay inside, Esc closes, focus returns to the previous element or the map. Host skip links "Skip to the map" / "Skip to the entity list" are the first two Tab stops (before: the map was Tab stop 19 on Film, 12 on Crew and 13 on AWS, counted from the page start with help closed; RA1 counted 50 with the first-run help open). | `helpfocus.test.tsx` (4); e2e `s10-ra1` first-run focus test and skip-link test; `keyboard-walk.spec.ts` `open()` now dismisses the modal help with Enter on "Got it" (22 tests pass). |
| M-2 Film first interaction | **Measured, not fixed** (see below) | Added a recorded cold-browser metric to `e2e/perf.spec.ts`; `E2E_PORT` env in `playwright.config.ts`. No product change. | `perf.spec.ts` (9 tests pass; cold numbers recorded, not asserted). |
| L-1 duration 0 | Fixed | `humanIssue`: `inclusive: false` reads "must be more than 0"; command forms print "Not sent: ..." (role status) near the button. | `argform.test.tsx`; e2e `s10-ra1` L-1. |
| L-2 snap radius | Fixed | `MARK_PICK_RADIUS` 1.7 to 0.8 (about 16 px); Film help says click right on a mark to snap. Alt-bypass not built. | `geometry.test.ts` "mark snapping". |
| L-3 Film source label | Fixed | All 9 Film capabilities `source: 'Operator edit'`. | `model.test.ts`; e2e `first-run`, `help` updated. |
| L-4 inspector internals | Fixed | `surfaceInspector` gained `hideId`, `hideProps`; Film hides id and colour; AWS facts drop the duplicate `name`. | `hooks.test.tsx`, `resources.test.ts`, e2e `s10-ra1` L-4. |
| L-5 notice | Fixed | Host banner "Dismiss" for set-aside / skipped records; stored per domain as the shown text (`dc:banner-seen:<domain>`), returns if the text changes; Reset clears it; a failing or read-only store cannot be dismissed. | `Loadable.test.tsx`; e2e `s10-ra1` L-5. |
| L-6 AWS wording | Fixed | Scale-in form: no "removes N units" under an invalid size; readout while scaling in: "Scaling in to 1: 3 healthy, 3 in service"; last-unit Terminate: reason on the selection check, so the card is disabled with the reason; its form text says it is the last unit. Surface rule: a card that opens a form is disabled only when the selection is the problem (`fromSelection`), not for prerequisites probed with empty args. | `capacity.test.ts`, `spec-text.test.tsx` (property), e2e `task-aws` (Scaling in text, `Terminate unit` disabled). |
| L-7 typed error text | Fixed | `withIssues`: drops `invalid arguments for "<card>"` and the `size:` path; stock Zod messages keep their field name. | `reasons.test.tsx`, `offline-and-theme` (case-insensitive). |
| L-8 `xn--` | Fixed | `bucketNameProblem` rejects the S3 reserved prefixes (`xn--`, `sthree-`, `amzn-s3-demo-`) and suffixes (`-s3alias`, `--ol-s3`, `.mrap`, `--x-s3`, `--table-s3`) with S3's reason. | `s3.test.ts`. |
| L-10 Film remove confirm | Fixed | `remove-performer` has an args UI: card opens a confirm form ("Remove Eva from the stage? Undo brings them back, with their paths."), Run confirms. | e2e `task-film`, `keyboard-walk` updated. |
| L-11 report order | Fixed | Report entries sorted by worker creation number (stable), so W2/D4 keeps W2's place. | `crew.p1.test.ts`, e2e `crew.spec` expects W1/D1, W2/D4, W3/D3. |
| L-9, L-12, L-13 | **Skipped** | L-9 faint inspector text, L-12 overlaps (queue header, worker spawn row, minimap labels, director inset), L-13 auto-advance speed. Not trivial or not asked. | none |

## M-2: the two measurements, on the same production build

Method A (S8, `perf.spec.ts` "first interaction"): new context per run in ONE browser process, help dismissed by clicking "Got it" (counted), median of 5.
Method B (RA1, `s75-perf.mjs`; added as "new browser per run" in `perf.spec.ts`): a NEW browser process per run, help pre-dismissed, click loop until the Inspector shows Ada, 3 runs.

| Film, production build, swiftshader | runs (ms) | median |
|---|---|---|
| S8 recorded earlier (A) | 3175, 1331, 1285, 1359, 1316 | 1331 |
| RA1 recorded earlier (B) | 5451, 3080, 3249 | 3249 |
| S10 now (A), run 1 | 5285, 1768, 2006, 1807, 1763 | 1807 |
| S10 now (A), run 2 (Film only) | 5207, 1672, 1654, 1996, 1825 | 1825 |
| S10 now (B), run 1 | 4640, 4145, 4928 | 4640 |
| S10 now (B), run 2 | 4126, 4702, 4797 | 4702 |

Crew (A) median 290 ms, AWS (A) 424 ms; Crew (B) 552, AWS (B) 626.

What differs: the median in A hides the first run, which is the cold one (3175 and 5285/5207 ms in the same list). B starts a new browser every run, so every run is cold. Help dismissal is about tens of ms and is not the difference. Cold vs warm differ by about 1.5 to 3 s under swiftshader.
Where the cold time goes (CDP profile, S10): the main thread spends about 1.5 s inside the first `canvas.getContext('webgl2')` of the Film page (R3F creating the renderer). A bare WebGL2 context in an empty page costs 40 ms; the same bare call made while the Film page is loading costs 1.6 s; after the page settles it costs 135 ms. Script and network are not the cost (all assets arrive in about 100 ms, canvas mounts at about 370 ms, stage ready at about 2.7 s). Tried and rejected: Canvas theme (no change), a Worker OffscreenCanvas warm-up (no change), `shadows` off until ready (slower, 4 to 6 s), lowering the ready gate to frame 1 (no change). Product code is unchanged for M-2.
Result: under swiftshader the cold first interaction is **over 2,500 ms (4.1 to 5.5 s)** and I did not fix it. The warm median (budget method, asserted on the production build) is 1.7 to 1.8 s and passes. These runs happened with a load average of 15 to 28 from other streams, so both are slower than S8's quiet-machine 1331 ms. A real GPU was not measured: the 1.5 s is a software-GL initialisation cost seen in swiftshader headless Chromium, and I expect it to be much smaller on a real GPU, but that is an expectation, not a measurement. The cold numbers are recorded in `.crew/evidence/perf-prod.json` (`firstInteractionColdBrowser*`), not asserted.

Other perf numbers (same run): AWS pan/zoom default raster 60 fps (asserted, passes); swiftshader flags 19.6 fps (recorded only). Bundle check `pnpm check:bundle`: initial 123.9 kB gzip, Film route 395.8, timeline 126.3, Crew 143.2, AWS 153.9, rts 134.3 (budget 500 each). The 1,000-command journal load time was not re-measured in S10 (unrun).

## Checks (all run in this session; TMPDIR=$PWD/.tmp; df -h showed 16 to 18 GiB free, no ENOSPC)

- `pnpm typecheck`: exit 0 (incl. `check:imports`).
- `pnpm test` (runs `check:imports`, `check:no-driving`, vitest): **72 files pass, 1 fails; 634 tests pass, 2 fail.** Both failures are in `packages/core/src/ledger-scale.test.ts`, an UNTRACKED file from the RTS stream (G-RTS-55, "ledger updates are constant time", 198 s and 77 s under load average 6 to 28). Not mine, not touched. An earlier run before that file appeared: 71 files, 630 tests, all pass.
- `pnpm build` (run once, `VITE_DC_FIXTURE=1`): exit 0. The Playwright prod config builds again itself; that is the S9 setup.
- Production e2e, full suite: `E2E_PORT=4993 PROD=1 npx playwright test -c playwright.config.ts` : **157 passed, 0 failed, 0 retries** (3.0 min). Includes a11y (8 tests: axe, zero serious or critical, both themes), viewport (10), offline-and-theme (12, zero cross-origin), keyboard-walk (22), first-run (3), task-film (9), task-crew (14), task-aws (10), s10-ra1 (7).
- Dev e2e, full suite: `E2E_PORT=4993 npx playwright test -c playwright.config.ts` : **157 passed, 0 failed, 0 retries** (6.2 min).
- Perf: `E2E_PORT=4993 PROD=1 PERF=1 npx playwright test -c playwright.config.ts` : 9 passed (numbers above).
- Not run: manual UX acceptance by a person who did not build it (unrun); screen reader; real GPU; non-Chromium browsers; `pnpm e2e` root scripts on their default ports 5300/5301 (I used 4993 through `E2E_PORT`).

## Failures met on the way and what they were (none hidden)

1. First full prod run: 27 failed. Causes: (a) 8 tests expected the old Film source label `Local simulator`, the old report order, the old `fleet maximum` casing: updated to the intended new behaviour (L-3, L-11, L-7); (b) 17 keyboard-walk tests could not Tab to the switcher because the first-run help is now a modal that holds Tab: `open()` now presses Enter on the focused "Got it" first (a product change from M-4); (c) 1 surface-usability test saw two `alert`s because my "Not sent" line duplicated the field alert: the line is now `role=status`; (d) Film "Rename performer" card became unreachable because my first rule disabled every ineligible form card (prerequisites probed with empty args made it ineligible): the rule now disables only when the selection is the problem.
2. `e2e/surface.spec.ts` "build palette" failed 8 of 8 after the RTS commit `593869c` added two domain buttons: the top bar wraps at 1280x720, the map is 344 px high, and the fixture's bottom-anchored palette covers the old test point (100, 100). The test now points at (285, 100): still inside the VPC zone (x < 300), beside the palette. This is a layout effect of another stream's change; the wrap also costs every domain vertical room at 1280x720 and is worth a look by that stream.
3. No flake needed a retry in the final runs (0 `retry #` lines in both logs).

## Notes and risks

- Crew: undoing an added document or worker leaves a tombstone and a counter by design (ids and refs never reused), so after undo and redo the document ref can read U2 where it read U1. The property test compares the visible state, not the raw hash, for Crew; Film compares the raw hash to the start.
- Crew assign and Run queue are not undoable (existing rulings), so undo-all in Crew stops at the first of them.
- AWS has no undoable command, so redo cannot occur there; no AWS redo test was written.
- The display pacing in Crew adds up to about 1.2 s between a run finishing and the rows showing `confirmed`; the report and the data attributes (`data-state`) are not delayed.
- `.crew/evidence/perf-prod.json` is updated with this run's numbers.
- Skipped or not checked: L-9, L-12, L-13; Alt-to-bypass snapping; manual UX acceptance; real-GPU timing. Risk: cold Film first interaction stays over budget in headless swiftshader.
