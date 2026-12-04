# The 3D RTS view

RealmCraft and OutpostCraft (`packages/domain-rts`) have two map renderers. The three.js one in `src/render3d/` is the default. The Canvas2D one in `src/render/` is the fallback when the browser has no WebGL, and the mode the older e2e specs run in. Both read the same `EngineView` and never touch the simulation (`src/sim/**`).

## How it is organised

`Rts3dRenderer` owns the `THREE.WebGLRenderer`, the scene, a perspective camera (pitch 52 degrees, fov 32, north up) and a stack of layers. Each frame it moves the camera, builds a `Frame3d` and calls every layer's `update`, then renders. A layer that throws is logged once and skipped; the others keep drawing. Coordinates and the layer contract are in `src/render3d/frame.ts`: world units are tiles, X = tile x, Z = tile y (south), Y = height.

| Layer (factory) | Files | Draws |
|---|---|---|
| terrain, `createTerrainLayer` | `terrain3d*.ts` | height field in 16x16-tile chunks with vertex colours and detail texture, water, instanced trees and props, the apron around the map. Installs the ground sampler `ctx.height.at(x, y)`. |
| entities, `createEntityLayer` | `entities3d*.ts` | units and buildings as lit upright sprites from the existing sprite pipeline (atlas pages, instanced), blob shadows, foundations, construction stages. Provides `pickables()` for picking. |
| overlays, `createOverlayLayer` | `overlays3d*.ts` | selection rings, health bars, hover, rally flags, placement ghost, pings, shots, hit sparks and death puffs. |
| fog + light, `createFogLayer` | `fog3d*.ts`, `lighting3d.ts` | fog of war sheets over the ground, the sun and hemisphere lights, haze, `scene.background`, shadows. |

Other files: `camera3d.ts` (pure projection, ground picking, clamp, zoom and pan maths), `RtsView3d.tsx` (React view, input, map controls, minimap hook-up), `rendererApi.ts` (shared renderer type, the view-mode store).

Colours always come from `RtsTokens` (`node scripts/check-colors.mjs` enforces it). Reduced motion stops water, sway and fog drift.

## The mode switch

- Saved choice: `localStorage['dc:rts-view']` = `'3d'` or `'2d'`. The default (nothing saved) is 3D and is not written.
- `?view=2d` or `?view=3d` in the URL wins over the saved choice and is not saved.
- A "2D" / "3D" button (`data-testid="rts-view-toggle"`) sits in the map controls and shows the mode it switches to. Pressing it saves the choice.
- No WebGL (context creation returns null): the game runs in 2D, the toggle is not shown, and nothing is saved. A 3D context that is lost and does not come back falls back to 2D after 2.5 s.
- `data-renderer` on the battlefield root (`data-testid="rts-battlefield"`) is `rts-webgl` (3D) or `rts-canvas` (2D).

## How to test it

All commands run from the repository root.

```
pnpm typecheck && pnpm check:imports && node scripts/check-colors.mjs
TMPDIR=$PWD/.tmp npx vitest run packages/domain-rts/src/render3d packages/domain-rts/src/render
```

Unit tests cover the maths and the layers against a fake engine (WebGL does not exist in vitest). For the real thing, Playwright runs Chromium with software WebGL (`--use-angle=swiftshader`, set in `playwright.config.ts`), so expect 5 to 15 frames per second.

- The suite's default storage state pins `dc:rts-view` to `2d`. Every older RTS spec aims with the 2D pixel maths of `worldPx` (32 px per tile) and so runs the 2D renderer. A spec that builds its own storage state uses `rtsStorage()` from `e2e/user-helpers.ts`.
- `e2e/rts-3d.spec.ts`: the default 3D mode with real pointer and keyboard input, for both rulesets (select, box-select, move, build through the Build menu, minimap, wheel zoom, pan buttons, toggle, `?view=`), and the forced no-WebGL fallback.
- `e2e/a11y-rts-3d.spec.ts`: axe on the RTS screens with the 3D map on screen, both rulesets and themes.
- `e2e/perf-rts-3d.spec.ts`: frame time, draw calls and triangles with 400 units on a 128x128 map, next to 2D. Run alone: `PERF=1 npx playwright test e2e/perf-rts-3d.spec.ts --workers=1`. Numbers go to `.crew/evidence/perf-rts3d.json`.
- Aiming in 3D: `worldPx3d(page, [x, y])` in `e2e/user-helpers.ts` projects a world point (tiles) to page pixels through the read-only hook `root.__rts3d.toViewport(x, y)`. `pxToWorld3d` is the inverse, `glInfo3d` reads draw calls and triangles of the last frame. In 2D keep using `worldPx`.
- To run against a server that other people are editing, use a dev server with HMR and the file watcher off (a hot update reloads the page under a test).

## Known limits

- Performance is only measured on software WebGL. Real GPU frame rates are unverified.
- No live unit position probe exists: `window.__dc.state()` holds the journal snapshot, written once a game minute. Specs check that units arrived by box-selecting around the target.
- The camera clamp assumes flat ground; relief is ignored.
- Art packs: the 3D entity layer uses the same art pack lookups as 2D, but pack art has only been checked with the placeholder art.
- A browser with WebGL but a very slow GPU gets the 3D view; nothing switches it to 2D automatically except a lost context. The toggle is the way out.
