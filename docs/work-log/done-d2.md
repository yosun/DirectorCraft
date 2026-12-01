# D2 done report (surface owner, RTS vertical)

Scope: `packages/surface/**` and the surface theme tokens (CSS variables only), this file, `docs/work-log/surface-requests-d2.md`, the D2 section of `docs/work-log/core-requests.md`, a short RTS section in `docs/contracts/surface-contract.md`, and the Status cells of the gap rows in `docs/rts/platform-gaps.md`. No core, domain or host file was edited. No `pnpm add`, no root build, no `pnpm e2e`. The shared tree had other sessions working (R2, R4 and the audit); every commit below names only surface paths or the D2 notes, and the gap file was committed as my 16 rows only (another session's uncommitted rows G-RTS-100..105 are still uncommitted in the working tree).

Everything is opt-in. A domain that registers no `surfaceOptions` and no `commandCard` metadata (Film, Crew, AWS) renders the same DOM and behaves the same. Domain-rts (R4) already consumes the camera, `toViewport`, `snap` and `locate` (`cfe8cf4`).

## What landed, in priority order

| # | Item | Gaps | Commit | Tests |
| --- | --- | --- | --- | --- |
| 1 | Quiet system dispatch and driver-facing `SurfaceApi` | G-RTS-51 (D2-2), G-RTS-50 surface part (D2-1, D2-3), D2-7 | `7a43110` | `quiet.test.tsx` 6 |
| 2 | Command card grid | G-RTS-52 (D2-4) | `6b970dd`, `f1e342f`, `bdda684` | `commandCard.test.tsx` 13 |
| 3 | Hotkey layer, keymap registry, remap store and Keys panel, generated Help | G-RTS-53, G-RTS-73 | `77ba979` | `hotkeys.test.tsx` 28 |
| 4 | Build flow | G-RTS-54 (D2-5) | `04b8731` | `buildFlow.test.tsx` 10 |
| 5 | Gestures | G-RTS-57, G-RTS-62 surface part | `c2c6d42` | `gestures.test.tsx` 14 |
| 6 | Camera as view state | G-RTS-58 | `f198e52` | `camera.test.tsx` 18 |
| 7 | HUD slots, overlay, alerts, clock controls | G-RTS-59, 60, 66, G-RTS-50 controls | `68b1368` | `hud.test.tsx` 21 |
| 8 | Undo and redo opt-out | G-RTS-63 (D2-6) | `be7e3a9` | `historyOptOut.test.tsx` 6 |
| 9 | Re-render and list scaling | G-RTS-67 | `ff1a1f5` | `renders.test.tsx` 6 |
| 10 | Fog-aware lists, RTS theme tokens | G-RTS-61, G-RTS-68 | `ff1a1f5` (list), `2e08618` | `fogAndTokens.test.tsx` 10 |
| + | Read-only probes, axe checks of the new parts in jsdom | G-RTS-69 part | `236edd5` | `axeRts.test.tsx` 4 |
| + | Requests, gap status cells, contract notes | | `a39ba6f`, `bdda684` | |

### 1. Quiet system dispatch (G-RTS-51)
- `queueRows(core, {skipSystem})` and `planUndo(core, {skipSystem})` skip ledger rows with `origin: 'system'` (accepted and rejected). On by default only for a domain that registers `engine` (or `quietSystem: true`), because AWS sends `origin: 'system'` today and its folded "simulator steps" rows must stay.
- `SurfaceApi.dispatch(cmd, origin | {origin, quiet})`: a quiet call never writes the result line, never clears Redo, adds no Queue row, still returns the `DispatchResult`. `SurfaceApi.engine` is `core.engine(domain)`, `engineHealth()` reads its health. Engine commits never pass through `dispatch`.
- Engine banner (D2-3, "The game and its saved record disagree.") read by signature, because a mismatch notifies `subscribe` without a new `CoreState`.
- `tick` prop on `DirectorSurface` (D2-7): stamped on every dispatch path.

### 2. Command card (G-RTS-52)
Grid by `commandCard.slot` (or `order`, then registration order), `columns` 3 or 4 (`rows` configurable), pages through `surfaceOptions({commandCard:{pages}})` with a Back cell and Esc, icon (picture or initials, decoration only), hotkey badge, cost, tooltip on hover and keyboard focus (`role="tooltip"`, Esc dismisses it first, fixed to the screen so the HUD cannot clip it), requirement lines coloured by `met`, reason on screen (status line under the grid) and in the tooltip. A disabled button is `aria-disabled` and stays focusable. Reasons come from, in order: the selection requirement, `commandCard.disabledReason`, the archetype's prerequisite (the same sentence the dispatcher gives). Confirm step for `irreversible` commands (second press, Esc cancels). Arm flow for commands with a target. Builder and subgroup context: a command goes only to the selected entities its capability accepts (and the active subgroup); kind buttons and Tab switch the subgroup.

### 3. Hotkeys (G-RTS-53, 73)
`keymap.ts` (chords, exact modifiers, Cmd = Ctrl, `Shift+1` read from `code`), `keys.ts` (bindings from card capabilities, pages, domain hotkeys, built-ins), conflicts per card page, fixed keys (Esc, Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, digit groups) win. The handler runs at the surface root, never in text fields, never takes Space or Enter from a focused button, link or option, and stands down while a dialog is open. Shift plus a command key queues it. `settings.ts` persists remaps and the sound setting under `dc:settings` (validated on load, corrupt file gives defaults and a plain message, a refused write keeps the change for the session). Keys panel: Change, refusal that names the holder, Reset, Reset all. Help gets key tables generated from the registrations plus a gestures list; Help for a domain without these is untouched.

### 4. Build flow (G-RTS-54)
`toCommand(world, params, {selection, view})` and `preview(world, view, params, selection)`; renderer `snap`; the surface draws the ghost (dashed, `--dc-ok` or `--dc-bad`) when the renderer gives `toViewport` and `footprint`, otherwise the renderer draws from `placement.world`; archetype prerequisites in the card button and in the palette (reason on the item, item not selectable); Shift keeps placing; in an RTS surface the builder stays selected after a placement.

### 5. Gestures (G-RTS-57, 62)
Shift on card click, hotkey, right-click or target click sets `queue: true` when the capability's args schema has it (target click keeps the command armed); double-click and Ctrl-click select the kind on screen (Ctrl+Shift adds); Tab on the map cycles the subgroup of a mixed selection (normal focus Tab when one kind is selected, so nobody is trapped); Shift+N adds to a group; a second press of a group key within 400 ms centres the camera; right-click sends an order to the units that can take it; selection order is kept as built (core sorts the payload: request in `docs/work-log/core-requests.md`).

### 6. Camera (G-RTS-58)
`camera.ts`: `CameraApi` (get, set, panBy, zoomBy within limits, centerOn, save, recall, saved, reset), saved per domain under `dc:camera:<domain>`, bad values (NaN, corrupt file) ignored. `SurfaceCamera` adds `centerOnEntities`, `centerOnSelection`, `jumpToAlert`. Keys: F2..F4 recall, Shift+F2..F4 save, Home, Space (alert, then older ones, eight deep), Alt+arrows, PageUp and PageDown. Edge scroll is off unless `camera.edgeScroll`; it runs only while the pointer is over the viewport and within the margin, stops on leave and on window blur, speed in world units per second at zoom 1. The renderer gets `camera`, `cameraState`, `alerts`; `RendererHost` subscribes to the camera so a camera move re-renders only the renderer.

### 7. HUD, alerts, overlay, clock (G-RTS-59, 60, 66)
Panel slots `hud-top`, `selection`, `minimap-extra`, `controls`; minimap width and aspect; selection grid of up to 24 wireframes then "+N more" (click picks one, Shift-click removes one); inspector list capped at 8 names in an RTS surface. Alerts feed (`api.notify`): bounded at 50, repeats inside the window fold into one row with a count, ping hook for the minimap, polite live region (`role="log"`), "Go" per alert, sound hook only after a first user gesture and unless muted. `surfaceOverlay` with focus in, focus trap, focus back, `pauseClock`, `escOverlay`. Esc order in `escape.ts` (tested as one list): placement or armed, then keys panel, form, help, confirm, card page, then overlay, then selection, then the game menu. Pause and speed buttons write `api.clock`; `clockOf(viewState.get())` is what the host driver reads. Pause key remappable.

### 8. Undo opt-out (G-RTS-63)
Hidden with the sentence "Orders are final here, so there is no Undo." when every command-card capability says `undoable: false` or `history: {enabled:false}`; Ctrl+Z is released (not swallowed, also on the body); Help drops the sentence about it; a card key may use Ctrl+Z.

### 9. Re-render and list scaling (G-RTS-67)
Stable `api` object (functions call through a ref, data changes rebuild it), memoised `PanelHost`, `RendererHost`, `QueuePanel`, `EntityList`, `CommandCard`; the typing box owns its text (`ShortcutsForm`); the drag box is coalesced to one update per animation frame; the plain card checks eligibility once per change and selection; the Queue is virtualised from 200 rows and the Entities list from 100, with `aria-setsize`, `aria-posinset`, a list that hands its Tab to the row when the row is out of the window, and End or arrow keys that scroll the row in.

Numbers (jsdom, `renders.test.tsx`, the same harness before and after; "before" was measured on the tree after item 8, with the fixture domain, a counting renderer and a counting side panel):

| Measure | Before (renderer / panel) | After (renderer / panel) |
| --- | --- | --- |
| Type 30 characters in the shortcuts box | 30 / 30 | 0 / 0 |
| Drag a box with 100 pointer moves (one animation frame passes) | 99 / 99 | 1 / 0 |
| 100 pointer moves that change the hovered entity | 99 / 99 | 99 / 0 (the renderer draws hover) |
| 60 camera moves | not measured (no camera) | 60 / 0 |
| 50 core changes (a move each) | 50 / 50 | 50 / 50 (one render per change, the world changed) |
| Entities list open with 453 entities | 453 rows in the DOM | 23 rows |
| Queue with 450 commands | 450 rows in the DOM | 14 rows |

The drag row depends on a mocked animation frame, and jsdom has no layout (the window assumes a 400 px box). No browser measure at 400 units was run. Queue and Undo scans are still O(ledger rows) per core change: 5.4 ms and 4.1 ms at 18,000 system rows (measured); the core ask for an index is in `docs/work-log/core-requests.md`.

### 10. Fog and tokens (G-RTS-61, 68)
`surfaceOptions({visibleTo})` filters the Entities list, `select`, group recall, typed group phrases and select-kind. Tokens in both presets: `--dc-team-1..8` (8 colours chosen by search so that Lab distance between any two is at least 20 for normal, red-blind, green-blind and blue-blind vision; exported `TEAM_MARKS` gives each a shape), `--dc-hp-ok/warn/bad`, `--dc-fog`, `--dc-shroud`, `--dc-explored`, `--dc-res-1..4`, `--dc-sel-ring`, `--dc-minimap-bg`. Team, health, resource and ring colours read at 4.5:1 or better on panel, world, ground and background in both themes (tested).

## Checks (final run, shared tree)
- `npx vitest run packages/surface`: 26 files, 232 tests passed (before D2: 15 files, 96 tests; D2 added 11 test files and 136 tests).
- `pnpm --filter @directorcraft/surface run typecheck`: clean. `pnpm -r --workspace-concurrency=1 --no-bail run typecheck`: every package clean (surface, core, domains, addon-art, host, e2e).
- `pnpm check:imports`: import rules ok. `scripts/check-colors.mjs` through its `check()` function: 0 violations (the script's CLI form prints nothing and exits 0 even with a violation; `scripts/check-colors.test.mjs` is the real gate and passes).
- Full `npx vitest run`: see the last section.
- Browser, private dev server on port 5181 with my own config (`.tmp/d2/playwright.d2.config.ts`, output under `.tmp/d2/out`, clipboard permission granted like the shared config): `surface-usability` 9 and `help` 5 passed (14 of 14); `a11y` 8 of 8 (axe, film, crew, aws, overlays, both themes); `s1d`, `task-aws`, `task-crew`, `surface`, `surface-session` 43 of 44 on first run (the one failure was my config lacking the clipboard permission; `task-crew` 13 of 13 after adding it); `task-film` 9 of 9. `keyboard-walk` (Film): see the last section.

## Requests filed
- `docs/work-log/surface-requests-d2.md`: host H-D2-1 (driver reads `clockOf`), H-D2-2 (`tick` prop), H-D2-3 (Reset removes `dc:camera:<domain>`), pointer to H-1 and H-2; domain-rts R-D2-1..3 (renderer contract, which commands the card lists and keys, probes); coordinator C-D2-1 (declare `axe-core` for surface tests).
- `docs/work-log/core-requests.md` "D2 (RTS surface)": selection order in the payload (G-RTS-74), `selection.mode: 'filter'` (G-RTS-62 core part), an index for the Queue and Undo scans, a cached `core.view()`, a version on engine health.
- `docs/rts/platform-gaps.md`: Status cells for G-RTS-50, 51, 52, 53, 54, 57, 58, 59, 60, 61, 62, 63, 66, 67, 68, 73.

## Not done, limited, or not verified
- `armed.ghost` (a ghost for an armed command that is not a build) is not implemented; build commands use `placing`.
- G-RTS-64 (save slots), G-RTS-65 (replay, observer), G-RTS-69 (e2e harness for real-time play; only the read-only probes landed), G-RTS-72 (selection cap) are outside this brief.
- No visual check of the RTS HUD (3x3 card height, selection grid, tooltip placement, alerts strip) at 1280x720, 1024x768 and 390 px: no host page mounts an RTS domain with these options yet. The CSS is written against the existing HUD rules and uses theme variables only.
- Edge scroll, the animation-frame drag box and virtual lists were exercised with a mocked frame loop and jsdom's missing layout, not in a real browser at 400 units.
- Axe was run in jsdom (names, roles, structure) on the card, tooltip, grid, alerts, Keys panel, Help key tables and overlay in both themes (colour contrast is covered by the token tests). A real-browser axe run of an RTS domain belongs to R7.
- Queue rows in virtual mode have a fixed height (56 px); folded simulator groups are shown as plain rows in that mode (`shortcut` noted in `virtual.ts`, upgrade to measured heights if a domain with jobs needs 200+ rows).
- Sound: only the hook and the gesture and mute gate. No audio code or files.

## Final full run and the slow keyboard-walk specs
- `npx vitest run` (whole repo, shared tree, after the last D2 commit): 135 files, 1471 tests, all passed. An earlier full run had one failure, `scripts/check-colors.test.mjs`, caused by my test domain (a cost resource named like a CSS colour word); fixed in `a39ba6f`. No failure in any other stream's tests.
- `e2e/keyboard-walk.spec.ts` (FilmCraft keyboard tasks) is slow on this machine with a dev server: with the 60 s default timeout, tests 2 and 3 timed out at exactly 60 s (test 2 passes in 78 s with a 120 s timeout; the page snapshot taken at the 60 s timeout shows the Queue row the test was waiting for, so the steps ran, just slowly). With `--timeout 150000` the first five of 22 tests passed and none failed; I stopped the run there (about 1.5 minutes per test). I did not compare against the tree before D2, so I cannot say whether the slowness is new. `task-film` (the same user tasks with pointer input) passes 9 of 9 with a 120 s timeout in 1.8 minutes.
