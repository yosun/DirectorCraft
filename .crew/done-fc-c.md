# fc-c: fog memory, picking, visual pass, verification (RTS finish wave)

Worker `RTS-C`, id `fc-c`. Own paths only: `packages/domain-rts/src/render/**`, `sim/fog.ts`, platform-gaps rows. Nothing in `surface/`, `apps/host/`, `e2e/` or `domain-board/` was edited.

## Commits
- `e8ae5ac` fog memory, picking by footprint, verification tests (goals 1, 2, 4)
- `8655129` visual pass (goal 3), with the screenshots
- platform-gaps rows G-RTS-132 and G-RTS-181 marked fixed (committed with this report)

## 1. Fog memory (G-RTS-132)
- `sim/fog.ts`: the fog system now also keeps `state.ext.seen`, a map from player id to the buildings that player last saw (`SeenBuilding`: id, def, role, faction, owner, centre, footprint, hp, max hp, construction permille, tick). Only buildings that are not the player's or an ally's.
  - Footprint in view: the entry is written or refreshed with the building's present state.
  - Footprint in view and the building not there (destroyed, or lifted off and landed elsewhere): the entry is dropped.
  - Footprint dark: the entry stays as it was, even if the building was destroyed or repaired meanwhile.
  - The key `seen` does not exist while no player has an entry, so a game that never sees an enemy building hashes as before. The list is part of `ext`, so it is hashed, snapshotted and restored.
- `render/engineView.ts` `simVisibility`: a building is `remembered` only when it is on the list (it used to be "explored", which leaked a building built or destroyed in the dark). Resource nodes are unchanged.
- `render/renderer.ts`: remembered buildings are drawn from the record (`ghostEntity`), 90% opacity under the fog, no rings or bars, not pickable, including ones destroyed since. `render/minimap.ts` draws the same dots.
- Journal safety: golden journals were NOT regenerated and still replay with my changes (the practice-target golden never sees an enemy building). They fail at HEAD now only because workers A and B changed the ruleset hash (see below).
- One existing test changed: `sim/hooks.test.ts` "rts-fantasy activates no hook" asserted `ext` equals `{ vic }`; after `revealAll` the enemy hall is on the list, so it now asserts the keys `seen` and `vic`.
- Tests: `sim/fog-memory.test.ts` (6: seen then dark shows remembered with the old hp; destroyed unseen still shows; re-seen clears and leaves no key; moved building; own and allied never listed; hash, snapshot, restore and one more tick equal), renderer tests (2: ghost drawn, hit-test ignores it, destroyed unseen still drawn, cleared on return; a repair out of sight does not show), `terrain.test.ts` ghost entity.
- Not done: the AI keeps its own `ai.known` list and does not read `ext.seen` yet. Resource nodes are still shown from the live node, so a node mined out of sight shows its present state.

## 2. Picking (G-RTS-181)
- `hitTest`: a unit is hit by its sprite box or its footprint box (the ground at its feet, radius from the unit). Layers first (air, ground units, buildings, nodes), then the candidate whose centre is nearest to the pointer, then the lower id. `entitiesInRect` counts the footprint too.
- Tests (3 in `renderer.test.ts`): click at the unit's own x, y; below the feet hits, away misses; nearest of two overlapping units; a unit beats the building under it; a box that touches only the feet takes the unit.
- Browser probe (own dev server, port 4981, real mouse): `clickAtWorld(worker.x, worker.y)` selected the worker in RealmCraft (`u78`) and OutpostCraft (`u14`).

## 3. Visual quality (placeholder art, procedural, no external assets)
Terrain (`render/terrain.ts`, drawn once per chunk, cached): smooth two-scale noise patches instead of the chessboard; grass tufts and rare flowers; dirt pebbles; road cobbles; ragged three-layer blends where two terrains meet (higher priority bleeds onto lower); sand on land and foam on water at every shore, shallow-to-deep blend; plateau rim light plus cliff face and shadow thrown onto the lower ground; crag with facets and a face; chasm is a dark drop with cracks; forest is real trees (shadow, trunk, three-tone canopy), 2 to 4 per tile by how many of the 8 neighbours are forest. A dark theme gets lifted grass so units read against it.
Sprites and scene (`renderer.ts`, `placeholderArt.ts`): every placeholder sprite has a one-pixel dark outline (built once per cached sprite); buildings use a stone (fantasy) or steel (sci-fi) palette (`buildingPalette`) with the team colour on roofs and banners; building shadows thrown to the lower right; resource nodes shrink to about 60% as they are mined out (`depletedBox`); spell and ping effects have a soft disc and sparks; projectiles have a fading tail; terrain chunks are blitted on whole pixels with a 1 px overlap (the hairline across the map in the old screenshots is gone).
Already present and left as they were (checked in the screenshots): 8 facings with mirroring, walk and attack poses, health bars only when hurt or selected, selection rings, rally flag, move, attack and alert pings, order lines, construction stages with scaffold, fading corpses, minimap terrain and unit dots, `--dc-team-*` ring and banner colours.
Tests: `render/terrain.test.ts` (5: trees and shore calls exist in a chunk, denser forest draws more trees, building palette differs from the unit palette and keeps the team colour, node shrink is monotonic and keeps its foot point, ghost entity). Render perf tests unchanged and green (400 units, 0.8 ms of JS per frame in the fake context). In headless Chromium with a real canvas: first frame with every terrain chunk about 32 to 41 ms (once), later frames 0.05 to 0.11 ms of JS submit time (raster time not measured).
Screenshots in `<repo>/.crew/screenshots/`:
- host, 1280x720, real game: `fc-c-RealmCraft-order.png`, `fc-c-RealmCraft-play.png`, `fc-c-OutpostCraft-order.png`, `fc-c-OutpostCraft-play.png`
- renderer harness (a bundle of the real renderer on a real canvas, spectator view of two AI players, no host): `fc-c-rts-fantasy-spectator-terrain.png`, `fc-c-rts-fantasy-spectator-zoom2x.png`, `fc-c-rts-scifi-spectator-base.png`
- fog memory (local player 0, enemy base explored then dark): `fc-c-rts-fantasy-fog-memory.png`, `fc-c-rts-scifi-fog-memory.png`
I read each one and changed the grass lift, flower rate, chasm look and the chunk seam after the first looks. They are placeholder art: still a flat top-down look with a HUD, not a match for a commercial RTS, and the unit sprites are unchanged apart from the outline.

## 4. Verification (no bugs found, tests added in `sim/core-verify.test.ts`, 8 tests, both rulesets where it applies)
- Depletion: a node with 40 left and three workers: the node is removed with one death event, a `resource-exhausted` alert fires, every worker banks its cargo and ends idle with empty hands, stock gain equals 40. With two other nodes the worker goes to the one nearest the used-up node.
- Follow: three followers trail a moving leader (within 9 tiles while it walks, within 5 and not on top of it when it stops). When the leader dies (hp 0) followers drop the order at once; a move queued behind the follow still runs.
- Formation: slot assignment is independent of the id list order; ties are broken by numeric id (verified with ids 1 to 12, where text order would put 10 before 2); a 10-unit formation move ends within 2.5 tiles of each unit's slot and replays to identical positions.

## Checks run (this tree, with other workers' uncommitted edits)
- My files: render 15 files + `fog-memory`, `core-verify`, `fog`, `hooks`: 162 of 163 tests pass. The one failure is `hooks.test.ts` Halcyon shield (expects 50% of max hp, gets 40%), a rules change by another worker.
- Whole `packages/domain-rts`: 65 of 72 files and 774 of 787 tests pass. The 13 failures are golden journals (both rulesets, 8), `engine.test.ts` pinned hashes, `rules-compat.test.ts`, `economy.test.ts` gatherers-per-node, `ai/legality.test.ts`, and the hooks test above. All come from ruleset or rules edits by workers A and B (the golden failure text is a ruleset hash mismatch). Before their edits, my fog change alone left everything green except the one hooks assertion I fixed.
- `check-colors`: 0 violations. `check:imports`: ok. `tsc` for domain-rts: the only error is `panels/selectors.ts(257)` (`'upgrade'` queue kind), not mine.
- Browser: own Vite dev server on port 4981 and a Playwright config under `.tmp/fc-c/` (not committed). Zero console errors in all runs. One RealmCraft run showed "This saved game cannot be loaded: snapshot made with ruleset hash ..." because another worker edited the ruleset data while the page was open (HMR reload); a rerun was clean.

## Not run / open
- No new e2e spec was added (the screenshot and probe scripts live in `.tmp/fc-c/`). Root `pnpm e2e`, `pnpm build`, `check:no-driving`, `check:bundle`, axe and the prod perf run were not run.
- Visuals were judged by reading screenshots on the skeleton theme only; the neutral (light) theme was not looked at.
- Fog memory covers buildings only (see section 1); the AI does not use it.
- Risk: chunk drawing cost went up (a chunk is about 4,000 rects plus trees); measured once above, not on a real GPU. Terrain at a map seam reads neighbours across chunk edges, and a creep change in the next chunk does not repaint this chunk's blend strips.
