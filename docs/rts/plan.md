# RTS vertical plan (owner decision 2026-11-29)

Purpose: a full RTS vertical that exercises the RTS UI platform end to end, so gaps in the surface, core, theme and host show up as concrete defects. It is a core vertical application held to the full production bar (`docs/rulings/production-bar.md` and `quality.md`). Every gap found goes into `docs/rts/platform-gaps.md`; the audit session reads that file.

## 1. Shape

- One headless engine package, `packages/domain-rts` (`@directorcraft/domain-rts`). Deterministic sim: injected clock and RNG, no `Date.now()` or `Math.random()` in reducers or executors, no DOM, no timers at import.
- Two rulesets as data, registered as two domains so the switcher and the per-domain journal keep working (R-i): `rts-fantasy` (Warcraft II-style) and `rts-scifi` (StarCraft-style). Same engine, same surface, same Skeleton Crew theme plus the neutral preset.
- A role table is shared by both rulesets: worker, melee, ranged, caster, siege, air, naval, transport, town hall, supply building, production building, tech building, defence tower, resource node, and so on. A ruleset maps its own unit names and stats onto roles. The art manifest is keyed by role slot, so one template remaps either game.
- Original names and art only. No Blizzard assets, names or text. The "1:1 Warcraft II template" means the same slot structure (roster by role, facings, states, construction stages, icons, portraits, terrain), not the same pictures.
- Mechanic hooks for the sci-fi ruleset (larva and creep, power fields and shields, liftoff). A ruleset opts in. First pass ships two factions per ruleset; a third is roadmap.
- Add-on package `packages/addon-art` (`@directorcraft/addon-art`): bring-your-own fal.ai key, freeform and template modes, post-processing, cache. Makes no network call until the user presses Generate. The offline check must pass with it idle. Status text never calls generated art anything but "AI generated (fal.ai)".

## 2. Feature floor ("feature complete" for this run)

Map and view: tile map, terrain types with passability, fog of war and explored shroud, minimap with click-to-jump and pings, scroll and edge pan, zoom, camera hotkeys, idle-worker and army-select hotkeys.
Economy: two or three resources by ruleset, supply or food cap, harvest loops, drop-off, depletion, build costs, refunds on cancel.
Production: build menu, placement with valid and invalid preview, construction progress, production queues, rally points, research and upgrades, tech prerequisites.
Control: click, Shift-click, box select, double-click select same type, control groups (Ctrl+N and N, additive), attack-move, patrol, hold, stop, follow, repair, formation move, command card with hotkeys, queue commands with Shift.
Combat: damage and armour types, range, projectiles, splash, spells with cooldown and mana or energy, line of sight, high-ground or vision rules, death and corpses.
AI: skirmish opponent with build order, harvesting, expansion, attack waves, difficulty levels.
Game flow: new skirmish setup, win and lose, pause, speed control, save and load through the journal, replay, reset (R-m), undo for the commands that are undoable and clear irreversible labels for the rest.
Out of this run (roadmap): campaign, multiplayer, map editor, naval-air layering beyond one layer each, third faction per ruleset.

## 3. Platform rules that bind

- Commands, events and observations go through the core dispatcher; the sim advances through observations from a local simulator adapter (source label "Local simulator"), never by timers in reducers. Replay and reload make zero adapter calls and submit zero jobs.
- **Tick model (decided 2026-11-29 from RS2 measurements, answers G-RTS-04): design "L", decouple sim rate from journal rate.** A deterministic, integer-only engine with its own seeded PRNG runs at the ruleset's `ticksPerSecond` outside the journal, driven by a fixed-step accumulator (pause and speed are driver state; a hidden tab pauses instead of catching up). The journal records only: the `start-skirmish` command (seed, map, factions, difficulty, ruleset hash); every player command stamped with its sim tick; one sync every 1 to 2 s of game time (discrete outcomes plus the engine state hash); a full snapshot about every 60 s of game time. Units are thin core entities (id, archetype, owner) so selection, eligibility and the inspector work; positions, hit points and orders live in the engine and appear in domain state at sync points. Reload folds the journal, loads the last snapshot, re-applies later commands by tick and fast-forwards; zero adapter calls; a hash mismatch at a sync keeps the recorded snapshot and flags it. Orders register no `undo`. This replaces the earlier wording that the sim advances through adapter observations; `docs/rts/ui-feature-inventory.md` section 3 has the measurements. Per-tick journaling is rejected (43 MB and 33 s replay in the benchmark).
- Package boundaries: `domain-rts` imports `core` and `surface` public exports only. It never imports another domain. `addon-art` imports `core` only; the host composes it.
- New core or surface needs go to the owner as a request in `docs/work-log/core-requests.md` or `docs/work-log/surface-requests.md` and as a row in `platform-gaps.md`. Do not edit another workstream's package.
- Journal compatibility (R-o): versioned, additive, golden fixture and replay test per ruleset.
- Honest reporting: "Live Kiro: not verified" stays. No scripted transition shown as a confirmed outcome.

## 4. Streams

| Id | Scope | Owns |
| --- | --- | --- |
| R0 | Skeletons, registrations, ruleset schema, role and art-slot tables, import-rule rows, lockfile importers | `packages/domain-rts/src/ruleset/**`, package skeletons, root config rows it must touch |
| RS1 | Research: fal.ai models, prompts and sprite pipeline | `docs/rts/art-models.md` |
| RS2 | Research: RTS UI feature inventory against the current platform | `docs/rts/ui-feature-inventory.md`, `platform-gaps.md` |
| R1 | Sim core: map, pathing, fog, movement, determinism | `packages/domain-rts/src/sim/{map,path,fog,move}**` |
| R2 | Sim rules: economy, production, combat, spells, tech | `packages/domain-rts/src/sim/{economy,production,combat,tech}**` |
| R3 | Capabilities, command cards, shortcuts, registrations, journal fixtures | `packages/domain-rts/src/{capabilities,register,shortcuts}**` |
| R4 | Renderer, minimap, panels (build menu, resource bar, selection panel) | `packages/domain-rts/src/render/**`, `panels/**` |
| R5 | Skirmish AI | `packages/domain-rts/src/ai/**` |
| R6 | fal add-on | `packages/addon-art/**` |
| R7 | e2e: task, first-run, a11y, viewport, perf per ruleset | `e2e/task-rts-*.spec.ts` |

Added after wave 1 (RS2 gap ranking, `docs/rts/platform-gaps.md` G-RTS-50..74):

| Id | Scope | Owns |
| --- | --- | --- |
| C2 | Platform core: constant-time ledger (G-RTS-55), command-card and placement-with-selection types, enforced archetype prerequisites (G-RTS-52, 54), quiet system origin and driver handle at core level (G-RTS-50, 51), async-safe IndexedDB store (G-RTS-56) | `packages/core/**` (types, store, state) |
| D2 | Platform surface: quiet system dispatch, command card grid with icons and tooltips, hotkey layer, modifiers and gestures, camera view state, alerts, overlay slot, HUD slots, undo opt-out, save slots | `packages/surface/**`, theme tokens |

Order: R0, RS1 and RS2 are done. Wave 2: R1 (sim skeleton, map, path, fog, move, engine, snapshot), C2, R6 in parallel. Wave 3: R2 (economy, production, combat, tech), D2, R3 (capabilities and cards) once C2's types land. Wave 4: R4 (renderer, panels), R5 (AI). R7 last, then the production-bar gates and an independent review.
