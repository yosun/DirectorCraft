# Placement: which unit each call takes (H2-R4-1, G-RTS-144)

Paths are under `.`.

## The three steps the surface runs

`packages/surface/src/DirectorSurface.tsx` (`worldAt`, `judge`, `place`) turns a pointer position into a verdict like this:

| Step | Call | Input unit | Output unit |
| --- | --- | --- | --- |
| 1 | `contract.toWorld(p)` | viewport px (CSS px, origin top-left of the map box) | world **tiles**, floats (tile `i` spans `i` to `i+1`) |
| 2 | `contract.snap(world, { archetypeId })` | world tiles | the footprint **origin tile** (integers, tiles; x, y are the top-left tile of the footprint) |
| 3 | `contract.previewPlacement(origin, archetypeId, params, view)` and `placement.toCommand(origin, ...)` | the footprint origin tile from step 2 | verdict / command (`args.tx`, `args.ty` are that tile) |

So `previewPlacement` and `toCommand` get a **world point already snapped**, not a viewport point. A renderer that wants the pointer
position keeps it itself (the surface also passes `placement.point` in viewport px to the renderer component for drawing the ghost).

## What was wrong

`RtsView.tsx` wired `contract.previewPlacement` to `renderer.previewPlacement(point, archetypeId)`, which expects a viewport point and
converts it with `screenToWorld` again. With the camera at `{ x: 15.28, y: 12.5, zoom: 1 }` the snapped origin (for example `14, 12`) was read as
pixel (14, 12), the top-left corner of the box, so every hover judged a tile near the camera's corner, most often "That spot is off the map." or
"You have not explored that ground yet." The ghost was drawn from the pointer (viewport) so it looked right; only the verdict was wrong. The
domain's own `placement.preview` and `toCommand` already took the snapped origin (`Math.round`), so the command was right once a click got through.

## The contract now (domain-rts)

| Function | Takes | File |
| --- | --- | --- |
| `RtsRenderer.toWorld` | viewport px | `render/renderer.ts` |
| `RtsRenderer.snap` | world tiles | `render/renderer.ts` |
| `RtsRenderer.previewOrigin` (used by `contract.previewPlacement`) | footprint origin tile, world tiles | `render/renderer.ts` |
| `RtsRenderer.previewPlacement` / `placementAt` | viewport px (kept for the renderer's own ghost and for callers that only have the pointer) | `render/renderer.ts` |
| `evaluatePlacement` | footprint origin tile | `render/placement.ts` |
| archetype `placement.preview` / `toCommand` | footprint origin tile | `capabilities.ts` |

Regression test: `packages/domain-rts/src/render/placementContract.test.ts` runs `toWorld`, `snap`, `previewPlacement` in the surface's order for both
rulesets and fails against the old wiring.

## Note for the surface owner

The core `RendererContract.previewPlacement` comment says "Placement preview under the pointer"; with `toWorld`/`snap` present the point is
the snapped world point. See `docs/work-log/surface-requests-f1.md` (F1-S-1) for a wording fix. No behaviour change is needed in the surface.
