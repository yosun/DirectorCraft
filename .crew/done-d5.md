# D5 done: surface fixes F-03, F-12, F-09 (RTS final review)

Scope: `packages/surface/**`, `e2e/a11y-rts.spec.ts`, one new spec `e2e/card-page-rts.spec.ts`. Nothing in `packages/domain-rts`, `apps/host` or the game-over rules of `rts.css` was touched. No `pnpm add`. No root `pnpm build`, `pnpm e2e`, `pnpm e2e:prod`. A private dev server on 5181 (`.tmp/d5/dev.mjs`, own Playwright config `.tmp/d5/pw.config.ts`, outDir `.tmp/d5/results`) was used and is stopped.

## What landed

| Item | Commit | Change |
| --- | --- | --- |
| F-03 selection-grid name vs label | `2215395` (+ `d4f548b`) | `HudParts.tsx`: each cell shows the unit kind and, small, its number ("Serf 78", not "S7"); `aria-label` is `"<label>. Click to select only this one, Shift-click to remove it."`, so the name starts with the visible text. A label that does not start with the kind is shown whole (`cellWords`). `art.tsx`: new `Picture` (a picture or nothing, never letters); the old `Icon` drew the initials of an art-slot id, which is where "S7" came from. `rts.css`: cell is a flex row with an ellipsis on the kind. `d4f548b` rewrote the grid checks in the e2e spec with role locators because `check-no-driving` scans that file. |
| F-12 card returns to root | `d65abc1` | `DirectorSurface.tsx`: `backToRootPage()` after an accepted card order (train, research), after a finished armed order, after a placed building (not with Shift keep-placing), and on Esc, hint Cancel and right-click cancel of a placement or armed order. A refused order or invalid spot keeps the page. |
| F-09 Reset count | `1ab7a14` | `ResetDialog.tsx`: `journalExport().commands` skips `origin === 'system'` (engine syncs and snapshots). |
| (4) other name/label mismatches | none needed | Real-browser axe over every RTS screen (setup, HUD, four drawers, Keys, Build palette, game menu, saved games, Art Studio, help, game over) with a box selection and with 24 units: zero serious or critical after the fix. Checked by reading: help `?` / `×` buttons, alert "Go" (`Go to: ...`), key "Change"/"Reset", card "Options" all start their name with the visible text; none flagged. One unflagged redundancy left: a plain card button's `title` equals its own label (`DirectorSurface.tsx` card `title`, last branch `cap.label`). Removing it changes the hover tooltip for Film, Crew and AWS, so it was not touched. |

## Regression tests (each fails before, passes after)

- `packages/surface/src/hud.test.tsx`: every button of a 24-cell grid shows text and its name starts with it; `cellWords` cases. Fails on `559bd0a` code (2 tests).
- `packages/surface/src/axeRts.test.tsx`: axe in jsdom on 3 and on 24 selected units, both themes. This passes on the old code too (jsdom axe does not see the aria-hidden letters), so it is a guard only. The real-browser spec is the proof.
- `e2e/a11y-rts.spec.ts` (8 new tests: 2 per ruleset-theme pair): box selection of the starting units (HUD, four drawers, help) and 24 units (HUD, help; dev server only, `PROD=1` skips it, because it rewrites served module sources to allow 24 starting workers, the same seam H3 used). Both check axe, that each button shows a word and is named with it first, is at least 24x24 px, and that the bottom band does not scroll. Verified failing on the old `HudParts.tsx` (RealmCraft neutral, both tests).
- `packages/surface/src/cardPage.test.tsx` (+ a `train-footman` card order in `testing/rtsDomain.tsx`): B, T, B sequence, click path, placement with Shift and an invalid spot, Esc and Cancel. 4 of 4 fail on the old `DirectorSurface.tsx`.
- `e2e/card-page-rts.spec.ts` (5 tests, real keys and mouse): placed building and Esc on a ghost for both rulesets, two train orders in a row on OutpostCraft. 4 of 5 fail on the old code. The OutpostCraft Esc test passed on the old code in my run; I did not find out why. RealmCraft starts with no free supply ("Not enough supply"), so a successful train cannot be made there at the start; the refused-order case is covered in jsdom.
- `packages/surface/src/session.test.tsx`: the count and the dialog sentence with 2 player and 5 system commands. Fails on old code.

## Checks (final tree, `d4f548b`/`f0460a7`)

- `npx vitest run`: 166 files, 1868 tests: 1867 passed, 1 failed. The failure is `apps/host/src/App.rts.test.tsx` "reload: the game continues from the journal...": `tick` is 0 where it expects more than 5, 3 of 3 runs alone. It came with F3's commit `0ec0f0d` (clock held while the help is open; the host test starts with the help open). Not mine, not touched. An earlier full run had a second failure, `check-no-driving` on my first e2e commit; fixed in `d4f548b`.
- `npx vitest run packages/surface`: 267 passed. `packages/surface packages/domain-rts`: 88 files, 982 passed (before F3's later commits).
- `pnpm typecheck`: fails in `packages/domain-rts/src/register.ts(96,34) TS2869`. That file is F3's uncommitted work. `tsc` is clean for `packages/surface`, `e2e`, `packages/core`; `apps/host` shows only that one domain-rts error.
- `pnpm check:imports`: "import rules ok". `pnpm check:no-driving`: "check-no-driving: ok". `node scripts/check-colors.mjs`: exit 0, no output.

## Existing domains, before and after (dev server 5181, `BASE_URL`)

| Run | Before (`559bd0a`) | After |
| --- | --- | --- |
| `a11y.spec.ts viewport.spec.ts surface-usability.spec.ts help.spec.ts`, 2 workers | 32 passed | 32 passed |
| Same four plus `a11y-rts`, `card-page-rts`, `viewport-rts`, 1 worker, final tree | not run | 67 passed |
| Screenshots of Film, Crew, AWS, 2 themes, 1280x720 and 390x844 (`.tmp/d5/shots.mjs`, animations off) | two runs of the same tree differ by 14 to 8,600 pixels inside the WebGL and clock regions | Crew: 0 differing pixels in all 4. Film and AWS differ only inside the same canvas boxes as the before/before noise (AWS y 134..324 at 1280 wide, Film canvas); no pixel changed in the HUD, toolbar or panels |
| Reset dialog text (fresh domain) | "The 0 commands you issued..." for Film, Crew, AWS | identical text |
| Reset dialog, RTS after 3 right-clicks and 6 s | 8 (RealmCraft), 6 (OutpostCraft) | 3 and 3 (start + 2 accepted orders); 1 with no orders |

## Real-browser numbers for F-03 (RealmCraft and OutpostCraft, 24 units, 1280x720)

Before: 24 axe nodes `label-content-name-mismatch`, cells 50x24, visible "S7". After: 0 serious or critical, cells 50x24, visible "Serf 78" or "Fabricator 14" (kind ellipsised to "Fab…" in OutpostCraft at this width, full name in the aria-label and the summary "24 Fabricators selected"), band `scrollHeight` 108 = `clientHeight` 108, no console errors. Screenshots: `.tmp/d5/grid-after24.png`, `.tmp/d5/grid-after24-sf.png` (not committed, `.tmp` is ignored).

## Flakes

- `a11y-rts.spec.ts` "every screen" (game-over step: `getByRole('dialog', {name: 'Defeat'})` not found within 5 s): failed 2 of 12 in the first 2-worker run and 1 of 21 in the second; 0 of 6 with `--workers 1` and 0 of 67 in the final 1-worker run. It is load related (two SwiftShader pages at once). I did not run the old tree to compare, so I cannot say it is older than my changes.
- `card-page-rts` OutpostCraft train test: once `startSkirmish` waited 20 s for tick > 0 (the run overlapped with F3 file edits reloading the dev server). Not seen again in 8 more runs.

## Remaining defects and notes

- RealmCraft has no free supply at the start, so the first train order is refused. Seen in the card probe ("Not enough supply. Build more supply buildings."). Not in the review; maybe intended, but a first-time player gets a disabled Train button with no unit to train until a Granary is built. Domain-rts.
- Long unit names are cut in the grid cell ("Fab…", "Sh…" for Shieldsman). The full name is in the accessible name and in the summary text; a wider cell needs `columns: 6` in `packages/domain-rts/src/register.ts`, which would take 4 rows and push a "+N more" line out of the 108 px band. Left alone (F3's file).
- The 24-unit e2e test is skipped under `PROD=1`; the production run keeps the jsdom test and the 4-unit browser test.
- Plain card buttons keep a `title` identical to their label (not flagged by axe).
