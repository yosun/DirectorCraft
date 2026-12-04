# W4 done: fog of war, light rig, atmosphere

## Built
- `src/render3d/lighting3d.ts`: `lightParams(tokens, style)` (pure) and `createLightRig`.
  - Warm gold sun (fantasy, hue taken from `tokens.warn`) or cool white-blue sun plus a faint cool rim light (sci-fi); cool hemisphere fill; the sun casts a 2048 PCF shadow over the visible ground (box follows the camera footprint, radius stepped, snapped to shadow texels so shadows do not crawl); intensities are scaled so a white up-facing surface returns about 1.0 (`EXPOSURE`), dusk factor from the theme's background luminance.
  - `scene.background` = `tokens.worldBg`; `scene.fog` (haze) = background plus a breath of sun colour, near/far from the camera footprint (`hazeRange`).
- `src/render3d/fog3d-paint.ts`: `FogPainter`, the 2D `FogLayer` paint (blurred mask, smooth blend, ragged edge noise, plateaus, rim glow) writing straight into an RGBA byte array (no canvas); `buildMottle` (tiling noise).
- `src/render3d/fog3d-mask.ts`: `FogMaskState` (computeFogMask/smoothMask per tick, snap on first frame / reduced / new map), `repaintDue` (30 Hz throttle).
- `src/render3d/fog3d-shader.ts`: fog sheet shader: samples the painted texture, animated two-octave mottle on unexplored ground (still when `ctx.reduced()`), melts the map rim and the terrain apron into the background colour.
- `src/render3d/fog3d.ts`: `createFogLayer`. Six stacked sheets draped on `ctx.height` at +0.1 .. +3.1 tiles (the "curtain": ground gets all of them, a tree or cliff gets the ones below its top), reaching 16 tiles beyond the map so W2's apron is fogged too. Re-drapes when `height.version` changes. Reacts to theme token changes (lights, colours, texture).
- Requests for W1/W2/W3/W5 are in `.crew/rts3d/requests.md` (W1 had already enabled shadows with PCFShadowMap; W2 already sets cast/receive).

## Tested
- `fog3d.test.ts`: 29 unit tests (light params both styles and both themes, exposure, footprint, shadow radius steps, texel snapping, haze range, painter output (clear/dim/opaque, ragged edge, rim tint, determinism), mottle tiling, repaint throttle, mask state fade/snap/spectator/size change, sheet alpha stacking, edge melt, geometry draping, `createFogLayer` scene contents, rim light only in sci-fi, theme change repaint, reduced-motion mottle, re-drape on height install).
- Playwright screenshots in the real game on my own server (port 5404), 128x128 map, RealmCraft and OutpostCraft, Skeleton Crew and Neutral, at start and zoomed: looked at all four. Also looked at the same view with the fog sheets hidden and with shadows off to check what each layer contributes.
- `pnpm typecheck`, `pnpm check:imports`, `node scripts/check-colors.mjs` pass; vitest `render3d` + `render` pass (two failures seen once in a full parallel run (terrain scene-graph test, 2D integration test) passed when rerun alone; they are not in my files).

## What I saw
- Dark soft cloud edge, mottled unexplored ground, remembered/visible split, no cut at the map edge (the first version left the terrain apron unfogged as a bright green wedge in the dark theme; fixed by extending the sheets). Tree shadows are soft, no acne seen.
- Dark theme looks as designed. Neutral (light) theme: the unexplored ground is a navy-black and the map rim fades to white through a grey band; readable but the grey band at the far edge is a bit murky.

## Not done / known rough
- I did not see the "remembered" (explored, not visible) ground or a remembered building in a screenshot (the game start only has unexplored and visible); that path is covered by unit tests and the same painter as 2D, but not looked at live.
- Six transparent full-screen sheets cost fill rate; on swiftshader it was fine, on a real GPU it should be, but I did not measure frames. If it is slow, cut `SHEET_LIFTS` in `fog3d.ts` to 3-4 entries.
- Things taller than 3.1 tiles standing in fog (big cliffs) can still show their tops.
- A `remembered` building is darkened by the sheets already; W3 should dim it only modestly (noted in requests).
- The edge melt blends toward `tokens.worldBg`; in the light theme this makes the fogged map rim pale. Tunable in `EDGE_OUTER` / `edgeWidth` in `fog3d-shader.ts`.

---

# Polish wave (lead's brief: "fog is brown/yellow stains, scene dim")

## Before (lead's screenshots `.tmp/vis-lead/*-1-moved.png`)
Brown/olive mottle with a golden rim over the unexplored ground, a 3-tile-wide fuzzy vision edge, a dim low-contrast scene.

## Changed
- **Shroud and rim colours** (`fog3d-paint.ts`: `fogShroud3d`, `fogRim3d`): near-black cool navy shroud (hue 226, from the colour helpers, nudged by the theme's `bg`), a cool blue rim (hue 208 with 12 % of the accent). The 2D `fogShroud`/`fogRim` are no longer used in 3D.
- **Mottle**: contrast cut from 0.9 to 0.4, tint 0.22 to 0.1 of the rim (cool): slow low-contrast wisps only.
- **Vision edge**: painter now blurs the tile mask 5 passes (round contour), then `tighten()` narrows each slope to about half (about 1.5 tiles), plateaus exact; edge noise is low-frequency only (cells 2.6 and 1.5 tiles) and weaker (0.22 instead of 0.6); rim glow 0.3 of the way to the rim colour, alpha add 0.05.
- **Remembered ground**: still alpha 140/255 (about 55 % dark) over the cool shroud, so it reads dim and cool.
- **Stair-stepped edge fix**: the stacked sheets are shifted up the screen by perspective, so their copies of the edge made stairs. Higher sheets now sample the fog texture with a mip bias (`SHEET_BIAS` 0 / 1.6 / 2.2 / 2.8 / 3.3: the ground sheet stays crisp, the curtain is soft). Texture uses mipmaps.
- **Light**: `EXPOSURE` 1.04 to 1.32, sun share 0.66, dusk factor 0.04: a lit grass tile is bright. Haze far distance 1.55 to 2.1 times the far edge: subtle, still hides the map edge.
- **Cost**: 5 sheets instead of 6, `SUBDIV` 1 (about 25k vertices per sheet instead of 100k), `discard` for clear fragments, mottle only sampled on unexplored ground.

## Looked at (own server, port 5404, real browser, swiftshader, machine load average 60 to 500 from the other workers)
RealmCraft and OutpostCraft, Skeleton Crew and Neutral, zoom 1 and 2. For RealmCraft/Skeleton Crew I also walked the four serfs 15 tiles east and back (4x speed): the strip they walked stays dim (remembered ground) and the second tent they passed is a remembered building drawn dim; both read well against the lit ground and the navy unexplored area.

## After
Clean near-black navy shroud, soft cool boundary, nothing brown or yellow, in both rulesets and both themes. The green fantasy ground and the pale sci-fi panel ground both read bright and saturated through the new exposure.

## Known rough
- A faint stair pattern is still visible along the vision edge in some places at zoom 1 (the tile-level vision circle plus the shifted soft sheets); it is soft now, not hard.
- Neutral (light) theme: the map rim melts from navy to the white world background through a grey gradient at the top-left; readable, but if you want it cleaner, shorten `EDGE_OUTER` in `fog3d-shader.ts`.
- Frame cost of the sheets was not measurable: the machine was far too loaded for a frame-rate A/B (readings of 0.4 to 3 fps both ways). On a real GPU it should be fine; if not, drop to 3 sheets (`SHEET_LIFTS`, `SHEET_BIAS`).
- Tests: `fog3d.test.ts` 31 pass. `pnpm typecheck`, `check:imports`, `check-colors` clean; render3d and render suites green (2D integration and perf tests time out under heavy machine load in a parallel run, pass alone).
