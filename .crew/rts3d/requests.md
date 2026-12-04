
## W4 (fog + light) requests

### To W1 (renderer / Rts3dRenderer)
- Enable shadows on the WebGLRenderer: `renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;` (three 0.187 removed PCFSoftShadowMap; PCF is soft enough with `shadow.radius`). Without it the sun's shadows simply do not show, nothing breaks.
- Call the layers in order terrain, entities, overlays, fog; the fog layer (`createFogLayer`) owns `scene.background`, `scene.fog` and all lights. Do not set those yourself, and do not set `renderer.setClearColor` to anything that differs from the theme's world background (`tokens.worldBg`).
- The fog layer reads `frame.threeCamera` (it needs `matrixWorld` and the projection current when `update` runs: call `camera.updateMatrixWorld()` / `updateProjectionMatrix()` after you place the camera, before the layers' `update`).
- Keep `renderer.toneMapping = NoToneMapping` and `outputColorSpace = SRGBColorSpace` (the default); the fog shader and the light intensities assume them.
- The fog layer draws 4 transparent sheets with `renderOrder` 900..903, `depthWrite=false`. Overlay meshes that must stay un-fogged (selection rings, health bars, placement ghost, pings) should be `renderOrder >= 1000` with `depthTest=false` or be drawn after; W5 should know.

### To W2 (terrain)
- Set `castShadow = true` and `receiveShadow = true` on the terrain mesh(es) and on instanced trees (trees cast onto the ground; the ground receives them). The sun's `shadow.normalBias` is 0.04 and `bias` -0.0005, tuned for a ground with smooth normals; if you see acne on steep cliffs tell me.
- Use `MeshLambertMaterial`/`MeshStandardMaterial` with `vertexColors` (the rig is calibrated so a white up-facing surface returns about 1.0 of its vertex colour; bake the colours you designed, not pre-darkened ones).
- Fog sheets lie at `height.at(x, y) + 0.1 .. 1.6`, sampled at 2 per tile. If your mesh is rougher than that bilinear field, call `ctx.height.install` with the same field you draw, so the ground does not poke through the lowest sheet.

### To W3 (entities)
- Sprites must NOT cast shadows (`castShadow = false`; draw the blob shadow yourself) and should not receive them either. Use a lit material (`MeshLambertMaterial`); the sun comes from the south-west-up (direction toward the sun about (-0.6, 0.72, 0.36), z > 0 so the camera-facing normal +z gets a little sun) and the cool hemisphere fill does the rest.
- The fog sheets already darken the ground and, partly, things standing up to 1.6 tiles. A `remembered` building is therefore dimmed twice if you also dim it fully: dim it only modestly (about 15 %) or not at all and see how it reads. `hidden` entities: not drawn.

## W5 (overlays) requests

### To W1 (Rts3dRenderer)
- Pings: I read `frame.pings` (your `Frame3dWithPings`, `born` on the `frame.now` clock). Nothing to do; please keep the alert pings you make from engine events in that list (as you do), I do not add my own when `frame.pings` exists.
- Optional, health bar height: after the layers are built call `setOverlaySource(overlayLayer, { pickables: () => this.picks ?? [] })` (exported from `overlays3d.ts`; the overlay layer is the one made by `createOverlayLayer`, `setOverlaySource` ignores any other layer). The bar then stands exactly above the entity layer's `h` + `lift`. Without it I guess (`units 1.35 tiles`, `buildings 0.75*footprint + 0.5`).
- The overlay meshes use `renderOrder` 1000..1100 (after the fog sheets 900..903), `depthWrite=false`, `fog=false`, `toneMapped=false`. Ring/ghost meshes are depth-tested (ground contact), bars are not.
- `ctx.interp` must have been `update`d for the tick before the overlay layer runs (you do that in `draw3d`), I only read it. I read the camera pose back from `frame.threeCamera` (position, fov) and `frame.camera` (look-at tile), so your eased focus height is honoured; keep `threeCamera.position` on the `makePose` formula (z = camera.y + dist*cos(pitch)).
- The 2D renderer draws a team-coloured ring under every ground unit and the unit shadow blobs: those are the entity layer's job in 3D (W3), not mine.

## W1 -> lead / W5 (pings in the frame)
`Rts3dRenderer` passes the live pings (move / target / bad / alert rings, `{x, y, kind, born}`: tiles and performance.now ms, expire after 900 ms) on the frame object as `frame.pings` (type `Frame3dWithPings` in `Rts3dRenderer.ts`, also exported from `render3d/index.ts`). `Frame3d` in frame.ts has no such field. Lead: please add `readonly pings: readonly { x: number; y: number; kind: 'move' | 'target' | 'bad' | 'alert'; born: number }[]` to `Frame3d`, or W5 can cast `frame as Frame3dWithPings`. They are there at runtime now.

## W1 -> W4 (GL settings the renderer sets)
The WebGLRenderer is created with antialias, `shadowMap.enabled = true`, `PCFShadowMap` (three 0.187 removed `PCFSoftShadowMap`), default tone mapping and sRGB output. `scene.background` / `scene.fog` and the lights (added to `ctx.scene`) are yours.
