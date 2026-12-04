# Design: the 3D RTS view

## Layer stack

```
packages/domain-rts/src/render3d/
  frame.ts             interfaces every layer is written against: Layer3d, Layer3dContext, Frame3d, Pickable, HeightHolder
  Rts3dRenderer.ts     owns THREE.WebGLRenderer, scene, camera and the layer stack; same public surface as the 2D RtsRenderer
  camera3d.ts          pure maths: CameraState <-> perspective camera, ground picking, clamp, zoom, pan
  RtsView3d.tsx        React view: canvas, frame loop, input, map controls, minimap hook-up
  rendererApi.ts       the shared renderer type and the view-mode store
  terrain3d*.ts        height field in 16x16-tile chunks, water, instanced trees and props, apron
  entities3d*.ts       lit upright sprites from atlas pages, instanced, blob shadows, foundations, pickables()
  fog3d*.ts, lighting3d.ts   fog sheets over the ground, sun and hemisphere lights, haze, scene.background, shadows
  overlays3d*.ts       rings, bars, orders, rally flags, placement ghost, pings, shots, effects
```

Each layer is a factory (`createTerrainLayer`, `createEntityLayer`, `createFogLayer`, `createOverlayLayer`). Layers agree through `frame.ts` only and never import each other. `createFogLayer` also owns the light rig, so the entity sprite material is a lit material that reads the scene lights.

## Reuse, not copy

The 3D renderer reuses from `src/render/`: `Interpolator`, `SpriteCache`, `spriteSpec`, `slotOf`, `roleOf`, `placeholderArt`, `terrain` (palettes and tree drawing), `fog` (mask, smoothing, shroud, rim), `placement` (`evaluatePlacement`, `snapFootprintOrigin`), `tokens`, `color`, `camera` and `minimap`. The 2D `renderer.ts` is the reference for what is drawn and what the contract methods return.

## Testing split

three.js needs WebGL and vitest has none. Logic (projection, picking, height sampling, texture painting into a canvas-like) lives in pure functions with unit tests. The GL-touching part stays thin. Real checks run in Playwright with `--use-angle=swiftshader`.

- `e2e/rts-3d.spec.ts`: default 3D mode with real pointer and keyboard input for both rulesets, plus the forced no-WebGL fallback.
- `e2e/a11y-rts-3d.spec.ts`: axe on the RTS screens with the 3D map on screen, both themes.
- `e2e/perf-rts-3d.spec.ts`: frame time, draw calls and triangles with 400 units on 128 by 128, next to 2D. Run alone with `PERF=1`.
- Aiming helpers `worldPx3d`, `pxToWorld3d`, `glInfo3d` in `e2e/user-helpers.ts` read the hook `root.__rts3d`. The hook only reads.

## Ownership during the build

Five workers ran in parallel on disjoint files, one shared tree, a private dev-server port each. W1 core (renderer, camera, view, mode switch), W2 terrain, W3 entities, W4 fog and light, W5 overlays. W6 gates (e2e, perf, a11y, docs) ran last. A lead integrated, then ran two polish passes with screenshots read as a designer would. See `.kiro/steering/agent-workflow.md`.
