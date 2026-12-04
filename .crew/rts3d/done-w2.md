# W2 (terrain) done

## Built
`createTerrainLayer` (`src/render3d/terrain3d.ts`) draws the ground in three.js.
- Height field: 2 vertices per tile, tile data blended bilinearly at tile centres (plateaus flat on top, cliffs steep), plus noise. Heights per look: plain 0, `high` 0.5 x elevation, `cliff` 0.55 x elevation + 0.4 (about 1.5 for elevation 2), shallow -0.25, deep -0.75, chasm -0.9. Water surface at y = -0.06.
- Ground sampler installed in the layer factory (before the first frame): `ctx.height.at(x, y)` is bilinear over the vertex grid. **Over water it returns the water surface (-0.06), not the sea bed**, so ships and waders stand on the water. Over a chasm it returns the chasm floor (-0.9): air units there should add their lift on top of the real sampler, and W3 may want to clamp. Outside the map it is 0. `ctx.height.version` bumps only on first install and when a terrain edit changes heights.
- Chunks of 16 x 16 tiles (the 2D `CHUNK`). The checksum scan (`chunkChecksum`) runs once per engine tick; a changed chunk and its 8 neighbours rebuild. Builds are nearest-to-camera first with a 10 ms per frame budget (90 ms on the first frame).
- Vertex colours: terrain palette (`terrainColour`, tokens only), smooth blend between looks, dry-grass patches, sand on shores, rock with strata on steep ground, large and fine noise, baked ambient occlusion (foot of cliffs, forest edges, light rim on convex edges). Creep (overlay) is tinted ground with no height.
- Water: one transparent mesh per chunk that has water (4 vertices per tile), colour and opacity from depth, animated waves (normals), glints and shoreline foam via `onBeforeCompile` on `MeshStandardMaterial`; `renderOrder -5`.
- Props, instanced per chunk: low-poly trees (about 3 per forest tile, sway), grass tufts (sway; few on non-grassy themes such as sci-fi), rocks (many at cliff bases), small flowers. Everything is hash-seeded, so the same map always grows the same props.
- Apron: the map border is extruded outward, sinking and fading to a dark edge colour (water continues), so the map does not end in a cut.
- Reduced motion: the shader clock stays at 0, so water, foam and sway stand still.
- Materials: `MeshLambertMaterial` (ground, props) and `MeshStandardMaterial` (water). Ground and trees cast shadows, ground, trees, tufts and rocks receive them (tufts and flowers do not receive them).

## Files
`terrain3d.ts` (GL layer), `terrain3d-field.ts` (height field, colours, chunk bookkeeping), `terrain3d-mesh.ts` (ground, water and apron buffers), `terrain3d-props.ts` (scatter), `terrain3d.test.ts` (23 tests).

## Tested
- Unit tests, 23: heights and sampler (plateau, bilinear exactness, edge, water standing height, determinism, region recompute), colour blend (no checker, smooth across borders, rock/sand, AO), buffers (counts, normals, winding), water, props, chunk bookkeeping, layer scene graph with a fake engine (installs sampler, builds all chunks, rebuilds only changed ones, dispose) and the apron. `pnpm typecheck`, `pnpm check:imports`, `node scripts/check-colors.mjs` pass. `vitest packages/domain-rts/src/render3d` and `src/render`: 280 tests pass.
- Screenshots seen (Playwright against my own server, 128-tile skirmish, 1280x720, swiftshader), RealmCraft and OutpostCraft: normal, fog hidden, zoomed in, zoomed out. Relief, cliffs, forests, lakes with foam, and the apron look right. The sci-fi map reads as grey cliffs and black chasms over green plating (the green comes from the theme's `ground` and `ok` tokens, the same as 2D).

## Not done or known rough
- Chasms are very dark by design. Water is dark blue in the Skeleton Crew theme, and its look depends on W4's light.
- Props are not aware of building footprints: a rock or tuft can sit under a building sprite (hidden by the sprite in practice).
- The apron looks slightly streaky when you scroll past the edge (stretched colours); it is dark and faded, but not beautiful.
- Not measured: performance on a real GPU (swiftshader only). A 128x128 map is about 64 chunks, 3 to 6 draw calls each, and up to about 12k trees.
- `lighting3d.ts` (W4) logged `Cannot set properties of null (setting 'near')` in one of my earlier runs (shadow camera null). It is gone in my latest run, but W4 should check it.
- Scratch spec `e2e/zz-w2.spec.ts` and the temporary window debug hook were removed.

## Polish wave (ground)

Before (lead's screenshots): ground was interpolated vertex colour only, dim grey-green and blurry. Small grey rocks sat scattered on open ground like dirt specks. Cliffs and shores did not stand out. Fantasy and sci-fi shared almost the same green.

After (seen in RealmCraft and OutpostCraft, Skeleton Crew theme at zoom 1, zoom 2 and a far pan; RealmCraft and OutpostCraft in the Neutral theme at zoom 1 and zoom 2, with fog hidden to judge the ground, plus one shot with fog):
- **Fine detail texture.** `terrain3d-detail.ts` paints a tileable 256 px RGBA texture (grass speckle and blades, grain, cracks, ripples). It is sampled twice at different scales and rotations, so it does not tile visibly. About 32 and 12 texels per tile, mip-mapped, anisotropy 8. The ground shader (`makeGroundMaterial` in `terrain3d.ts`) blends it by per-vertex look weights (`aDetail`: grass, grain, rock, sand). Sci-fi plating gets panel seams every 2 tiles plus per-panel brightness variation instead of grass speckle.
- **Palette.** Fantasy grass is a rich green (hue taken from the theme `ok` token, clamped; fixed saturation 0.46 and lightness 0.36), with yellow dry patches. Sci-fi ground is a pale steel-green regolith. Rock is a lighter warm brown in fantasy and cool slate blue in sci-fi, with strata. Water is a clearer cyan and deep blue, and foam is wider and brighter (foam depth 0.27, shore clear depth 0.07). Sand band on shores is stronger.
- **Relief.** Stronger baked crevices at cliff feet and a lit rim on convex edges. Slopes are shaded toward the sun direction in the vertex colours (so cliff faces are readable even in dim light).
- **Props.** Removed rocks on open ground. Rocks now come in clusters (boulder plus stones) at cliff feet and rarely at forest edges, sunk slightly into the ground. Every rock and tree has a soft contact shadow (`terrain-contact-shadows`, instanced flat discs with a radial alpha map). Flowers appear in meadow patches only (butter yellow, white, lilac). Tufts are bigger and lit from both sides (two windings instead of double-sided, so no black backs), and a little rarer.
- Tests: 29 in `terrain3d.test.ts` (new: detail texture determinism, range and seamless wrap; prop placement rules; sci-fi has panels). `pnpm typecheck`, `pnpm check:imports`, `check-colors.mjs` pass.

Not done or still rough:
- Sci-fi ground still reads a little teal under the cool sun (the lighting rig is W4's).
- Fantasy grass is saturated by design. Lowering `fromHsl(..., 0.46, 0.36)` in `makePalette` tones it down.
- Some `src/render` 2D tests (`integration.test.ts` and `perf.test.ts`) fail on 5 s timeouts and a 12 ms JS-time budget while the machine is loaded by the other workers. They pass when run alone earlier; I did not touch the 2D renderer.
- Remaining cost: the 'terrain3d' layer builds chunks at about 10 ms per frame, so a fresh 128-tile map takes a few seconds to fill in on swiftshader.
