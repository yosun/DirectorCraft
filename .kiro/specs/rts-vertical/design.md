# Design: the RTS vertical

## Package layout

```
packages/domain-rts/
  src/ruleset/      ruleset schema (Zod), rts-fantasy and rts-scifi data, role table, art-slot table
  src/sim/          headless engine: state, engine, entities, commands, move, path, map, fog, driver, context, systems
  src/ai/           skirmish AI as an engine system (view gate, economy, plan, army, scouting, spells)
  src/render/       Canvas2D renderer, sprites, placeholder art, terrain, fog, minimap, camera, tokens
  src/render3d/     three.js renderer (see the rts-3d-renderer spec)
  src/panels/       resource bar, selection, production, research, alerts, game controls, game over
  src/capabilities, register, shortcuts, runtime, save   domain integration
packages/addon-art/ optional fal.ai art add-on, composed by the host
```

## Tick model "L": sim rate decoupled from journal rate

A deterministic, integer-only engine with its own seeded PRNG runs at `ticksPerSecond` (10 in both shipped rulesets) outside the journal. A pure fixed-step accumulator (`sim/driver.ts`) drives it. The journal records the start-skirmish command, every player command stamped with its tick, a sync every 1 to 2 s of game time (discrete outcomes plus the state hash) and a snapshot about every 60 s. Reload loads the last snapshot, re-applies later commands by tick and fast-forwards. A hash mismatch at a sync keeps the recorded snapshot and flags it. This answered gap G-RTS-04: per-tick journaling cost 43 MB and a 33 s replay in the benchmark.

## Engine conventions

- Positions in milli-tiles. `x, y` of a building or node is its footprint centre.
- Time in integer ticks. Speeds are milli-tiles per second, turned into an exact per-tick step with a carried remainder.
- hp and shield in whole points. Energy in milli-points, so regeneration stays an integer.
- Ids are positive integers from `state.nextId`, never reused. `for (const k in state.entities)` is the canonical iteration order.
- Players 0 to 3, neutral is -1. Allies share vision.
- Layers: ground, air, naval, one per entity. Terrain passability per layer comes from the ruleset.
- No randomness except `nextRandom(state)` (mulberry32, state in `state.rng`). No clock. No module-level mutable state that survives a call, except pure memos such as the path cache.
- Systems run in fixed lanes (`context.ts` `SYSTEM_ORDER`). `registerSystem` and `registerCommand` are the custom slots a ruleset uses for its own mechanics (larva and creep, power fields, liftoff).

## Command path

Capabilities (`capabilities.ts`) turn card clicks, hotkeys, right-clicks and typed shortcuts into engine commands through `core.dispatch`. Orders that need a target can be armed from the card, a hotkey or a right-click before they have a target. Placement judges the snapped footprint origin the surface passes in, not a viewport point.

## Renderer and surface contract

The renderer offers `hitTest`, `entitiesInRect` and `pick`, plus `toWorld`, `toViewport`, `locate`, `snap` and `placementAt`. The surface owns pointer state, selection, control groups, the queue, undo and the themes. The renderer reads an `EngineView` and never touches the sim.

## Platform changes the vertical caused

Two platform streams ran beside the game and landed what the gaps list ranked highest:

- **C2 (core):** constant-time ledger, command-card and placement-with-selection types, enforced archetype prerequisites, quiet system origin and driver handle at core level, async-safe IndexedDB store.
- **D2 (surface):** quiet system dispatch, command card grid with icons and tooltips, hotkey layer, modifiers and gestures, camera view state, alerts, overlay slot, HUD slots, undo opt-out, save slots.

## Known limits

One game fits in one journal. Hotkeys must be unique per card page. No multiplayer, no sound. About 40 of the 99 logged gaps are open. Verified on Node 26 only.
