# S8 done report, 2026-11-29

Base: S7c HEAD 4b727c2. Commits (by path, in steps): b6eaf75 (Film first interaction), bb01dd9 (journal append), 37c6739 (command cards), 06a7142 + follow-ups (keyboard walk), HUD-height fix, and the final evidence/tasks commit. Host: macOS, Node 26.5, `df -h .` showed 22 to 24 Gi free before each build and e2e run (no ENOSPC). Env for every command: `TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`. No `pnpm add`. I was the only stream running build and e2e. Budgets unchanged (500 kB gzip, 2,500 ms, 1,000 ms, 60 fps).

## Before / after numbers

| Item | Before | After |
| --- | --- | --- |
| Film first interaction, production build, cold, headless swiftshader, median | 2,345 ms over 5 runs (4,514 / 2,299 / 2,402 / 2,286 / 2,345; S7c: 2,580 over 3) | **1,331 ms** over 5 runs (3,175 / 1,331 / 1,285 / 1,359 / 1,316). First run of each batch includes the browser's GPU process start-up (about 2 s long task before the page is usable), not the app. |
| Crew / AWS first interaction | 338 / 310 ms | 280 / 291 ms (5 runs each) |
| Film route gzip | 395.6 kB | 396.0 kB (budget 500) |
| 1,000 localStorage appends, `packages/core/src/store.test.ts` (0.73 MB journal) | 987 ms (whole journal re-serialised on every append) | **110 ms** (9.0x), stored text byte-identical |
| AWS pan/zoom, default raster | 60 fps | 60 fps (169 frames, mean 16.67 ms); swiftshader 28.9 fps recorded, not asserted |

### 1. What dominated Film first interaction (measured, `.tmp/s8/trace.mjs`, `lt.mjs`)
Network was not the cost: chunk and GLB finished within 0.5 s on localhost. The time went to software WebGL frames. Long tasks of 500 to 900 ms each: the first frame, the first frame with performers, and the same again for the second WebGL context (the director inset), each frame re-rendering both canvases. Stage "ready" (labels, hit-testing) needs two frames after the model loads, so every extra frame of either canvas pushed the first click back (about 1.8 s between "GLB loaded" and "labels visible").
Changes: (a) `preloadFilmAssets()` starts the performer GLB fetch when the Film chunk loads (`apps/host/src/domains.ts`), so the first frame already has the performers; (b) the director inset's canvas mounts only after the main stage is ready and the browser is idle (`requestIdleCallback`, 2.5 s timeout), and no longer renders shadows; the inset frame, label and viewfinder stay visible at once. A new perf test checks the canvas is deferred, not dropped. First click still selects and shows the Inspector (the measurement asserts it).
Not done: splitting three out of the Film chunk (275 kB gzip) was not needed to meet the budget; not measured on a GPU or a physical 2022 laptop.

### 4. Journal append
Premise confirmed: `createStorageStore` re-serialised and re-wrote the whole journal on each append. Now it keeps the last written envelope text and splices only the new events before the closing `]}`: the v2 envelope is unchanged and byte-identical to a full rewrite (asserted), v1 and quarantined journals take one full write first, atomic batch append is one `setItem`, quarantine and read-only (newer version) unchanged (all 17 earlier store tests pass). Remaining limit (commented in code): one `setItem` still copies the whole text (memcpy).

### 3. Command cards
Cause: Commands panel was 360 px wide with three narrow columns, so the AWS cards (nine) became 55 px wide, 217 px tall each. Now the panel is 560 px with `auto-fill, minmax(150px, 1fr)` columns (three at 1280 and 1024), labels wrap (`overflow-wrap: anywhere`), HUD height `clamp(170px, 23.5vh, 210px)`. AWS still scrolls inside the panel for the last row (nine cards); no card is clipped sideways. `e2e/viewport.spec.ts` now asserts, per domain and size: no card button or reason line has scrollWidth/scrollHeight above its box, and after scrolling each card lies inside the Commands panel (the check fails on the old layout: verified against the previous build). Screenshots re-taken: `docs/screenshots/s2-*.png` (and the other suite screenshots, refreshed by `SAVE_SCREENSHOTS=1`).
Side effect handled: the map is shorter at 1440x900 (507 px, 56% of the window, bar is 55%), so `help.spec.ts` clicked "empty floor" at y=640, now outside the map; changed to y=600. The `aws.spec.ts` 55% bar caught my first, taller HUD (52%); it was reduced, not the bar.

### 2. Keyboard-only walk (X8, T-424): `e2e/keyboard-walk.spec.ts`, 22 tests
Only `page.keyboard`; controls found by role, label or text; `tabTo` fails if a control is not reachable by Tab within 160 presses. `scripts/check-no-driving.mjs` now covers this file and fails it on any `page.mouse` or locator action (tests added). Covered: Film 4.1 tasks 1 to 9 (9 tests), Crew 4.2 tasks 1 to 8 (7 tests), AWS 4.3 tasks 1 to 8 (6 tests).
Blockers found and fixed in surface or domain code:
1. Film: the destination marker did not show for the keyboard crosshair. `SurfaceRendererProps.pointer` (new, optional) carries the crosshair; the stage previews the destination (a mark or a point) as it does under the mouse.
2. After Undo or Redo disabled itself (end of its stack) focus fell to the page body and Ctrl+Z / Ctrl+Shift+Z stopped working. A window-level handler now covers keys pressed on the body.
3. AWS: the minimap could not be reached. It is now a tab stop and arrow keys move the view like the Pan buttons (click-to-jump stays for the mouse).
Tasks not done with the pointer-equivalent itself (each has the keyboard path named):
- Film wheel zoom, middle-drag orbit and pan: buttons (Orbit, Tilt, Pan, Zoom, Reset view) do the same.
- Film drag a performer or a waypoint dot to a spot: crosshair + Enter for performers; arrow keys nudge a focused dot, panel fields set x, y, time.
- Film "send to a preset mark" by aiming the crosshair exactly at the mark label: the typed command shortcut ("move ada to mark B") is the keyboard path.
- Film and Crew box-select: Ctrl+A and Space/Enter in the Entities list.
- Crew right-click the Report hall: the "Assign to report" button.
- AWS click-to-jump on the minimap: arrow keys on the focused minimap.
Nothing in sections 4.1 to 4.3 was found to be impossible by keyboard.
Not covered by the walk: the 20 KB document limit by typing (the pointer spec covers it), screen reader behaviour.

## Gate results (all run this session)

| Check | Command | Result |
| --- | --- | --- |
| typecheck | `pnpm typecheck` | exit 0, 0 `error TS`, import rules ok |
| unit and property | `pnpm test` | exit 0: check:imports, check:no-driving ok, **57 files, 521 tests passed** (518 + 2 store + 1 no-driving) |
| build | `pnpm build` | exit 0. Two `pnpm build` runs: the first, then one after the HUD fix; between them only the throwaway `vite build --outDir .tmp/s8/dist*` experiments. Final `apps/host/dist` is the second. |
| bundle | `pnpm check:bundle` | ok: initial 124.5, Film 396.0, timeline 126.8, Crew 143.0, AWS 154.2 kB gzip (budget 500) |
| full production e2e | `BASE_URL=http://localhost:5413 PROD=1 SAVE_SCREENSHOTS=1 npx playwright test -c playwright.config.ts` (own vite preview of `apps/host/dist`) | **150 passed, 0 failed, 0 flaky, 0 retries** (2.4 min, 2 workers). Includes `a11y.spec` (axe, 3 domains x 2 themes + overlays, zero serious or critical), `viewport.spec` (10), `keyboard-walk.spec` (22), `offline`, `first-run`, `journal-recovery` |
| full dev e2e | `pnpm e2e` (managed dev server, 5300) | **150 passed**, 0 retries (3.1 min) |
| perf, production | `BASE_URL=... PERF=1 PROD=1 PERF_RUNS=5 npx playwright test -c playwright.config.ts` | 6 passed. Film median 1,331 ms (budget 2,500), Crew 280, AWS 291; AWS 60 fps |
| 1,000-command journal load | `apps/host/src/journal-load.test.ts` (in `pnpm test`) | passed (under 1 s) |

First e2e run on the first build (before the HUD fix) had 4 failing specs: `aws.spec` 55% bar (0.519) and `film.spec` / `help.spec` fixed-pixel clicks landing outside the shorter map (cause read from the errors); `surface.spec` build palette also failed there and was not diagnosed separately (it passed once the HUD height changed, so I attribute it to the same layout shift). After the HUD change and the one test coordinate, the full suite passed (150/150) on both servers. No retries were consumed on the final runs (`help.spec` keeps its documented `retries: 3`; 0 used).

## Failed / unrun / blocked
- Manual UX acceptance (#17, T-405): unrun. Independent per-wave review (T-413) and independent visual sign-off (#8): unrun.
- Perf measured in headless Chromium with software WebGL, not on a GPU or a 2022 laptop. The first cold Film run (about 3.2 s) is slower than the budget because of the browser's own GPU start-up; the median is the budgeted number.
- AWS Commands panel still scrolls for its ninth card at 1280x720 and 1024x768 (layout trade against the 55% map bar); text is not clipped.
- `apps/host/e2e-s6a` (own config) not run.
- Left uncommitted on purpose: untracked `docs/work-log/audit/*`, `final-review.md`, review/audit screenshots, `docs/work-log/surface-requests.md` (modified before this session), `.vitest/`.
