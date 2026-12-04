# RTS 3D: polish wave brief (lead's art direction)

The lead integrated all layers and looked at the running game in a real browser (screenshots:
`.tmp/vis-lead/RealmCraft-0-start.png`, `RealmCraft-1-moved.png`, `OutpostCraft-0-start.png`, `OutpostCraft-1-moved.png`; read them as images).
Everything works and nothing throws, but the picture is NOT good enough. The owner asked for "a graphics upgrade" and was unhappy with the
flat 2D look. A reviewer would call the current 3D "murky, dim, blurry, dirty brown-green blob". Target: crisp, saturated, readable, like
Warcraft III or StarCraft II seen from the RTS camera: bright clean ground with fine texture, clear cliffs and water, a dark clean fog of war.

## Critique by area (fix the part you own, nothing else)
**Ground (W2 terrain).**
- The ground colour is blurry: it is interpolated vertex colour with almost no fine detail. Add fine ground texture: a procedural detail
  texture or shader sampled at >= 8 texels per tile (grass blade speckle, dirt grain, rock cracks, road wear, sand ripples for sci-fi), blended by
  the terrain look weights, plus slow large-scale tint variation. It must not look tiled or checkered.
- Palette is dim and grey-green. Make grass richly green (fantasy) and the sci-fi ground a clean pale regolith/steel-green with panel hints,
  lighter and more saturated; keep theme tokens as the source (derive with `mix`/`shade`), no colour literals.
- The small grey "rocks" scattered on open ground read as dirt specks floating on the picture. Make props intentional (clusters near cliffs and
  trees, correct scale, lit, grounded with contact shadow) or remove them. Same check for tufts and flowers.
- Cliffs, plateau edges and shores should be unmistakable: lit rim on edges that face the sun, dark crevice at the base, water with a clear
  edge and foam.
**Fog of war + light (W4).**
- The fog is a brown/yellow dirty mottle with a golden rim. It looks like stains. Target: near-black cool navy shroud (no brown, no yellow),
  clean soft vision boundary over about one tile, very low-contrast slow wisps only, remembered ground dimmed to roughly 55 percent with a
  cool tint, and the faintest cool rim light on the boundary (derive from tokens but cool it: `mix` towards the sky/blue part of the token set,
  not the gold accent). It must look good over both a fantasy and a sci-fi ground, in the light Neutral theme and the dark Skeleton Crew theme.
- The whole scene is dim and low contrast. Raise sun intensity/exposure so a lit grass tile is bright, keep shadows readable but not murky,
  keep the haze subtle (it should hide the map edge, not wash the picture).
**Units and buildings (W3 entities).**
- The grey diagonal parallelogram "plinth" under buildings reads as a glitch. Replace it with a subtle foundation that matches the footprint
  (flat, slightly raised, soft edge, same hue as the ground darkened) or drop it; the building must look planted by its contact shadow.
- Sprite edges are hard and slightly blurry. Get crisp, anti-aliased edges (alphaToCoverage with MSAA, or alpha-blended premultiplied edge pixels
  with mip-mapped, correctly filtered atlas pages; no halos, no texture bleeding between atlas cells) and sharp pixels at zoom 1 and 2.
- Check remembered buildings, construction stages, air units, corpses and a crowd of 40+ units (spawn them via a test hook or the skirmish
  setup) for overlap/z-fighting/shadow quality.
**Camera framing (W1 core).**
- At zoom 0.5 the whole 64-tile map floats as a slab in haze, and at zoom 1 the far corners can show past the map's east/west edges. Fix the clamp so
  the visible ground stays inside the map plus a small margin on all zoom levels, and choose pitch/fov so the horizon never shows. Picking must
  stay exact (re-run your tests). Also verify context loss/restore in a real browser (`WEBGL_lose_context`) and the no-WebGL fallback to 2D.
**Overlays (W5).**
- Stage a fight (two groups with attack-move; the skirmish with an AI opponent, or place units through the engine test hooks the e2e specs use) and look
  at hit sparks, splash bursts, death smoke, spell pulses and shot trails on screen; tune until they read at zoom 1. Make the placement ghost the real
  building silhouette if the sprite cache is reachable through `Layer3dContext` (ask the lead via requests.md if you need a hook).

## Rules (unchanged)
Plan: `.crew/rts3d/plan.md`. Requests between workers: `.crew/rts3d/requests.md`. Commit only your own paths. Private ports: W1 5401, W2 5402, W3 5403, W4 5404, W5 5405, W6 5406.
Each worker starts its own dev server from a script file (never `pkill -f "exec vite"`: that kills the others' servers; kill only your own PID).
Every change must keep `pnpm typecheck`, `pnpm check:imports`, `node scripts/check-colors.mjs` and the vitest suites under `packages/domain-rts/src/render3d` and `src/render` green.
Judge by LOOKING at your screenshots (read the PNG) in both RealmCraft and OutpostCraft, Neutral and Skeleton Crew themes, zoom 1 and zoom 2, and iterate until
you would be proud to show them. Re-read the lead's screenshots first and compare yours side by side. Update your `.crew/rts3d/done-<name>.md` with before/after notes.
Swiftshader is slow (5 to 15 fps): keep spec waits generous. Measure CPU cost of your layer per frame in node where you can and avoid regressions.
