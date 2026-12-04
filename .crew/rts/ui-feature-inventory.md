# RTS UI feature inventory and platform assessment (RS2)

Stream RS2, 2026-11-29. Repo state: the working tree at `<repo>` (HEAD `34fa0f5` plus uncommitted R0/RS1 files). Read-only on code. No server, build or browser was run. Nothing was committed.

## 0. How to read this

Path legend (all absolute prefixes; `file:line` is `prefix/file:line`):

- `S` = `<repo>/packages/surface/src`
- `C` = `<repo>/packages/core/src`
- `A` = `<repo>/packages/domain-aws/src`
- `R` = `<repo>/packages/domain-rts/src`
- `H` = `<repo>/apps/host/src`

Status: SUPPORTED (works today for an RTS as is), PARTIAL (a hook or slot exists but the behaviour is missing or only a domain can build it), MISSING (nothing). Layer: core, surface, theme, host, domain-rts, e2e. Priority: P0 blocks a playable RTS, P1 needed for the production bar, P2 polish.

Evidence kinds. "Code" is a read of the cited line. "Measured" is a number from the micro-benchmark in section 4 and the appendix: it drives the REAL `@directorcraft/core` source (bundled by esbuild into `/tmp/rs2-bench`, nothing written under the repo) with a fake RTS-shaped domain, on Node 26.5 (V8, same engine family as Chrome). It does not measure React, the DOM, a real `localStorage` or a real sim. "Web" is a cited source. Anything else is marked UNVERIFIED.

Classic-game facts were checked on the web where a page could be fetched (section 7 lists sources and what could not be fetched).

## 1. Findings in brief

1. The platform already does the generic part of an RTS well: click, Shift-click toggle, drag box, Shift-drag add, drag-carry of a selection, right-click smart command with explained failures, arm-then-click commands, Esc cancel, control groups (Ctrl+N, N) persisted per domain, a keyboard crosshair and entity list for a11y, undo and redo, a bounded command log, journal durability. (`S/pointer.ts:49-95`, `S/DirectorSurface.tsx:367-540`.)
2. The platform has no RTS control layer. There is no hotkey layer at all (only Esc, Ctrl+Z and the digits: `S/DirectorSurface.tsx:476-500`), no command-card grid with icons, hotkeys or cost tooltips (`C/registry/types.ts:91` declares `icon` and nothing renders it), no modifier-aware orders (Shift-queue), no double-click or double-tap, no camera API, no alert feed, no overlay slot. These are P0 or P1 and they are surface and core-type work, not domain work.
3. The build flow cannot carry a builder: `PlacementContract.toCommand(point, params)` sees neither the selection nor the view (`C/registry/types.ts:152`), the palette is not selection-bound, and `EntityArchetypeRegistration.prerequisites` is declared (`C/registry/types.ts:163`) but never read by core or surface (grep: zero uses).
4. Continuous time: the core has no timer (correct) and the only precedent for advancing a sim is a React panel with `setInterval(1200 ms)` that dispatches one command per step (`A/panels.tsx:12-31`, `A/capabilities.ts:145`). Every step becomes a ledger command, a queue row, a result-line overwrite and a redo-stack wipe (`S/DirectorSurface.tsx:214`). The core copies the whole `ledger.commands` map on every accepted command (`C/state.ts:140-151`), so per-tick journaling is quadratic. Measured on the real core: 18,000 tick commands (a 30-minute game at 10 ticks per second, one command per tick) take 33 s to replay and leave a 43 MB journal (variant B); variant C needs 39 s to replay even with a free sim. Section 4 recommends decoupling sim rate from journal rate.
5. Journal budget: a 30-minute game journalled per tick overflows the 5 MiB `localStorage` quota by 8x or more. Journalling sparse syncs plus snapshots plus player commands is about 4 MB. An IndexedDB store is needed either way before long games; `EventStore` is synchronous, so it needs a write-behind facade.

## 2. Feature inventory

### 2.1 Selection

| Id | Feature and expected behaviour (source) | Status | Evidence | Layer | Pri |
| --- | --- | --- | --- | --- | --- |
| F-01 | Click selects one, Shift-click toggles (WC2 doc: Shift removes from a group; SC adds), drag box selects, Shift-drag adds. | SUPPORTED | `S/pointer.ts:49-83` (down/move/up, `rectOf`, `DRAG_THRESHOLD` 4 px); applied at `S/DirectorSurface.tsx:408-470`. Box = renderer `entitiesInRect` on pointer-up only (`S/pointer.ts:77`). | surface | done |
| F-02 | Selection cap: WC2 9 units ([Blizzard WC2 strategy page](https://classic.battle.net/war2/gs/hksc.shtml)), SC1 12 ([Delvare SC1 key list](http://jean.delvare.free.fr/articles/starcraft.html), search snippet only), SC2 unlimited. Over-cap drag keeps the nearest N. | MISSING | `select()` keeps every id: `S/DirectorSurface.tsx:221`. Ruleset schema has no cap field: `R/ruleset/schema.ts` (grep for cap, hotkey, rally, queue: no hits). | surface, domain-rts | P2 |
| F-03 | Double-click a unit selects all of that type on screen (WC2 up to 9, SC up to 12). Ctrl-click does the same. Ctrl+Shift-click adds or removes the whole type. | MISSING | `PointerInput` is `{point, shift}` only (`S/pointer.ts:29-32`); the machine is pure with no clock, so it cannot time a double-click. Building it needs `entitiesInRect(viewport rect)` filtered by archetype, which the contract supports (`C/registry/types.ts:262-264`). | surface | P1 |
| F-04 | Control groups: Ctrl+N assigns, N recalls, Shift+N adds the selection to the group without selecting it (WC2, see [Blizzard forum](https://us.forums.blizzard.com/en/blizzard/t/warcraft-2-shift-number-control-group-bug/52611)), group of units or one building. | PARTIAL | Assign and recall work: `S/DirectorSurface.tsx:491-498`; persisted ids-only under `dc:groups:<domain>` (`S/viewState.ts:71,106-113`); pruned when entities die (`S/DirectorSurface.tsx:181-186`). Shift+N is skipped on purpose (`else if (!e.shiftKey)`, line 496). Keys only act while the surface or a descendant has focus (root `onKeyDown`, line 476). | surface | P1 |
| F-05 | Pressing a group number twice quickly centres the camera on the group (WC2 [Blizzard page](https://classic.battle.net/war2/gs/hksc.shtml): "Pressing a group number twice will center the screen"). SC1: Ctrl+C-style centre on the group leader ([Liquipedia](https://liquipedia.net/starcraft/User:Reuental), snippet). | MISSING | No timing in the key handler (`S/DirectorSurface.tsx:491-498`), and no camera API: the AWS camera is a module singleton (`A/render/camera.ts:72`) that `SurfaceApi` does not expose (`S/contract.ts:127-141`). | surface | P1 |
| F-06 | Select all army (SC2 F2), select all idle workers (Ctrl+F1), select all production buildings by type. | MISSING | No hotkey layer (see F-14). Needs domain queries over `view.domainState` plus `api.select` (exists, `S/contract.ts:139`). | surface, domain-rts | P1 |
| F-07 | Active subgroup: with a mixed selection, Tab cycles which unit type the command card shows (SC). | MISSING | The card is computed for the whole selection with one `explainEligibility` pass (`S/logic.ts:51-92`, card at `S/DirectorSurface.tsx:991-1040`). | surface | P1 |
| F-08 | Selection panel: portrait of the main unit, wireframes of every selected unit with HP, click a wireframe to select only it, Ctrl-click to select that type, Shift-click to remove (WC2 doc). | PARTIAL | HUD portrait shows the first entity plus "N selected" (`S/DirectorSurface.tsx:937-939`); the inspector prints every name as one string (`:954`, 400 names). A domain can render a wireframe grid in the `inspector` or `side` slot from `api.selection` (`S/contract.ts:124`, `renderPanels` at `:925,982`), but the HUD cell is 560 px wide by 170-210 px high shared with the card (`S/surface.css:286-292`). | surface, theme, domain-rts | P1 |
| F-09 | Health bars, selection rings, team colour rings, hover highlight, flagged-unit warning ring. | SUPPORTED | Renderer props carry `selection`, `hover`, `flagged`, `dragRect` (`S/contract.ts:81-117`); drawing is renderer work (domain-rts R4). Theme tokens lack health and team colours (G-RTS-68). | domain-rts, theme | P1 |
| F-10 | Live feedback while dragging a box (units under the box highlight). | MISSING | `entitiesInRect` is only called on pointer-up (`S/pointer.ts:77`); `drag` carries only the rectangle. | surface | P2 |
| F-11 | Selecting an enemy or neutral unit shows info but orders are refused with a reason. | SUPPORTED | `selection.each` returns a reason string, shown verbatim on the card and in the failure toast (`C/registry/types.ts:39-47`, `S/logic.ts:79-81`). | domain-rts | P1 |
| F-12 | Mixed selections: an order goes to every unit that can take it (workers ignore Attack). | MISSING | The dispatcher rejects the WHOLE group if one entity fails (INV-004, `C/core.ts:413-424`). A tolerant executor that ignores non-fighters works but loses the explained reason. A unit that died between click and order gives "unknown entity" for the whole group (`C/core.ts:413`); the surface prunes the selection after the next state change (`S/DirectorSurface.tsx:181-186`), so only a one-render window remains. | core, surface | P1 |

### 2.2 Commands and hotkeys

| Id | Feature and expected behaviour (source) | Status | Evidence | Layer | Pri |
| --- | --- | --- | --- | --- | --- |
| F-13 | Command card: fixed grid (SC 3x3, nine commands at most, [Atrium](https://archive.rpgclassics.com/subsites/starcraft/scpc.shtml)), icons, per-unit-type layout, greyed buttons, cooldown and progress overlays. | MISSING | The card is a wrapping list of text buttons, one per capability (`S/DirectorSurface.tsx:991-1040`). `CapabilityRegistration.icon` exists (`C/registry/types.ts:91`) but no surface code reads it (grep: zero). No grid position, no per-selection pages. | core (types), surface, theme | P0 |
| F-14 | Hotkeys: command letters (SC1: A attack, M move, S stop, H hold, P patrol, per [Liquipedia SC shortcuts](https://liquipedia.net/starcraft/Shortcuts)), build submenu then letter, WC2 shortcut letters on the card ([hotkey FAQ](https://gamefaq.neocities.org/faqs/w/warcraft-ii/colby-haymond/hotkeys-shortcut-keys-faq.txt)). Grid hotkeys (QWERT rows) in SC2. | MISSING | The only keys: Esc, Ctrl/Cmd+Z/Y, digits (`S/DirectorSurface.tsx:476-500`, plus a window-level Ctrl+Z at `:319`). `CapabilityRegistration` has no `hotkey`. | surface, core (types) | P0 |
| F-15 | Hotkey remapping and a settings screen (SC Remastered: letters only, per [Liquipedia](https://liquipedia.net/starcraft/Portal:Beginners/Misc); SC2: everything). | MISSING | Host prefs hold only domain and theme (`H/App.tsx:122-131`). | host, surface | P2 |
| F-16 | Tooltips on card buttons: name, hotkey, cost (minerals, gas, supply), build time, requirements, description. | MISSING | Native `title` text only (`S/DirectorSurface.tsx:1011-1023`). No cost, hotkey or description fields on the capability. | core (types), surface, theme | P1 |
| F-17 | Command then click target: Attack-move, Move, Patrol, Cast, Repair, Build placement. Esc or right-click cancels; banner says what to click. | SUPPORTED | `SurfaceApi.arm`, `ArmedCommand`, `pick` through `contract.pick` (`S/contract.ts:68-79,136`); banner and Esc at `S/DirectorSurface.tsx:789,479-486`. A card with `acceptedTargets` arms itself (`pickTypeOf`, line 88). | surface | done |
| F-18 | Right-click smart command: ground = move, enemy = attack, resource = harvest, own building = rally, repair target = repair. | PARTIAL | `contextAction` runs the first registered capability whose `pick` returns a target and whose eligibility passes, else explains (`S/DirectorSurface.tsx:367-407`). Order depends on registration order; a catch-all `map-point` capability registered early wins. No per-target "default command" table. | surface, domain-rts | P1 |
| F-19 | Stop, Hold position, Stand ground (WC2 "unit stays where it is" per [Blizzard](https://classic.battle.net/war2/gs/control.shtml)), Follow (right-click a unit, WC2 doc), Patrol. | PARTIAL | Targetless commands work as card buttons and typed phrases; Follow and Patrol need `pick` target types (works). Hotkeys missing (F-14). | domain-rts | P1 |
| F-20 | Shift queues orders (SC: "queue several commands with shift", [Liquipedia](https://liquipedia.net/starcraft/Talk:Micro_and_Macro)), including waypoint paths; Shift keeps a command armed to place several buildings. | MISSING | `PointerAction` `pick` and `context` carry no modifier (`S/pointer.ts:11,14`); `contextAction(point)` and `runArmed` ignore Shift (`S/DirectorSurface.tsx:224-236,367`); armed state is cleared after one pick (`:458`). Needs a `queue` argument convention plus a modifiers channel. WC2 had no order queue, so this is P1 for WC2 class and P0 for SC class. | surface | P1 |
| F-21 | Attack-move (A then click): engage anything on the way. Patrol between two points. Hold. | PARTIAL | Arming works (F-17); semantics are sim work (R1, R2). | domain-rts | P1 |
| F-22 | Formation move and waypoints. | PARTIAL | `resolveArgs` captures an anchor (centroid) in the immutable payload (`C/registry/types.ts:107`, R-c precedent). `entityIds` are sorted lexicographically (`C/core.ts:336`), so selection order is lost: "u10" sorts before "u2". Formation slots must come from numeric ids or domain state. | domain-rts, core | P1 |
| F-23 | Typed command shortcuts for accessibility and tests. | SUPPORTED | `surfaceShortcut`, `parseShortcut` (`S/logic.ts:161-173`). | surface | done |
| F-24 | Undo and redo. RTS has none: orders cannot be undone once the sim moved on. | PARTIAL | Toolbar Undo and Redo are unconditional and show "X is final: it cannot be undone." after every non-undoable command (`S/history.ts:24-37`, toolbar `S/DirectorSurface.tsx:681`). Registering no `undo` on RTS capabilities is correct, but the noisy note and the buttons stay. | surface | P1 |
| F-25 | "Not enough minerals", "supply blocked", "requires Barracks" with the reason beside the action. | SUPPORTED | `prerequisites.check` strings reach the card, toast and hint bar verbatim (`S/logic.ts:83-90`, X3/X4). Domain must write them as sentences. | domain-rts | P1 |

### 2.3 Production, build and economy

| Id | Feature and expected behaviour (source) | Status | Evidence | Layer | Pri |
| --- | --- | --- | --- | --- | --- |
| F-26 | Build menu per worker: list of buildings with cost, prerequisite shown, greyed with the reason when the tech is missing. | PARTIAL | Per-capability reason text exists (`S/DirectorSurface.tsx:1007,1027`), but `prerequisites.check` is evaluated with `args: {}` (`S/logic.ts:85`), so one capability per building is needed. `EntityArchetypeRegistration.prerequisites` is dead (`C/registry/types.ts:163`; no reader in core or surface). The Palette is a searchable modal list over the viewport (`S/Palette.tsx`), not bound to the selected worker, with no cost or prerequisite display. | core (types), surface | P0 |
| F-27 | Placement ghost under the pointer with valid and invalid colour and the reason, snapping to the tile grid, blocked footprint tiles shown. | PARTIAL | `PlacementFeedback` `{point, preview}` goes to the renderer (`S/contract.ts:60-67`, memo `S/DirectorSurface.tsx:326`); `toWorld` converts pixels to world and is the snapping hook (`S/contract.ts:55-57`); banner "Valid placement" or "Invalid: reason" (`:794`). Footprint drawing is renderer work. The keyboard crosshair moves 24 px, not one tile (`:517`). | surface, domain-rts | P1 |
| F-28 | Builder binding: "worker W builds a Barracks here". | MISSING | `toCommand(point, params)` has no selection or view (`C/registry/types.ts:152`) and `Palette` creates with `entityIds: []` (`S/Palette.tsx:131`). Workaround: an armed capability per building with `pick: 'map-point'` runs with the selection (`runArmed`, `S/DirectorSurface.tsx:224-236`), but then the surface draws no ghost for it (the ghost is tied to palette archetypes). | core (types), surface | P0 |
| F-29 | Place several buildings with Shift held (SC "queue" builds) and keep the card open. | MISSING | `place` clears `placing` and closes the palette after one success (`S/DirectorSurface.tsx:346-352`). | surface | P2 |
| F-30 | Production queue on a building: click a unit button to queue (Shift = x5, SC), queue icons with progress, click a queued icon to cancel with refund. SC1 refunds 100% for a cancelled unit or upgrade and 75% for a building under construction ([Liquipedia Buildings](https://liquipedia.net/starcraft/Buildings), [Upgrades](https://liquipedia.net/starcraft/Upgrades)); WC2 refund rules UNVERIFIED. | PARTIAL | The surface "Queue" panel is the command log (`S/DirectorSurface.tsx:878-925`, R-t), not a production queue. A domain panel in `side` or `inspector` can show and cancel entries through `api.dispatch`; no modifier-aware click, no keyboard card. Refund is domain logic and replays through the journal. | surface (modifiers), domain-rts | P1 |
| F-31 | Rally point: set by right-click on the ground, a unit or a resource while a building is selected; flag drawn. | SUPPORTED | Composition works: a `set-rally` capability with `selection.archetypes` = buildings, accepting a map target, wins in `contextAction` because move is ineligible for buildings (`S/DirectorSurface.tsx:367-407`). SC1 doc: "Set Rally Point can also be activated with a right-click" ([Liquipedia](https://liquipedia.net/starcraft/Shortcuts)). Flag drawing is renderer work. | domain-rts | P1 |
| F-32 | Resource bar (minerals, gas, wood), supply used / cap with a red state when blocked, income feedback. | SUPPORTED | `surfacePanel({slot:'toolbar'})` renders inside the top bar (`S/DirectorSurface.tsx:692`, `S/contract.ts:124`). The bar also holds Build, widgets, Undo, Redo, Reset and clock (`:~650-700`), which is tight at 1024 px (G-RTS-59). | domain-rts, surface | P1 |
| F-33 | Research, upgrades and tech tree with prerequisites. | PARTIAL | Capabilities with `prerequisites`; the tech tree view is a domain panel. | domain-rts | P1 |
| F-34 | Idle-worker button with count (SC2: icon above the minimap, F1 selects and cycles, F1 again centres; Ctrl+F1 all; [Blizzard](https://news.blizzard.com/en-us/article/4552955/game-guide-special-control), [Blizzard simplified](https://news.blizzard.com/en-us/starcraft2/6640645/)). BW has none. | PARTIAL | A `toolbar` panel can show the count and call `api.select`. Centring needs camera API (F-37); the F1 hotkey needs F-14. | domain-rts, surface | P1 |
| F-35 | Cycle base buildings (SC2 Backspace). | MISSING | F-14 and F-37. | surface | P2 |
| F-36 | Spells, cooldowns, mana, range circle while targeting, autocast toggle. | PARTIAL | Arming plus renderer overlay using `armed.args`; cooldown shown on the card is not possible (card has no progress). | domain-rts, surface | P2 |

### 2.4 Camera, map and information

| Id | Feature and expected behaviour (source) | Status | Evidence | Layer | Pri |
| --- | --- | --- | --- | --- | --- |
| F-37 | Camera as app state: centre on selection, centre on a point, save and recall locations (WC2: Shift+F2..F4 save, F2..F4 recall; SC2: F5..F8), persist across reload (production-bar X7). | MISSING | The camera is renderer-private: `mapView` module singleton (`A/render/camera.ts:72`). Not in `SurfaceViewState` (`S/viewState.ts:26-46`), not in `SurfaceApi`. If both RTS domains share one renderer module they share one camera object. | surface, domain-rts | P1 |
| F-38 | Edge scroll, arrow or WASD scroll, middle-drag pan, wheel zoom. | PARTIAL | AWS renderer has middle-drag pan and wheel zoom on `window` listeners (`A/render/AwsIsoView.tsx:535-575`). No edge scroll. Arrow keys on the focused map move the a11y crosshair, not the camera (`S/DirectorSurface.tsx:510-538`), so classic arrow-key scroll conflicts. | domain-rts (renderer), surface (key policy) | P1 |
| F-39 | Minimap: click or drag to jump, camera rectangle, unit and building dots by team colour, fog shading, right-click to order, alert pings. | PARTIAL | The surface owns a fixed 160x120 canvas (`S/DirectorSurface.tsx:932`, `S/surface.css:299-303`) and calls the renderer's `minimap` on every view change (`:546`). The renderer attaches jump and drag listeners itself (`A/render/AwsIsoView.tsx:637-668`). No right-click order from the minimap, no ping API, no size option. SC1 and SC2 pings are player-to-player (Ctrl+Alt+click in SC2 per [Gaming SE](https://gaming.stackexchange.com/questions/4917/how-to-signal-on-the-minimap-in-starcraft-2)); SC1 ping key UNVERIFIED. | surface, domain-rts | P1 |
| F-40 | Fog of war and shroud: unexplored black, explored dim, visible clear; enemies in fog not hittable or listed. | PARTIAL | Sim and drawing are domain-rts (R1, R4). The renderer's `hitTest` and `entitiesInRect` decide what is clickable. The generic Entities list and the typed `group` shortcut take ids from `view.entities({domain})` (`S/DirectorSurface.tsx:589`) and would list hidden enemies. | domain-rts, surface | P1 |
| F-41 | Alerts: "under attack", "building complete", "research complete" as text, sound and minimap ping; Space jumps to the last alert, repeated presses walk back through the last eight (WC2, [Blizzard](https://classic.battle.net/war2/gs/hksc.shtml)); SC2 Space does the same ([IGN](https://www.ign.com/wikis/starcraft-2/Hotkeys_(WOL))). | MISSING | `LastResult` covers only the player's own commands (`S/viewState.ts:6-19`). No `notify` API, no feed panel, no audio anywhere in the surface, core or AWS domain (grep: zero `Audio`). The hint bar is `aria-live="polite"` (`S/DirectorSurface.tsx:702`) and could read alerts. | surface, domain-rts | P1 |
| F-42 | Mouse cursor changes per target (attack, move, build, invalid). | PARTIAL | The viewport sets `crosshair` while armed or placing (`S/surface.css:150-153`); a renderer element under the pointer can set its own `cursor`. | domain-rts | P2 |
| F-43 | Health, mana and cooldown bars in the inspector for the selected unit; armour and attack stats. | SUPPORTED | `inspector` slot with `surfaceInspector({hideGrid:true})` (`S/contract.ts`, AWS precedent `A/index.ts:41-43`). | domain-rts | P1 |

### 2.5 Game flow and platform

| Id | Feature and expected behaviour (source) | Status | Evidence | Layer | Pri |
| --- | --- | --- | --- | --- | --- |
| F-44 | Pause, game speed (WC2 speed options on F8, per [hotkey FAQ](https://gamefaq.neocities.org/faqs/w/warcraft-ii/colby-haymond/hotkeys-shortcut-keys-faq.txt)), single-step for tests, auto-pause when the tab is hidden. | PARTIAL | Only a `clock` slot panel (`S/DirectorSurface.tsx:699`). The AWS precedent is `setInterval(..., 1200)` inside the panel (`A/panels.tsx:12-31`): not fixed-step, stops when the panel unmounts, and Chrome runs hidden-tab timers at most once a second and, after five hidden minutes, once a minute ([Chrome](https://developer.chrome.com/blog/background_tabs), [Chrome 88 note](https://github.com/GoogleChrome/developer.chrome.com/blob/main/site/en/blog/timer-throttling-in-chrome-88/index.md)). See section 3. | host, surface, domain-rts | P0 |
| F-45 | New skirmish setup: map, faction, opponent count, difficulty, seed. | PARTIAL | A `start-skirmish` capability with an args schema renders a form for string, number, boolean and enum fields (`S/CommandForm.tsx`, `S/params.ts`; arrays and objects need `surfaceArgs`). The seed lands in the journaled payload. Registration `entities` are static (`C/registry/types.ts:297`), so the map and units must be created by that command's effects. No full-screen setup flow. | domain-rts, surface | P1 |
| F-46 | Skirmish AI with difficulty levels. | n/a | Deterministic engine work (R5). Whether AI orders go through the dispatcher is a design choice: the dispatcher has one session actor (`C/core.ts:120,449`) and `CommandInput` has no actor (`C/schema/command.ts:11-22`). | domain-rts, core | P2 |
| F-47 | Save and load: autosave, named saves, load from file, quick save (WC2 F11 save, F12 load, per FAQ). | PARTIAL | The journal autosaves per domain under `dc:journal:<id>` (`H/App.tsx:45`, `C/store.ts:69-168`). Export downloads `{format, domain, events}` (`S/ResetDialog.tsx`, `journalExport`). No import, no slots, no second session per domain; starting over is Reset (R-m). | host, surface | P1 |
| F-48 | Replay and observer: watch a finished game, speed up, scrub, fog off, see all. | PARTIAL | `core.replay()` rebuilds the live state in place (`C/core.ts:621`). `foldEvents` and `reduce` are exported (`C/index.ts`), so a host can compute state at event N from `probe.journal()` with zero adapter calls. No surface scrubber or speed control outside the Film timeline widget, which is typed to `TimedContentProvider` (shot time). Observer needs a per-viewer visibility mode (F-40). | core, surface, host | P1 |
| F-49 | Win, lose and stats overlay; pause menu; Esc opens the game menu. | MISSING | Panel slots are `toolbar`, `side`, `clock`, `inspector` only (`S/contract.ts:124`). Esc currently only cancels arming, forms, help (`S/DirectorSurface.tsx:479-486`). | surface | P1 |
| F-50 | HUD layout for an RTS: top resource bar, bottom bar with minimap, selection panel, command card at fixed sizes. | PARTIAL | Fixed grid `180px 200px 1fr 560px`, height `clamp(170px, 23.5vh, 210px)` (`S/surface.css:286-292`); the viewport is the middle row; 1024x768 and 390 px variants at `:708-726`. A 5x3 card with icons plus a 12-wireframe grid needs more room and named slots. | surface, theme | P1 |
| F-51 | Theme tokens for teams, health states, fog and resources (renderers may not hard-code colours: `S/contract.ts:25-47`, `<repo>/scripts/check-colors.mjs`). | MISSING | The 16 tokens cover bg, grid, panel, text, accent, select, target, ok, bad, warn, unit. No team colours, health ramp, fog or shroud. | theme | P1 |
| F-52 | Keyboard-only and screen-reader play. | PARTIAL | Crosshair, Enter to select or command, entity list, polite hint (`S/DirectorSurface.tsx:510-538`, `S/EntityList.tsx`). Real-time play adds time pressure; needs pause-on-focus-menu and slower speeds. | surface | P1 |
| F-53 | Fixed-step deterministic sim with injected RNG, `ticksPerSecond` in data. | PARTIAL | `ticksPerSecond` 1..60 integer (`R/ruleset/schema.ts:211`, rulesets use 10). The core offers no RNG or tick primitive; `ExecContext.now` is the host's `Date.now()` (`H/App.tsx:46`), which an executor must not read. RNG must live in domain state. | domain-rts | P0 |
| F-54 | Test control of time and input for e2e (real pointer and keys, no driving through `evaluate`, production-bar section 2). | PARTIAL | Pause, step and speed must be on-screen controls; positions readable through `surfaceProbe`; canvas pixels are not proof. No perf harness for 60 fps with hundreds of units (X11 only covers the AWS map). | e2e, domain-rts | P1 |

Counts: 54 rows. SUPPORTED 9 (three of them already done, the rest through composition by a domain), PARTIAL 25, MISSING 19, n/a 1. Priority: P0 6, P1 37, P2 8, done 3. P0 rows: F-13 and F-14 (command card and hotkeys), F-26 and F-28 (build menu and builder binding), F-44 and F-53 (pause and speed driver, deterministic sim contract).

## 3. How the platform advances time today

Facts, all from code:

- The core never reads time to decide anything. `Clock.now()` is injected (`C/clock.ts`), and the host passes `Date.now()` (`H/App.tsx:46`). The value only stamps `at` on journal events and `ctx.now` for executors; reducers never see it (`C/state.ts:100`).
- A domain advances a simulation through the AWS pattern: a React panel in the `clock` slot calls `api.dispatch({capability:'advance-simulator'}, 'system')` on `setInterval` (`A/panels.tsx:12-31`). The capability computes the next observation purely from the view (`A/sim.ts:17-44`), returns it inside a job input (`A/capabilities.ts:145-152`), the adapter returns it as an observation (`A/adapters.ts:28-29`), the projector turns it into a domain effect, and `core.ingest` journals it.
- Per tick that is five journal events (`command.accepted`, `job.submitted`, `job.updated`, `observation.applied`, the domain effect) and the observation payload is stored three times: in the job input, in `observation.applied`, and in the effect.
- `SurfaceApi` exposes `dispatch`, `arm`, `select`, `undo` but not `ingest` or the core (`S/contract.ts:127-141`). A domain panel cannot push observations without a command. Only the host holds the `Core`.
- The surface treats every dispatch as a user action: it writes `LastResult`, clears the redo stack on any accepted command and lists a queue row (`S/DirectorSurface.tsx:208-216`, `:109-111`). `OriginSchema` already has `'system'` (`C/schema/command.ts:7`) but nothing in the surface reads it.

### 3.1 Options

- **Option 1: batched tick observations from a local simulator adapter** (the AWS pattern, plan.md section 3). Called A below.
- **Option 2: a core-level tick command.** Two flavours. 2a (measured as B): an ordinary domain capability `advance{n}` with no job, whose pure `execute` runs n sim ticks over the view and journals one compact `domain` delta effect. 2b (not measured, needs a core change): a lean core event such as `clock.advanced{n}` with a domain `reduceTick` hook.
- **Option 3: lockstep with seed.** The journal holds the seed, the ruleset version and the player commands; the sim is a pure function of those. Measured as C: a domain event `ticks{n}` whose reducer re-simulates. A variant (called L below) keeps the engine outside the reducer.

### 3.2 Measured results

Setup: 200 or 400 seeded units (all core entities), half of them moving every tick, 18,000 ticks (30 minutes at 10 per second), a storage-backed journal on a fake `Storage` (the real `createStorageStore`), `Date.now`-free clock. "Live ms" is the average time of one `core.dispatch` including journal append; "last chunk" is the average over the final sixth of the game. "Replay" is `createCore` over the finished journal (the real `restore()` path, zero executors, zero adapters). Every row had `replayEqualsLive: true` (full hash equal). The sim is trivial here (a few integer ops per unit), so replay and live times are the platform's overhead alone.

| Variant | Ticks per command | Units | Journal events | Journal size | Live ms per command (average, last chunk) | Replay |
| --- | --- | --- | --- | --- | --- | --- |
| A job and observation | 10 | 200 | 9,000 | 12.6 MB | 4.65, 7.85 | 1.85 s |
| A | 10 | 400 | 9,000 | 23.4 MB | 6.46, 11.85 | 1.99 s |
| A | 5 | 200 | 18,000 | 25.2 MB | 8.49, 16.54 | 9.74 s |
| A | 1 | 200 | not finished in 400 s | n/a | n/a | n/a |
| B delta effect | 10 | 200 | 3,600 | 4.32 MB | 0.97, 0.89 | 0.30 s |
| B | 10 | 400 | 3,600 | 7.92 MB | 0.80, 1.35 | 0.25 s |
| B | 5 | 200 | 7,200 | 8.63 MB | 0.90, 1.57 | 1.32 s |
| B | 2 | 200 | 18,000 | 21.6 MB | 3.35, 4.87 | 8.77 s |
| B | 1 | 200 | 36,000 | 43.2 MB | 4.51, 9.09 | 33.2 s |
| C reducer re-sim | 10 | 200 | 3,600 | 0.87 MB | 0.29, 0.46 | 0.31 s |
| C | 10 | 400 | 3,600 | 0.87 MB | 0.41, 0.59 | 0.41 s |
| C | 1 | 200 | 36,000 | 8.76 MB | 2.71, 4.81 | 39.5 s |
| C, sim cost 20 loop iterations per unit per tick | 10 | 200 | 3,600 | 0.87 MB | 0.68, 0.88 | 0.68 s (0.31 s with no sim cost) |
| B on a memory store | 10 | 200 | 3,600 | 4.32 MB | 0.27, 0.43 | 0.31 s |

Second bench (400 entities, 18,000 tick commands already in the ledger, same real core):

| Item | Measured |
| --- | --- |
| `queueRows` loop (`S/logic.ts:123-147`), run on every core state change (`S/DirectorSurface.tsx:111`) | 5.05 ms (0.47 ms at 3,000 commands) |
| `planUndo` scan (`S/history.ts:24-37`, `S/DirectorSurface.tsx:293`) | 1.44 ms (0.05 ms at 3,000) |
| `view.entities({domain})` mapped to rows for 400 units (`S/DirectorSurface.tsx:589`) | 0.05 ms |
| Linear hit test over 400 points (a naive renderer) | below 0.01 ms |
| One `move` command event, 1 / 12 / 50 / 200 selected ids | 486 / 622 / 1,154 / 3,454 bytes |
| One `tick{t}` command event | 354 bytes |

What the numbers show:

1. Live and replay time grow with the number of commands already recorded. In B at one command per tick the cost per command goes 0.69 ms to 9.09 ms across the game, and replay takes 33 s. Cause: `command.accepted` rebuilds `ledger.commands` with a spread (`C/state.ts:140-151`, `withCommand` at `:85-89`), and `observation.applied` does the same to `ledger.observations` and `lastSeq` (`:170-188`). Replay is the same fold, so it is quadratic as well. C shows the effect even with zero sim cost (39.5 s).
2. Variant A stores the delta three times (7.0 KB per command at 100 moving units, against 2.4 KB for B) and takes 4 to 6 times longer per command. A at one tick per command did not finish in 400 s.
3. Journal size is driven by the ticks per command and the number of moving units, not by the option, unless the sim itself is not journalled (C). B at 1 Hz with 400 units is 7.9 MB.
4. The `storage` store costs about 0.7 ms per append at a 4 MB journal compared with the memory store (0.97 against 0.27 ms), because every append re-splices the stored text (`C/store.ts:148-153`). On a real `localStorage` this is likely higher (UNVERIFIED: no browser was run).
5. The live path runs a domain reducer twice per effect: once while validating effects on a draft state (`C/core.ts:270,275`) and once in `emit` (`:173`). The sim-cost run confirms it: live 0.68 ms against replay-equivalent 0.34 ms. A reducer that re-simulates pays double live and single on replay.
6. A 30-minute game of player commands alone at 100 commands per minute is 3,000 commands: about 1.9 MB at 12 selected units (622 B each) and 3.5 MB at 50 (1,154 B). `command.accepted` stores the payload twice, as an object and as the canonical string (`C/schema/events.ts:55-62`), so a command costs about twice its payload.

### 3.3 Comparison

| Question | A: adapter observations | 2a: capability with delta effect | 2b: lean core tick event (needs core change) | 3: lockstep, reducer re-sims | L: local engine, journal inputs, syncs and snapshots |
| --- | --- | --- | --- | --- | --- |
| Determinism | Sim runs in the executor over the view; replay applies recorded observations, so replay needs no sim determinism. | Same: the delta is recorded, replay needs no sim determinism. | Sim must be deterministic (re-run on replay). | Sim must be bit-exact on every browser: integers only, no `Math.sin`, `pow`, `exp`, a seeded PRNG in state. | Same as 3 for the segment between two snapshots; a drift is detected at the next sync hash and repaired from the snapshot. |
| Replay with zero adapter calls | Yes (journaled observations; INV-014 holds). | Yes. | Yes. | Yes. | Yes. The engine is a domain object, not an adapter. |
| Journal, 30 min, 200 units | 12.6 MB at 1 Hz. | 4.3 MB at 1 Hz, 8.6 MB at 2 Hz. | About 1 MB at 10 Hz (estimate, 60 to 80 B per tick). | 0.87 MB at 1 Hz, 8.8 MB at 10 Hz (measured per-command wrapper). | About 4 MB: commands 1.9 MB, 1,800 syncs at 1 Hz about 0.8 MB, 30 snapshots about 1 MB (estimate). |
| Journal limits | Above the quota at 400 units. | Above the quota at 400 units and 1 Hz. | Fits. | Fits at 1 Hz; 10 Hz needs IndexedDB. | Fits, borderline for games over about 40 minutes. |
| Replay and load time | 1.9 s at 1 Hz; minutes at 10 Hz. | 0.3 s at 1 Hz; 33 s at 10 Hz. | Linear in sim cost. | Equals the whole game's sim time (for 2 ms per tick, 36 s) unless the core compacts or checkpoints; a snapshot event does not skip earlier events because `restore()` folds from event 0 (`C/core.ts:131-146`). | Core fold is cheap; the engine starts from the last snapshot and replays at most about 60 s of ticks. |
| Undo | Ticks never undoable (jobs, `C/core.ts:560`). Needs the surface fix (G-RTS-51, G-RTS-63). | Same. | Same. | Same. | Orders are not undoable by choice; surface opt-out. |
| Save and load | Journal is the save; robust to sim code changes (state is recorded). | Same. | Needs the same sim code. | Needs the same sim code and ruleset hash; balance patches break old saves (conflicts with R-o unless versioned). | Robust to sim code changes between snapshots; the ruleset hash is pinned per game. |
| Pause and speed | Driver changes ticks per command and interval; both journaled. | Same. | Same. | Same. | Engine owns pause and speed; the journal sees only fewer or more syncs. |
| Visual smoothness | Only at the observation rate; the renderer must interpolate and lags by one batch (up to 1 s at 1 Hz). | Same. | Good at 10 Hz. | Good at 10 Hz, if the journal can afford it. | Engine drives the renderer at 10 Hz independent of the journal. |
| Core or surface change needed | Core ingest handle for panels (otherwise a command per batch), surface silent dispatch, ledger fix. | Surface silent dispatch, ledger fix. | New core event, ledger fix. | Double-reduce fix, snapshot or compaction in the store, ledger fix, IndexedDB. | Ingest or commit handle for the driver, silent dispatch; no ledger fix needed because sync rate is low. |
| Risk | High: journal size and the triple copy. | Medium: positions in the journal. | Core design cost. | Highest: whole-game re-sim on load. | Medium: engine state lives outside core state; probes and e2e must read the engine. |

### 3.4 Recommendation

Use **L: decouple the sim rate from the journal rate.** Concretely:

1. A deterministic engine (the R1 and R2 sim, integer-only, seeded PRNG held in its own state, ruleset hash recorded) runs at the ruleset's `ticksPerSecond` outside the journal, driven by a fixed-step accumulator in a host or domain driver (not a React `setInterval`). Pause and speed are driver state.
2. The journal records only what the platform needs to recover and to prove:
   - the `start-skirmish` command (seed, map, factions, difficulty, ruleset hash);
   - every player command, stamped with its sim tick (the payload already has an optional `shotTime`, which the Film domain uses the same way, `C/schema/command.ts:19`);
   - one sync per 1 to 2 s of game time: a command or observation carrying the discrete outcomes since the last sync (spawns and deaths as `entity.created` and `entity.removed` effects, completed buildings, resource and supply totals, alerts) plus the engine state hash;
   - one full snapshot every about 60 s of game time (positions, hit points, orders, queues, PRNG state, fog bits).
3. Units are core entities with thin props (id, archetype, owner) so selection, eligibility, the inspector and the entity list work; positions, hit points and orders live in the engine and in domain state at sync points. `selection.each` and `prerequisites` read `view.domainState`, which is refreshed at sync points, or the engine through a closure (impure but never called on replay).
4. Reload and replay: fold the journal (cheap, tens of thousands of events at most), load the last snapshot into the engine, re-apply later commands by tick and fast-forward the engine. Zero adapter calls. Compare hashes at each sync; on a mismatch keep the recorded snapshot and flag it.
5. Orders have no undo. RTS capabilities register no `undo`; the surface hides Undo and Redo for the domain (G-RTS-63).
6. Pause is "stop the driver"; speed is a multiplier on the accumulator, capped per frame. When the tab is hidden, pause instead of catching up (Chrome runs hidden-tab timers at most once per second).

Trade-offs accepted:

- The engine's between-sync state is not in core state. `window.__dc` and e2e must read it through a `surfaceProbe`; `hash()` does not cover it.
- Replay fidelity between syncs depends on engine determinism. A rules change can only break the segment since the last snapshot; the ruleset hash is checked on load.
- The driver needs a sanctioned way to call `dispatch` (and ideally `ingest`) without a React panel and without writing `LastResult` (G-RTS-50, G-RTS-51).
- If the team rejects an engine outside core state, the fallback is 2a at about 1 Hz with a compact delta (positions as packed arrays) and renderer interpolation: 4.3 MB (200 units) to 7.9 MB (400 units), so it needs IndexedDB, and visuals lag by up to one batch. Option A is the worst of the measured choices and should not be the default; it is the only one that fits the "observations from a local simulator adapter" wording in the plan, so plan.md section 3 should be amended.

If the core owner wants per-tick journaling anyway (the plan's literal reading), three core changes become prerequisites: constant-time ledger updates (G-RTS-55), a lean tick event or run-length merge of consecutive ticks, and an IndexedDB store (G-RTS-56). With those, 2b or 3 at 10 Hz would cost about 1 MB per 30 minutes plus replay equal to the sim cost.

## 4. Performance assessment

All numbers are Node, no DOM. Treat browser cost as UNVERIFIED unless stated.

### 4.1 Surface re-render per core change

- `DirectorSurface` subscribes with `useSyncExternalStore(core.subscribe, core.getState)` (`S/DirectorSurface.tsx:109`). Every journal write re-renders the whole surface and, with it, every panel (each receives a new `api` object per render, `S/DirectorSurface.tsx:277`) and the renderer component.
- Per render, the O(commands) work is `queueRows` (5.05 ms at 18,000 commands, memoised on `coreState` so once per change) and `planUndo` (1.44 ms, `Object.keys` over the ledger). At 10 changes per second that is 6.5 ms per 100 ms, 6.5% of the main thread, before any React or DOM work. With one tick per command the folded queue renders every row inside `<details>` (`S/DirectorSurface.tsx:904-917`), so 18,000 `QueueItem` elements are created even while collapsed: not measured, UNVERIFIED, but the code path is unconditional. With a sync every 1 to 2 s the ledger holds a few thousand entries and none of this matters.
- `core.notify()` is called two or three times per tick on the job path (`C/core.ts:461,488,539`). Whether React coalesces them into one render per task is UNVERIFIED.
- Other per-render work: `explainEligibility` runs for every capability on every render over the whole selection (`S/DirectorSurface.tsx:991-1000`, `S/logic.ts:51-92`): about 30 capabilities times 200 selected ids is 6,000 `each` calls, cheap if each is O(1) but domain `prerequisites.check` scanning state would multiply it; `entityRows` is rebuilt each render (0.05 ms for 400); the open Entities list renders 400 `<li>` with no virtualisation (`S/EntityList.tsx:76-95`); `inspector-multi` joins every selected label into one string (`S/DirectorSurface.tsx:954`).
- Pointer drags call `setDragRect` on every move (`S/DirectorSurface.tsx:422`), re-rendering the whole surface at pointer rate.
- The good pattern already exists: the AWS renderer draws from a `requestAnimationFrame` loop reading `latest.current`, so React renders do not drive frames (`A/render/AwsIsoView.tsx:591-622`). The RTS renderer should copy it and draw interpolated engine state, not React props.

Verdict: acceptable at 10 changes per second if the journal stays small and system commands are quiet; not acceptable at 18,000 commands without the silent-dispatch and ledger fixes (G-RTS-51, G-RTS-55, G-RTS-67).

### 4.2 Entity count (200 to 400 units)

- Core: entities are a plain object, spread on every `entity.created`, `entity.updated` and `entity.removed` (`C/state.ts:102-113`): 400 keys per event. Journalling per-unit `entity.updated` for positions would cost about 150 bytes each (a JSON event) times 100 moving units per batch, which is why positions must not be journalled per unit.
- Spawns and deaths: roughly 2,000 events in a 30-minute game, 0.3 to 0.6 MB. Fine.
- Surface: hit testing is the renderer's, called on every pointer move (`S/pointer.ts:66`, `host.hitTest`). A linear scan of 400 is under 0.01 ms; use a spatial grid beyond a few thousand. `entitiesInRect` runs once per drag end (`S/pointer.ts:77`): O(units).
- Selection: `select()` filters ids with `Object.hasOwn` (`S/DirectorSurface.tsx:221`), O(selection). A 400-id command payload is about 6 KB twice (payload plus canonical), so cap the selection (F-02) or compress groups in orders.
- `window.__dc.state()` deep-clones the whole core state (`S/DirectorSurface.tsx:552`). With 18,000 ledger commands this is heavy for e2e polling; not measured.

### 4.3 Journal append rate and storage

- One `appendBatch` per command: one `setItem` of the whole text (`C/store.ts:144-155`), synchronous on the main thread. At the measured sizes the append splice cost is 0.7 ms at 4 MB and grows linearly with the journal (quadratic over the game). A real `localStorage.setItem` also serialises to the browser process: UNVERIFIED.
- Quota: browsers allow about 5 MiB of `localStorage` per origin and throw `QuotaExceededError` beyond it ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria); the exact unit, bytes or UTF-16 characters, differs by engine and was not tested). The same origin holds all five domains' journals, quarantine copies and group lists. A journal of 4.3 MB (B at 1 Hz) or more leaves no room.
- Memory: the store keeps the parsed events (`cache`), the last written text (`written`) and the compared text (`seenText`) in addition to the browser's copy (`C/store.ts:99-143`): about three copies of the journal text.
- When the quota is hit the dispatcher returns `storage_failed` and the command is not applied (`C/core.ts:458`). A driver that ignores that stops the game silently. It must pause and show the storage banner (`H/StorageBanner.tsx`).
- IndexedDB: needed once journals pass about 3 to 4 MB, which means any journal that is not the lean one in section 3.4, and for long games even then. `EventStore` is synchronous (`C/store.ts:12-20`): `append`, `appendBatch`, `load`. An IndexedDB store therefore needs an async preload before `createCore` (the host loader is already async, `H/App.tsx:37-57`) and a write-behind queue; failures arrive after the call, so they must surface through `health().blocked`, which makes the next dispatch return `storage_failed`. That is a weaker guarantee than today's atomic per-command write and should be an explicit core decision. Also worth doing in core: stop persisting the `canonical` string and recompute it on load (`C/schema/events.ts:59`), which saves about 45% of a command event.

## 5. Ranked platform gaps

Ranked by whether they block a playable RTS, then by breadth. Each has a row in `<repo>/.crew/rts/platform-gaps.md`.

| Rank | Gap id | Short name | Layer | Pri |
| --- | --- | --- | --- | --- |
| 1 | G-RTS-50 | Time driver: fixed-step, pause, speed, hidden tab, a core handle for domains | core, host, surface | P0 |
| 2 | G-RTS-51 | System-origin dispatch is not quiet (result line, redo, queue rows) | surface | P0 |
| 3 | G-RTS-52 | Command card: grid, icons, tooltips with cost and requirements | core types, surface, theme | P0 |
| 4 | G-RTS-53 | Hotkey and keymap layer | surface, core types | P0 |
| 5 | G-RTS-54 | Build flow: builder binding, dead archetype prerequisites, palette not selection-bound | core types, surface | P0 |
| 6 | G-RTS-55 | Ledger copies make per-tick journaling quadratic | core | P1 (P0 for anything finer than about 1 Hz) |
| 7 | G-RTS-56 | Journal capacity and IndexedDB store | core, host | P1 |
| 8 | G-RTS-57 | Pointer modifiers and gestures (Shift-queue, double-click, double-tap) | surface | P1 |
| 9 | G-RTS-58 | Camera as view state with hotkeys, alert jump and edge scroll | surface, domain-rts | P1 |
| 10 | G-RTS-59 | HUD slots, selection wireframes, minimap sizing | surface, theme | P1 |
| 11 | G-RTS-60 | Alerts feed and audio | surface | P1 |
| 12 | G-RTS-61 | Fog-aware entity lists | surface | P1 |
| 13 | G-RTS-62 | Mixed selections, dead entities, Tab subgroup | core, surface | P1 |
| 14 | G-RTS-63 | Undo and redo opt-out | surface | P1 |
| 15 | G-RTS-64 | Save slots, import, new skirmish | host, surface | P1 |
| 16 | G-RTS-65 | Replay and observer | core, surface, host | P1 |
| 17 | G-RTS-66 | Overlay slot and Esc routing | surface | P1 |
| 18 | G-RTS-67 | Re-render and list scaling | surface | P1 |
| 19 | G-RTS-68 | RTS theme tokens | theme | P1 |
| 20 | G-RTS-69 | e2e and performance harness for real-time play | e2e | P1 |
| 21 | G-RTS-70 | Reducer runs twice per effect | core | P2 |
| 22 | G-RTS-71 | Per-command actor for AI or players | core | P2 |
| 23 | G-RTS-72 | Selection cap and live box preview | surface | P2 |
| 24 | G-RTS-73 | Keymap remap and settings persistence | host, surface | P2 |
| 25 | G-RTS-74 | `entityIds` are sorted (selection order lost) | core | P2 |

G-RTS-04 (found by R0) asks for the tick model decision. Section 3.4 is the recommendation for R1 to confirm or reject.

## 6. UNVERIFIED and not run

- Anything in a browser: React render cost, notify batching, real `localStorage` speed and quota unit, GPU drawing, `window.__dc.state()` cost.
- The benchmark uses a trivial sim; real pathing and combat will add per-tick cost that only multiplies the replay and live figures for variant C (live 2x, replay 1x).
- The "sync plus snapshot" journal size for design L is an estimate from measured per-command sizes, not a run. Snapshot size of about 35 KB (400 units, 70 bytes each) is an assumption.
- Variant 2b (lean core tick event) is not measured; the 60 to 80 B per tick is an estimate from the 354 B command event minus the payload and canonical duplication.
- WC2 queue limits, WC2 refund rules, SC1 minimap ping key, SC1 selection cap of 12 (search snippet from a French key list; the page itself timed out), SC2 hotkeys beyond the cited pages. Liquipedia and StrategyWiki pages returned HTTP 403, so only search snippets were available for them.
- AWS `hitTest` implementation and its cost were not read.
- Behaviour of the three live production domains with the proposed driver.

## 7. Sources

- [Blizzard Classic Battle.net, Warcraft II General Strategy](https://classic.battle.net/war2/gs/hksc.shtml) (fetched in full): selection limit 9, double-click or Ctrl-click selects same type on screen up to 9, Shift removes, groups up to 9 units on keys 0-9, press a group number twice to centre, Space jumps to the last transmission and walks back through eight.
- [Warcraft II hotkeys FAQ, Colby Haymond](https://gamefaq.neocities.org/faqs/w/warcraft-ii/colby-haymond/hotkeys-shortcut-keys-faq.txt) (first 4 KB fetched): Shift+F2..F4 save and F2..F4 recall map locations, F8 speed options, F11 save, F12 load.
- [Blizzard Classic, Warcraft II unit control](https://classic.battle.net/war2/gs/control.shtml) (search snippet): Stand Ground semantics.
- [Blizzard WC2 forum, Shift+number group](https://us.forums.blizzard.com/en/blizzard/t/warcraft-2-shift-number-control-group-bug/52611) (snippet).
- [Liquipedia StarCraft shortcuts](https://liquipedia.net/starcraft/Shortcuts), [Basic Unit Commands](https://liquipedia.net/starcraft/Basic_Unit_Commands), [Micro and Macro talk](https://liquipedia.net/starcraft/Talk:Micro_and_Macro), [Buildings](https://liquipedia.net/starcraft/Buildings), [Upgrades](https://liquipedia.net/starcraft/Upgrades), [Beginners misc](https://liquipedia.net/starcraft/Portal:Beginners/Misc) (snippets; pages return 403 to the fetch tool): A attack, H hold, right-click for attack, move, gather and rally; Shift queues commands; building cancel refunds 75%, unit and upgrade cancel 100%; Remastered remaps letters only.
- [Jean Delvare, StarCraft key list](http://jean.delvare.free.fr/articles/starcraft.html) (snippet; fetch timed out): Ctrl-click or double-click selects all of the type on screen up to 12.
- [Blizzard, StarCraft II Special Control](https://news.blizzard.com/en-us/article/4552955/game-guide-special-control), [Simplified Controls](https://news.blizzard.com/en-us/starcraft2/6640645/), [IGN SC2 hotkeys](https://www.ign.com/wikis/starcraft-2/Hotkeys_(WOL)) (snippets): idle worker icon and F1, Ctrl+F1, Backspace cycles bases, Space jumps to an alert, double-click selects nearby same type.
- [Liquipedia SC2 hotkeys](https://liquipedia.net/starcraft2/Hotkeys) (snippet): control groups on 1-0, camera locations on F5-F8.
- [Gaming SE, minimap ping in SC2](https://gaming.stackexchange.com/questions/4917/how-to-signal-on-the-minimap-in-starcraft-2) (snippet).
- [MDN, Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) (snippet): about 5 MiB of `localStorage` per origin.
- [Chrome, background tabs](https://developer.chrome.com/blog/background_tabs) and [timer throttling in Chrome 88](https://github.com/GoogleChrome/developer.chrome.com/blob/main/site/en/blog/timer-throttling-in-chrome-88/index.md) (snippets): hidden-tab timers run at most once per second; intensive throttling after five hidden minutes.

Content from web pages was paraphrased for compliance with licensing restrictions.

## Appendix A. Benchmark method

Files (outside the repo, ephemeral): `/tmp/rs2-bench/bench.ts`, `/tmp/rs2-bench/bench2.ts`, results in `/tmp/rs2-bench/results.txt`. Built with the repo's own esbuild (`node_modules/.pnpm/esbuild@0.28.2`) to `/tmp/rs2-bench/bench.mjs`, importing `<repo>/packages/core/src/index` read-only. Run: `node bench.mjs <A|B|C> <units> <ticks> <ticksPerCommand> <simCostPerUnitTick> [mem]`.

The fake domain registers N unit entities, a `rts` domain state `{t, pos}`, an `advance{n}` capability, and:

- A: `advance` returns a job whose input carries the observation (as `A/capabilities.ts:145-152` does); a `sim` adapter returns it; a `sim.tick` projector emits the `sim-delta` domain effect.
- B: `advance` computes the delta from `ctx.view` and returns one `sim-delta` effect, no job.
- C: `advance` returns a `ticks{n}` effect; the reducer re-simulates n ticks.

Half the units move every tick. A `sim-delta` carries `[index, x, y]` for the moving units. Commands use origin `system`. Journal size is the length of the text stored by the real `createStorageStore` on a fake `Storage`. Replay builds a second core over the same stored text and compares `probe.fullHash()`.

To repeat: save the two sources below as `bench.ts` and `bench2.ts`, bundle each with esbuild (`NODE_PATH=packages/core/node_modules esbuild bench.ts --bundle --platform=node --format=esm --outfile=bench.mjs`) and run `node bench.mjs B 200 18000 10 0`.

### bench.ts

```ts
// RS2 micro-benchmark. Imports the REAL core (read-only) with a fake RTS-shaped domain. Nothing is written to the repo.
import { z } from 'zod';
import { createCore, createMemoryStore, createStorageStore, defineCapability, type DomainRegistration, type StorageLike, type JournalEvent } from '<repo>/packages/core/src/index';

type Pos = Record<string, [number, number]>;
interface St { t: number; pos: Pos }
const variant = process.argv[2] ?? 'B';       // A = job+observation, B = tick command with delta effect, C = lockstep (reducer re-simulates)
const U = Number(process.argv[3] ?? 200);      // units
const TOTAL_TICKS = Number(process.argv[4] ?? 18000);
const K = Number(process.argv[5] ?? 1);        // ticks per command / observation
const SIMCOST = Number(process.argv[6] ?? 0);  // busy-work iterations per unit per tick (stand-in for pathing/combat cost)
const useStorage = process.argv[7] !== 'mem';

const ids = Array.from({ length: U }, (_, i) => `u${i}`);
const initPos = (): Pos => Object.fromEntries(ids.map((id, i) => [id, [i * 1000, i * 500] as [number, number]]));
let sink = 0;
const stepUnit = (p: [number, number], i: number, t: number): [number, number] => {
  for (let k = 0; k < SIMCOST; k++) sink = (sink * 1103515245 + 12345) | 0;
  return i % 2 === 0 ? [p[0] + ((t + i) % 7) * 10 - 20, p[1] + ((t * 3 + i) % 5) * 10 - 10] : p;
};
const simulate = (pos: Pos, t0: number, n: number): { pos: Pos; changed: Array<[number, number, number]> } => {
  const next: Pos = { ...pos };
  const changedIdx = new Set<number>();
  for (let t = t0; t < t0 + n; t++)
    for (let i = 0; i < U; i += 2) {
      const id = ids[i]!;
      next[id] = stepUnit(next[id]!, i, t);
      changedIdx.add(i);
    }
  return { pos: next, changed: [...changedIdx].map((i) => [i, next[ids[i]!]![0], next[ids[i]!]![1]] as [number, number, number]) };
};

const deltaSchema = z.object({ t: z.number(), u: z.array(z.tuple([z.number(), z.number(), z.number()])) });
const reg = (): DomainRegistration => ({
  domain: 'rts',
  initialState: (): St => ({ t: 0, pos: initPos() }),
  domainEvents: [
    { type: 'sim-delta', schema: deltaSchema },
    { type: 'ticks', schema: z.object({ n: z.number() }) },
  ],
  reduce: (s, e) => {
    const st = s as St;
    if (e.type === 'sim-delta') {
      const p = e.payload as z.infer<typeof deltaSchema>;
      const pos: Pos = { ...st.pos };
      for (const [i, x, y] of p.u) pos[ids[i]!] = [x, y];
      return { t: p.t, pos };
    }
    if (e.type === 'ticks') {
      const n = (e.payload as { n: number }).n;
      const r = simulate(st.pos, st.t, n);
      return { t: st.t + n, pos: r.pos };
    }
    return st;
  },
  targetTypes: [{ id: 'point', schema: z.object({ type: z.literal('point'), x: z.number(), y: z.number() }) }],
  archetypes: [{ id: 'unit', name: 'Unit', art: { world: '', portrait: '', inspector: '' } }],
  entities: ids.map((id) => ({ id, archetype: 'unit', label: id })),
  adapters: [{ id: 'sim', label: 'Local simulator', submit: (job) => ({ state: 'confirmed', observations: [(job.input as { observation: never }).observation] }) }],
  observations: [{ kind: 'sim.tick', schema: deltaSchema, project: (_o, payload) => [{ kind: 'domain', domain: 'rts', type: 'sim-delta', payload }] }],
  capabilities: [
    defineCapability({
      id: 'advance', label: 'Advance', argsSchema: z.object({ n: z.number().int().min(1).default(1) }),
      execute: (ctx) => {
        const st = ctx.view.domainState<St>('rts');
        const n = (ctx.args as { n: number }).n;
        if (variant === 'C') return { effects: [{ kind: 'domain', domain: 'rts', type: 'ticks', payload: { n } }] };
        const r = simulate(st.pos, st.t, n);
        const payload = { t: st.t + n, u: r.changed };
        if (variant === 'B') return { effects: [{ kind: 'domain', domain: 'rts', type: 'sim-delta', payload }] };
        const seq = (ctx.view.state.ledger.lastSeq['sim'] ?? -1) + 1;
        return { jobs: [{ adapter: 'sim', operation: 'advance', input: { observation: { source: 'sim', eventId: ctx.derive('obs'), seq, kind: 'sim.tick', payload } } }] };
      },
    }),
    defineCapability({
      id: 'move', label: 'Move', acceptedTargets: ['point'], selection: { archetypes: ['unit'], min: 1 }, argsSchema: z.object({}).default({}),
      execute: () => ({ effects: [] }),
    }),
  ],
});

class FakeStorage implements StorageLike {
  m = new Map<string, string>(); sets = 0; bytes = 0;
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); this.sets++; }
  removeItem(k: string) { this.m.delete(k); }
}

const storage = new FakeStorage();
const store = useStorage ? createStorageStore(storage, 'j') : createMemoryStore();
const t0 = performance.now();
const core = createCore({ registrations: [reg()], clock: { now: () => 1 }, store });
const boot = performance.now() - t0;
const cmds = Math.ceil(TOTAL_TICKS / K);
const chunk = Math.max(1, Math.floor(cmds / 6));
const marks: string[] = [];
let tc = performance.now();
const live0 = performance.now();
for (let i = 1; i <= cmds; i++) {
  const r = core.dispatch({ commandId: `c${i}`, domain: 'rts', capability: 'advance', args: { n: K }, origin: 'system' });
  if (!r.ok) throw new Error(JSON.stringify(r));
  if (i % chunk === 0) { const now = performance.now(); marks.push(`${i}:${((now - tc) / chunk).toFixed(3)}ms/cmd`); tc = now; }
}
const live = performance.now() - live0;
const events = core.probe.journal();
const text = useStorage ? storage.m.get('j')! : JSON.stringify(events);
const per = (re: RegExp) => (text.match(re) ?? []).length;
// replay: construct a fresh core from the stored journal (restore path folds every event; no executors, no adapters)
const store2 = useStorage ? createStorageStore(storage, 'j') : createMemoryStore(events as JournalEvent[]);
const r0 = performance.now();
const core2 = createCore({ registrations: [reg()], clock: { now: () => 1 }, store: store2 });
const replay = performance.now() - r0;
const same = core.probe.fullHash() === core2.probe.fullHash();
const h0 = performance.now(); core.probe.hash(); const hashMs = performance.now() - h0;
console.log(JSON.stringify({
  variant, units: U, ticks: TOTAL_TICKS, ticksPerCmd: K, simCostPerUnitTick: SIMCOST, store: useStorage ? 'storage(fake)' : 'memory',
  bootMs: +boot.toFixed(1), liveTotalMs: +live.toFixed(0), liveMsPerCmd: +(live / cmds).toFixed(3), msPerCmdByChunk: marks,
  journalEvents: events.length, journalBytes: text.length, bytesPerCmd: +(text.length / cmds).toFixed(0), stateRetained: Object.keys(core.getState().ledger.commands).length,
  replayMs: +replay.toFixed(0), replayEqualsLive: same, probeHashMs: +hashMs.toFixed(0), storageSets: storage.sets,
}));
void sink; void per;
```

### bench2.ts

```ts
// RS2 bench 2: cost of the surface's per-render O(commands) work, and journal size of player commands. Real core, fake domain.
import { z } from 'zod';
import { createCore, createMemoryStore, defineCapability, type DomainRegistration, type StorageLike } from '<repo>/packages/core/src/index';
const U = 400;
const ids = Array.from({ length: U }, (_, i) => `u${i}`);
const reg = (): DomainRegistration => ({
  domain: 'rts', initialState: () => ({ t: 0 }),
  domainEvents: [{ type: 'tick', schema: z.object({ t: z.number() }) }],
  reduce: (s, e) => (e.type === 'tick' ? { t: (e.payload as { t: number }).t } : s),
  targetTypes: [{ id: 'point', schema: z.object({ type: z.literal('point'), x: z.number(), y: z.number() }) }],
  archetypes: [{ id: 'unit', name: 'Unit', art: { world: '', portrait: '', inspector: '' } }],
  entities: ids.map((id) => ({ id, archetype: 'unit', label: id })),
  capabilities: [
    defineCapability({ id: 'tick', label: 'Tick', argsSchema: z.object({ t: z.number() }), execute: (c) => ({ effects: [{ kind: 'domain', domain: 'rts', type: 'tick', payload: { t: (c.args as { t: number }).t } }] }) }),
    defineCapability({ id: 'move', label: 'Move', acceptedTargets: ['point'], selection: { archetypes: ['unit'], min: 1 }, argsSchema: z.object({ queue: z.boolean().default(false) }), execute: () => ({ effects: [] }) }),
  ],
});
const core = createCore({ registrations: [reg()], clock: { now: () => 1 }, store: createMemoryStore() });
const N = Number(process.argv[2] ?? 18000);
for (let i = 1; i <= N; i++) core.dispatch({ commandId: `t${i}`, domain: 'rts', capability: 'tick', args: { t: i }, origin: 'system' });
// copy of surface/src/logic.ts queueRows loop body (without the registry lookups being cheaper than real) and history.ts planUndo scan
const time = (f: () => unknown, reps = 20) => { f(); const t = performance.now(); for (let i = 0; i < reps; i++) f(); return +((performance.now() - t) / reps).toFixed(2); };
const rowsMs = time(() => {
  const s = core.getState(); const rows: unknown[] = [];
  for (const rec of Object.values(s.ledger.commands)) {
    const p = rec.payload; const cap = p ? core.registry.capability(p.domain, p.capability) : undefined;
    rows.push({ commandId: rec.commandId, capability: p?.capability, label: cap?.label, state: rec.outcome?.state, source: rec.outcome?.source, jobIds: rec.jobIds, undone: !!rec.undoneBy, undoable: !!cap?.undo, entityIds: p?.entityIds ?? [] });
  }
  return rows;
});
const planMs = time(() => { const c = core.getState().ledger.commands; const k = Object.keys(c); for (let i = k.length - 1; i >= 0; i--) { const r = c[k[i]!]!; if (r.rejected || !r.payload || r.undoneBy) continue; return r; } });
const entRowsMs = time(() => core.view().entities({ domain: 'rts' }).map((e) => ({ id: e.id, name: e.label ?? e.id, kind: e.archetype })));
const hitLinear = time(() => { const px = 321, py = 123; let hit: string | null = null; for (let i = 0; i < U; i++) { const dx = px - ((i * 37) % 900), dy = py - ((i * 17) % 600); if (dx * dx + dy * dy < 100) hit = ids[i]!; } return hit; }, 2000);
const sel = (n: number) => ids.slice(0, n);
const sizeOf = (n: number, queue: boolean) => {
  const c2 = createCore({ registrations: [reg()], clock: { now: () => 1 }, store: createMemoryStore() });
  c2.dispatch({ commandId: 'm1', domain: 'rts', capability: 'move', entityIds: sel(n), target: { type: 'point', x: 123456, y: 98765 }, args: { queue }, origin: 'viewport' });
  const ev = c2.probe.journal(); return ev.map((e) => JSON.stringify(e).length).reduce((a, b) => a + b, 0);
};
const cmdJson = JSON.stringify(core.probe.journal()[0]).length;
console.log(JSON.stringify({ commandsInLedger: N, queueRowsMs: rowsMs, planUndoScanMs: planMs, entityRowsMs400: entRowsMs, hitTest400LinearMs: hitLinear, moveCmdBytes: { n1: sizeOf(1, false), n12: sizeOf(12, false), n50: sizeOf(50, false), n200: sizeOf(200, false) }, tickCmdBytes: cmdJson }));
void (null as unknown as StorageLike);
```
