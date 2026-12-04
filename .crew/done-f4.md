# F4: regression in RTS test 6 (cancel after train)

Worker run F4 (`3cd281c4ab347f4b`) ended after 48 min with no commit and no report. The conductor diagnosed and fixed it directly.

## Root cause
`cardModel` in `packages/surface/src/DirectorSurface.tsx` was memoised on the journal `view`, which changes only at a sync (every 20 ticks, 2 s of game time).
The card's disabled reasons come from the live engine. After Train, the engine queue holds the unit at once, but the card still carried the pre-train reason
"There is nothing queued here." until the next sync. Pressing the Cancel key (X or R) in that window was refused with that sentence.
The old test passed because its Esc round trip forced a page change and a rebuild. F-12 (card returns to root after an accepted order) removed that round trip.
This is a player-facing defect, not a test problem.

## Fix (commit ab6d215)
- The card is rebuilt when the engine tick changes (checked every 250 ms, idle while paused). Only for domains with an RTS command card.
- A refused hotkey re-asks the live engine once (fresh `buildCard`) before showing the refusal.

## Checks run (by the conductor, this session)
- Test 6 on both rulesets: failed 2 of 2 before, passes after. Reproduced with temporary logging (removed; tree has no debug edits).
- `task-rts-fantasy`, `task-rts-scifi`, `card-page-rts` on the dev server, 38 tests: 34 passed, 4 failed under load (timeouts in `startSkirmish`, `nextFrames`).
  The 4 re-run alone: 9 of 9 passed in 28 s.
- `npx vitest run`: 166 files, 1868 tests passed. `pnpm typecheck`: 0 errors. `check:imports` ok. `check:no-driving` ok.
- `pnpm build` ok. `pnpm e2e:prod`: 274 passed, 5 skipped, 1 failed (below), 15.0 min.

## Open: unresolved flake (not caused by this fix)
`keyboard-walk.spec.ts:657` "AWSCraft 2 the demo by keyboard ... group 1 recalls the two units". After "3 of 3 ready", pressing `1` selects `["asg-barracks"]` instead of `["ec2-1","ec2-2"]`.
Repro on the production build with 2 workers: 2 of 8 with the fix, 2 of 10 with `DirectorSurface.tsx` at f382f1f (before the fix). Not investigated further. AWS has no RTS command card, so the new code path is not used there.

## Not run
Manual UX acceptance by a non-builder, real-GPU frame rate, Firefox/Safari/touch, live fal generation.
Performance: `perf-rts.spec.ts` on the production build, 11 of 11 passed after the fix (first interaction, 1,000-command journal, frame time, storage, bundle).
