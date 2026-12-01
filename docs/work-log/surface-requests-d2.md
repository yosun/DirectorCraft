# Requests from D2 (surface owner, RTS vertical) to the host, the domain-rts owners and the coordinator

D2 changed only `packages/surface/**` (and `.crew` notes). Everything below is something the surface now offers or needs from someone else. Core asks are in `docs/work-log/core-requests.md` (section "D2 (RTS surface)"). Every feature is opt-in: a domain that registers no `surfaceOptions` and no `commandCard` metadata (Film, Crew, AWS) gets the surface it always had.

## How a domain turns it on (for R3, R4, R5 and the host)

```ts
import { surfaceOptions, surfaceOverlay, surfacePanel } from '@directorcraft/surface';

resources: [
  surfaceOptions({
    commandCard: { columns: 3, rows: 3, ticksPerSecond: 20, pages: [{ id: 'build', label: 'Build', hotkey: 'B', slot: { row: 2, col: 0 } }] },
    hotkeys: [{ id: 'idle-worker', label: 'Select an idle worker', chord: 'Ctrl+Shift+W', run: (api) => { /* api.select([...]) */ } }],
    camera: { zoom: { min: 0.5, max: 3 }, edgeScroll: true, locations: 3 },
    hud: { minimap: { width: 200, aspect: 1 }, selectionGrid: { max: 24, columns: 6 } },
    alerts: { dedupeMs: 8000, sound: (name) => playSound(name) },
    clock: { speeds: [1, 2, 4] },
    escOverlay: 'game-menu',
    visibleTo: (entity, view) => /* fog: true when the viewer can see it */ true,
    locate: (id, view) => /* world point of an entity, for Home and group double-tap */ null,
  }),
  surfaceOverlay({ id: 'game-menu', title: 'Game menu', pauseClock: true, component: GameMenu }),
  surfacePanel({ id: 'resources', title: 'Resources', slot: 'hud-top', component: ResourceBar }),   // also 'selection', 'minimap-extra', 'controls'
]
```

Quiet system dispatch turns itself on for any domain that registers `engine` (or `quietSystem: true`). Undo and redo turn themselves off when every command-card capability says `undoable: false` (or `history: { enabled: false }`).

## Host (apps/host)

### H-D2-1 Engine driver reads the surface clock (G-RTS-50, request D2-1)
The surface never runs a timer. The host's driver (a fixed-step accumulator fed by `requestAnimationFrame`) should read `clockOf(viewState.get())` (exported from `@directorcraft/surface`): `{ paused, speed }`. `paused` is true when the player pressed Pause or when an open overlay declared `pauseClock`. Subscribe with `viewState.subscribe`. Panels and renderers get the same state as `api.clock`. The driver commits syncs with `api.engine.commit(...)` (or `core.engine(domain)` directly); neither touches the result line, redo stack or Queue.

### H-D2-2 Tick stamp (D2-7)
Pass `tick={() => engine.tick}` to `<DirectorSurface>`. The surface stamps it on every player command it dispatches (card, hotkey, right-click, target click, typed, `api.dispatch`). Without the prop nothing changes.

### H-D2-3 Reset removes the camera (R-m)
`createSurfaceViewState(id, storage())` now also persists the camera under `dc:camera:<domain>` (saved locations included) and the player's key remaps and sound setting under `dc:settings` (all domains in one key). On Reset please remove `dc:camera:<domain>` together with `dc:journal:<domain>` and `dc:groups:<domain>`. Keep `dc:settings`: it is a player preference, not session state.

### H-D2-4 Existing asks still open
`docs/work-log/surface-requests-c2.md` H-1 (IndexedDB journal wiring, flush on `pagehide`, banner "Try again") and H-2 (journal v3 release note) are unchanged by D2.

## domain-rts (R3, R4)

### R-D2-1 Renderer contract additions (all optional on `SurfaceRendererContract`)
- `snap(world, {archetypeId, params, view})`: grid snapping applied before `placement.preview` and `placement.toCommand`.
- `toViewport(world, view)` and `footprint(archetypeId, params, view)`: when both exist the surface draws the placement ghost (dashed box, `--dc-ok` or `--dc-bad`) and the renderer must not draw its own. Without them the renderer draws from `props.placement` (`world`, `point`, `preview`, `keep`).
- `locate(entityId, view)`: world point of an entity (Home key, group double-tap, alert Go). `surfaceOptions({locate})` overrides it.
- `SurfaceRendererProps` gained `camera` (the API: `panBy`, `zoomBy`, `centerOn`, `save`, `recall`, `centerOnSelection`, `jumpToAlert`), `cameraState` (`{x, y, zoom}`: the world point at the middle of the viewport and the zoom) and `alerts` (`onPing(fn)` gives each alert that has a world point, repeats included, for minimap pings).
- Camera units are the renderer's world units. Edge scroll speed (`edgeScroll.speed`, default 600) is world units per second at zoom 1.

### R-D2-2 Commands the card shows
The card lists a capability for the current selection when `selection.archetypes` matches at least one selected entity (the active subgroup after Tab) and sends it only the entities that match. A capability with `selection.min` is hidden when nothing is selected. Put `queue?: boolean` in the args schema of any order that can be queued: Shift (card click, hotkey, right-click, target click) sets it.
`commandCard.hotkey` is a chord text ("A", "Shift+F2"). Card keys are scoped to the card page they sit on; two capabilities on one page with one key are reported as a conflict in the Keys panel and the second one does nothing until the player remaps it. Control-group digits, Esc and Ctrl+Z are fixed keys and win every conflict. The surface's own keys: F2 to F4 go to a saved camera location (Shift+F2 to F4 save), Home goes to the selection, Space jumps to the last alert, Alt+arrows pan, PageUp and PageDown zoom, Pause toggles pause (when `clock` is on). All remappable.

### R-D2-3 Probes for e2e (G-RTS-69)
`window.__dc` now has read-only `surfaceCamera()`, `surfaceClock()`, `surfaceOverlay()`, `surfaceAlerts()`, `surfaceCard()` (page, cells with row, col, key, reason, entity ids) and `surfaceKeys()`. They never drive.

## Coordinator

### C-D2-1 Dev dependency for jsdom axe checks
`packages/surface/src/axeRts.test.tsx` loads `axe-core` from the pnpm store path `node_modules/.pnpm/axe-core@4.14.1/...` (it is there because of `@axe-core/playwright`). It skips itself when the file is missing. Declaring `axe-core` as a devDependency of `packages/surface` would make that a normal import (no `pnpm add` was run).

## Not done, so someone else can plan for it
- `armed.ghost: archetypeId` (a ghost for an armed command that is not a build) is not implemented. Build commands go through `placing`, which has the ghost, Shift keep-placing and the builder context.
- Save slots, load, import (G-RTS-64), replay and observer controls (G-RTS-65) are host work and untouched.
- Selection cap (G-RTS-72): the surface has no cap; a selection of any size works and the HUD grid shows 24 plus "+N more".
- Audio: the surface only calls `alerts.sound(name)` after the first user gesture and when not muted. No audio code, no files.
