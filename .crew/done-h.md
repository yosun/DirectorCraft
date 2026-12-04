# Workstream H done: integration, unified e2e (dev + production build), final evidence

Date of runs: 2026-11-29 (PST), `df -h .` before install/e2e: 50Gi free (volume 100% capacity, no ENOSPC). Raw outputs of the final runs are in `.crew/evidence/h-*.txt`.

## Launch commands

- Install (offline, frozen): `pnpm install --frozen-lockfile --offline`
- Dev app: `pnpm dev` then open http://localhost:5173 (domain switcher: FilmCraft, CrewCraft, AWSCraft; theme buttons Skeleton Crew / Neutral)
- Static production build: `pnpm build` (output `apps/host/dist`), served with `pnpm --filter @directorcraft/host exec vite preview` (default http://localhost:4173)
- Env used for tests: `export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`

## Results (fresh, this session, after removing `apps/host/dist` and `.tmp/playwright-results*`)

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `pnpm typecheck` | exit 0, all 8 workspaces incl. e2e (`h-typecheck.txt`) |
| Unit + property + import rules | `pnpm test` | exit 0.  Test Files 21 passed (21); Tests 170 passed (170); "import rules ok" printed (`h-test.txt`) |
| Production build | `pnpm build` | exit 0 (only the chunk-size warning, 1.47 MB JS) (`h-build.txt`) |
| E2E, dev server | `pnpm e2e` (managed vite on :5300) | exit 0, **40 passed** (`h-e2e-dev.txt`) |
| E2E, production build | `pnpm e2e:prod` (`vite build` + `vite preview` on :5301) | exit 0, **40 passed** (`h-e2e-prod.txt`) |

Per spec file (identical on dev and prod): surface 13, offline-and-theme 11, film 4, crew 4, aws 3, aws-s3 1, host-smoke 1, final-screenshots 3.
Per-domain configs `e2e/film.playwright.config.ts` and `e2e/aws.playwright.config.ts` are kept and still work (private ports 5198/5197 and 5291/5292); the root config now runs everything.

## Defects found and fixed (root cause)

1. **Product bug, FilmCraft:** leaving the Film domain the second time threw `NotFoundError: removeChild` (uncaught page error). Cause: drei `<Html>` labels mount a nested React root that fails on unmount when the film surface is re-mounted. Fix: performer and mark labels are now plain DOM in an overlay projected from the camera each frame (`packages/domain-film/src/stage/Stage.tsx`, labels removed from `Scene.tsx`). Regression covered by `offline-and-theme.spec.ts` (film, crew, aws, film, crew switch sequence with a pageerror listener).
2. **Test bug, film.spec.ts (flaky on the production build, 1 of 4 runs failed before the fix, 0 of 8 after):** after "Place at playhead" the test waited on `result[data-ok=true]`, which was already true from the earlier Move, so it read the cues before the command ran. Now waits for that command's own queue row.
3. **Test bug, new offline spec:** clicking the barracks right after a domain switch used a not yet settled anchor. The helper now waits until the anchor is stable.
4. **Visual defect fixed:** the Film minimap was empty. Added `packages/domain-film/src/stage/minimap.ts` (top-down marks, performers, selection) registered on the film renderer.

## New and changed specs

- `e2e/offline-and-theme.spec.ts` (11 tests): (a) all three domains load with zero cross-origin requests, no CDN hosts, and keep working after `context.setOffline(true)`; (b) theme continuity Skeleton Crew <-> neutral in each domain with active work (Film queued move + open timeline, Crew 3 queued assignments then Run queue, AWS open Reinforce job at "2 of 3 ready" then finishing); (c) typed shortcut equivalence in each domain: label contains "Command shortcuts", canonical command payloads and state hash equal the click/card path; (d) reload per domain: `stats()` all zero, same command ids, same state, next command gets a fresh id (Film move to C, Crew Run queue = 3 jobs and none for D2, AWS Reinforce to 4); plus AWS auto-advance reaching "3 of 3 ready".
- `e2e/final-screenshots.spec.ts` (3 tests) writes `.crew/screenshots/final-*.png`.
- `e2e/film.spec.ts`: added "timeline absent during first playback" assertion. `e2e/aws.spec.ts`: added the 3 in service / 2 healthy / desired 3 probe assertion at "2 of 3 ready".
- Root `playwright.config.ts` unified (`pnpm e2e`, `pnpm e2e:prod` in root and `e2e/package.json`).

## Spec cross-check (demo table 12 cells and verification step 4)

Select and group: Film `film.spec.ts` "full demo" (timeline absent at t=0, box-select three, group 1 recall); Crew `crew.spec.ts` "Crew demo" (box-select W1..W3, decoy W4 excluded, group recall, four documents supplied); AWS `aws.spec.ts` "AWS demo" (box-select exactly ec2-1, ec2-2, Ctrl+1, `1`).
Give a direction: Film "full demo" (right-click B, 4 s cues [0,4], offset from centroid, play in director preview); Crew "Crew demo" (3 rows W1/D1, W2/D2, W3/D3, job-count 0, adapterCalls 0); AWS "AWS demo" (requested 3, desired 2, in service 2, one job).
Intervene: Film "full demo" (scrub 2 s authors nothing, Place at playhead then click C gives cues [0,2,4] with the 4 s endpoint kept, midpoint of 0-2 is piecewise-linear); Crew "Crew demo" (W2/D2 superseded, W2/D4 queued, source "Operator edit", run gives 3 jobs, none D2); AWS "AWS demo" (desired 3, then in service 3 with healthy 2 and "2 of 3 ready", third EC2 body, warming still "2 of 3").
Inspect: Film "full demo" (one retime command on drop, [0,3,4], widget closed, replay frames match the retimed model at every sample around 3 s, C at 3 s, B+offset at 4 s equals the original, perf-1 and perf-3 paths equal originals, reopen shows cue id at 3 s); Crew "Crew demo" (report lists W1/D1, W2/D4, W3/D3 each with its Key fact token, D2 token and "D2" absent, inspector shows W2/D4 and its token); AWS "AWS demo" (3 of 3 ready, group 1 still the two original ids, reload gives zero jobs/adapter calls/commands).
Step 4 bullets: typecheck, build, Playwright (above); blocking before widget, playback after close, cue at 3 s on reopen, other paths, report contents (specs above); theme continuity (`offline-and-theme.spec.ts` theme tests + `surface.spec.ts` "theme switch"); equivalent payloads, rejection without side effects, zero submissions on replay (`dispatcher.test.ts` "same payload from different origins", "rejection leaves authored state ... (property)", "restore ... zero jobs"; `observations.test.ts`; `offline-and-theme.spec.ts` reload tests); minimal-host Reinforce through public imports (`packages/domain-aws/src/host.test.ts`, 5 tests, passes); CrewCraft without timeline/shell (`imports.test.ts`, `barehost.test.tsx`, import-rule check "import rules ok"); S3 (`aws-s3.spec.ts`: search, invalid name rejected with unchanged hash and no job, valid name, subnet hover invalid with reason, shore valid, one bucket with `in` edge only, selectable + inspector, duplicate name rejected, reload gives one bucket and zero stats); independent fleet/health/readiness (`fleet.test.ts` "three independent observations", 9 tests).

## Adapter status

- FilmCraft: Local (in-process shot model and scene player; no external adapter).
- CrewCraft: **Local simulator**. **Live Kiro: not verified** (adapter returns `unavailable` without calling out; recorded as outcome `unresolved`; UI line "Live Kiro: not verified"). Fake backend serves contract tests only.
- AWSCraft: **Local simulator**. Live AWS adapter is out of scope (roadmap T-300).

## BLOCKED / unrun, by name

- BLOCKED T-131 Live Kiro verification: no installed gateway result with the app credential; contract tests pass, label never "Live Kiro".
- BLOCKED T-164, T-166, T-237 (AWS half): official AWS artwork not bundled. Official Architecture Icons terms cover architecture diagrams and the guidelines forbid reshaping icons; 2011 Simple Icons are no longer offered; mirrors are forbidden. In-world and inspector art are labeled original placeholders; swap path `packages/domain-aws/assets/official/`. Note: `packages/domain-aws/assets/LICENSE-NOTE.md`.
- Unchecked in `tasks.md` (not run or review-only): T-007, T-008 (review), T-016 (no language model available, none built), T-021 (all ten registration kinds not individually proven), T-050 (no per-entry-point spy test), T-054, T-060 (no explicit immutability test), T-219 (no hard-coded-colour grep run), T-235 (host-env review not done by me), T-238 (traceability matrix not written), T-239 (git protocol review), T-160, T-163, T-165 and T-205 (reviewer sign-offs; my visual judgement below is not a sign-off), T-300..T-304 (roadmap, unbuilt).
- Not run: Playwright on a real GPU (SwiftShader only), a11y audit, idle CPU cost of the AWS animation loop, Safari/Firefox, Node other than the host's.

## Visual review (screenshots `.crew/screenshots/final-*.png`, viewed)

Meets: AWS battlefield fills the screen, isometric terrain with raised VPC plateau, water, shore, trees; selection rings; unit health bars; typed-edge overlay and legend; deployment animation from the barracks ("+1 EC2 deployed"); in-world "2 of 3 ready" banner; placement ghost with "Valid: regional services shore" and invalid reasons; persistent bottom HUD with minimap, portrait, inspector, command grid, plus queue column.
Remaining defects:
1. CrewCraft is a flat top-down 2D map (flat circles, a "Report" box), not isometric; the right column is a text list (documents, jobs, report) that reads like a dashboard, and the queue panel is cut to a few rows.
2. FilmCraft stage is a dark grid plane with small performers; little terrain or depth; the director-camera preview is small and low contrast; the timeline panel takes about 40% of the height when open.
3. AWS: edge labels (`member-of`, `routes-to`, `queries`) overlap unit labels when the barracks is selected; the fleet counters (Requested/Observed/In service/Healthy) are unboxed plain text under the queue; the inspector clips long property lists (it scrolls); a "2 of 2 ready" banner shows before any Reinforce.
4. Placeholder AWS art (blocked above); it is original and labeled, not AWS iconography.

## Residual risks

- Production bundle is one 1.47 MB chunk (413 kB gzip); no code-splitting.
- E2E uses 2 workers with SwiftShader; heavy film tests take about 12 s each. Two flakes were found and fixed; a loaded machine may expose more timing sensitivity.
- Per-domain Playwright configs duplicate ports (5197/5198/5291/5292) separate from the root (5300/5301); they were not re-run in this session beyond the root suite covering the same specs.
- Live Kiro and live AWS paths are untested by design.
