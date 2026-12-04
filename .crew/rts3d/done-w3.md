# W3 entities: done

## Built
`createEntityLayer` (LayerFactory) draws units, buildings, resource nodes, corpses and remembered buildings as lit, upright billboards from the existing sprite pipeline.
- Art: `spriteSpec` + `placeholderArt` (same one-pixel outline as 2D) or the art pack via `ctx.art` / `ctx.recolour`, team colours, 8 facings (mirroring is a u-flip in the instance, so sw/w/nw share the se/e/ne picture), move/attack/harvest/die frames, construction stages, rubble.
- Atlas: pictures are painted once into 2048 px pages (4 max, shelf packed, 4 px gutters, mipmapped). One instanced draw call per page, one for shadows, one for building plinths. 400 units = about 3 to 4 draw calls.
- Stand: on `ctx.height.at`, air units +0.9 tile with a small bob (none when reduced motion), positions from `ctx.interp.pos(rec, alpha)`. Billboards lean back by 0.85 x camera pitch (faces the camera nearly squarely, keeps 2D proportions); the margin of the art below the feet is folded flat onto the ground; every sprite is pushed 0.35 tile toward the camera in view space so rising ground behind it does not cut it.
- Lighting: ShaderMaterial. `LightRig` reads the ambient/hemisphere/directional lights W4 put in the scene (rescans every 45 frames) and applies three's Lambert convention (colour/PI x irradiance) with a half-wrapped sun term, so sprites and terrain share the same numbers. No lights in the scene = plain colours. Fog is supported (`fog: true`).
- Shadows: instanced soft blobs draped on the ground (slope from 4 height samples), thrown away from the sun the lights report (stretched by body height); soft box for buildings and nodes; smaller and fainter for fliers; none for corpses/remembered buildings.
- Plinth: stone slab under each building (highest footprint corner + 0.05, sunk 0.3 below the lowest), lit with its own normals.
- Fog rules as 2D: `hidden` not drawn; remembered building drawn from `seenBuildings` (engine's seen list, ghost entity), dimmed (tint 0.6/0.64/0.74), no shadow, not pickable; remembered resource drawn live; corpses fade by ordered-dither discard (keeps depth, no sorting); nodes shrink as they deplete (0.6..1).
- `pickables()`: reused objects, only drawn (frustum-culled-in) things. `key` is `entityKey(e)` (`u12`, `b3`, `r7`), NOT `String(id)` as frame.ts's comment says (W1's picking compares with `entityKey`). Units: w/h = tight art body box of the role (same box 2D hits), h from the feet up; `lift` = air lift. Footprints: w=fw, h=fh (node: scaled by depletion), wx/wy footprint centre.
- Per tick (10 Hz) the layer rebuilds a record list (spriteSpec, atlas lookup, sizes); per frame it only moves records. Paint budget 96 new pictures per frame; the rest pop in on the next frame.

## Files (all under packages/domain-rts/src/render3d)
entities3d.ts (layer; also `createEntityLayerImpl` with `stats()` and `group`), entities3d-math.ts (pure maths), entities3d-atlas.ts, entities3d-paint.ts, entities3d-batch.ts, entities3d-shaders.ts (materials, LightRig), entities3d.test.ts.

## Tested
- 31 vitest tests in entities3d.test.ts (billboard sizing, basis, keys/uv/mirror, packer, atlas eviction, pick boxes, shadow shapes, LightRig with real three lights, the whole layer on a real engine with fake canvases: draw calls, pickables, terrain height, fog hiding, mirror, interpolation, corpse fade, culling, 400 units < 25 ms/frame in node, dispose). Whole render + render3d suites: 22 files, 281 tests pass. `pnpm typecheck` (includes import check) and `check-colors` pass.
- Real browser (swiftshader) screenshots in RealmCraft and OutpostCraft, default and zoomed in, with and without W4's fog: units crisp, upright, standing on the ground, readable team stripes, soft shadows, building on a stone slab, nodes with a contact shadow. Screenshots in .tmp/vis-w3/ (RealmCraft-zoom.png, OutpostCraft-zoom.png).

## Found and fixed on the way
`THREE.UniformsUtils.merge` clones Colors and Textures: the first version's shadow colour was white and the atlas texture a clone that never got updates. Live objects are put back after merge.

## Not done / known
- Real-GPU frame time and 400 units in the browser were NOT measured (only node timing of the layer's CPU part). Swiftshader only.
- Seen only the start of a game (4 workers, one hall, two nodes): not seen in a browser: air units, construction stages, corpses, remembered-building dimming, art pack art. Those paths are covered by unit tests and by reading, not by screenshots.
- Sprites are one-sided alpha-tested (hard edge, relies on the dark outline); no MSAA alpha-to-coverage. Sprites do not receive W4's shadow map.
- New sprites cost a whole-page texture upload (up to 16 MB): a small hitch the first time a new facing/frame/team appears.
- Picking note for W1: the quad leans back by `BILLBOARD_TILT` x pitch (exported from entities3d-math.ts); Pickable w/h describe the upright body, which is close enough (cos(pitch - tilt) > 0.98).
- Footprint billboard stands 0.28 tile inside the footprint's front edge; the plinth top can show to the sides of art narrower than the footprint.
- Atlas wipes the least-recently-used page when 4 pages are full (not exercised in the browser).
- Plinth/shadow colours and the dim tint are first guesses; W4/lead may want to tune them.

# Polish wave (W3)

## Before / after
- **Plinth.** Before: a lit 3D slab under every building, which read as a grey parallelogram glitch (lead's screenshots). After: the slab is gone. A building stands on a flat foundation decal: the footprint's size (+0.08), the ground colour darkened (`shade(mix(ground, bg, .25), -.3)`), 62% opaque, soft-but-defined edge (super-ellipse exponent 6, edge from 0.78 of the radius), draped on the terrain slope, drawn under the shadow, plus the contact shadow. Sprites now stand on `ctx.height.at` at the front edge, no raised slab. Remembered buildings get a fainter foundation and no shadow.
- **Edges.** Before: `discard` below alpha 0.5 (hard, stair-stepped) and trilinear mip blur. After: `alphaToCoverage` material with coverage from the alpha edge (`(a-0.5)/fwidth(a)+0.5`, same as three's own alpha-to-coverage), so edges are anti-aliased with the renderer's MSAA and a clean cut without it; mip LOD bias -0.6 so sprites are sharper at zoom 1 and 2; 4 px transparent gutters between atlas cells (unchanged) keep mip levels from bleeding. Corpse fade now rides on the same coverage (smooth, replaces the visible 4x4 screen-door pattern; without MSAA it cuts at half opacity).
- **Remembered buildings.** Dim was 0.6/0.64/0.74, which the fog sheets then darkened a second time; now a modest 0.86/0.89/0.96 (W4's request).
- Shadows: softness is a per-instance value (`iB.w`), used for the crisper foundation edge.

## Looked at (real browser, swiftshader, a staging harness that builds a real engine + `Rts3dRenderer` in the dev page, 1280x720)
RealmCraft (Skeleton Crew) before and after, OutpostCraft (Neutral) after, zoom 1 and 2: a 48-unit crowd of two teams (workers, melee, ranged, casters, siege, all 8 facings, tightly packed at 0.8 tile spacing), 4 air units over a hall, a fading corpse, a building under construction (scaffold stage), a completed hall, an enemy tower, a mined-out node. Screenshots: `.tmp/vis-w3p-before/`, `.tmp/vis-w3p-after/`.
- Crowd: no z-fighting or flicker between overlapping sprites (depth is real, sprites sorted by the depth buffer), air units sit above ground units with their own smaller shadow, each unit keeps its outline so the crowd still reads as separate units. Shadows under a dense crowd merge into one darker patch (expected, fine).
- Edges are crisp at zoom 1 and 2; no halos around sprites on bright grass or on the pale Neutral sci-fi ground; no bleeding between atlas cells seen.
- Construction stage and the faded corpse look right; the foundation reads as a faint darkened patch under the building rather than a slab.
- Remembered buildings: not staged in the browser (needs fog memory over time); covered by a unit test (drawn from the seen list, dimmed, foundation but no shadow, not pickable).

## Checks
`pnpm typecheck` (only failure: W5's scratch `apps/host/src/zz-w5.ts` import-rule violations), `check-colors` clean, `entities3d.test.ts` 32/32. Full render + render3d run: 3 failures in `overlays3d.test.ts` (W5 mid-edit; they do not use the entity layer) and two 2D tests (`perf.test.ts`, `integration.test.ts`) that time out under machine load and pass when run alone. CPU: 400 units, 20 frames in node < 25 ms per frame (asserted in the test; real number is a fraction of that).

## Still not done
- No team-colour ring under units (W5's notes say the entity layer should; the art already carries team colour). Say so if you want it.
- Real GPU frame time not measured; first frame in swiftshader takes 10-25 s (shader compile + atlas upload), later frames 10-20 ms CPU.
