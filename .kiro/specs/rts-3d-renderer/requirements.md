# Requirements: the 3D RTS view

Provenance: adapted on 2026-12-03 from the shared plan the five renderer workers were briefed with (local `.crew/rts3d/plan.md`) and `docs/rts-3d.md`. The owner's trigger on 2026-12-02: the RTS "is not 2.5D/3D, it is just 2D". The deadline was Kiroween 2026, 2026-12-04 2:00 pm PT, so quality counted for more than breadth.

## Glossary

- **Layer**: one of terrain, entities, fog and light, overlays. Each is a factory that draws into a shared `Frame3d` (`packages/domain-rts/src/render3d/frame.ts`).
- **EngineView**: the read-only view of the sim that every renderer draws from.

## Requirements

### R1. A second renderer, the first one stays

1. THE SYSTEM SHALL draw RealmCraft and OutpostCraft with a three.js renderer in `src/render3d/` and make it the default.
2. THE SYSTEM SHALL keep the Canvas2D renderer in `src/render/` as the fallback and as the mode the older e2e specs aim at.
3. WHEN WebGL context creation returns null, THE SYSTEM SHALL run the game in 2D, hide the 2D/3D toggle and save nothing. WHEN a 3D context is lost and does not return within 2.5 s, THE SYSTEM SHALL fall back to 2D.
4. THE SYSTEM SHALL persist the choice in `localStorage['dc:rts-view']`. `?view=2d` or `?view=3d` SHALL win over the saved choice and SHALL NOT be saved.
5. `data-renderer` on the battlefield root SHALL be `rts-webgl` in 3D and `rts-canvas` in 2D.

### R2. The simulation is not touched

1. THE SYSTEM SHALL read `EngineView` only. No file in `src/sim/**` changes for this work.
2. THE SYSTEM SHALL use no `Math.random()` and no `Date.now()` for anything that must be stable. Stable noise uses `hash2`. No timer starts at import.

### R3. What it looks like

1. **Camera.** Perspective, about 52 degrees of pitch, field of view about 32, north up. At zoom 1 at the map centre one tile is about 32 CSS px wide, so the old UI scale holds. The view SHALL stay on the map at every zoom.
2. **Terrain.** Real relief from `TerrainDef.elevation`: high ground and cliffs, lower animated water, instanced trees, smooth vertex-coloured ground with no tile checkerboard, detail noise, baked ambient occlusion near cliffs.
3. **Light.** One warm directional sun with a soft shadow on terrain, a blob shadow under every unit and building, a cool hemisphere fill, and haze that matches the theme background so the map edge is not cut.
4. **Units and buildings.** Upright sprites from the existing sprite pipeline, team colours intact, lit by the world light, standing on the terrain height, depth-sorted against trees, with smooth tick interpolation and construction stages.
5. **Fog of war.** Dark and soft. Never-seen ground is near black with a slow cloud mottle. Remembered ground is dim and cool. The vision edge is ragged and soft with a faint rim. Hidden entities are not drawn. Remembered buildings are drawn dimmed.
6. **Overlays.** Selection rings, health bars, hover, rally flags, a placement ghost that is the real building, move and alert pings, projectiles with trails, hit sparks and death puffs.

### R4. Colour, motion and accessibility

1. THE SYSTEM SHALL take every colour from `RtsTokens` through `color.ts`. `node scripts/check-colors.mjs` SHALL pass.
2. WHEN reduced motion is on, THE SYSTEM SHALL stop water shimmer, sway and fog drift.
3. THE SYSTEM SHALL keep the DOM, ARIA and `data-testid` of the existing RTS view. Keyboard control and the entity list stay in the surface.

### R5. Performance

1. THE SYSTEM SHALL draw 400 units on a 128 by 128 map at an interactive frame rate on a real GPU, using instanced meshes, merged geometry, no per-frame allocation in hot loops, and frustum culling.
2. THE SYSTEM SHALL measure and report frame time, draw calls and triangles. Numbers from software WebGL SHALL be labelled as such.

### R6. Honest limits

1. Real-GPU frame rates are unverified. Software WebGL gives 5 to 15 fps in the e2e runs.
2. The camera clamp assumes flat ground.
3. Art packs have only been checked with the placeholder art.
4. There is no live unit position probe. Specs check arrival by box-selecting around the target.
