# R5 done: RTS skirmish AI

Stream R5. The AI is an engine system: its decisions are a pure function of the engine state and its own serialisable state, so its commands are never journaled and replay recomputes them. Behaviour, difficulty table, R3 hook-up and known weaknesses: `<repo>/.crew/rts/ai-notes.md`.

## What was built

- Economy manager: income ledger, worker assignment and balance between node types, town hall rally to the short resource, worker production, supply buildings ahead of the cap.
- Production manager: data-driven build orders per ruleset and faction (four tables, original names), reserve of the cost of the step in progress, army composition by ratio, research order, towers, extractors, expansions when the mines near the base run out (or by gate), rescue of abandoned construction sites. Placement search around the base with the engine's own `validatePlacement` (builder reachability, power field, creep, gaps).
- Army manager: gather point and rally, base defence, attack waves with strength comparison, retreat, reinforcements, focus fire, a harassing squad (hard), worker pull against a small raid.
- Scouting and exploring, a search grid for finding what is left of the enemy, caster handling (auto-cast plus hand casts).
- Fairness: `view.ts` is the only file that walks the entity table; hostile entities are read only through `isEntityVisibleTo`; enemy buildings are remembered in AI state and forgotten when their ground is seen empty. The labelled cheats (`fog`, `incomePct`) are off by default and stored in the journaled setup.
- Difficulty (easy, normal, hard) and four personalities as data, with a reaction-time model (decision interval in ticks, command budget per decision, skipped decisions).
- Setup API `attachAi(setup, { playerId, faction, difficulty, personality?, cheat?, tune?, team?, name? })`, `aiStateSchema` (Zod, `schemaVersion` 1) validated by `restore`. Two or more AIs and teams work. R3's `skirmish.ts` already uses it.

## Files

New, all under `<repo>/packages/domain-rts/src/ai/` (3,271 lines of source, 838 of tests and kit):
`index.ts options.ts schema.ts create.ts setup.ts system.ts mind.ts view.ts economy.ts production.ts placement.ts army.ts scout.ts spells.ts util.ts buildorders.ts difficulty.ts`, tests `ai.test.ts determinism.test.ts games.test.ts fairness.test.ts legality.test.ts perf.test.ts lint.test.ts`, kit `testkit.ts` (not exported).

Docs: `<repo>/.crew/rts/ai-notes.md`, this file, rows G-RTS-130 to 134 in `<repo>/.crew/rts/platform-gaps.md`.

Additive changes to engine files (13 lines, `git diff` of the commit shows nothing else):
- `<repo>/packages/domain-rts/src/sim/state.ts`: `PlayerSetupSchema.ai` (optional `AiOptionsSchema`: personality, cheats, parameter overrides).
- `<repo>/packages/domain-rts/src/sim/engine.ts`: `registerSystem('ai', SYSTEM_ORDER.ai, aiSystem)`, `seedAi(state, setup.players)` at the end of `createEngine`, and `restore` validates `ext.ai` with `aiStateSchema` (`SnapshotError` code `schema`).

No golden was re-pinned. All sim goldens, the R3 golden journals and the scripted matches pass unchanged: games without a player that has `controller: 'ai'` and a difficulty get no AI state, and `ai.test.ts` checks that their hash is identical with the `ai` system unregistered (400 ticks, both rulesets). I did not touch R3's files.

## Checks (repo root, last run, shared tree)

| Check | Result |
| --- | --- |
| `npx vitest run packages/domain-rts` | 55 files, **674 tests passed**, 0 failed. Two consecutive runs gave the same (31 s each) |
| `npx vitest run packages/domain-rts/src/ai` | 7 files, **79 tests passed** (ai 18, lint 17, determinism 9, legality 8, fairness 8, games 15, perf 4), 27 s |
| `pnpm --filter @directorcraft/domain-rts run typecheck` | clean |
| `pnpm check:imports` | `import rules ok` |

No `pnpm build`, e2e or dev server was run, as instructed. Disk had 13 to 17 GiB free during the session.

What the tests prove:
- Determinism: the same seed gives the same winner, final tick and final hash on 3 runs (fantasy hard against normal, capped at 9,000 ticks: hash `e0d31d5d533c97fb`; sci-fi hard against hard, winner player 1 at tick 8,350: hash `d9692936abc8530a`); a different seed plays differently; a snapshot taken at tick 2,400 (through JSON) and restored continues identically for 2,600 ticks, AI state included, in both rulesets; pure `step` equals `stepInPlace`; a human against an AI replays from the human commands alone (fresh engine and mid-game snapshot with `fastForward`); the AI state is hashed.
- Fairness: only `view.ts` walks `state.entities`; with scouting switched off an AI that has 8 or more army units and 6,000 ticks never issues an attack or attack-move and never has contact; in whole games in both rulesets every `attack` names a target visible to the player at that tick and no attack-move precedes first contact (fantasy: 304 AI commands, 19 attack, 64 attack-move; sci-fi: 1,184 commands, 24 attack, 907 attack-move); the view remembers a building in sight, forgets it when the ground is seen empty and never reads one in the fog; the fog cheat finds the enemy within 20 ticks (the honest AI does not in 1,500); the income cheat (+100 %) raises stock plus assets after 2,400 ticks from 2,230 to 3,576.
- Legality: across 6 whole games per ruleset (all difficulty pairings) the AIs issued 1,812 commands in fantasy and 1,106 in sci-fi; the engine refused **0** at issue and emitted **0** `rejected` events for them. Reasons list: empty. (During development the engine's own windup check refused one `cast` in a hard-against-hard fantasy game, "target-full-health", two healers on one target; fixed, see G-RTS-133.) The bound in the test is 3 refusals.
- Supply: in 3 hard-against-idle games per ruleset the AI's `used` never exceeded `cap`. In games with an enemy that destroys supply buildings `used` can exceed `cap` after a loss; that is not counted against the AI.
- Economy: by minute 5 (3,000 ticks) every difficulty has gathered more than 1,200 resources and its income never stopped (table below).
- Lint: the sim source lint (no `Date`, `performance`, `Math.random`, transcendental `Math`, `**`, timers, host globals, floats, float arrays) plus `Math.round` and `ceil` and an unsorted `sort()` passes over `ai/**`; the only generator is the engine PRNG.

## Game results

All on a 64x64 map unless noted, seeds given, tick cap 24,000 (a game that has no winner at the cap is a draw by timeout). 10 ticks = 1 second, so 6,000 ticks = 10 minutes. Printed by `games.test.ts` ("report").

| Game | Ticks | Result |
| --- | --- | --- |
| rts-fantasy easy vs easy, seed 41 | 11,740 | player 0 |
| rts-fantasy normal vs normal, seed 41 | 8,283 | player 0 |
| rts-fantasy hard vs hard, seed 41 | 24,000 | draw (timeout) |
| rts-scifi easy vs easy, seed 41 | 9,600 | player 1 |
| rts-scifi normal vs normal, seed 41 | 7,830 | player 0 |
| rts-scifi hard vs hard, seed 41 | 19,629 | player 1 |
| rts-fantasy hard vs idle, seeds 11 to 15, hard in seat 0 | 5,351, 5,068, 5,313, 5,278, 5,029 | hard wins all 5 |
| rts-fantasy hard vs idle, seeds 11 to 15, hard in seat 1 | 4,695, 5,141, 5,161, 5,172, 4,632 | hard wins all 5 |
| rts-scifi hard vs idle, seat 0 | 3,985, 3,798, 3,925, 3,842, 3,739 | hard wins all 5 |
| rts-scifi hard vs idle, seat 1 | 2,563, 2,446, 3,568, 2,431, 3,822 | hard wins all 5 |
| rts-fantasy hard (seat 0) vs easy, seeds 11 to 15 | 7,743, 10,516, 10,873, 8,206, 7,720 | hard wins all 5 |
| rts-scifi hard (seat 0) vs easy, seeds 11 to 15 | 5,726 (easy won), 4,516, 10,252, 5,158, 7,546 | hard wins 4 of 5 |
| rts-fantasy 2v2 normal, 96 map, seed 9 | 12,321 | team of players 0 and 2 |
| rts-scifi 2v2 normal, 96 map, seed 9 | 6,692 | team of players 0 and 2 |
| rts-fantasy free for all hard/normal/easy, 96 map, seed 3 | 10,779 | player 0 (hard) |
| rts-scifi free for all hard/normal/easy, 96 map, seed 3 | 11,871 | player 0 (hard) |

Bounds asserted: hard against idle within 8,000 ticks (fantasy) and 6,000 (sci-fi), in either seat, all 5 seeds; hard in the first seat against easy: at least 4 of 5 games, each won within 14,000 (fantasy) and 12,000 (sci-fi) ticks.

Not asserted, measured (see ai-notes section 7 and gap G-RTS-130): hard in the second seat against easy with default factions won 1 of 5 in fantasy and 4 of 5 in sci-fi; in a same-faction mirror over both seats (8 games each) hard beat easy 5/8 (highmark), 4/8 (thornveil), 8/8 (halcyon), 5/8 (hollow).

Economy by minute 5 (an AI of each difficulty against an idle player, seed 5; `legality.test.ts`):

| | easy | normal | hard |
| --- | --- | --- | --- |
| rts-fantasy gathered (gold + lumber) | 610 + 1,020 | 680 + 1,130 | 690 + 1,130 |
| rts-scifi gathered (minerals + gas) | 1,500 + 0 | 1,500 + 464 | 1,456 + 440 |
| commands issued in 5 minutes | 39 / 22 | 47 / 43 | 46 / 40 |

## Perf (AI system alone, process CPU time, Node 26.5, Apple M3 Max, machine not quiet)

2 hard AIs, 128x128, 408 units after adding 200 per player (hit points x200 so all stay alive in the fight), 150 ticks warm-up then 600 measured. The system is wrapped in a meter that reads `process.cpuUsage()` around each call. Gate: under 1 ms on average.

| Scenario | rts-fantasy avg / p95 / max | rts-scifi avg / p95 / max |
| --- | --- | --- |
| armies apart (the AIs scout and build) | 0.04 to 0.08 / 0.11 to 0.28 / 1.2 to 2.9 ms | 0.04 to 0.06 / 0.08 to 0.16 / 0.7 to 1.7 ms |
| armies in contact (200 hostile units in sight of each AI) | 0.15 to 0.22 / 0.60 to 1.00 / 3.5 to 5.6 ms | 0.11 to 0.14 / 0.29 to 0.46 / 2.6 to 5.1 ms |

The ranges cover several runs on a machine that was not quiet. A decision costs about 0.3 to 1 ms (hard decides every 5 ticks); the worst single tick (a decision that also searches for a building spot or orders 200 units) stayed under 6 ms.

## Gaps filed

`<repo>/.crew/rts/platform-gaps.md`: G-RTS-130 faction balance decides games more than difficulty, G-RTS-131 economy shape (fantasy slot-limited gold, finite lumber, draws by attrition), G-RTS-132 no engine memory of what a player saw, G-RTS-133 windup refusals of a cast carry no id, G-RTS-134 not run in a browser or on another engine.

## Known limits

Full list in ai-notes section 7. The ones that matter most:
- Difficulty differences hold against an idle player and from the first seat with the default factions; they do not hold in every faction pairing or seat (numbers above). Income is slot-limited by the ruleset, so a hard AI cannot out-earn an easy one.
- Fantasy hard against hard often ends in a timeout draw at the 24,000-tick cap.
- Naval and transport units, liftoff, repair of damaged buildings, kiting and walls are not used.
- Start positions of the other players are public (as in a lobby); resource nodes are read when their tile is explored, and a node that vanishes out of sight is noticed at once.
- Only Node 26 (V8) was run; nothing ran in a browser.

## Flakes and diagnoses

None recorded. No test is time-gated except `perf.test.ts` (process CPU time, 1 ms gate, measured 0.04 to 0.22 ms). The heavy test files set `vi.setConfig({ testTimeout: 300000 })` (the longest, `games.test.ts`, takes 26 s). Tuning notes that cost time: an expansion at an unexplored mine was the biggest self-inflicted loss (a scout worker kept walking instead of mining; fixed by exploring only when an expansion is about to be wanted), and a hard wave launched on an underestimate of the enemy army lost its whole army (fixed: no small waves, the need only falls after a long wait).

## Commits

`ef8bb3a` the AI, `attachAi`, state schema, perf test; `fb3f3bd` tests and tuning; docs commit follows (`git log -- packages/domain-rts/src/ai .crew/rts/ai-notes.md .crew/done-r5.md`).
