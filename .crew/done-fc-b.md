# fc-b: naval AI, expansion, balance (RTS finish, worker B)

Owner: fc-b. Repo `<repo>`. Files: `packages/domain-rts/src/ai/**`, balance numbers in `ruleset/data/rts-fantasy.ts`, `rts-scifi.ts` and `sim/params.ts`.

## Commits
- `522d608` naval AI, expansion fixes, balance data, tests, goldens and R1 pins re-recorded.
- Second commit (ferry, docs, this report): see `git log -1 -- .crew/done-fc-b.md`.

## What changed

### 1. Naval AI (`ai/naval.ts`, called from `ai/system.ts` before the supply manager)
- When Normal or Hard has a shipyard role (RealmCraft) and a body of water of 40+ tiles comes within 14 tiles of an enemy start, the AI builds the shipyard (Dockyard or Slipway) on a shore footprint near its town hall, once it has 7 workers and 8 army units. Terrain only, no entity reads; the fog placement rule of the ruleset still applies.
- It then builds the extractor (Tar Rig, Pitch Well), staffs it with 2 workers (`economy.ts`, only once a yard stands), and trains warships up to `fleetMax` (Normal 3, Hard 6). The first two ships reserve their price before supply buildings and the army (lumber does not grow back).
- The fleet (`view.ships`, kept apart from `view.army`; shipyards no longer get the ground rally) gathers beside the yard, answers any enemy unit near an own building that the water reaches, hunts enemy ships, shells armed enemies and known buildings within range of the water, and falls back when outgunned (`retreatBelowPct`). Attack-move needs contact like the land army.
- Transport (the load and unload orders of worker A are in the working tree, `sim/state.ts` and `sim/transport.ts`; the AI checks `RULES_COMMAND_TYPES` so an engine without them skips it): with two warships afloat the AI trains one transport, loads 4 to 6 idle ground units at the yard, unloads them on a free ground tile beside the water near a known enemy building, then attack-moves them. Sci-fi transports fly and are not ferried.
- Easy never plays naval. On the generated maps the water mostly belongs to one corner, so neither side builds a yard there (checked on 6 seeds).

### 2. Expansion
- Cause 1: `expandWorkers` (Normal 9) was above the 8 workers a one-mine economy wants, so Normal could never expand in fantasy; the worker gate is now `min(expandWorkers, workerWant)`. Cause 2: the fantasy plan wanted 24 army units; now 8. Cause 3: mines nearly empty (900 left, was 700) open the expansion at any army size. Cause 4: a scout that walked to an unreachable point kept its job forever, so the AI never explored for the second mine; it now gives up after 1,500 ticks.
- Test `ai/expansion.test.ts`: Normal and Hard, both rulesets, 5 seeds each, against an idle player with the AI's waves off: a second town hall stands by tick 6,000 and is finished by 7,500, within 10 tiles of a mine more than 14 tiles from the main hall. Measured placement 2,900 to 5,700, finish 4,200 to 6,900. Easy does not expand (test).

### 3. Balance (G-RTS-130, G-RTS-131)
Numbers: fantasy Shieldsman armour heavy 1 (was 2); edge vs heavy 75 and pierce vs heavy 80 (were 60 and 70); two gatherers per mine (`sim/params.ts`); trees 300 lumber (were 100). Sci-fi: mines 2,500 (were 1,500), shield hook 40 percent (was 50), Pulse Rifleman 60 minerals and 11 ticks (was 50 and 10). Hollow Brood costs stay as they were: cheaper Hollow units made Easy beat Hard.
Measured with equal Hard AIs, both seat assignments, seeds 1 to 12 (24 games): fantasy highmark 12, thornveil 12, 0 draws. Sci-fi halcyon 14, hollow 5, 5 draws. `ai/balance.test.ts` runs seeds 1 to 4 in both seats (8 games per ruleset): neither side over 70 percent, neither at zero. At the final commit: fantasy highmark 4, thornveil 4, no draw; sci-fi halcyon 3, hollow 3, 2 draws. The 24-game figures above were measured before the Hard first-wave change (600 to 800); a re-measure over 8 fantasy seeds after it gave highmark 7, thornveil 8, 1 draw.
AI fixes found on the way: no training in an unpowered Foundry Bay (35 refused commands), mop-up search radius 8 to 4 tiles (idle enemy workers stayed unseen for 4,000 ticks), extractor workers leave a vent resource piled over 600, Hard first wave value 800 (was 600).

### 4. AI quality guard
`ai/games.test.ts` unchanged and green: Hard beats an idle player in both seats and rulesets within the bounds; Hard in seat 0 beats Easy in at least 4 of 5 (fantasy 5/5 both seats; sci-fi 4/5 seat 0 and 4/5 seat 1 in the probe: the margin there is thin, the faction mix and early waves decide it). `ai/perf.test.ts` unchanged and green.

## Checks run
- `TMPDIR=$PWD/.tmp npx vitest run packages/domain-rts`: 67 files, 811 tests passed (includes `ai/naval.test.ts` 10 tests, `ai/expansion.test.ts` 5, `ai/balance.test.ts` 2).
- `npx tsc --noEmit -p packages/domain-rts`: clean. `node scripts/check-imports.mjs`: ok.
- Golden journals (`src/testing/golden-*.json`) re-recorded with `UPDATE_GOLDEN=1`: the ruleset hash covers all unit and node numbers, so any balance change moves it (the games are practice games with no AI; the orders are the same). R1 pins in `sim/engine.test.ts` and `sim/rules-compat.test.ts` re-pinned (initial state holds node amounts). `sim/economy.test.ts` and `sim/hooks.test.ts` now read the gatherer limit and shield percent from the data.

## Not run / open
- No browser, e2e, root `pnpm test` or `pnpm typecheck`, no Firefox or WebKit (G-RTS-134 stays open; Node only).
- The goldens, pins and `ruleset/data` hunks were recorded with worker A's uncommitted data and `sim/state.ts` in the tree. If A re-records after landing, no conflict beyond the 4 hashes in the two pin tests and the two JSON files.
- Balance and the Hard-vs-Easy margin in sci-fi are chaotic: one-number changes (unit cost 70 or 75) flipped results between 11-1 and 3-8. A new unit or cost change needs a rerun of `balance.test.ts` and `games.test.ts`.
- Fantasy expansions sometimes stand midway between the two mines (fog: only explored ground counts), not on the far mine. Not fixed.
- The generated maps rarely give a shared sea (1 of 40 seeds at size 64), so the naval AI plays in tests on a painted sea (`paintSea` in `ai/testkit.ts`). A real water map needs the map generator (not mine).
- The ferry has one boat and no escort order of its own; the fleet's normal goals sail the same water.
- Comeback mechanism or a tick-cap score for stalled games (G-RTS-131 design question) not built.
