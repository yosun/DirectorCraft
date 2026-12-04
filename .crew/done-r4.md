# R4 done: RTS renderer and panels

Repo `<repo>`. Owned paths: `packages/domain-rts/src/render/**`, `packages/domain-rts/src/panels/**`, this file, `.crew/surface-requests-r4.md`. Nothing else was edited except six appended rows in `.crew/rts/platform-gaps.md` (G-RTS-110 to G-RTS-115).

Nothing here was run in a browser. Every drawing check is against a counting fake 2D context or jsdom. See "UNVERIFIED".

## 1. What was built

**`EngineView` (`render/engineView.ts`).** The only thing the renderer and the panels know about the running game, plus the ruleset. Read-only: `state()`, `tick()`, `alpha()` (0..1 through the current tick), `subscribe`, `subscribeEvents` (every event once, before a sync drains the outbox), `localPlayer()` (-1 = spectator), `clock()` (paused, speed), `tileVisibility`, `entityVisibility` (visible, remembered, hidden). `simVisibility(getState, getPlayer)` implements the two visibility queries over the R1 fog so R3 gets them free. `render/fakeEngineView.ts` runs the real R1 engine behind the interface (`step`, `setAlpha`, `setLocalPlayer`, `setClock`, `syncNow`); tests and the perf run use it.

**Canvas2D renderer (`render/renderer.ts`, class `RtsRenderer`).**
- Frame loop in the AwsIsoView pattern: `RtsView.tsx` runs `requestAnimationFrame` and reads `latest.current`; React renders never draw a frame.
- Three-quarter top-down: ground is an axis-aligned grid (32 px per tile at zoom 1), sprites stand on it with their feet on the ground point, air units are lifted 22 art px with a smaller shadow.
- Terrain from the ruleset `TerrainDef` flags only (`render/terrain.ts`: passable layers, elevation, `blocksSight`, `overlay`, `moveCostPct`, so any ruleset works). Pre-rendered 16 x 16 tile chunks, LRU 96, blitted with one `drawImage` each; a chunk is rebuilt when its terrain bytes or the theme change (creep spreads).
- Sprites through an `ArtPack` lookup `(slotId) => ArtImage | undefined` (`render/canvasTypes.ts`; same slot ids as `artSlotId`; strip of `frames` frames of `cell` size; structural, no addon-art import). Falls back from the animated slot to the idle slot, then to the placeholder. Optional `recolour(image, teamRgb)` hook for pack art.
- ORIGINAL placeholder art (`render/placeholderArt.ts`): one descriptor (list of rect, ellipse, polygon, line primitives) per role and style (fantasy, scifi) for all 19 roles (8 unit, 8 building, 3 node). Distinct silhouettes (tested: no two roles share primitives; a unit is at least 16 art px wide and 14 tall so 8 px wide at 32 px). Five stored facings; the other three are drawn mirrored (the renderer never asks the pack for sw, w or nw). Frames: idle, walk (4), attack (4), harvest (4), die (4, topples). Construction stages 1 to 3 (clipped growth plus scaffolding) and rubble. Team region recoloured per player (palette slot `team`). Labelled on screen "Placeholder art (not generated)"; `data-art-status` is `placeholder`, `mixed` or `pack`.
- Sprites are cached as small offscreen canvases (LRU 640, key = style, role, pose, frame, facing, team, size, theme), so a unit is one `drawImage`.
- Shadows in one path, team rings in four strokes, selection, hover and warning rings in one stroke per colour, health, shield, energy, progress bars in seven fills. Corpse fade, projectiles (arrows as lines, splash as lifted balls, four colours by damage type), spell bursts and a channelling ring on casters, rally flags with a dashed line, order lines and target marks for the selected own units (capped at 24 units), pings, armed-target tile highlight.
- Placement ghost (`render/placement.ts`, `evaluatePlacement`): snapped footprint, per-tile green or red, translucent building, plain-words reason (off the map, unexplored, something built there, "Deep water cannot be built on.", unit in the way, shipyard must touch the shore, extractor needs a vent). The surface preview has the last word on valid and reason.
- Fog (`render/fog.ts`): per-tile darkness from the real R1 flags (allies share vision, spectator sees all), faded toward the target a few frames, drawn as a one-pixel-per-tile image scaled with smoothing for soft edges. Enemy units in fog are not drawn, hit-tested, boxed or on the minimap; buildings and nodes seen before stay as remembered under the shroud.
- Interpolation (`render/interp.ts`): draws between the previous and the current tick at `alpha`; no tween over 3 tiles (spawn, teleport).
- Camera (`render/camera.ts`): pan, zoom about the pointer (0.5 to 3), clamp to the map (centres a map smaller than the view). `RtsRenderer.bindCamera` uses the surface camera D2 delivered (`SurfaceRendererProps.camera`); a local store is the fallback behind the same `CameraStore` interface. A camera still at the origin goes to the player's start tile. The frame loop pulls an off-map surface camera back (G-RTS-113).
- Reduced motion (`prefers-reduced-motion`): no tweening, no walk cycle (a fixed stride frame), fog changes at once, rings and pings do not expand.
- Theme: `render/tokens.ts` reads CSS variables only (`readTokensFrom`); four team colours from `--dc-team-0..3`, derived from `--dc-accent` until the theme has them (G-RTS-110). Every other colour is derived from tokens with HSL and mix maths (`render/color.ts`); no colour literal in `render/` or `panels/` (checked with `scripts/check-colors.mjs` plus `domain-rts` added in a temporary copy: 0 hits).
- Culling and batching: entities are tested against the viewport before any sprite work (3 tile margin), terrain is blitted per chunk, everything that is not a sprite is a batched path.

**Contract methods (`RtsRenderer`, exposed by `createRtsRenderer` as a `SurfaceRendererContract`).**
- `hitTest(point)`: spatial grid (2 tile cells, rebuilt per tick) then an exact body-box test at the interpolated position; air above ground, units above buildings above nodes, then the nearer one; nothing in fog (remembered resource nodes stay clickable).
- `entitiesInRect(rect)`: own units win (all of them); with none, one own building; with none, one visible entity (front-most unit, else building, else node). A unit counts when any part of its body is in the box. Corpses, projectiles and fogged entities never.
- `pick(targetType, point)`: ground ids snap to the tile centre and return `{ type, x, y, tx, ty, entityId? }` (x, y in milli-tiles); `enemy`, `own`, `unit`, `building`, `resource`, `entity` need a matching visible entity; off the map is null.
- `toWorld`, `toViewport`, `locate` (world in tiles, same world as the surface camera), `snap` (footprint origin tile for a building archetype), `previewPlacement`, `renderMinimap`.
- Minimap (`render/minimap.ts`): terrain and fog on a one-pixel-per-tile image (redrawn every 5 ticks), nodes, buildings and units by owner colour (batched per colour), selection marks, camera frame, pings. `attachMinimapInput`: click and drag move the camera, right-click gives `onOrder` (milli-tiles), arrow keys pan, role "application" with a plain label, focusable. The renderer redraws the minimap itself from its frame loop because the surface only calls it on journal changes.

**Panels (`panels/`, React, props only, no surface import at all).** `ResourceBar` (supply "(full)" in words plus the next step), `SelectionPanel` (single unit: name, role, owner, hit point, shield, energy and progress bars as named `progressbar`s, stats, orders; many: summary, subgroup buttons, wireframe grid of up to 24, "+N more selected", active-subgroup highlight, click selects one, Shift-click removes, Ctrl-click selects the type; `grid={false}` for the surface HUD slot), `ProductionPanel` (queue with progress, Cancel with the refund in its name, rally point button and text), `ResearchPanel` (Ready, In progress, Done, Locked, Cannot afford yet, each with its reason in words and `aria-describedby`), `AlertFeed` (polite live log, "Go there"), `GameControls` (pause with `aria-pressed`, step while paused, speed radio group 0.5x to 4x, game clock), `GameOverOverlay` (modal dialog, winner and reason, per-player table, "Play again" focused, Tab trapped, optional "Keep looking at the map"), `MinimapFrame` (framed canvas with legend). Connected wrappers (`panels/connected.tsx`) re-render only when their view model changed. View models are pure functions in `panels/selectors.ts`; `panels/labels.ts` has `entityLabel` ("Shieldsman, yours, 45 of 60 hit points, moving to tile 12, 14") for the entity list, `orderText`, `costText`, `clockText`. Stylesheet `panels/panels.css` uses `var(--dc-*)` only. Every control is a native button with an accessible name; every empty state says what to do next.

## 2. Files

`packages/domain-rts/src/render/`: `engineView.ts`, `fakeEngineView.ts`, `camera.ts`, `renderer.ts`, `RtsView.tsx`, `minimap.ts`, `terrain.ts`, `fog.ts`, `interp.ts`, `spatial.ts`, `sprites.ts`, `placeholderArt.ts`, `placement.ts`, `tokens.ts`, `color.ts`, `canvasTypes.ts`, `index.ts`; test helpers `fakeCanvas.ts`, `testWorld.ts`, `themeFixture.ts` (reads the real theme from `surface.css`); tests `camera`, `renderer`, `spatial`, `interp`, `fog`, `placement`, `tokens`, `placeholderArt` (+ `__snapshots__/placeholderArt.test.ts.snap`), `sprites`, `minimap`, `minimapInput`, `integration`, `perf`, `RtsView` (`*.test.ts` and `*.test.tsx`).
`packages/domain-rts/src/panels/`: `labels.ts`, `selectors.ts`, `panels.tsx`, `MinimapFrame.tsx`, `connected.tsx`, `panels.css`, `css.d.ts`, `index.ts`; tests `selectors.test.ts`, `panels.test.tsx`.
`<repo>/.crew/surface-requests-r4.md`; rows G-RTS-110 to G-RTS-115 in `<repo>/.crew/rts/platform-gaps.md`.

Commits (R4 only, no `git add -A`): 52a974c, 8cfd5ed, b7a7bef, cfe8cf4, 325f1f6, plus the commit holding this file.

## 3. Checks (run in this session, in this working tree)

| Check | Result |
| --- | --- |
| `npx vitest run packages/domain-rts/src/render packages/domain-rts/src/panels` | 16 files, 139 tests, all pass (render 101, panels 38) |
| `npx vitest run packages/domain-rts` | 38 files, 462 tests, all pass (the whole package, including R1 and R2 tests, at the time of the last run; an earlier run during R2's work had 3 R2 failures in `src/sim`, none in R4) |
| `pnpm --filter @directorcraft/domain-rts run typecheck` | 1 error, in `src/sim/rules-props.test.ts(53,16)` (R2: `fc.GetArbitraryType`). 0 errors in `src/render` and `src/panels` |
| `pnpm check:imports` | "import rules ok" |
| `node scripts/check-colors.mjs` | exit 0 (it does not scan `domain-rts`; G-RTS-111). A copy with `domain-rts` added: 0 violations in `render` and `panels` (4 false hits in R0's ruleset data) |
| pnpm build, e2e, dev server | not run (not allowed here) |

Test coverage by what was asked: projection round trip (property, both directions, 100 runs each), zoom keeps the anchor (property), clamp (property, idempotent), spatial grid never misses an intersecting box (property), minimap tile and canvas mapping round trip (property), hit-testing, box select rules, `pick` snapping, fog masks (own, ally, spectator, explored, smoothing, bilinear ramp), placement ghost (every reason), art descriptors for all 19 roles in both styles (snapshot of descriptors, no pixels), distinctness, readability bounds, facings, animation frames, a draw-call count test proving culling, jsdom tests for every panel and for `RtsView`, a contrast test (text, dim text, ok, bad, warn against the panel at 4.5:1 in both themes; ring and bar colours against the ground at 3:1), a stylesheet test (no colour literal, only `var(--dc-*)` and `color-mix`), a keyboard test (every control is a named native button), and a wording test (no internal word on screen).

## 4. Performance (measured with a counting fake 2D context; the browser was not run)

400 own units, all on screen at 1280 x 720, zoom 1, real R1 engine, fake context (`render/perf.test.ts`):

| Measure | Value |
| --- | --- |
| Draw ops per frame (fill, stroke, fillRect, drawImage, ...) | 412 on average over 125 frames; asserted at most 430 (400 sprites, up to 24 terrain chunks, 1 fog image, at most 24 other batches) |
| `drawImage` per frame | 400 sprites + the visible terrain chunks + 1 fog |
| Worst case: all 400 selected, hurt, walking with orders | 418 draw ops, 3,724 context calls (bars and order lines are paths, not one call per unit) |
| Sprite cache | after the first frames of a 24 tick march, fewer than 40 new sprites in 12 later ticks (asserted); steady frames build 0 |
| Culling | zoomed in on a quarter of the crowd: 154 of 400 drawn (3 tile margin), under half the draw ops; camera away from all: 0 drawn, 30 draw ops or fewer (terrain and fog only) |
| Renderer JavaScript per frame (interpolation, collection, sorting, batching, with the fake context doing nothing) | 0.59, 0.96, 0.99, 1.11 and 1.28 ms in five quiet runs; 4.2 ms once while the machine ran at load average 26 |

The 16.7 ms frame holds that with room, but rasterising 400 `drawImage` calls and the fog image is browser work that was not measured. **60 fps in a browser is UNVERIFIED.**

## 5. UNVERIFIED (no browser was run)

- Frame rate and raster time of Canvas2D with 400 units (G-RTS-115: R7 to measure).
- What any of it looks like: the placeholder silhouettes, terrain, fog edge softness, ring and bar legibility at 32 px, the theme colours in context. Distinctness and size are tested as data; "readable at 32 px" is checked as a bounding box, not by eye.
- `imageSmoothingEnabled` fog upscaling and its edge look; `roundRect` and `ellipse` support are assumed for current Chromium, Firefox and Safari.
- Device-pixel-ratio handling (sprites rendered at 1x to 3x), `matchMedia` reduced motion, wheel zoom feel, edge scroll feel (off by default; the surface has its own).
- Real art packs: the pack path is tested with fake images only. No decode, no recolour, no addon-art (G-RTS-114).
- Screen reader behaviour of the panels (roles and names are asserted in jsdom, no axe run, no viewport matrix).
- The sprite pose is inferred (no engine animation state): attack = active `attack` order and standing; work = `gather`, `build`, `repair` and standing. A unit shooting while walking looks like it walks.
- The `custom` `cast` event, corpse timing and alert names are assumptions about R2 (see the request file). The integration tests ran against the sim as it was in this tree.

## 6. Not built, said plainly

- Income per minute on the resource bar (needs history the engine does not keep).
- A number or shape mark for team (colour-blind), G-RTS-110.
- Remembered-building ghosts show the building as it is now, not as last seen (R1 limit).
- Sound.
- A "no game yet" mode of the renderer (G-RTS-112).
- Minimap pings on right-click orders (only alerts and acknowledgements on the main map).
- `src/index.ts` re-exports (R3 owns it; suggested lines in the request file).

## 7. Requests and gaps filed

`<repo>/.crew/surface-requests-r4.md`: D2 (team tokens, check-colors, camera clamp, selection grid, ghost, minimap cadence, overlay), R3 (provide `EngineView`, registration before a game, mount and camera recipe, target type ids, placement through `snap` and `evaluatePlacement`, panels into slots, re-exports, art adapter), R2 (cast events, corpses, attack animation, alert names, node size), R7 (what the map exposes to a spec).
Gaps: G-RTS-110 team colours and derived palette, G-RTS-111 check-colors scope, G-RTS-112 registration needs an engine, G-RTS-113 camera not clamped by the surface, G-RTS-114 art pack to renderer adapter, G-RTS-115 map not provable from the DOM and no browser frame rate.

## 8. Wiring recipe for R3 (short)

```ts
const kit = createRtsRenderer({ engine, art, artLabel, onMinimapOrder });   // render/RtsView.tsx
// registration: renderers: [kit.registration]
// camera.configure({ zoom: { min: MIN_ZOOM, max: MAX_ZOOM, initial: 1 }, start: { x: start.x + 0.5, y: start.y + 0.5 } })
// panels: hud-top ConnectedResourceBar, selection ConnectedSelectionPanel grid={false}, controls ConnectedGameControls,
//         overlay ConnectedGameOver, alerts via alertFromEvent + api.notify (at / 1000)
```

Skipped or not checked: browser rendering and frame rate, axe, viewport matrix, real art packs, the `src/index.ts` re-exports. Risk: R2's sim is still changing and the integration tests (`render/integration.test.ts`, `panels/selectors.test.ts` game over cases) read `state.gameOver`, `corpse`, `construction` and `queue` fields as they are in this tree.
