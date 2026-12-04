# R2 done: RTS sim rules

Stream R2 (economy, production, combat, spells, hooks, victory) on top of R1's engine. Contract: section "R2 additions" at the end of `<repo>/.crew/rts/sim-contract.md`. Code: `<repo>/packages/domain-rts/src/sim/`.

## What was built

Eleven registered systems, all integer-only, id-ordered, data-driven from the ruleset, both rulesets work, `rts-fantasy` activates no hook.

| Area | Done |
| --- | --- |
| Economy | harvest loop (go, wait, mine, back, deposit, repeat), carry, nearest drop-off, vents through the player's extractor, depletion with node removal and a `death` event, worker finds another node within 10 tiles, `return-cargo` with auto-resume, workers per node by ruleset (fantasy 1, scifi 2), cost paid at order time, exact refunds, supply cap counting queued units, stall with `supply-capped` and an alert when the cap falls under a finished unit |
| Production | build orders (site appears and cost is paid at order time, builder walks, construction advances while it works, builder freed or, for Hollow Brood, consumed), `cancel-build` full refund, placement validity with 16 machine reasons (bounds, fog rule per ruleset, terrain, occupied, unit in the way, shore, vent rules, reachability, town hall gap, drop-off gap, power field, creep), train queues (max 5, time, cost reserved, cancel at any index refunds exactly), rally (ground, resource node so workers harvest, unit to follow), research with prerequisite upgrades and buildings, stat upgrades (damage, armour, hp, speed, range, sight), `unlock` effects, `techTier`, repair in 20 steps at 50 % of the cost, heal and auto-cast flag |
| Combat | damage type against armour matrix then flat armour, range and minimum range, cooldowns, projectiles with travel time, splash, friendly fire by ruleset, auto-acquire in leash range, attack-move, patrol, hold order and four stances, priority classes, tower fire, air or ground or naval target flags, fog rule for targeting, reveal on attack, deaths with corpses, kill credit, queue refund when a building dies |
| Spells | exact energy regeneration, cast orders with walk-in, windup, cost, cooldown, damage (single and area), heal, buffs and slows with stacking rule (same spell refreshes, different spells add, speed floor of a quarter), summon with timed life and no supply, reveal (also detection of `invisible`), auto-cast |
| Hooks | larva-creep (larva counter and timer, creep that spreads and retreats, `needs-creep`, speed on creep), power-shields (power field radius, `no-power-field`, unpowered stalls, shields that recharge after a delay), liftoff (lift, fly, land with placement validation) |
| Victory | elimination set and mode per ruleset, teams, draw, `state.gameOver` with winners, team, reason and tick, `match` event, engine stops processing after game over |
| Commands | `build, train, cancel-train, cancel-build, research, rally, repair, harvest, return-cargo, cast, liftoff, land, set-stance, self-destruct` and `attack` (added: combat needs it). All validated before any change, refused with a `ReasonCode`, never throw (a command that fails the Zod schema is refused as `invalid-command`) |

## Changes to R1 files (all additive)

- `state.ts`: new command variants, `GameOverSchema`, `gameOver` (default null), `STANCES`.
- `engine.ts`: system registration, `gameOver: null` in `createEngine`, `gameOver` left out of the hash while null, after game over only the `commands` system runs.
- `commands.ts`: every command is parsed with `EngineCommandSchema.safeParse` first; rules commands go to `production-commands.ts`.
- `entities.ts`: `recomputeSupply` skips summons.
- `fog.ts`: `Reveal`, `revealsOf`, and `rebuildVision` applies active reveals (otherwise restore would lose them and the expiry would underflow a counter).
- `index.ts`: exports.
- `testkit.ts`: helpers (`built`, `send`, `run`, `addSupply`, `spotFor`, ...); `newGame` and `emptyField` accept a `Ruleset` object.

**Golden hashes.** `engine.test.ts` golden values, index 0 (initial state) unchanged. Index 1 (600-tick scripted game) re-pinned: fantasy `df4a32c2955f9d08` to `511fafd29aa2a738`, scifi `754f697ed0822d62` to `9b64a5800e4dd47f`. Reason: the rules systems now run (caster energy regenerates, Halcyon units and buildings get shields, idle units fight, the hold order holds). `rules-compat.test.ts` proves the old values still come out when the R2 systems are unplugged, so the R1 behaviour is untouched.

## Files (all under `<repo>/packages/domain-rts/src/sim/`)

New source: `reasons.ts params.ts production-util.ts economy.ts build.ts production.ts production-commands.ts tech.ts combat-damage.ts combat.ts projectiles.ts combat-deaths.ts spells.ts hooks.ts hooks-liftoff.ts victory.ts` (about 3,650 lines).
New tests: `economy.test.ts production.test.ts combat.test.ts spells.test.ts hooks.test.ts victory.test.ts rules-props.test.ts match.test.ts combat-perf.test.ts rules-compat.test.ts` (about 2,270 lines, 153 tests).
Docs: `<repo>/.crew/rts/sim-contract.md` (R2 additions), `<repo>/.crew/rts/platform-gaps.md` (G-RTS-100 to G-RTS-105), this file.

## Checks (run from the repo root, last run after the final change)

| Check | Result |
| --- | --- |
| `npx vitest run packages/domain-rts` | 38 files, **466 tests passed**, 0 failed (run twice in a row, 20 s each) |
| `npx vitest run packages/domain-rts/src/sim` | 19 files, **286 passed** (R1's 133 plus 153 new) |
| `pnpm --filter @directorcraft/domain-rts run typecheck` | clean |
| `pnpm check:imports` | `import rules ok` |
| sim-lint (`lint.test.ts`, 16 tests, covers every new sim file) | passes: no Date, Math.random, floats, `**`, timers, host globals |

Test highlights:
- 14 property and fuzz tests with fast-check: resources never negative and integer, `supply.used + queued <= cap` after every tick for random command sequences (40 runs with a fixed seed, which also asserts the generator reaches accepted `train`, `build`, `harvest`, `cancel-train`, `move`, `set-stance`; 25 runs on a fresh seed), no id dies or spawns twice, every refusal has words, nothing lands in the `invalid-command` safety net for well-formed commands; refunds exact and idempotent for train and cancel at any index and for cancel-build at any time; unparseable and absurd commands never throw and leave the hash alone; `validatePlacement` is pure.
- `REASONS`: 67 codes, each a full sentence; a test scans keys, words and the sim sources for `no-op`, `no-target`, `ineligible`.
- Scripted full matches, both rulesets (build order, supply, production, rally, attack wave): fantasy ends at tick 8884 with player 0 winning, scifi at tick 7131. The final hash is identical for the script run twice, the recorded command log replayed from nothing, a snapshot taken at tick 2500 (through JSON) resumed with the later commands, and `fastForward`; `gameOver` is equal in all. After game over the engine answers `match-ended` and the state stays frozen.

## Perf (400 units in combat, 128x128, two armies of 200 facing each other, hit points x200 so all 400 stay in the fight, all roles incl. projectiles and splash)

Measured over 600 ticks after a 150-tick warm-up, `combat-perf.test.ts`, gate is `min(wall, process CPU) < 4 ms`:

| | wall avg | CPU avg | p95 | max |
| --- | --- | --- | --- | --- |
| rts-fantasy, alone | 1.19 ms | 1.32 ms | 1.62 | 2.5 |
| rts-scifi, alone | 1.49 ms | 1.46 ms | 2.22 | 3.8 |
| both inside the full parallel run | 3 to 8 ms | 2.0 to 2.6 ms | up to 32 | up to 133 |

The machine was **not quiet** (load average 15 to 28 during these runs), so the isolated numbers are an upper bound for a quiet machine; the wall time in the parallel run is inflated by the other sessions, CPU time is the reliable figure. R1's movement perf tests still pass with the R2 systems registered (400 moving units, sustained profile 2.0 ms CPU per tick in the parallel run; the stress profile measured 3.6 to 4.4 ms CPU there against its 20 ms gate).

## Blocked items

None. No pnpm build, e2e or dev server was run (by instruction).

## Gaps

`<repo>/.crew/rts/platform-gaps.md`:
- G-RTS-100 ruleset schema has no rule parameters (kept in `params.ts`).
- G-RTS-101 schema cannot say building upgrades (town hall tiers), invisibility or detection spell effects, a larva unit.
- G-RTS-102 a builder can wall itself in; reachability is checked at order time only.
- G-RTS-103 larvae, creep, projectiles, reveal-on-attack, stall reasons and the winner list are engine state, not core entities or sync fields; R3 and R4 read them from the engine.
- G-RTS-104 perf not measured on a quiet machine or in a browser.
- G-RTS-105 not built because nothing asks for it: resign, transport `load` and `unload`, building healing.

## Known limits

- Rule parameters are constants keyed by ruleset id; a ruleset id not in `params.ts` gets defaults.
- No in-place building upgrades; tiers are chain depth (`techTier`).
- Larvae are a counter on the spawner; creep is a list of circles.
- Placement checks that the builder can walk to the site at order time; it cannot stop a builder walling itself in later.
- A spell windup is not interrupted by damage. Auto-cast covers unit-target `heal` and `damage` spells.
- A cargo of another resource is lost when a worker is sent to a different resource (Warcraft II behaviour).
- Reveal-on-attack is a per-entity timer used by targeting (`canTarget`), not fog tiles; the renderer must call `canTarget` or read `data.ru` to draw an attacker that is in the fog.
- Queue contents are refunded when a building is destroyed (documented choice: no resource leaks); a site that is destroyed is not refunded.
- Verified on Node 26 (V8) only, as in R1.

## Flakes

None recorded. One test of mine was flaky while being written (a coverage assertion in the random-seed fuzz test could fail on a rare seed); fixed by pinning that property's seed and keeping a separate random-seed run for the invariants only.

## Commits

`6b5703d` systems and commands, followed by the test, placement-reachability, perf and docs commits (`git log -- packages/domain-rts/src/sim .crew/rts/sim-contract.md .crew/done-r2.md`).
