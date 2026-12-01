# S3 phase 2 done: Film UI wiring and task-film e2e

Scope: `packages/domain-film`, `packages/widget-timeline`, `e2e/task-film.spec.ts`, `e2e/task-film.playwright.config.ts`, and one-line drift fixes in `e2e/film.spec.ts` and `e2e/help.spec.ts`. No change to core, surface or host. Phase 1 model, Suspense fix and GLB loader are untouched.

## What a user can now do (production-bar 4.1)

| Task | How, on screen |
| --- | --- |
| 1 Select one, several, all; groups | click, Shift-click, box (also everyone), Ctrl+1 saves, `1` recalls |
| 2 Send to any floor point | "Move to…" then click, or right-click anywhere on the floor. Marks A/B/C stay presets (exact mark payload). A destination marker follows the pointer ("Move: (5.15, 2.4)", "Send here: …", "Place here (…)") before the click. The selected performers' path is drawn on the floor with draggable waypoint dots. Pick is quantised to 0.05 and clamped (phase 1). Help and hint texts say so |
| 3 Duration and shot length | "Options" on the Move card has "Move duration (seconds)"; the **Shot** panel has "Shot length (s)" 1 to 60 with plain-words errors (out of range, below an existing cue); the timeline range follows |
| 4 Performers | **Build** palette "Performer" (name, placement preview on the floor, marker), **Remove performer** and **Rename performer** cards, undoable. Dee is on camera and labelled. **Show all performers** frames everyone; the camera auto-fits once when someone starts outside the default frame; the minimap is titled "Stage map", shows the floor outline and each performer's name |
| 5 Waypoints | **Waypoints** panel (time, x, y, Apply, Delete per cue; start and end Delete are disabled with the reason), "Add waypoint at playhead" for a performer or a whole group, drag a waypoint dot on the stage (one command on drop), arrow keys nudge a focused dot, Delete removes it (also Delete on a timeline keyframe), cue pickers in the Retime / Delete / Move waypoint card forms (no raw ids) |
| 6 Transport | Play shot / Pause, Stop, Step back / forward (0.1 s), Loop, Scrub slider; Play from the end restarts. Transport, timeline playhead and drawn position agree (asserted) |
| 7 Camera | **Camera** panel: Orbit, Pan, Zoom buttons, Reset view, Show all performers, Hide / Show / Move director camera. Middle-drag orbits, Shift + middle-drag pans, wheel zooms |
| 8 Undo / redo | toolbar Undo / Redo and Ctrl+Z / Ctrl+Shift+Z for every edit above; undo, redo, undo returns the same authored hash (unit test over 9 edit kinds, e2e over 8 UI edits) |
| 9 Reload | cues, shot length, performers and the authored hash survive reload; zero jobs and adapter calls |

Other changes: `performerSeq` and its history now return on undo of an add (so the authored hash is identical after undo); new read-only probe `filmCamera()`; `filmPlayer()` also reports `looping`; queue rows read "Move Ada, Bo, Cy to (5.2, 2.45)"; shot-length form uses `noValidate` so the plain-words message shows instead of the browser bubble.

## Checks run in this session (commands and counts)

- `pnpm typecheck` (includes import rules): exit 0.
- `pnpm test`: 51 files, 480 tests passed. Film package 59 + timeline 2 of those (`npx vitest run packages/domain-film packages/widget-timeline`: 61 passed). The golden old-journal replay test (`model.test.ts`, "golden old-journal fixture") passes; new undo-hash test and camera/director tests are in `model.test.ts`.
- `e2e/task-film.spec.ts`, dev server on port 4003 (`npx playwright test -c e2e/task-film.playwright.config.ts`): 9 passed, 0 failed (one earlier run had 1 flaky failure in task 4: label position read before the next frame; the check now polls; passes on rerun).
- `e2e/task-film.spec.ts`, production build in `.tmp/s3-dist` on port 4013 (`S3_PROD=1 npx playwright test -c e2e/task-film.playwright.config.ts`): 9 passed. `apps/host/dist` not written.
- `e2e/film.spec.ts` (4 tests) dev: 4 passed; prod build: 4 passed. `e2e/help.spec.ts` "Film: select by click ... Move to…" dev and prod: passed. `e2e/final-screenshots.spec.ts` Film: passed (dev and prod).
- Render stall repro (`docs/work-log/audit/s3-stall-repro`, port 4003, 3 workers, 16 loads): 0 stalls in 32 loads after all phase 2 changes (16 + 16 passed).
- Rules: `task-film.spec.ts` uses only `page.mouse` / `page.keyboard` / `fill` / `selectOption`-free locators by role, visible text or label; `window.__dc` is read-only (`read(page, p => ...)`, `shotCues`, `hash`); the one `evaluate` helper only reads. Floor positions come from fractions of the visible map box.

## Failed, BLOCKED and unrun, by name

- **Not done: drag a selected performer to a floor point.** The surface pointer machine turns every left-drag into a box select, and renderers cannot take that gesture without a surface change. Sending is by click, right-click, or "Move to…"; dragging a waypoint dot moves a waypoint (done). Request: `docs/work-log/surface-requests.md` (S3 phase 2 section).
- Failing outside Film, seen while running the shared specs: `e2e/final-screenshots.spec.ts` "Crew with the report" fails on prod (Crew, S4). `e2e/help.spec.ts` Crew/AWS/`?` tests were not re-run here (AWS help text drift, S5).
- Unrun: axe, viewport matrix (1280x720, 1024x768, 390x844; the right column is long and scrolls), keyboard-only walk of the Film tasks (dots, panels, transport are focusable and have labels, but no keyboard-only spec), first-run gate for Film, performance budget (bundle gzip), 1,000-command journal load, manual UX acceptance. Those belong to S2 / S7c gates.
- Not verified: the stall fix on a real slow GPU.

## Decisions and known limits

- Destination marker is a DOM overlay positioned by the frame loop (no React render per pointer move). The marker can differ from the final point by one 0.05 step when the camera moved between hover and click (seen once: 5.15 vs 5.2); the command's own point is what the queue row and cues show.
- "Move duration" is set in the Move card's Options (S1 form); there is no inline field next to the transport.
- Camera and director inset are view state only: not persisted on reload, never journaled (the e2e asserts zero commands from camera use).
- Remove performer prunes groups/selection through the surface hook (S1); undoing a removal does not restore group membership (R-i).
- Rename still uses remove + create of the same entity id (entity moves to the end of the list); core request filed in phase 1.
- Minimap labels can overlap when performers stand close together.

Skipped or unchecked: no screen-reader pass on the new panels; risk: S2's parallel surface edits (focus ring, entity list) may shift selectors the e2e relies on (`Commands` label, `FilmCraft map` group, `Undo`/`Redo` buttons).
