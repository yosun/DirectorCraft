# F1 done: domain-rts fixes from the first real-browser smoke

Paths are absolute under `<repo>`. Edited only `packages/domain-rts/**`, `packages/addon-art/src/cache.ts` and its test, `.crew/rts/platform-gaps.md` (Status cells G-RTS-140..145, new rows 150..152), `.crew/rts/placement-units.md`, `.crew/surface-requests-f1.md`, this file, `.crew/screenshots/rts-f1-*.png` and `.crew/evidence/f1/`. Nothing in `packages/surface/**`, `apps/host/**` or the lockfile. No `pnpm add`, no build, no deploy. My private dev server ran inside the check script (Vite's `createServer` on port 5183, closed at the end of each run), so none is left running.

## 1. What landed

| Item | Commit | What | Test that failed before the fix |
| --- | --- | --- | --- |
| H2-R3-1 (P0, G-RTS-142) | `8a6118f` | `order-would-take-effect` in `capabilities.ts` returns true when the command has no target (`ctx.command.target === undefined`) and the engine command cannot be formed for lack of a target. The dispatch with a target still runs the dry run and gives the engine's sentence; a target without a usable point is still refused. | `capabilities.test.ts` "a target order can be armed before it has a target" calls the prerequisites exactly as the surface's `explainEligibility` does (no target, no tick, `args: {}`) for move, attack-move, patrol, attack, harvest, repair, follow, rally, every build and every cast. `host.test.tsx` "target orders arm from the card and the hotkey" mounts the real surface in jsdom: card cells have no reason, clicking Move arms it, the hotkey arms it. Both fail on the old code in both rulesets. |
| H2-R4-1 (P0, G-RTS-144) | `bc579ac` | Cause: the surface calls `toWorld` (viewport px to world tiles), then `snap` (to the footprint origin tile), then `previewPlacement(origin)`. The contract wired `previewPlacement` to `renderer.previewPlacement`, which converts a VIEWPORT point again, so it judged a tile near the camera's corner. New `RtsRenderer.previewOrigin` takes the snapped origin; `RtsView.tsx` uses it. `toCommand` already took the origin. Units documented in `.crew/rts/placement-units.md` and in code comments. | `render/placementContract.test.ts` runs toWorld, snap, previewPlacement in the surface's order for both rulesets over a grid of pointer positions and compares with `evaluatePlacement`; fails on the old wiring (4 of 4). |
| H2-R3-2 (G-RTS-143) | `342506e` | `resume()` sets `setPaused(driver, st.clock.paused \|\| this.hold)`. | `runtime.test.ts` "a paused game stays paused after a reload and after the runtime is detached and attached again" (reload on the same store, then detach and attach on the same core, then Resume still works). Fails before. |
| H2-R3-3 (G-RTS-140) | `9329fe1`, `f6fcf0d` | `RtsRegisterOptions.recolour`, `RtsHandle.setArt(pack, recolour?)`, type `ArtRecolour` exported; always handed to `createRtsRenderer` (it answers with the image itself when no hook is set). | `register-art.test.ts` (jsdom, draws a frame through the handle): the option and a later `setArt` hook receive team colours; `setArt(pack)` without a hook removes it. Fails before. |
| H2-R3-4 (G-RTS-145) | `4dd07b7` | `RtsUiHooks.onRetryStorage?: () => Promise<void>`; the Game panel's "Try again" awaits it, then calls `runtime.retry()` (also when the hook rejects, so the runtime's own message shows). | `register-panels.test.tsx` "Try again runs hooks.onRetryStorage first": call order, no-hook case, rejecting hook. Fails before. |
| H2-R3-5 (G-RTS-145) | `4dd07b7` | `MAX_SAVE_BYTES` (64 MiB, the host's limit) and `saveSizeProblem(bytes)` in `save.ts`; the game menu checks `file.size` before `text()`; `parseSave` applies the same limit and no longer appends the validator path and message. | `register-panels.test.tsx` "Load from the menu" (oversize file is not read; damaged file shows no validator text), `save.test.ts` size and no-schema-text assertions. Fail before. |
| H2-R6-1 (G-RTS-141) | `92b8181` | addon-art `IdbFactoryLike` and friends use `any` callbacks (as core's). | `cache.test.ts` assigns an `IDBFactory` to `IdbFactoryLike` without a cast; the package typecheck fails on the old types. addon-art: 13 files, 237 tests pass. |
| Docs | `6ef19b5`, `a94722f` | Gap statuses, rows G-RTS-150..152, `.crew/surface-requests-f1.md`, 40 screenshots; a typecheck fix in the placement test. | |

### Host workarounds that can be removed (not touched by me)
- `apps/host/src/rts/session.ts` `mountSession`: the `shortcut:` block that journals the pause again after mount (G-RTS-143).
- `apps/host/src/rts/ArtDrawer.tsx` `browserStudioEnv`: the `win.indexedDB as unknown as StudioEnv['indexedDB']` cast and its `shortcut:` comment (G-RTS-141).
- New hooks the host can now use: `hooks.onRetryStorage = () => store.retry()` (G-RTS-145), and `recolour` / `setArt(pack, recolour)` answered with addon-art `extractTeamMask` and `recolourTeam` (G-RTS-140). The host's own Saved games checks stay (they cover the host's drawer).

## 2. Checks (shared tree, `TMPDIR=$PWD/.tmp`, 11 GB free)

| Command | Result |
| --- | --- |
| `npx vitest run` (whole repo) | 162 files, 1776 tests, all passed (63 s). Includes surface tests from D3's working tree as they were at that moment. |
| `pnpm typecheck` | every package passes (one error of mine in `placementContract.test.ts` was found by it and fixed in `a94722f`; re-run after: no error). |
| `pnpm check:imports` | `import rules ok`. |
| `node scripts/check-colors.mjs` | exit 0. |
| Flakes | none seen in the full run. The AI and journal-load wall-clock tests passed. |

## 3. Real-input check in Chromium (`page.mouse` and `page.keyboard` only, `window.__dc` read-only)

Script: `<repo>/.crew/evidence/f1/e2e.mjs` (with `lib.mjs`; run from `.tmp/f1` as `node e2e.mjs rts-fantasy` or `rts-scifi`), results in `.crew/evidence/f1/results-*.json`, screenshots `<repo>/.crew/screenshots/rts-f1-fantasy-NN-*.png` and `rts-f1-scifi-NN-*.png` (20 each). Served by Vite's dev server on 5183 from the working tree. Pixel positions are computed from the map's own box and camera, because D3 changed the layout (a larger map) while I was working.

| Check | RealmCraft | OutpostCraft |
| --- | --- | --- |
| Start skirmish | PASS | PASS |
| Box-select the 4 workers | PASS | PASS |
| Double-click a worker selects all workers on screen | PASS | PASS |
| Control group: Ctrl+1, click ground (clears), 1 recalls | PASS | PASS |
| Build palette: ghost valid over open ground | PASS | PASS |
| Ghost invalid over the town hall: "Something is already built there." | PASS | PASS |
| Ghost over fog: "You have not explored that ground yet." | PASS | PASS |
| Click places the building, cost paid | PASS (Granary, 500 to 420 gold) | PASS (Conduit Spire, 400 to 300 minerals) |
| Right-click own site with workers = repair | PASS | PASS |
| Builder walks there and constructs: supply cap rises | PASS (4 to 8) | PASS (10 to 18) |
| Right-click resource node = harvest | PASS | PASS |
| Shift+right-click queues the move | PASS | PASS |
| Train by clicking the card | PASS | PASS |
| Train by hotkey (S / Q) | PASS | PASS |
| Trained units appear (4 to 6) | PASS | PASS |
| Right-click ground = move | PASS | PASS |
| Attack-move: hotkey (A / E) arms, click sends | PASS | PASS |
| Move: hotkey (M / Q) arms, click sends | PASS | PASS |
| Pause stops the clock; Resume continues | PASS | PASS |
| Card shows the workers' orders after the selection changes from the hall | FAIL (G-RTS-151, surface) | FAIL |
| Focus stays in the game after Back on the card | FAIL (G-RTS-152, surface) | FAIL |

Not exercised in the browser: right-click on an enemy (none is in sight at the start; the prerequisite for `attack` with no target is covered by the unit test, and harvest, repair and move go through the same right-click scan), invalid-spot reasons for trees and water (the unit tests in `render/placement.test.ts` cover the sentences; the browser run saw "not explored", "already built" and "can build"), and the unit-in-the-way reason. Console: no error or warning from the RTS domains in either run.

## 4. Remaining defects, by owner

| Defect | Owner | Where |
| --- | --- | --- |
| The card keeps the Train page when the selection changes to workers: only "Back" is shown and the root keys do nothing | surface (D3) | G-RTS-151, `.crew/surface-requests-f1.md` F1-S-2 |
| Focus falls to `<body>` when the focused card button unmounts (page change, Back): all hotkeys dead until the map is clicked | surface (D3) | G-RTS-152, F1-S-3; same family as G-RTS-147 |
| `RendererContract.previewPlacement` doc says "under the pointer" but receives the snapped world point | core / surface wording | G-RTS-150, F1-S-1 |
| Mixed selection (town hall plus workers): right-click goes to the active subgroup only, so with the hall first a right-click on a node sets a rally point. By design of the surface's subgroup rule; noted because it surprised the script | surface (design) | none |
| Hover tooltip of a card button can cover its neighbour for a moment: an instantaneous click (Playwright without moving) lands on the tooltip. A human moving the pointer is not affected; the script moves and waits 150 ms | surface, low | none |
| G-RTS-146 (map height), G-RTS-147 (focus after the setup dialog) | surface (D3) | already in the H2 list; the map is much larger in the current tree |

Not done: no axe run on the new game-menu paths, no host edit, no run against the production build (dev server only).
