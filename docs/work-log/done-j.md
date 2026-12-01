# done-j: fix worker J (review defects D1-D7)

Commit: `6908a27` (tree clean afterwards apart from the reviewer's own untracked `docs/reviews/final-review.md`, `docs/work-log/review-evidence/`, `docs/screenshots/review-*.png`). Raw logs: `.tmp/j/*.txt` (gitignored).

## Per defect

**D1 rejected rows lose their label after reload.** `CommandRejected` journal record gains optional `domain` + `capability` (additive; old journals load, label falls back to "unknown command"). Stamped in `core.ts reject()`, kept in `state.ts` ledger, read by `surface/src/logic.ts queueRows`. Tests: `packages/surface/src/logic.test.ts` ("row label and reason are identical before and after reload", "an old rejection record without capability fields still loads"); Playwright `offline-and-theme.spec.ts` "AWS: reinforce barracks to 5 ... row keeps its label after reload". Before: that Playwright test failed with `Expected substring: "fleet maximum is 4" / Received: invalid arguments for "Reinforce to 3"` (run with the fix stashed; the unit test also failed). After: passes dev and prod.

**D2 argument-level reasons hidden.** `withIssues(reason, issues)` in `logic.ts`, used by the result line (`DirectorSurface.tsx record`) and queue rows. Shown text: `invalid arguments for "Reinforce to 3": size: fleet maximum is 4 units (unit weight 1)`. Tests: same unit + Playwright test as D1; `domain-aws/src/s3.test.ts` "argument-level reasons travel with the rejection" (invalid bucket name `Bad_Name` gives the naming rule in `issues`; Reinforce 5 gives the fleet-maximum issue). Before/after as D1.

**D3 R-c anchor not in payload.** New optional `resolveArgs` on `CapabilityRegistration` (core, pure, runs at issue time; a repeated command id keeps the first captured args so a replay is never a `payload_mismatch`). Film `move` uses it to put `anchor` = group centroid at t=0 in the resolved payload. Click, typed and SDK paths therefore give byte-equal payloads (existing e2e "shortcuts: Film ... equals the right-click payload" still passes). Test: `film.test.ts` "D3 (R-c): the group centroid at issue time is captured in the Move payload ..." (anchor equals centroid, typed vs click canonical equal, same-id repeat after state change is `replayed:true`, different explicit anchor is `payload_mismatch`, journal replay hash equal with 0 accepted). Before: payload `args` held only `duration`.

**D4 retime to own time.** `validateRetime` rejects "The cue is already at Ns; nothing to change." Place at playhead and the end-cue move logic are untouched; the drag handler already only dispatches when the time changed. Test: `shot.test.ts` (middle cue 2 -> 2 and end cue 4 -> 4 both rejected; the property test excludes t = 2). Drag demo e2e passes.

**D5 Film cold start.** `stageStatus.ready` (player.ts) becomes true on the second rendered frame of the main canvas (after `camera.updateMatrixWorld()`); labels stay hidden until then; `data-stage-ready` on `film-stage`; read-only probe `window.__dc.stageReady()`. `film.spec.ts`, `final-screenshots.spec.ts` and the openFilm/reload helpers in `offline-and-theme.spec.ts` now poll `stageReady()` before box-selecting. Unit: `register.test.ts` lists the new probe. Repeat run on the production build (`PROD=1 playwright test film.spec.ts offline-and-theme.spec.ts final-screenshots.spec.ts -g "Film|film" --repeat-each 5`):
```
Running 40 tests using 2 workers
  40 passed (1.9m)
```

**D6 tracked screenshots rewritten.** `e2e/screenshot-path.ts`: files go to `.tmp/screenshots` unless `SAVE_SCREENSHOTS=1` (then `docs/screenshots`). Used by `aws-helpers.ts shot` and `final-screenshots.spec.ts`. Verified: after full dev + prod runs `git status --short` shows nothing modified. The duplicate Close button: removed the widget's inner `timeline-close`; the surface frame's `widget-close-<id>` (used by e2e) remains.

**D7 Crew right column at 1440x900.** `domain-crew/src/panels.tsx`: Crew work rows in a scroll area (max 124 px), Report panel box max 150 px, report `<pre>` no longer capped at 52 px. `surface.css`: generic queue max-height 24 % with a `.dc-scroll` class (thin scrollbar plus edge shadows as a visible scroll hint, applied to the queue and the Crew boxes). Screenshots (viewed): before `.tmp/before/final-crew-3-report.png` (Report cut off after one entry), after `.tmp/after-crew-3.png` (all four Crew work rows and the full Report with both Key-fact lines visible). Not committed (not tracked). Test: existing crew e2e (`crew.spec.ts`, final-screenshots) pass; no new pixel assertion.

## Fresh final run (after commit `6908a27`)
`df -h .`: 49Gi free.
```
pnpm typecheck && pnpm test && pnpm build  -> exit 0
import rules ok
import rules ok
 Test Files  25 passed (25)
      Tests  187 passed (187)
   Duration  866ms (environment 50%, import 22%, transform 16%, tests 12%, worker 1%)
✓ built in 184ms
pnpm e2e       -> exit 0
  41 passed (1.0m)
pnpm e2e:prod  -> exit 0
  41 passed (56.5s)
git status --short (excluding reviewer's untracked review files) -> empty
```
Unit count went from 183 to 187 (new: logic.test.ts x2, film D3, aws D2); e2e from 40 to 41 (new D1/D2 test).

## Known flake / unexplained (recorded, not fixed)
- Adding the `stageReady` poll to the "reload: Film replays blocking ..." test in `offline-and-theme.spec.ts` made the next step fail: right after `fill('move group 1 to mark C')` the input read back empty and no result appeared (8 of 12 runs failed on prod with 2 workers; baseline without my changes: 12 of 12 passed; my tree without that one poll: 12 of 12 passed). The input DOM node was not replaced (identity check over 4 s). Root cause not found in the time box. Workaround: that one test does not wait on `stageReady` (it does no hit-testing after reload; a comment marks it). Risk: if a user types a shortcut right after the stage becomes ready the same way, the same wipe might occur; I did not reproduce it outside this poll pattern. Worth a follow-up.
- Film `--repeat-each 5` on prod with the workaround: see D5 block above.

## Not done / skipped
- D8 (chunk size, idle rAF rate): out of scope.
- `tasks.md` / `TRACEABILITY.md` not edited: no check status truly changed.
- Not run: real GPU, Firefox/Safari.
