# done-i2: Film and Crew visual polish, remaining tasks

Date 2026-11-29. Worker I2. Raw command output is in `docs/evidence/i2-typecheck.txt`, `i2-test.txt`, `i2-e2e-dev.txt`, `i2-e2e-prod.txt`. Before screenshots: `docs/work-log/before/`. After: `docs/screenshots/final-film-*.png`, `final-crew-*.png` (I viewed all of them).

## Results (run in this session, tree at `e98268c` plus my changes)

| Command | Result |
| --- | --- |
| `pnpm typecheck` | exit 0, all 7 workspace typechecks and the import-rule check |
| `pnpm test` | exit 0: `Test Files 24 passed (24)`, `Tests 183 passed (183)` (I added 3 files with 13 tests: `registration.test.ts` 8, `entrypoints.test.tsx` 2, `check-colors.test.mjs` 3) |
| `pnpm e2e` (dev server, port 5300) | exit 0: `40 passed (58.5s)` |
| `pnpm e2e:prod` (vite build + preview, port 5301) | exit 0: `40 passed (53.9s)` |

`df -h .` before install-free runs: 50 GiB free, 100% capacity; no ENOSPC. No test was skipped or retried (`grep -c "failed|flaky"` on both e2e logs = 0).

## Part A: visuals, before and after

### FilmCraft
| Defect (from done-h) | Before | After |
| --- | --- | --- |
| Dark grid plane, no set | `docs/work-log/before/final-film-1-start-timeline-closed.png`: dark blue-grey grid, a few rings | Warm wood stage platform with plank lines, back wall with window, side flat, crates, table, column, two light stands with spot lights, directional light with shadows (`stage/Set.tsx`, `Scene.tsx`) |
| Marks A/B/C not clear | thin ring + small DOM letter | Floor discs with tape ring and cross, plus a round letter badge (A, B, C) at the same point. Marks pulse when a stage-point pick is armed |
| Performers small | camera radius 17, height 1.8 | camera radius 13, height 2.0, larger selection rings; performers are visibly larger on screen and cast shadows |
| Director camera small, low contrast | 288x162 at top right, 10 px label | 320 px wide, boxed with a header bar "Director camera" and STANDBY/PLAY state, accent border, viewfinder frame and thirds guides, own framing (lower, closer). Moved to the bottom right so it no longer covers mark B (`data-testid="director-preview"` kept) |
| Timeline took about 40% of the height | stage 335 px high with the timeline open; timeline block about 250 px | stage 405 px high with the timeline open; the widget rows went from 34 to 22 px, ruler 20 to 16, padding trimmed, duplicate inner title removed. Timeline block about 175 px (about 30% less) |
| (found while fixing) theme tokens never reached the stage | `readPalette(document.body)` on first render returned the hard-coded fallbacks, so the stage ignored the theme | Palette is read from the mounted stage element in a layout effect and re-read on theme change (`Stage.tsx`). The canvases mount after the palette is known |

### CrewCraft
| Defect (from done-h) | Before | After |
| --- | --- | --- |
| Flat top-down 2D map | grid, flat circles, a "Report" box | Terrain regions (West lawn, North yard, Report desk plaza with tiles), road with dashed centre line, trees, crates, drop shadows. Workers are characters (hard hat, head, torso, legs) with foot-ring selection ellipses, name plate with a state pip, and a document badge coloured by job state. The report objective is a small hall with roof, side wall, door and a flag (`CrewMap.tsx`). Hit-testing and the layout maths are unchanged |
| Right column read like a dashboard | plain text list | Documents, Crew work and Report are boxed `dc-panel` HUD panels with `dc-title` headers, a 2x2 document chip grid, compact rows, small buttons, the Live Kiro status in the panel header (`panels.tsx`) |
| Queue panel cut to a few rows | `.dc-queue { flex: 1; min-height: 120px }` shrank it under the other panels (about 1.5 rows visible) | All three rows (Supply fixture documents, Assign documents, Reassign document) and, after Run queue, the fourth row with its job lines are visible. One CSS change, see below |

Each panel still sits in the surface `side` slot. I did not move them into the bottom HUD: the bottom HUD inspector slot is 170 px high, and the three panels do not fit there. They are styled as HUD panels in the right column instead.

### The one change outside my packages
`packages/surface/src/surface.css`: `.dc-queue` from `flex: 1; min-height: 120px; overflow: auto` to `flex: 0 0 auto; min-height: 120px; max-height: 50%; overflow: auto`. Needed because the queue was sized by flex shrink, not by its content. It also changes Film and AWS: the queue is now as tall as its rows (up to half the column) instead of filling the column. AWS e2e passed with it (see results). No behaviour change in core or surface code.

## Part B: tasks.md

| Task | Result | Proof (ran and passed) |
| --- | --- | --- |
| T-021 ten registration kinds | `[x]` | `packages/core/src/registration.test.ts` (8 tests): archetypes, instances, capabilities, target types, relationships, resources, adapters, observations, widgets, renderers retrieved from one registry through public imports; duplicate ids refused |
| T-050 one dispatcher | `[x]` | `packages/surface/src/entrypoints.test.tsx` (2 tests): spies on `core.dispatch/undo/ingest/replay`, drives the card, a viewport right-click, the widget "Place at playhead" arm-then-click, the typed shortcut and an SDK `api.dispatch` panel call. Each makes exactly one dispatch with origins command-card, viewport, widget, typed, sdk; undo, ingest, replay are never called. Plus a core test that the only write-capable functions on `Core` are dispatch, undo, ingest, replay and setSession |
| T-060 immutable payload | `[x]` | `core/src/registration.test.ts`: mutating input target, entityIds and args after issue leaves the recorded payload equal; payload, target, entityIds and args are frozen and throw `TypeError` on write; replay returns the same record |
| T-219 CSS variables only | `[x]` with exceptions | `scripts/check-colors.mjs` + `scripts/check-colors.test.mjs` (3 tests). The grep covers surface, film, crew, timeline and aws sources. I found and fixed one hard-coded fallback (`#999` in `Scene.tsx`). Theme-switch Playwright checks (`surface.spec`, `aws.spec`) pass. **Exceptions:** AWSCraft `render/terrain.ts`, `render/AwsIsoView.tsx`, `render/minimap.ts` still hold literal colours (water blues, edge-type hues, minimap dot hues); they are on the documented exception list, not token-derived. That is I1/G's package, so I left it |
| T-238 traceability | `[x]` | `TRACEABILITY.md` (root): keyed by the spec group text, about 45 rows quoting current test titles, with blocked items named. Nothing checks it automatically |
| T-016 language model | `[~] BLOCKED` | No model exists and none was built. `origin: 'model'` is proven to go through the same dispatcher with an equal canonical payload and the same validation (`core/src/registration.test.ts`, 2 tests). A real model driver is untested |

`tasks.md` still has unchecked items I did not touch: T-007, T-008, T-054, T-160, T-163, T-165, T-205, T-235, T-239, T-300..T-304 (reviews, sign-offs and roadmap).

## Anything unfixed or not checked

- AWS hard-coded colours (T-219 exceptions above).
- WebGL runs on SwiftShader only; the stage shading and shadows were reviewed in headless screenshots, not on a GPU.
- The director-camera preview is a second WebGL canvas with shadows, so Film now renders two shadow maps; I did not measure frame time.
- Film mark letters are DOM badges, not painted on the floor (a painted letter duplicated the badge and I removed it).
- The `final-aws-*.png` and `aws-*.png` screenshots were regenerated by the shared spec during my runs. They show I1's work as it stood in my tree, and I did not review or commit them.
- Neutral theme was not screenshotted for the new Film set or Crew map (only `pnpm e2e` theme-switch assertions ran).
- `TRACEABILITY.md` can go stale when tests are renamed.
- The dev-server e2e needed no workaround in the end; earlier a stale Vite dev lock from I1's server (5410) blocked a second dev server, so I used `--bypass-lock` on 5300 for screenshots only. The final `pnpm e2e` runs used the managed server.
