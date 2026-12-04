# Skirmish AI notes (R5)

Owner: R5. Code: `<repo>/packages/domain-rts/src/ai/`. Read with `<repo>/.crew/rts/sim-contract.md` (engine, systems, commands, fog) and `<repo>/.crew/done-r5.md` (checks and numbers).

## 1. What it is

The AI is an **engine system** registered in the `ai` lane (order 50: after the tick's commands, before the orders system) by `sim/engine.ts`. Its decisions are a pure function of the engine state and of its own state, which lives in `state.ext.ai`:

- It issues ordinary engine commands, applied at once through the engine's own `commandsSystem`. They meet the same validation as a player's command and show up as `rejected` events when refused.
- Nothing it does is journaled. Replay, `fastForward` and snapshot restore recompute the same decisions. The journal still carries only human commands.
- The AI state (`aiStateSchema`, `schemaVersion` 1) is hashed with the engine state, written into every snapshot (about 2.9 KB for two AIs) and validated by `restore` (`SnapshotError` code `schema` when damaged).
- Randomness: the AI's own mulberry32 state (`ai.rng`, seeded from the engine seed and the player id), drawn only through `rngStep`. It never touches `state.rng`, so adding an AI does not move the engine's random stream. Only easy uses it (decision jitter, skipped decisions, "mistakes").
- Integers only; ids in ascending order; no banned API. `ai/lint.test.ts` runs the sim lint over `ai/**`.
- Games without AI players are untouched: `ext.ai` is created only for players with `controller: 'ai'` **and** a non-null `aiLevel`. A test checks that the hash of such a game is the same with the system unregistered; all R1 to R3 goldens pass.

## 2. How R3 attaches it

```ts
import { attachAi } from './ai';
let setup: EngineSetupInput = { seed, mapSize, startingWorkers, players: [{ name: 'You', faction, team: 0, controller: 'human', aiLevel: null }] };
setup = attachAi(setup, { playerId: 1, faction: 'thornveil', difficulty: 'hard', personality: 'turtle', team: 1, name: 'Computer 1' });
const state = createEngine(ruleset, setup);   // ext.ai is built here
```

- `attachAi` returns a new setup. The slot becomes `controller: 'ai'`, `aiLevel: difficulty`, plus `ai: { personality, cheat?, tune? }` (additive optional field `PlayerSetupSchema.ai`). That setup is what `start-skirmish` journals, so replay rebuilds the same AI. `skirmish.ts` (R3) already does exactly this.
- Appending a slot (`playerId` = number of players) and converting an existing slot both work; two or more AIs and teams are supported (`team`).
- Nothing else needs wiring. `createEngine` seeds the AI state, `engine.ts` registers the system, `restore` validates the state.
- Labels: `cheatLabel(aiPlayer)` gives "hard AI" or, with a cheat on, "hard AI (cheating: sees through the fog, +50% income)". Read the AI state with `readAi(state.ext)`. The `attachAi` options are `playerId, faction, difficulty, personality?, cheat?: { fog?, incomePct? }, tune?, team?, name?`.
- Tests that need to watch the AI use `createAiSystem({ trace })` and `registerSystem('ai', 50, ...)`. The trace sees every command and the engine's answer and never changes behaviour.

## 3. Structure of a decision

Each AI decides every `interval` ticks (reaction time, per difficulty, staggered by player id) and is idle in between. A decision (`system.ts`):

1. skip it with probability `mistakePct` (easy);
2. `observe` (view.ts): the fog gate, builds the `View` and updates the memory;
3. income ledger (and the cheat income); update the search grid;
4. managers in order of urgency, each bounded by the decision's command budget (`commands`): army and defence, workers, supply, build order, army production, research, spells, scouting, abandoned construction sites.

| File | Layer |
| --- | --- |
| `view.ts` | the fog gate; own entities, hostile entities in sight, explored resource nodes; memory of enemy buildings, first contact, enemy army estimate |
| `economy.ts` | income ledger, worker assignment and balance between node types, rally of town halls, worker production, supply buildings ahead of the cap |
| `production.ts` | build order walker (buildings, expansions, towers, extractors), army production by composition, research, rescue of abandoned sites |
| `placement.ts` | placement search around the base with the engine's own `validatePlacement` |
| `army.ts` | gather point, rally, defence, attack waves, retreat, reinforcements, focus fire, harassing squad |
| `scout.ts` | scouting the enemy starts, exploring, the search grid |
| `spells.ts` | casters |
| `buildorders.ts`, `difficulty.ts` | the data |
| `schema.ts`, `options.ts`, `create.ts`, `setup.ts`, `system.ts`, `mind.ts`, `util.ts` | state schema, options, creation, `attachAi`, the system, the decision context, helpers |

### Economy

- Workers are assigned to the resource that is furthest below its plan (`BuildOrder.workers` per town hall by resource, and `extractorWorkers` per finished extractor), limited by what the reachable nodes can hold (workers per node of the ruleset, plus one waiting). One worker per decision is moved from an over-staffed resource to a short one. Idle workers get a `harvest` order for the least crowded, nearest node. Town halls rally new workers to the resource that is short.
- Worker production stops at the plan total plus two spare builders, and at the difficulty's `workerCap`. A larva spawner (Hollow Brood) is asked only when it holds a larva.
- Supply: a supply building is placed when the free supply, counting what is under construction and what is queued, falls under `3 + 2 x producers`, unless the ruleset cap is reached. At most one is under construction (two when supply is already exceeded).
- The ledger (`ai.econ`) counts what was gathered (stock difference between decisions, measured before the AI spends). The cheat income adds `incomePct` percent of it as free resources and keeps the remainder.

### Production and build orders

- A build order (`buildorders.ts`) is an ordered list of steps with gates: `{ b: 'muster-hall', n: 2, g: { r: 300 } }` (have n of a building), `{ x: 2 }` (town halls), `{ tw: 1 }` (towers per hall), `{ gas: 1 }` (extractors per hall). Gates: workers `w`, army units `a`, seconds `t` (stretched by the difficulty's `planDelayPct`), halls `b`, stock of the first resource `r`. There is one table per ruleset and faction (original names): `rts-fantasy/highmark`, `rts-fantasy/thornveil`, `rts-scifi/halcyon`, `rts-scifi/hollow`. A faction without a table gets a plan derived from its roles (`buildOrderFor`).
- The walker takes the first open step that is not met. A step that cannot be paid for yet **reserves its cost** against the army; a step that has no spot or builder is skipped for a while and does not block. A reserve is dropped when the economy has earned nothing for 600 ticks (otherwise an exhausted mine plus a 400 price blocks the army for ever).
- Expansion: the nearest live mine with no town hall within 14 tiles. The AI must have explored it. When the rules want the ground in sight (sci-fi) a worker is sent to walk there first. Besides its gate an expansion opens when the mines in use hold under 700 and the army is at least 6.
- Army units: composition by ratio (`mix`, weights by role, a maximum for casters). For each free production building the role furthest below its share is trained, if affordable after the reserve and under the supply cap. Queue depth per building is a difficulty parameter. Research follows the `upgrades` list at an idle tech building (normal and hard), once the army is 8 strong, and always leaves the price of one supply building in stock.
- Placement (`placement.ts`): rings around an anchor (the town hall; a tower toward the middle of the map; near a power source for buildings that need power). A candidate needs free ground with a one-tile margin, buildable terrain, the ruleset's fog rule, a gap from nodes and from the walk between a town hall and its nodes, then the engine's `validatePlacement` with the builder (reachability, power field, creep, town hall and drop-off gaps). At most 48 engine checks per search; a refused spot is remembered for 300 ticks.

### Army

- Gather point: a walkable tile 9 tiles from the town hall toward the middle of the map; every production building rallies there.
- Defence: hostile units in sight within 13 tiles of any own building (a lone worker only within 6) are a threat. Free army units attack-move to it. With no army at home a small raid is met by workers (normal and hard, at most 8). Hard also brings an attacking wave home when the threat is worth more than half of what stands at home.
- Waves: after first contact, when the value of the units at home (cost of the unit, scaled by hit points left) reaches `waveBase + waveStep x waves launched` (capped at `waveMax`) and `launchPct` percent of the enemy strength the AI believes in. `guardPct` percent of the value (the weakest units) stays home. The need shrinks by 1 percent per 20 ticks after 3,000 ticks without a wave, down to 40 percent, so an AI whose economy is dead still finishes a weak enemy.
- Target: the nearest known enemy building, else the nearest enemy unit in sight, else the stalest point of a 12-tile search grid. A search point that cannot be reached is marked visited.
- During a wave: retreat to the gather point when the own value near the front falls under `retreatBelowPct` percent of the enemy value there (towers count double); next target when one falls; reinforcements join when they are worth a fifth of the wave; focus fire (normal and hard): ranged units, siege and casters attack the most dangerous unit near the front (caster, siege, ranged, melee, workers).
- Harassment (hard): `harassSize` units of the faction's air role form a squad that attacks the enemy workers (`attack` on the nearest worker in sight, else attack-move to the enemy town hall) and falls back when outgunned.
- Scouting: after `scoutAtSec`, one unit (an army unit not in a squad, else a worker) is sent to the enemy start positions. The start positions come from `state.map.starts` (what a lobby shows); what stands there stays hidden until seen. The same unit explores near the base when a resource has no known node or an expansion is about to be wanted.
- Casters: auto-cast is switched on for unit-target heal and damage spells (all difficulties). Normal and hard cast by hand: heal the weakest friend, bolt the most dangerous enemy, area damage and slows on clusters of two or three (never on own units where the ruleset hurts them), buffs when a fight is on, reveal at the next search point. Every cast is checked with the engine's `checkCast` first.

## 4. Fairness

The AI reads the world only through `view.ts`:

- own entities: freely (an owner may);
- hostile units and buildings: only when `isEntityVisibleTo(state, me, e)` is true, the same query a player's client uses; allied vision is shared by that query;
- resource nodes: when the tile under the node is explored (terrain memory); the amount only while the node is in sight;
- enemy buildings it has seen are kept in `ai.known` and are forgotten when their ground is seen empty. Buildings it has not seen are never read.

A test fails if any other AI source walks `state.entities`. Attack-move orders need first contact; `attack` orders need a target in sight. A test that switches scouting off shows an AI that builds an army of 8 or more and never attacks because it never found the enemy.

The labelled cheats, both off by default and stored in the journaled setup: `cheat.fog` (reads every hostile entity, and the search grid counts as seen) and `cheat.incomePct` (adds that percent of its own gathering, 0 to 300).

## 5. Difficulty table (`difficulty.ts`)

| Parameter | easy | normal | hard |
| --- | --- | --- | --- |
| decision interval (ticks, reaction time) | 30 | 10 | 5 |
| commands per decision | 3 | 8 | 16 |
| skipped decisions (mistakes) | 40 % | 3 % | 0 % |
| build order time gates stretched to | 260 % | 100 % | 70 % |
| workers at most | 6 | 20 | 28 |
| queue depth per building | 1 | 2 | 2 |
| production buildings at most | 1 | 3 | 5 |
| town halls at most | 1 | 2 | 3 |
| towers per hall at most | 0 | 1 | 2 |
| first wave value, step, cap | 300, 100, 800 | 700, 250, 2,400 | 600, 300, 4,000 |
| wave needs this percent of the believed enemy | 60 | 120 | 140 |
| retreat below (percent of enemy near the front) | never | 60 | 70 |
| scouts at | 240 s | 150 s | 45 s |
| research, hand-cast spells, focus fire | no | yes | yes |
| harassing squad | no | no | yes (3 air units) |
| pulls workers against a small raid | no | yes | yes |
| recalls the wave when the base is in danger | no | no | yes |
| home guard kept back | 0 % | 10 % | 15 % |

Personalities (`PERSONALITY`, additive on top): `balanced` (none), `rusher` (waves 55 %, one base fewer, one tower fewer, expands later, launches at 30 points lower, build 20 % faster), `turtle` (waves 150 %, one more tower, launches at 20 points higher), `boomer` (waves 130 %, one more base, expands 3 workers sooner). `attachAi(..., { tune: { waveBase: 400 } })` overrides single parameters (integers; unknown keys are refused).

## 6. Tests (`packages/domain-rts/src/ai/*.test.ts`)

`ai.test.ts` (setup API, schema, unplugged hash, data validity of the four build orders), `determinism.test.ts` (3 runs, snapshot through JSON, pure `step`, replay of a human against an AI), `games.test.ts` (AI against AI, hard against idle and easy, teams, free for all, a table), `fairness.test.ts`, `legality.test.ts`, `perf.test.ts`, `lint.test.ts`. Numbers are in `.crew/done-r5.md`.

## 7. Known weaknesses

1. **Hard is not much better than easy when the matchup is equal, and loses when the faction is worse.** In a faction mirror (the same faction on both sides, 8 games over both seats) hard beat easy 5/8 (highmark), 4/8 (thornveil), 8/8 (halcyon), 5/8 (hollow). Hard in the second seat against easy, with the default factions, won 1 of 5 in fantasy (thornveil against highmark: heavy armour and flat armour make highmark's Shieldsman very strong against edge and pierce damage, which is ruleset data) and 4 of 5 in sci-fi. The reason is structural: on these maps income is capped by slots, not by workers (fantasy: one worker mines a node at a time, so about 140 gold per minute per mine whatever the difficulty), so difficulty cannot be bought with economy. The games that hard wins reliably are the ones in the brief: against an idle player (20 of 20, both seats) and against easy from the first seat (9 of 10).
2. A seat effect in mirrored games of equal AIs, and it does not point the same way everywhere: normal against normal over 6 seeds gave highmark 5:1 for the first seat, halcyon 0:6 (the second seat won every game), hollow 3:2. Fights between equal armies are decided by deterministic engine details (tick order, ids), not by the AI. A balanced test therefore has to play both seats, as `games.test.ts` does for hard against idle.
3. The fantasy economy is thin: lumber is finite (about 1,600 per two bases) and gold is slot-limited, so hard against hard in fantasy often reaches the tick cap (24,000) as a draw by attrition.
4. Naval units, transports and the Halcyon liftoff are not used. The AI never builds shipyards, extractors on oil, or lifts buildings. Air units are used for harassment and as army.
5. No retreat of single wounded units, no kiting, no use of high ground (the engine ignores it), no walls, no repair of damaged buildings (only unfinished sites are resumed), no tower rush defence beyond army and workers.
6. Resource nodes are read when their tile is explored, including when they vanish out of sight; the AI does not forget a depleted node it cannot see. Start positions of the other players are public.
7. Decisions batch commands by group; a group order replaces what the units were doing (focus fire and casts do not restore the wave order until the next decision).
8. Worker pull against a raid costs workers when the raid turns out to be bigger than estimated.
9. Rejections: a cast whose target changed during the windup is refused by the engine without a command (`rejected` event, command `cast`). The AI avoids healing the same unit twice. The 6-game legality runs saw none.
10. Verified on Node 26 only, like the rest of the sim.
