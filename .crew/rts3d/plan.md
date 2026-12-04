# RTS 3D renderer (2.5D): shared plan

Repo: `<repo>` (pnpm monorepo, TypeScript, React, three 0.187 already installed for `packages/domain-rts`).
Goal: RealmCraft and OutpostCraft (package `packages/domain-rts`) are drawn today by a Canvas2D renderer (`src/render/renderer.ts`,
top-down, flat). The owner is unhappy: "it is not 2.5D/3D, it is just 2D", and wants a real graphics upgrade. We add a second
renderer, `src/render3d/`, that draws the same game with three.js: a lit, tilted perspective view of a real height-field
terrain, with upright sprite units and buildings standing on it, soft shadows, a proper fog of war, and overlays. It becomes the
default; the 2D renderer stays as the fallback (no WebGL) and as the mode the existing e2e specs keep exercising.

Deadline pressure: the hackathon (Kiroween) deadline is Dec 4 2026, 2 pm PT. Quality matters more than breadth: it must look good
and not break anything.

## Non-negotiables
- The simulation (`src/sim/**`) is NOT touched by this work. The renderer only reads `EngineView` (`src/render/engineView.ts`).
- No colour literals in source: colours come from `RtsTokens` (`src/render/tokens.ts`) and the helpers in `src/render/color.ts`
  (`mix`, `shade`, `toCss`, ...). `node scripts/check-colors.mjs` must pass.
- No `Math.random()` / `Date.now()` for anything that should be stable (use `hash2` from `src/render/color.ts`); timers never at import.
- Reduced motion (`ctx.reduced()`): no animation that carries no information (water shimmer, sway, fog drift stop).
- Accessibility and keyboard behaviour stay in the surface and RtsView DOM; do not remove `data-testid`s or ARIA of `RtsView.tsx`.
- Coordinates and the layer contract: read `src/render3d/frame.ts` first. It is the interface every layer is written against.
- `pnpm typecheck` (root) and `pnpm check:imports` must pass. Unit tests with vitest, run from the repo root:
  `TMPDIR=$PWD/.tmp npx vitest run packages/domain-rts/src/render3d`. three.js needs WebGL, which vitest does not have: put logic
  (projection, picking maths, height sampling, texture painting into a canvas-like) in pure functions you can test; keep the
  GL-touching part thin.
- Shared working tree. Commit ONLY your own paths (`git add <paths>`, never `git add -A`), message `feat(rts3d): ...`. Do not touch
  files owned by another worker (table below); if you need a change there, write it in `.crew/rts3d/requests.md` (append) and carry on.
  Never run `git stash`, `git reset`, `git checkout -- <file you do not own>`.
- Temp files under `$PWD/.tmp` (set `TMPDIR=$PWD/.tmp`), never `/tmp`. Run `df -h .` before installs and e2e.
- Do not run the root `pnpm e2e` or `pnpm build`, and do not write `apps/host/dist`. For a visual check start YOUR OWN dev server on
  your private port: write a small shell script file under `.tmp/` that runs
  `pnpm --filter @directorcraft/host exec vite --port <PORT> --strictPort --bypass-lock --host 127.0.0.1` with nohup, and run the
  script (the shell tool refuses a command line containing a port, a script file avoids that). Kill it when you finish. Then run
  Playwright with `BASE_URL=http://127.0.0.1:<PORT> PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers npx playwright test <spec> --workers=1`.
  The helper functions `openRts`, `startSkirmish`, `startLayout`, `worldPx`, `dragBoxWorld` are in `e2e/user-helpers.ts`. A visual
  scratch spec of your own goes in `e2e/zz-<yourname>.spec.ts` (delete it before you finish). Screenshots: `page.screenshot` into `.tmp/vis-<name>/`.
  Look at them (read the PNG file) and judge them like a designer would: is it beautiful, readable, is anything ugly or broken?
  The Playwright config already passes `--use-angle=swiftshader` so WebGL works headless (slow: about 5-15 fps, that is fine).
- Ports: W1 5401, W2 5402, W3 5403, W4 5404, W5 5405, W6 5406.
- When done write `.crew/rts3d/done-<name>.md`: what you built, files, what you tested (and how: unit counts, screenshots seen),
  what is NOT done or known ugly, anything the others must know. Be honest about what you only reasoned about and did not run.
- `kiro` session rules: no workflows, no sub-sub-agents, no long review loops. Make the change, test once, look once, report.

## Architecture
```
src/render3d/
  frame.ts          (owner: lead, DONE)  Layer3d / Layer3dContext / Frame3d / Pickable / HeightHolder interfaces. Read-only for workers.
  Rts3dRenderer.ts  (W1) same public surface as RtsRenderer (see below) + a WebGL canvas; builds the layers and calls them each frame.
  camera3d.ts       (W1) CameraState <-> THREE.PerspectiveCamera, ground picking maths, screen<->world, visible-area queries.
  RtsView3d.tsx     (W1) the React view: canvas, frame loop, input (copy the behaviours of render/RtsView.tsx), minimap hook-up.
  terrain3d.ts (+ terrain3d-*.ts)   (W2) createTerrainLayer
  entities3d.ts (+ entities3d-*.ts) (W3) createEntityLayer
  fog3d.ts (+ fog3d-*.ts, lighting3d.ts)  (W4) createFogLayer: fog of war, light rig, sky/clear colour, optional shadow/vignette
  overlays3d.ts (+ overlays3d-*.ts) (W5) createOverlayLayer
```
Reuse, do not copy, from `src/render/`: `Interpolator` (interp.ts), `SpriteCache`, `spriteSpec`, `slotOf`, `roleOf` (sprites.ts),
`placeholderArt.ts` (procedural sprite art), `terrain.ts` (`terrainLook`, `terrainColour`, palettes, tree drawing), `fog.ts`
(`computeFogMask`, `smoothMask`, `fogShroud`, `fogRim`, `FOG_*`), `placement.ts` (`evaluatePlacement`, `snapFootprintOrigin`),
`tokens.ts`, `color.ts`, `camera.ts` (`CameraState`, `CameraStore`, `clampCamera` ...), `minimap.ts`, `renderer.ts` (read it: it is the
reference for what is drawn, what the contract methods return, and the entity-key mapping to core ids).

Public surface `Rts3dRenderer` must offer (so `RtsMinimap`, `attachMinimapInput`, the surface contract and the tests can use it
like `RtsRenderer`): `engine`, `camera` (CameraStore), `viewport`, `tokens`, `bindCamera`, `subscribeCamera`, `setViewport`, `setTokens`,
`setCamera`, `addPing`, `activePings`, `hitTest`, `entitiesInRect`, `pick`, `toWorld`, `toViewport`, `locate`, `snap`, `placementAt`,
`previewPlacement`, `previewOrigin`, `dispose`, plus `draw3d(ui, nowMs)`. W1 may extract a shared interface type in a NEW file
(`src/render3d/rendererApi.ts`) and make `RtsMinimap` accept it; the minimal edit to `src/render/minimap.ts` is allowed for W1 only.

Mode selection (W1): a persisted view mode `'3d' | '2d'` (localStorage key `dc:rts-view`, default `'3d'`; `?view=2d` / `?view=3d`
in the URL overrides). Falls back to 2D when WebGL is unavailable (try creating the context; do not crash). A small "2D / 3D"
toggle button inside the existing map controls group (`data-rts-map-controls`) switches live. `data-renderer` on the root
element is `rts-canvas` (2D, as today) or `rts-webgl` (3D). `createRtsRenderer` in `src/render/RtsView.tsx` is where the kit is
built: W1 owns the edit that makes it return the right kit for the mode (keep its exported types working).

## Look targets (what "good" means here)
- Camera: perspective, about 50-55 degrees pitch, fov about 30-35, looking north. Zoom (0.5..3 in `CameraState`) moves the camera
  in/out. At zoom 1 and the map centre, one tile is roughly 32 CSS px wide so the old UI scale feels the same.
- Terrain: real relief. Tiles carry `TerrainDef.elevation` (see `ruleset`); high ground and cliffs rise, water sits lower with an
  animated, lit surface, forests are many small 3D trees (instanced), cliffs have faces with shading, roads/dirt blend. Smooth
  vertex-coloured ground (no visible tile checkerboard), subtle detail noise, ambient occlusion baked into vertex colours near cliffs.
- Light: one warm directional sun with a soft shadow on terrain and a shadow blob under every unit/building (cheap), cool ambient/
  hemisphere fill, gentle fog/haze in the distance matching the theme background so the map edge does not look cut.
- Units and buildings: upright billboards from the existing sprite pipeline (placeholder art or art pack), team colours intact,
  drawn lit/tinted by the world light, standing ON the terrain height, depth-sorted correctly against trees and each other,
  smooth tick interpolation. Buildings under construction show their construction stage like 2D does.
- Fog of war: dark, soft, organic. Never-seen ground near black with slow cloud mottle; remembered ground dim and cool; vision edge
  is a ragged soft boundary with a faint rim glow (the 2D `FogLayer` in `src/render/fog.ts` is the reference for the look; in 3D it
  should lie over the terrain as a texture/shader at ground level AND darken things standing in it). Units/buildings the engine
  says are `hidden` are not drawn at all; `remembered` buildings are drawn dimmed.
- Overlays: selection rings (own = select colour), health bars, hover highlight, rally flags, placement ghost over the terrain
  (valid/invalid tint, footprint grid), armed-target tile highlight, move/target/alert pings as expanding rings, projectiles with
  trails, hit sparks / death puffs from engine events (see `renderer.ts` `onEvent` and its `Effect` types).
- Performance: 400 units on a 128x128 map at an interactive frame rate on a real GPU: instanced meshes / merged geometry, no per-frame
  allocation in hot loops, frustum culling, one draw call per sprite sheet if you can.

## Ownership table
| worker | owns (create/edit freely) | reads only |
|---|---|---|
| W1 core | `Rts3dRenderer.ts`, `camera3d.ts`, `RtsView3d.tsx`, `rendererApi.ts`, tests for them, `src/render/RtsView.tsx` (kit selection), `src/render/minimap.ts` (accept the shared type), `src/index.ts` exports | everything |
| W2 terrain | `terrain3d*.ts` + tests | frame.ts, render/terrain.ts |
| W3 entities | `entities3d*.ts` + tests | frame.ts, render/sprites.ts, placeholderArt.ts |
| W4 fog+light | `fog3d*.ts`, `lighting3d.ts` + tests | frame.ts, render/fog.ts |
| W5 overlays | `overlays3d*.ts` + tests | frame.ts, render/renderer.ts |
| W6 (later) | `e2e/*3d*`, `e2e/user-helpers.ts`, `playwright.config.ts` storage state, docs | everything |

`createFogLayer` also receives the light rig duty: W4 creates the lights (sun + hemisphere), sets `scene.background`/`scene.fog`
and exposes shading through three standard lights, so W3's sprite material must be a `MeshLambertMaterial`/`MeshStandardMaterial`
(or a ShaderMaterial that reads `scene` lights) so it is lit by them. W3 and W4: agree through `frame.ts` only; do not import each other.

## Milestones
1. W1 lands the SKELETON first (target: commit within ~20 minutes of starting): `Rts3dRenderer` with WebGL canvas, camera, the layer
   stack calling the four stub factories, the 2D/3D toggle and WebGL fallback, `RtsView3d`. Commit message starts `feat(rts3d): skeleton`.
   The other workers write pure logic and unit tests until then (`git log --oneline | head` to see it), then switch to looking at real
   screenshots in the running game.
2. Each layer worker lands its first working version and commits; iterate on looks.
3. W1 finishes picking/box-select/placement/minimap exactness and the camera clamp.
4. Lead integrates, W6 runs the e2e/perf gates, final look review.

## Checks every worker runs before reporting done
`pnpm typecheck`, `pnpm check:imports`, `node scripts/check-colors.mjs`, vitest for `packages/domain-rts/src/render3d` and
`packages/domain-rts/src/render` (the 2D tests must stay green), plus one Playwright screenshot pass of your layer in the running game.
