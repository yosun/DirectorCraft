# R7 done: RTS user-task e2e and production-bar gates (letter H)

Paths are absolute under `.`. Not touched: `packages/**`, `apps/host/**`, `docs/work-log/surface-requests.md` (another session's edit), the lockfile. No `pnpm add`. Every server I started is stopped (ports 5300, 5301, 5330, 5340, 5341 checked). Nothing is deployed.

## 1. Changes

| Commit | What |
| --- | --- |
| `dd30c5d` | `e2e/task-rts-shared.ts` (the RTS user-task suite, 15 tests per ruleset, 16 for OutpostCraft), `e2e/task-rts-fantasy.spec.ts`, `e2e/task-rts-scifi.spec.ts` (task list in each header), `e2e/first-run-rts.spec.ts`, `e2e/a11y-rts.spec.ts`, `e2e/viewport-rts.spec.ts`, `e2e/keyboard-walk-rts.spec.ts`, `e2e/rts-gates.spec.ts` (offline, Art Studio, golden journals, spec-text parity), `e2e/perf-rts.spec.ts`, RTS helpers appended to `e2e/user-helpers.ts` (extend only), `playwright.config.ts` (`PERF=1` runs `perf*.spec.ts`), `scripts/check-no-driving.mjs` and its test (scans the new files, RTS driving verbs, a chained probe-result check) |
| this commit | `tasks.md` section 20 (T-500 to T-517), `roadmap.md` (RTS unbuilt items), `TRACEABILITY.md` (RTS table), `docs/rts/platform-gaps.md` (rows G-RTS-170 to 182, status of 162), `docs/work-log/surface-requests-r7.md`, `docs/evidence/r7/` (logs, probes, scripts), `docs/evidence/perf-rts-prod.json`, `docs/screenshots/rts-r7-*.png` (32), this report |

How the specs find things: controls by role, visible text or label, never by test id. The map is a canvas, so a unit's place on screen comes from the map's own box, the read-only camera probe and the journal's first snapshot (`window.__dc.state()`, read only), as in F1's script. `window.__dc` is never called to act. A unit's body is clicked half a tile above its feet (G-RTS-181). One evaluate injects a full disk (a flag the IndexedDB `put` checks); the perf spec widens the start parameters in the served script text for the 300-unit run (a test seam, like H3's). Both are named in the spec headers.

## 2. Checks, in the order asked (shared tree, `TMPDIR=$PWD/.tmp`, 4.4 to 8.9 GB free, no ENOSPC)

| Command | Result |
| --- | --- |
| `pnpm typecheck` | exit 0, 11 projects (e2e, infra, core, addon-art, surface, domain-aws, domain-crew, domain-film, domain-rts, widget-timeline, host) |
| `npx vitest run` | three full runs: run 1 had **1 failed of 1793** (164 files): `domain-aws/src/s3.test.ts` property test, counterexample "xn--0a", seed 1768420723 (G-RTS-179, domain-aws, not my code; it passed alone 3 of 3 and in runs 2 and 3); runs 2 and 3: 164 files, 1793 tests, all passed, 29.3 s. The 1793 include 5 new tests in `scripts/check-no-driving.test.mjs` (13 in that file) |
| `pnpm check:imports` | `import rules ok` |
| `pnpm check:no-driving` | `check-no-driving: ok` |
| `pnpm build` | built |
| `pnpm check:bundle` | initial 143.5 kB gzip; Film 415.4; timeline 145.8; Crew 162.8; AWS 173.5; RTS engine 244.1; with RtsDialogs 250.3; with ArtDrawer 281.1; with session 246.8; with RtsGate 247.2. All ok, budget 500 kB |
| `pnpm e2e` (dev) | **227 tests: 226 passed, 1 skipped, 0 failed**, 8.9 min. The skipped one is the Content-Security-Policy test (production build only). 11 of the 226 are expected failures (BLOCKED, section 4) |
| `pnpm e2e:prod` (build plus preview) | **227 tests, 227 passed, 0 failed**, 8.7 min, 11 of them expected failures. The existing 157 specs (Film, Crew, AWS, surface, help, journal, offline, keyboard, a11y, viewport) all pass in both runs: no regression. RTS files: 70 tests (a11y 8, first-run 2, keyboard 6, gates 9, viewport 14, tasks 31) |
| `PERF=1 PROD=1 playwright test perf-rts` | 11 passed, 11.5 min (section 3) |

Logs: `docs/evidence/r7/final-e2e-dev.log`, `final-e2e-prod.log`, `final-perf-prod.log`, `final-vitest-first-run.log`.

## 3. Numbers (production build, headless Chromium; SwiftShader is software WebGL, so frame numbers are a lower bound and real GPU fps is UNVERIFIED)

`docs/evidence/perf-rts-prod.json` holds every run.

| Measure | RealmCraft | OutpostCraft |
| --- | --- | --- |
| First interaction (navigation start to the first click that selects a unit), cold context, 5 runs | 2612, 473, 446, 452, 478 ms; **median 473** (budget 2500; the first run pays for the browser's GPU process start) | 435, 436, 460, 456, 452 ms; **median 452** |
| 1,000 commands played with real input (right-clicks at 4x), journal in IndexedDB | 1001 commands, 2094 events, 907,266 bytes. Reload to playable 160 and 321 ms; short journal 129 and 254 ms; **journal cost 31 ms** (budget 1000) | 1000 commands, 2028 events, 748,143 bytes. 139 and 286 ms; short 114 and 207; **cost 25 ms** |
| Replay of that journal | zero jobs, zero adapter calls (probe) | same |
| 4 workers at 1x, SwiftShader | 60 fps, p95 16.7 ms, 0 long tasks, main thread 2.21 ms per tick (script 1.32) | 60 fps, 2.06 ms per tick |
| 300 workers each (600 units on the field), 1x, SwiftShader | **9.4 fps**, p50 100 ms, p95 133 ms, max 150 ms, 0 long tasks, main thread 2.67 ms per tick (script 2.19) | 9.2 fps, p95 117 ms, max 183 ms, 2.61 ms per tick |
| same at 4x, SwiftShader | 9.5 fps, 1.37 ms per tick | 9.8 fps, 1.19 ms per tick |
| same at 1x, Chromium default raster | **60 fps**, p95 16.8 ms, 0 long tasks, main thread 51.4 ms per tick (script 6.5; the rest is paint and raster on the main thread) | 60 fps, 53.3 ms per tick |
| 10 game minutes at 4x, practice target (150 real s) | **IndexedDB 0.69 MB** (browser estimate), journal 722 events, 1,432,728 bytes of JSON; **304 syncs, 11 snapshots**; localStorage 232 bytes; reload to playable 114 ms | 0.66 MB, 659 events, 688,857 bytes; 304 syncs, 11 snapshots; 226 bytes; 102 ms |
| Same, one Easy Turtle computer | the computer eliminated the idle player at 8.9 game minutes: 0.71 MB, 268 syncs, 10 snapshots, 688 events | eliminated at 5.1 game minutes: 0.45 MB, 154 syncs, 7 snapshots |

The 300-unit game uses the widened start (the setup dialog offers 4 workers). A real 10-minute game with three Easy Turtle computers reaches about 33 units, so 200 to 400 units cannot be made by play in a sensible time; this is stated in `perf-rts.spec.ts`.

Golden journals in the browser (`rts-gates.spec.ts`, loaded as a saved game): both rulesets replay to tick 760, engine hash, authored hash and full hash equal to the recorded ones, zero jobs, zero adapter calls.

## 4. BLOCKED checks (expected failures, 11 per run; each has a gap row and a request in `docs/work-log/surface-requests-r7.md`)

Run any of them as a plain check with `RTS_KNOWN_DEFECTS=0` to read the failure; each failed there for the stated reason.

| Check | Reason (exact) | Owner |
| --- | --- |
| `task-rts-shared.ts` "12b reload mid-game: same tick, same hash, same counts" (both rulesets) | A reload stands at the last sync (every 20 ticks), up to 19 ticks behind the tick of the pause. Before, e.g. tick 287, after 280, hash differs. G-RTS-171 | domain-rts |
| "5b the ghost of a building that needs power ..." (OutpostCraft) | Ghost says "You can build here. Click to place it."; the order is refused with "Build inside the power field of a power building." G-RTS-173 | domain-rts |
| `a11y-rts.spec.ts` "help overlay" (4: two rulesets, two themes) | axe `scrollable-region-focusable` (serious) on `.dc-help-keys`. G-RTS-175 | surface |
| `viewport-rts.spec.ts` "the minimap is still there" (2) | at 390x844 the stacked layout has no minimap. G-RTS-176 | surface, domain-rts |
| `keyboard-walk-rts.spec.ts` "closing the Build palette with Esc leaves focus in the game" (2) | focus falls to `<body>`. G-RTS-177 | surface |

Skipped in the dev run: the Content-Security-Policy Generate test (needs the production build; it passed in the production run and in a separate run). Unrun, with no spec: manual UX acceptance by a person who did not build it, screen-recorded (T-515); a game that ends in Victory by play (T-516: no spec builds an army); real GPU fps, a real fal.ai generation, Firefox, Safari, touch (T-517).

## 5. Defects found, by owner (gap rows in `docs/rts/platform-gaps.md`)

| Owner | Defects |
| --- | --- |
| surface | G-RTS-170 card tooltip stays under the pointer and covers the cell above (P2); 175 help key list not keyboard reachable (P2); 176 no minimap at 390 px (P2); 177 Build palette Esc drops focus (P2); 178 first-run help and setup dialog open together, setup hides the help (P3, host or surface); 180 generic "Run / play ... playback" help line in a game (P3) |
| domain-rts | G-RTS-171 reload and file load stand up to 19 ticks behind the pause (P2); 172 the failure banner says paused 2 s before the game stops and the probe's `paused` stays false while stopped (P3); 173 ghost ignores the power field (P2); 174 a vent under the player's own extractor cannot be a click target ("Nothing to repair." and "...harvest.. Esc cancels."; the typed phrase works) (P2); 181 a click on a unit's own spot misses, the pick area is the sprite above (P3); 182 a pause followed by a reload within about 50 ms is lost, the journal write is queued (P3, host or domain-rts) |
| domain-aws | G-RTS-179 flaky property test (xn-- prefix) |
| host | 178, 182 as above |
| e2e (me) | G-RTS-162 fixed: the RTS specs open the drawer toggles and the RTS domains are in a11y and viewport specs |

Found while writing, not a defect: AI pressure is real. A Normal computer destroyed a slow chain of buildings in the tech-chain spec, so that spec starts with the practice target (0 computers); a Hard Rusher beats an idle player in 52 to 114 real seconds at 4x, which is how spec 10 reaches the game-over overlay.

## 6. Flakes

- vitest: 1 of 3 full runs, `domain-aws` s3 property test (above). Not mine.
- e2e, first full production run (before I fixed three assumptions in my own specs): 4 failed: test 4 read `tick > base` before the next frame (race), test 3 OutpostCraft double-tap centre (camera stayed 7.5 tiles off, two key presses on a slow frame), 12b2 asserted a sync at a multiple of 20 (it is not), and the CSP test had the wrong flow. After the fixes: `--repeat-each=5` over tests 3, 4 and 12b2 in both rulesets under the production build, 2 workers: **30 of 30 passed**; the double-tap now taps again up to 3 times, as a person would. A first repeat run showed 12b2 failing 9 of 10: the pause had not reached the journal when the page reloaded (G-RTS-182, a real defect); the spec now waits until the pause is in the stored journal, then 30 of 30 pass. The final dev and production runs of the whole suite had 0 unexpected failures.
- Remaining risk: the double-tap spec depends on the surface's timing window; a loaded machine can need a second tap (rate with the retry: 0 of 10 needed one in the last run, 1 of 2 failed without it).

## 7. What I did not check

Real GPU frame rate; Firefox, Safari, touch; a real fal.ai call; a Victory ending by play; "under attack" as an alert wording (the alerts seen were "Granary was destroyed." with kind Attack, "Granary is ready." with kind Done); sound (there is none); the manual acceptance. The Art Studio's own Generate for a template run needs a chosen style anchor, so the CSP spec presses "Generate style anchor options", the first Generate button a person meets. The two rulesets' second factions (Thornveil, Hollow Brood) were not played; only the default factions were.
