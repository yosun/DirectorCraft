# Traceability matrix (T-238)

Keyed by the **spec group text** in `DIRECTORCRAFT_SPEC.md` ("The shared contract" bullets, the AWSCraft fixture, the demo table, "Build and verify" step 4). The INV ids are the derived split from `docs/rulings/contract.md`. Test names are quoted as they appear in the files. `u` = Vitest unit, `p` = property test (fast-check), `pw` = Playwright (`pnpm e2e` dev server, `pnpm e2e:prod` production build).

Generated from the test files on 2026-11-29 by reading their `describe`/`it`/`test` titles. When a test is renamed, update this file; `pnpm test` does not check it.

## The shared contract

### Domain registration (INV-001, 005, 006, 008)

| Spec requirement | Tests |
| --- | --- |
| Public registration interfaces for archetypes, entity instances, capabilities, target types, relationships, resources, adapters, observations, widgets, renderers | u `core/src/registration.test.ts` › "T-021 … all ten public registration kinds" (both tests). u `core/src/dispatcher.test.ts` › "registry … exposes searchable creation archetypes and rejects duplicate registrations" |
| Domains hold verbs/renderers/panels; core knows only registrations | u `scripts/check-imports.test.mjs` (core imports nothing domain-specific, no DOM) · u `core/src/dispatcher.test.ts` › "headless import" |
| Relationships are first-class typed edges with domain validation (AWS routing, fleet membership) | u `domain-aws/src/model.test.ts` › "relationship validation (INV-005)" (4 tests), "two-zone VPC seed as typed edges" · u `core/src/dispatcher.test.ts` › "invalid effects (relationship validation) reject the whole command" · u `domain-aws/src/fleet.test.ts` › "membership change comes from edges" |
| Capabilities declare targets, params, prerequisites, effects, executor | u `core/src/dispatcher.test.ts` › "dispatcher" group (target, args, prerequisite and executor paths) · u `domain-crew/src/crew.test.ts` › "rejects documents before they are supplied, a wrong document count and a cross-type target" |
| Performers and workers have stable IDs | u `domain-crew/src/crew.test.ts` › "seeds W1-W4 and one objective with stable ids across instances" · u `domain-film/src/film.test.ts` › "replay and reload rebuild the same state" · u `domain-aws/src/model.test.ts` › "original units have stable ids" |
| A stage point and a work objective are distinct target types | u `core/src/dispatcher.test.ts` › "stage point and work objective are distinct target types: cross-type target rejected" · u `domain-crew/src/map.test.ts` › "pick resolves only the work-objective target type; a stage point never resolves" · u `domain-film/src/stage/geometry.test.ts` › "pick resolves a click on a mark to a stage-point target, and refuses other target types" |

### Entity discovery, creation and placement (INV-016)

| Spec requirement | Tests |
| --- | --- |
| Searchable archetypes, creation capabilities, artwork, param schemas, placement constraints | u `domain-aws/src/s3.test.ts` › "is discoverable in the build palette by "S3", "bucket" and "storage"" · u `core/src/dispatcher.test.ts` › "registry … searchable creation archetypes" · u `domain-aws/src/model.test.ts` › "every archetype has art {world, portrait, inspector}" · u `domain-aws/src/s3.test.ts` › "S3 bucket name rules" (`it.each` + property) |
| Palette search, configure, placement preview, place, select, inspect | pw `surface.spec.ts` › "build palette: search, configure, placement preview valid/invalid, place, select, inspect; reload makes no second bucket" · pw `aws-s3.spec.ts` › "AWS S3: search, configure, invalid name, subnet is invalid, place on shore, inspect, replay without duplicate" |
| Same validated dispatcher; created entity selectable and capability-eligible | u `core/src/dispatcher.test.ts` › "creation: derived id makes replay idempotent; created entity is selectable by later commands" · u `domain-aws/src/s3.test.ts` › "creates a selectable, inspectable bucket via the dispatcher; edge is bucket -in-> region and there is no subnet edge" |
| Replaying creation makes no duplicate; invalid creation has no side effects | u `domain-aws/src/s3.test.ts` › "replaying the creation command (same id) or the journal creates no second bucket and no second job", "invalid creation has zero side effects" · u `core/src/dispatcher.test.ts` › "undoing a creation removes the entity; replay restores the same state" |

### Timeline add-on widget (INV-009)

| Spec requirement | Tests |
| --- | --- |
| Public SDK slot for optional widgets; unmounted by default | u `surface/src/DirectorSurface.test.tsx` › "widget slot: unmounted by default, mounted through the public SDK, closes cleanly (T-040)" · pw `surface.spec.ts` › "widget slot: unmounted by default, arm "Place at playhead", close keeps state" · u `widget-timeline/src/index.test.ts` (2 tests) |
| Shot model stores cues with shot-relative times; viewport and widget read the same shot | u `domain-film/src/shot.test.ts` › "interpolation (T-098)" (2 tests) · u `domain-film/src/film.test.ts` › "timed-content provider exposes the same shot: tracks per performer, keyframes = cues, retime builds the command" |
| Retime command identifies shot, cue and new time; bounds | u `domain-film/src/shot.test.ts` › "retime bounds (R-b)" (3 tests) · u `domain-film/src/film.test.ts` › "full demo: move, place at 2s at C, retime 2->3 …" |
| Scene player works with the widget unmounted | pw `film.spec.ts` › "FilmCraft › full demo: group, 4 s move to B, play, timeline retime, replay" (plays before the widget mounts and after it closes) |
| Any domain with timed content can feed the timeline (Crew does not import it) | u `domain-crew/src/imports.test.ts` (2 tests) · u `domain-crew/src/barehost.test.tsx` |

### Commands and state (INV-002–004, 007)

| Spec requirement | Tests |
| --- | --- |
| One dispatcher for command card, viewport, widgets, typed input and SDK call | u `surface/src/entrypoints.test.tsx` › "command card, viewport, widget, typed input and SDK call each reach core.dispatch once with their origin; no other write path is touched" and "equivalent commands from different entry points record the same canonical payload" · u `core/src/registration.test.ts` › "T-016 / T-050" (4 tests) · u `core/src/dispatcher.test.ts` › "same payload from different origins (click, typed, sdk, widget) is equal …" |
| Capture command ID, domain, capability, entities, target, args (and shot time) at issue time | u `core/src/dispatcher.test.ts` › "captures command id, domain, capability, entity ids, target, args, shot time immutably" · u `domain-film/src/film.test.ts` › "full demo …" (shot time on Place/Retime) |
| Ineligible group rejected before effects, with an explanation | u `core/src/dispatcher.test.ts` › "rejects an ineligible group before any effect, naming the entity", "rejection leaves authored state, jobs and adapter calls untouched (property)" · u `surface/src/DirectorSurface.test.tsx` › "ineligible group is rejected with a reason and changes no authored state (T-053)" · u `domain-crew/src/crew.test.ts` › "rejects an ineligible group with a reason and no effects" · pw `surface.spec.ts` › "command card: ineligible group rejected before effects, with reason and source label" · pw `crew.spec.ts` › "an ineligible group is rejected with a reason and changes nothing" · u `domain-film/src/film.test.ts` › "rejections change nothing: no state hash change (R-g)" |
| Renderers read state and submit through validation | u `scripts/check-imports.test.mjs` (renderers import only public entry points) · u `surface/src/pointer.test.ts` (renderer contract: hit-test only) · u `domain-film/src/stage/geometry.test.ts`, `domain-crew/src/map.test.ts`, `domain-aws/src/render/render.test.ts` › "renderer contract (headless, no DOM)" |
| Selection, orbit, playhead are view state; scrubbing previews, does not author | u `surface/src/viewState.test.ts` › "view state is not journaled: no core needed, no store touched" · pw `film.spec.ts` › full demo (scrubbing to 2 s leaves the performer's cue list at 2 cues; mid-drag nothing is authored) |
| Dragging a keyframe changes the cue time in the shot model | pw `film.spec.ts` › "full demo …" (drag 2 s → 3 s, one retime command) · u `domain-film/src/film.test.ts` |
| Click, Shift-click, box-select, Ctrl+1, `1` (surface focused) | u `surface/src/pointer.test.ts` (6 tests) · u `surface/src/viewState.test.ts` › "property: recall returns exactly the saved ids" · pw `surface.spec.ts` › "click, shift-click toggle, drag box-select", "Ctrl+1 assigns, 1 recalls, only while the surface has focus; groups hold IDs and persist" |

### Execution and replay (INV-011–014)

| Spec requirement | Tests |
| --- | --- |
| Resolved payload captured immutably | u `core/src/registration.test.ts` › "T-060 … mutating the caller input after issue never changes the recorded payload; the record is deeply frozen" and "the recorded payload parses against the payload schema and replay returns the same record" · u `core/src/dispatcher.test.ts` › "canonical JSON sorts keys, drops undefined, rejects non-finite" |
| Same ID + same payload returns the recorded outcome; different payload rejected | u `core/src/dispatcher.test.ts` › "same id + same payload returns the recorded outcome with no new effects", "same id + different payload is rejected and leaves state unchanged" · u `domain-crew/src/crew.test.ts` › "same id + same payload is idempotent; different payload is rejected (INV-011)" · u `domain-film/src/film.test.ts` › "idempotent …" |
| Reassigning queued work is a new edit with its own ID | u `domain-crew/src/crew.test.ts` › "ReassignAssignment … is a new command with its own id; the original stays in the log as superseded" · pw `crew.spec.ts` › "Crew demo …" (W2/D2 superseded, W2/D4 source "Operator edit") |
| Jobs tracked separately from commands; five outcome states | u `core/src/observations.test.ts` › "jobs (INV-012)" (5 tests, incl. "all five outcome states are reachable and carry a source label") |
| Each verified observation applied once by (source, eventId); linked to command/job | u `core/src/observations.test.ts` › "observations (INV-012, R-k)" (6 tests incl. the duplicate-stream property) · u `domain-aws/src/fleet.test.ts` › "exactly once by (source, eventId); stale seq is journaled and not projected" |
| Authorization before external work | u `core/src/observations.test.ts` › "authorization (INV-013, R-k)" · u `domain-aws/src/fleet.test.ts` › "an actor without aws:capacity:write is denied before any job or adapter call" · u `domain-crew/src/crew.test.ts` › "an actor without crew:run is rejected before any backend call" |
| Restore deterministically; reload, replay, scrub submit zero jobs | u `core/src/dispatcher.test.ts` › "restore from the store and replay() submit zero jobs …", "live state equals replayed state for random command sequences (property)", "storage-backed store persists across instances …" · u `core/src/observations.test.ts` › "replay with observations (INV-014)" · u `domain-crew/src/crew.test.ts` › "replay and reload (INV-014)" (3 tests) · u `domain-aws/src/fleet.test.ts` › "replay and reload issue zero capacity writes …" · u `domain-film/src/film.test.ts` › "replay and reload rebuild the same state with zero jobs and zero adapter calls" · pw `offline-and-theme.spec.ts` › "reload: Film …", "reload: Crew …", "reload: AWS …" |
| Local blocking edit supports undo (compensating event) | u `core/src/dispatcher.test.ts` › "undo (R-h)" (3 tests) · u `domain-film/src/film.test.ts` › "undo (R-h) …" · u `domain-crew/src/crew.test.ts` › "can be undone before Run queue by a compensating event, not after" · pw `surface.spec.ts` › "right-click moves the selection, typed shortcut matches, undo restores" |
| Source label on each result; Live Kiro only when verified | u `domain-crew/src/crew.test.ts` › "authorization and Live Kiro (T-130..132, T-234)" (5 tests) · pw `crew.spec.ts` › "Live Kiro is unavailable without credentials, recorded as unresolved, and the local demo still finishes" · pw `surface.spec.ts` › "command card: ineligible group rejected before effects, with reason and source label". **BLOCKED** T-131: no live gateway result exists, so no "Live Kiro" label is ever produced. |

### Embedding and themes (INV-010, 015)

| Spec requirement | Tests |
| --- | --- |
| Same exported surface mounts in a minimal host with any one of the three registrations | u `surface/src/DirectorSurface.test.tsx` › "mounts with exactly one domain registration …" · u `domain-crew/src/barehost.test.tsx` · u `domain-aws/src/host.test.ts` (4 tests) · u `domain-film/src/register.test.ts` · pw `surface.spec.ts` › "host mounts the exported surface with only the <id> registration; themes switch" · pw `host-smoke.spec.ts` |
| Skeleton Crew treatment and neutral token preset | pw `surface.spec.ts` › "theme switch preserves selection, queue and open widget; renderer colours follow the theme variables" · u `surface/src/DirectorSurface.test.tsx` › "theme switch keeps selection and active work" |
| Switching themes preserves selection and active work (all three domains) | pw `offline-and-theme.spec.ts` › "theme: Film …", "theme: Crew …", "theme: AWS …" · pw `aws.spec.ts` › "theme switch keeps selection and active work; renderer follows the CSS tokens" |
| Renderers read theme through CSS variables only (plan X8) | u `scripts/check-colors.test.mjs` › "T-219 … finds no hard-coded colour outside token files and documented exceptions" (grep check; the documented exceptions list is in `scripts/check-colors.mjs`) |

## AWSCraft architecture fixture

| Spec requirement | Tests |
| --- | --- |
| Two-zone VPC seeded in a Local simulator: Route 53 → ALB → listener → target group → EC2 → RDS; ASG barracks, launch template blueprint | u `domain-aws/src/model.test.ts` › "two-zone VPC seed as typed edges (T-142, T-143, T-023)" (6 tests) |
| Isometric RTS battlefield, bottom HUD, selection rings, minimap, inspector, command grid, placement previews, deployment animation | u `domain-aws/src/render/render.test.ts` › "iso projection", "renderer contract" · pw `aws.spec.ts` › "AWS demo …" · pw `final-screenshots.spec.ts` (screenshots for human review; not an assertion of visual quality) |
| Artwork bundled locally, licence verified | u `domain-aws/src/render/render.test.ts` › "artwork and licence guard" (3 tests). **BLOCKED** T-164/166/237: official AWS artwork not bundled (see `packages/domain-aws/assets/LICENSE-NOTE.md`). |
| Reinforce to 3: requested 3 vs observed desired 2; unit weight 1, maximum 4 | u `domain-aws/src/fleet.test.ts` › "Reinforce to 3 (R-a)" (6 tests) · u `domain-aws/src/host.test.ts` › "Reinforce to 3 on the barracks …" · pw `aws.spec.ts` › "AWS demo: box-select, group 1, Reinforce to 3, 2 of 3 ready, 3 of 3 ready, recall, replay" |
| Desired size, in-service membership and target health are independent observations; readiness is derived | u `domain-aws/src/fleet.test.ts` › "three independent observations (T-153, T-196)" (7 tests) · u `core/src/observations.test.ts` › "fleet-style independence …" |
| Group 1 recalls the two original IDs; replay issues zero capacity writes | u `domain-aws/src/fleet.test.ts` › "replay and groups (INV-014, T-154, T-155)" (2 tests) · pw `aws.spec.ts` › "AWS demo …" · pw `offline-and-theme.spec.ts` › "reload: AWS replays observations with zero capacity writes …" |
| Local clock auto-advance and single step | pw `offline-and-theme.spec.ts` › "AWS: auto-advance drives the observations to 3 of 3 ready without Step clicks" · pw `aws.spec.ts` (Step button) |
| Creation fixture: S3 bucket, logical not spatial relationship | u `domain-aws/src/s3.test.ts` (9 tests) · pw `aws-s3.spec.ts` |

## The demo that must work

| Demo column | Tests |
| --- | --- |
| FilmCraft: time 0 with timeline unmounted, box-select 3, group 1, 4 s move to B with formation offsets, play in director camera, timeline scrub, Place at playhead at C, drag cue 2→3 s, close, replay | pw `film.spec.ts` › "full demo …" · u `domain-film/src/film.test.ts` › "full demo: move, place at 2s at C, retime 2->3 …" · u `domain-film/src/shot.test.ts` › "formation offset (R-c, T-093)" · pw `film.spec.ts` › "typed "move group 1 to mark B" yields the same blocking as the right-click (T-104)", "place at playhead is rejected unless exactly one performer is selected, with no state change" |
| CrewCraft: box-select 3 workers, 4 fixture documents, queue W1/D1 W2/D2 W3/D3, replace W2 with D4, Run queue, report with verifiable details, D2 absent | pw `crew.spec.ts` › "Crew demo …" · u `domain-crew/src/crew.test.ts` › "fixtures (T-121, R-f)", "AssignDocuments (T-122, T-230, R-e)", "Run queue + Local simulator (T-124, T-125, T-221)" (3 tests incl. "report lists W1/D1, W2/D4, W3/D3 with a verbatim Key fact; D2 detail and id absent") |
| AWSCraft: see "AWSCraft architecture fixture" | as above |
| Typed direction equals the click path, labelled "command shortcuts", not AI | pw `offline-and-theme.spec.ts` › "shortcuts: Film …", "shortcuts: Crew …", "shortcuts: AWS …" · u `surface/src/DirectorSurface.test.tsx` › "typed shortcut and SDK dispatch produce the same canonical payload (T-014, T-062)" · u `domain-crew/src/map.test.ts` › "command shortcuts" |
| "An available language model can submit the same validated command" (T-016) | u `core/src/registration.test.ts` › "a call tagged with any origin (including origin "model") records the same canonical payload and outcome", "a model-origin call is validated like any other …". **No language model exists in this build**; only the `origin: 'model'` dispatcher path is proven. |

## Build and verify, step 4

| Check named by the spec | Tests / commands |
| --- | --- |
| Type checks | `pnpm typecheck` (runs `scripts/check-imports.mjs` first) |
| Production build and Playwright for all three flows | `pnpm build`, `pnpm e2e:prod` · `pnpm e2e` (dev server) |
| Blocking before the widget mounts, playback after it closes, edited cue at 3 s on reopen, other performers' paths | pw `film.spec.ts` › "full demo …" |
| Report contents, theme continuity | pw `crew.spec.ts` › "Crew demo …" · pw `offline-and-theme.spec.ts` › "theme: …" (3 tests) |
| Equivalent command payloads, rejection without side effects, zero new submissions during replay | u `core/src/dispatcher.test.ts` (origins equal; rejection property; replay) · u `core/src/registration.test.ts` · u `surface/src/entrypoints.test.tsx` |
| Minimal host registers the AWSCraft reinforcement capability through public imports against the in-memory fixture | u `domain-aws/src/host.test.ts` › "minimal host with the AWSCraft registration" (4 tests) |
| CrewCraft runs without importing the timeline or the app shell | u `domain-crew/src/imports.test.ts` (2 tests) · u `domain-crew/src/barehost.test.tsx` · u `scripts/check-imports.test.mjs` |
| Searchable S3 discovery, configuration, placement, selection, inspection; invalid creation without side effects; replay without duplicate | pw `aws-s3.spec.ts` · u `domain-aws/src/s3.test.ts` |
| Fleet membership and target-health observations tested independently; derived readiness | u `domain-aws/src/fleet.test.ts` › "three independent observations (T-153, T-196)" |
| Offline: production build loads with zero cross-origin requests | pw `offline-and-theme.spec.ts` › "offline: all three domains load with zero cross-origin requests, then keep working with the network off" · pw `host-smoke.spec.ts` · pw `film.spec.ts` › "film stage loads with zero cross-origin requests …" |
| RTS visual acceptance review with a screenshot | `pw final-screenshots.spec.ts` writes `docs/screenshots/final-*.png`; the review is a human judgement recorded in `docs/work-log/done-h.md` and `docs/work-log/done-i2.md`. T-160/T-163/T-165/T-205 remain reviewer sign-offs. |

## RTS vertical (R7, 2026-11-30)

Both rulesets, RealmCraft (`rts-fantasy`) and OutpostCraft (`rts-scifi`). `pw` specs are real pointer and keyboard input; `task-rts-shared.ts` is the suite run by `task-rts-fantasy.spec.ts` and `task-rts-scifi.spec.ts`. Nothing in this section is BLOCKED any more: the five expected-failure checks (G-RTS-171, 173, 175, 176, 177) are plain checks and re-ran green on 2026-11-30.

| Requirement | Tests |
| --- | --- |
| RTS task list: start a skirmish, select (click, Shift-click, box, double-click), control groups, orders, attack-move, build with ghost reasons, train, cancel with refund, rally, research, cast, pause and speed, minimap and camera, alerts, play to the end, Play again, undo explained | pw `task-rts-shared.ts` (run as `task-rts-fantasy.spec.ts` and `task-rts-scifi.spec.ts`) › "1 start a skirmish from the setup dialog" … "11 game menu, resign with confirm, Play again asks first and offers the journal export; orders say there is no undo" (15 tests per ruleset, 16 for OutpostCraft with "5b") |
| Save to a file and load it; reload mid-game; a failing store shows the recoverable banner and pauses | pw `task-rts-shared.ts` › "12a save to a file, play on, load the file: the game is back as it was saved", "12b2 reload mid-game: the game comes back paused at its last sync …", "12c a store that cannot save shows the recoverable banner, pauses the game, and recovers on Try again"; "12b reload mid-game: same tick, same hash, same counts" (G-RTS-171, plain check) |
| First-run gate for the RTS rulesets | pw `first-run-rts.spec.ts` › "first run: RealmCraft", "first run: OutpostCraft" (clean storage, help read, goal done from on-screen words) |
| axe, zero serious or critical, both themes, every RTS screen; no `no-op`, `no-target`, `ineligible` on any screen visited | pw `a11y-rts.spec.ts` › "axe and plain words: <ruleset> / <theme>: every screen, zero serious or critical" (4 tests) and "help overlay" (4 tests, G-RTS-175) |
| 1280x720, 1024x768, 390x844 screenshots, no horizontal overflow, no overlapped controls | pw `viewport-rts.spec.ts` › "<ruleset> / <theme> at <w>x<h>: the setup dialog fits; the game has no horizontal overflow and no overlapped controls" (12 tests, 32 screenshots `docs/screenshots/rts-r7-*.png`); the 390 px minimap (G-RTS-176) is in the same file |
| Keyboard-only walk of the RTS task list, both themes | pw `keyboard-walk-rts.spec.ts` › "keyboard only: <ruleset> / <theme>: set up, play, build, order, dialogs, resign, play again" (4 tests) and "closing the Build palette with Esc leaves focus in the game" (G-RTS-177) |
| Offline: zero cross-origin requests, play with the network off; Art Studio makes no call on mount or idle; with the deployed policy Generate says so and sends nothing | pw `rts-gates.spec.ts` › "offline: <ruleset> loads and plays with zero cross-origin requests …", "Art Studio network behaviour" (3 tests; the policy test runs on the production build only) |
| Journal compatibility: the golden journal of each RTS ruleset replays in the browser build with zero jobs and zero adapter calls | pw `rts-gates.spec.ts` › "journal compatibility: the golden rts-fantasy journal replays …", "… rts-scifi …" · u `domain-rts/src/golden.test.ts` |
| Spec-text parity for RTS wording ("Food 4 / 4 (full)" only when full, "N of M hit points", "Local simulator", "Live Kiro: not verified", "AI generated (fal.ai)", "Export the journal first") and plain-words reasons on every card page | pw `rts-gates.spec.ts` › "spec-text parity: <ruleset>: quoted wording is on screen only when it is true, and the reasons are plain words" · u `apps/host/src/spec-text.test.tsx` |
| Performance: first interaction, 1,000-command journal, frame and main-thread profile with 300 units, storage after 10 game minutes, gzip per route | pw `perf-rts.spec.ts` (`PERF=1`, numbers in `docs/evidence/perf-rts-<dev|prod>.json`) · `pnpm check:bundle` |
| The check script covers the RTS specs and the shared suite | u `scripts/check-no-driving.test.mjs` › "R7: the RTS specs, their shared suite and the RTS keyboard, axe and window-size specs are all scanned" and four more "R7:" tests |
| Victory by play: an army built with the card, sent at the practice target, the card reads Victory | pw `task-rts-shared.ts` › "13 win by play: …" (both rulesets) |
| The game-over card is on screen (heading, sentence, length, table), three sizes, both themes | pw `rts-gameover.spec.ts` (12 cases, geometry and `elementFromPoint`) |
| Edge scroll with the real pointer; waits for dialogs, the HUD and a window without focus | pw `rts-edge-scroll.spec.ts` · u `render/RtsView.test.tsx` |
| First-run help holds the game clock | pw `first-run-hold.spec.ts` · u `runtime.test.ts`, `register-panels.test.tsx` |
| Larvae, reserved supply, Ctrl+P, F8, ghost over a tree | pw `rts-f3-play.spec.ts` · u `panels/selectors.test.ts`, `capabilities-orders.test.ts`, `register.test.ts`, `render/placement.test.ts` |
| A hostile saved game is refused at once; the opt-in CSP and the add-on's key hosts agree | u `save.test.ts`, `apps/host/src/rts/saves.test.ts`, `apps/host/src/csp.test.ts`, `addon-art/src/credentials.test.ts` |
| Manual UX acceptance of the RTS task list by a person who did not build it | UNRUN (T-515) |

## Known gaps

- No test asserts the **text** of the traceability matrix; renames can leave it stale.
- T-131 (Live Kiro verification) is blocked, not covered.
- T-164/T-166/T-237 (official AWS artwork) are blocked, not covered.
- T-016 covers the dispatcher path for `origin: 'model'`. No model exists to exercise it.
