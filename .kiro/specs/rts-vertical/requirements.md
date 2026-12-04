# Requirements: the RTS vertical (RealmCraft and OutpostCraft)

Provenance: adapted on 2026-12-03 from the owner decision of 2026-11-29 and the working briefs the build streams R0 to R7 followed (local `.crew/rts/plan.md`, `.crew/rts/sim-contract.md`). The code is `packages/domain-rts`, the art add-on is `packages/addon-art`.

Purpose: a full real-time strategy game that exercises the skeleton (`core`, `surface`) end to end, so every gap in the platform shows up as a concrete defect. It is held to `.kiro/steering/production-bar.md` and `quality.md`. For the Skeleton Crew category it is the app that did not shape the surface: it was built on `core` and `surface` as they stood and logged what was missing as G-RTS gaps.

## Glossary

- **Ruleset**: data that maps a game's names and stats onto the shared role table. Two ship: `rts-fantasy` (RealmCraft) and `rts-scifi` (OutpostCraft).
- **Role**: worker, melee, ranged, caster, siege, air, naval, transport, town hall, supply building, production building, tech building, defence tower, resource node.
- **Engine**: the deterministic, integer-only simulation in `packages/domain-rts/src/sim`. It runs outside the journal.
- **Milli-tile**: 1,000 units per tile. All positions are in milli-tiles.

## Requirements

### R1. One engine, two games

**User story:** As a player, I want two different games, so that I can see one platform carry more than one ruleset.

1. THE SYSTEM SHALL run both rulesets on the same engine, the same surface and both themes, registered as two domains so the switcher and the per-domain journal keep working.
2. WHEN a ruleset maps its units to roles, THE SYSTEM SHALL key the art manifest by role slot, so one template remaps either game.
3. THE SYSTEM SHALL ship two factions per ruleset. A third faction is roadmap.
4. THE SYSTEM SHALL use original names and art only. No Blizzard or other commercial game art, names or text.

### R2. The feature floor

1. **Map and view.** Tile map with passability, fog of war and explored shroud, minimap with click-to-jump and pings, edge pan, zoom, camera hotkeys, idle-worker and army-select hotkeys.
2. **Economy.** Two or three resources per ruleset, a supply cap, harvest and drop-off loops, depletion, build costs, refunds on cancel.
3. **Production.** Build menu, placement with a valid or invalid preview and a plain reason, construction progress, production queues, rally points, research, tech prerequisites.
4. **Control.** Click, Shift-click, box select, double-click same type, control groups, attack-move, patrol, hold, stop, follow, repair, formation move, command card with hotkeys, Shift to queue.
5. **Combat.** Damage and armour types, range, projectiles, splash, spells with cooldown and energy, line of sight, high-ground vision, death and corpses.
6. **AI.** A skirmish opponent with a build order, harvesting, expansion, attack waves and difficulty levels.
7. **Game flow.** New skirmish setup, win and lose, pause, speed control, save and load through the journal, reset, and undo only where a command is undoable.
8. Out of scope this run: campaign, multiplayer, map editor, layering beyond one air and one naval layer, a third faction.

### R3. Determinism and the tick model

1. THE SYSTEM SHALL run the engine at the ruleset's `ticksPerSecond` with integer state only, a seeded PRNG (`nextRandom`, `randomInt`) and a fixed-step accumulator. Pause and speed are driver state. A hidden tab pauses instead of catching up.
2. THE SYSTEM SHALL contain no `Date`, `Math.random`, `Math.sin`, `Math.pow`, `Math.exp`, float state, DOM, React or timer at import in `sim/**`. A lint test fails the build on any of these.
3. WHEN the engine state contains a non-integer, THE SYSTEM SHALL throw on `hash(state)`.
4. THE SYSTEM SHALL record in the journal only: the start-skirmish command (seed, map, factions, difficulty, ruleset hash), every player command stamped with its sim tick, one sync every 1 to 2 s of game time (discrete outcomes plus the engine state hash), and a full snapshot about every 60 s of game time. Per-tick journaling is rejected (43 MB and a 33 s replay in the benchmark).
5. WHEN a game is reloaded, THE SYSTEM SHALL fold the journal, load the last snapshot, re-apply later commands by tick and fast-forward, with no adapter call. WHEN the hash at a sync disagrees, THE SYSTEM SHALL keep the recorded snapshot and flag it.
6. THE SYSTEM SHALL register no `undo` for orders.

### R4. Platform rules

1. THE SYSTEM SHALL send every authored command through the core dispatcher. The engine advances through its own driver, not through adapter observations or timers in reducers. Units are thin core entities (id, archetype, owner) so selection, eligibility and the inspector work; positions, hit points and orders live in the engine and reach domain state at sync points. Results carry the source label "Local simulator".
2. `domain-rts` SHALL import `core` and `surface` public entries only and never another domain. `addon-art` SHALL import `core` only. The host composes both.
3. WHEN a stream needs a core or surface change it does not own, THE SYSTEM'S build process SHALL record it as a request and a row in the platform gaps list instead of editing another stream's package.
4. THE SYSTEM SHALL version the journal, keep new fields additive, and keep a golden old-journal fixture and a replay test per ruleset (R-o).

### R5. Art and the optional add-on

1. THE SYSTEM SHALL ship procedural placeholder art that needs no network and no key.
2. THE SYSTEM SHALL make no network call from the art add-on until the person presses Generate. The offline check passes with the add-on idle.
3. THE SYSTEM SHALL call generated art "AI generated (fal.ai)" and nothing stronger.
4. THE SYSTEM SHALL keep a bring-your-own key in memory unless the person ticks "Remember on this device".

### R6. Honest status

1. THE SYSTEM SHALL show "Live Kiro: not verified" and a one-line reason until a gateway returns an identifiable result.
2. THE SYSTEM SHALL NOT show a scripted transition as a confirmed outcome.
3. The final report SHALL list every failed, blocked or unrun check by name. Real-GPU frame rates, Firefox, Safari, touch and a manual usability test are unrun.
