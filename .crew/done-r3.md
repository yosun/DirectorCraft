# R3 done: RTS domain integration (RealmCraft and OutpostCraft)

Repo `<repo>`. Owned paths: `packages/domain-rts/src/{capabilities,runtime,register,shortcuts,skirmish,save,reasons-ui}*`, `index.ts`, their tests and `src/testing/` fixtures, this file, `.crew/rts/host-wiring.md`, `.crew/surface-requests-r3.md`, gap rows G-RTS-120 to G-RTS-129. Nothing in `sim/**`, `ai/**`, `render/**`, `panels/**` or any other package was edited. No `pnpm add`, build, e2e or dev server was run. Nothing was run in a browser (see UNVERIFIED).

Both rulesets work end to end headless and in jsdom: a game can be set up, started, played by orders through the one dispatcher, journaled as plan section 3 says, reloaded from the journal with zero adapter calls, saved to a file and loaded again.

## 1. What was built

| File | What it holds |
| --- | --- |
| `runtime.ts` | `RtsRuntime`: owns the engine and the fixed-step driver (`sim/driver.ts`) behind an injected `Scheduler` (`now`, `request`, `cancel`). Pause, speed 0.5x to 4x (journaled commands the runtime follows), a hold for open overlays, hidden-tab pause, game-over stop. Implements `EngineView` for R4 (state, tick, alpha, subscribe, `subscribeEvents` before a sync drains the outbox, local player, clock, fog visibility). Before a game it serves a map-only preview and local player -1 (G-RTS-112 answered). Journaling: sync every 20 ticks (2 s) and snapshot every 600 ticks (60 s) through `core.engine(domain).commit`, a sync and snapshot at tick 0, a final sync and snapshot at game over; the tick-stamped orders come in through the dispatcher. Reload (`attach`): last snapshot or the recorded start, orders after it by tick, fast-forward through every recorded mark with `verify`, drain at each sync mark, resume at the last order's tick. Storage failure: the failed commit is kept, the game pauses with a sentence, `retry()` repeats the same commit. A hash mismatch is reported through core engine health and `status().diverged` and never throws; an unreadable snapshot makes the game `unavailable` with a sentence and leaves the journal alone. Probe for `window.__dc.rts()`. |
| `runtime-state.ts` | The domain state (versioned `v: 1`), the five domain events (`skirmish.started`, `order`, `sync`, `snapshot`, `clock`) with their Zod schemas, a total pure reducer, and the thin core entities of a sync (create per spawn, remove per death, never twice, never an unknown id). |
| `runtime-browser.ts` | The only file that touches `requestAnimationFrame`, `performance.now` and `visibilitychange`: `createBrowserScheduler`, `attachBrowser`, and `mountRts(registration, core)` (the host's one call). Nothing starts at import. |
| `capabilities.ts`, `capabilities-orders.ts`, `capabilities-card.ts`, `capabilities-game.ts` | One capability per order: move, attack-move, attack, patrol, hold, stop, follow, harvest, return-cargo, repair, set-stance, self-destruct, cancel-train, cancel-build, rally, liftoff and land (for the ruleset that has the hook), plus one per definition: `build-<building>` (16 or 14), `train-<unit>`, `research-<upgrade>`, `cast-<spell>`; game-level `start-skirmish`, `pause`, `resume`, `set-speed`, `resign`, `engine-sync`, `engine-snapshot`. All `undoable: false`; irreversible labels on self-destruct, cancel-construction and resign. Accepted target types (`map-point`, `enemy`, `own`, `unit`, `building`, `resource`, `entity`) match what R4's `pick` answers, and the registration order puts the targeted orders before the bare-ground move so right-click works. Eligibility: archetype list from the ruleset, ownership from core entity props, and a prerequisite that tries the order on a copy of the live engine (`dryRun`), so a refusal is the engine's own `REASONS` sentence, changes no authored state and queues nothing. Card metadata from a pure plan (`planFor`): 3x3 grid, pages Build, Train and Research, cell, key, icon ref, cost list, time, tooltip, requirement lines with live `met`, disabled reason (memoised per game tick). Key styles: RealmCraft mnemonic (Warcraft II: M move, S stop, A attack, P patrol, H hold, G harvest, R repair, B build, T train, U research ...), OutpostCraft the Q W E / A S D / Z X C grid by cell (StarCraft). Keys are unique on every page (see G-RTS-121). |
| `register.ts`, `register-panels.tsx` | `registerRtsFantasy`, `registerRtsScifi` (no arguments needed; options for scheduler, art, hooks, edge scroll). Archetypes for every unit, building and resource node (thin entities, art refs are slot ids), the build palette (keywords: name, faction, role) with R4-snapped placement judged by `validatePlacement`, targets, renderer from R4, panels from R4 in D2's slots (resource bar in `hud-top`, selection detail in `selection`, game controls with pause, speed and step in `controls`, production queue and research in `side`), overlays (skirmish setup, game menu with save, load, new skirmish and resign, result screen), alert bridge from engine events to the surface feed, `surfaceOptions` (3x3 card with pages, camera zoom 0.5 to 3, edge scroll opt-in, 24 wireframes, fog-aware lists through `visibleTo`, Esc opens the game menu, undo hidden), domain hotkeys F6 idle worker, F7 army, F8 town hall, Help, the typed shortcuts, the `rts` probe. |
| `shortcuts.ts` | Fixed typed phrases, same commands and dispatcher as the card (origin `typed`): "move group 1 to 40, 22", "attack group 2 to enemy base", "patrol selection to ...", "stop/hold selection", "train 3 workers", "research <upgrade>", "build barracks near base", "harvest gold with selection", "rally to ...", "pause", "resume", "speed 2x". Help says they are command shortcuts, not an AI. |
| `skirmish.ts` | `start-skirmish` arguments (seed, map size 64..128, faction, opponent faction, difficulty, computer style, 0 to 3 computer players, starting workers) and `buildSetup` (AI slots through R5's `attachAi`; 0 computer players gives a practice target nobody commands); the map-only preview state; the `resign` engine command (G-RTS-120). |
| `save.ts` | Save file: format, version, domain, ruleset id and hash, the whole journal. `parseSave` (never throws, refuses a newer version, another ruleset or a damaged event with a sentence, warns on a different rules hash), `importSave` (empty store only), `downloadText`. |
| `reasons-ui.ts` | Plain words for the engine's 67 reason codes (from `sim/reasons.ts`) plus this package's own, the forbidden-word list, `rejectedEventText`. |
| `index.ts` | Exports the registrations, runtime, browser adapter, save, setup, reasons, plan, and `sim`, `render`, `panels` as namespaces. The package `exports` map is unchanged. |

Design points worth knowing (full text in `.crew/rts/host-wiring.md` and the file headers):
- An order is a normal capability. Its `execute` journals a `order` domain event holding the `EngineCommand` with its tick; the runtime picks new orders out of domain state through a cursor and applies them at their tick. The producer of a train or research order and the tick (`args.at`) are captured in the payload at issue time by `resolveArgs`, so replay never depends on the live engine or on the host passing the surface `tick` prop (it still should, G-RTS-128).
- Domain state keeps only the orders since the last snapshot, so a 30 minute game stays small in memory; the journal keeps everything.
- One `start-skirmish` per journal (G-RTS-124): core's engine commit ids derive from the tick.

## 2. Checks (run in this session, shared tree, TMPDIR=$PWD/.tmp)

| Command | Result |
| --- | --- |
| `npx vitest run packages/domain-rts` (last full run) | 52 files, 608 tests: 607 passed, 1 failed (`sim/perf.test.ts` "rts-fantasy, sustained", a wall-clock gate at load average 27; passed in the two reruns of the file alone, see Flakes). My files, run together: 11 files, 135 tests, all passing (capabilities 43, runtime 22, shortcuts 16, register 16, golden 8, runtime-state 8, runtime-view 6, save 6, host 4, axe 4, runtime-browser 2) |
| `npx vitest run` (whole repo, last run) | 149 files, 1613 tests: 1610 passed, 3 failed, none in my files: `apps/host/src/domains.test.ts` x2 (the R0 stub assertion `capabilities` equals `[]`, now false because the registrations are real; belongs to the host stream, one-line fix in host-wiring.md section 2) and `apps/host/src/journal-load.test.ts` "FilmCraft: 1,000 moves" (1082 ms against a 1000 ms budget at load average 27; passed in the earlier full run) |
| `pnpm typecheck` | passes for every package (check:imports first, then `pnpm -r`) |
| `pnpm check:imports` | `import rules ok` |
| `node scripts/check-colors.mjs` | exit 0 (it does not scan `domain-rts`, G-RTS-111; no colour literal in any file R3 wrote, grepped) |

What the tests prove, by what was asked:
- **Zero adapter calls on replay, spy on every ruleset:** each test game registers an extra spy adapter; after a reload `adapterCalls`, `jobsSubmitted` and the spy are 0 (`runtime.test.ts`, `golden.test.ts`).
- **Replay equals live across a scripted 3,000 tick match with commands and snapshots**, both rulesets, with an AI opponent: harvest, build, train, stance, attack-move, patrol, rally; 151 syncs and 6 snapshots; a new core on the same store has the same engine hash, the same authored hash and the same full hash, no mismatch, and `core.replay()` gives the same full hash.
- **Reload mid-game and continue equals uninterrupted:** closed at tick 1313 (not a sync tick), continued to 3,000 with the same script (stable command ids make the repeated orders recorded replays): same engine hash, same authored hash, same sync ticks.
- **A rejected command changes no authored hash:** orders for an enemy unit, a building that cannot move, nobody selected, a worker that cannot train, an unaffordable queue; authored and engine hashes equal before and after, nothing queued, the journal grew only by rejection records.
- **Storage-failure pause:** the store throws on append; the game pauses at tick 20 with a sentence, stepping does nothing, `retry()` fails while the store fails and succeeds after; the journal holds syncs at 0, 20, 40, 60 once each and the engine and authored hashes equal a game that never failed.
- **Hash mismatch and bad snapshot:** a tampered sync hash loads with `diverged: true`, core health `mismatch` naming tick 60, no throw; a tampered snapshot makes the game `unavailable` with a sentence.
- **Golden journals:** `src/testing/golden-rts-fantasy.json` (272 KB) and `golden-rts-scifi.json` (119 KB): a 760 tick practice game each, orders after the last snapshot. Test: load, same engine, authored and full hashes, same sync and snapshot counts, zero adapter calls, orders stamped, continue playing equals playing straight through, save file round trip. Re-record only with `UPDATE_GOLDEN=1` for a versioned change (G-RTS-129).
- **Capability eligibility, reasons coverage, hotkey grid:** see `capabilities.test.ts` (43 tests). Every engine reason code has a sentence with no forbidden word; every card command has slot, key, icon, tooltip, cost and time where it applies; no key is used twice on a card page; no two commands of one kind of unit want one cell, and a sub-page leaves the Back cell free.
- **Minimal host through public imports** (`@directorcraft/core`, `@directorcraft/surface`, `@directorcraft/domain-rts`): jsdom, fake scheduler, `DirectorSurface` mounted; the setup dialog opens by itself, "Start skirmish" starts the game, five seconds of game time give syncs at 0, 20, 40, the HUD shows resources and the clock, a selected worker shows the card with the ruleset's keys, the surface's own `surfaceKeys()` probe reports no conflict, a card click is stamped with the engine tick, Undo is absent, the build page lists the buildings, Pause from the HUD is a journaled command and stops the ticks, a reload resumes at the last sync. axe: no serious or critical issue on the setup dialog, the HUD, the build page, the game menu and the result screen, both rulesets, both themes (jsdom).

Measured (Node 26, Apple M-series, loaded machine, 128x128, 4 players, hard AIs, 3,000 ticks): 0.18 ms per tick including journaling, `dryRun` 0.08 ms, journal 1.2 MB for 3,000 ticks (snapshots dominate), reload 25 ms. These are small armies; the 400 unit figures are in `done-r1.md` and `done-r2.md`.

## 3. Flakes and diagnoses, by name

- `packages/domain-rts/src/sim/perf.test.ts` "rts-fantasy, sustained (a new order for each unit about every 20 s)": failed once inside the parallel full run (load average 27, 6.8 s), passed twice alone. R1's known wall-clock gate (G-RTS-82). Not mine.
- `packages/domain-rts/src/ai/perf.test.ts` (two cases, "armies in contact") failed in the first run of the package while R5 was still editing (they assert 400 or more units alive); they pass in the later runs. R5's.
- `apps/host/src/journal-load.test.ts` "FilmCraft: 1,000 moves of the three performers": 1082 ms against 1000 ms once, under load. Host's.
- Nothing in R3's tests was flaky in any run (each file passed in every run since it was written).

## 4. UNVERIFIED

- Nothing was seen in a browser. The real `requestAnimationFrame` loop, the visibility listener, the canvas drawing with a live game, the HUD layout with the 3x3 card, the setup dialog look, the overlays' focus handling in a real layout, and frame rate with 400 units are untested. The fake window in `runtime-browser.test.ts` stands in for the browser.
- Real IndexedDB behaviour (the quota error, the write-behind timing) is untested; the failure test uses a store that throws.
- Card icons show initials until the surface can resolve art refs (G-RTS-123); art packs have not been run through the runtime.
- The bundle size of `domain-rts` (engine, renderer, AI, panels) was not measured: no build.
- Determinism was exercised on Node (V8) only (G-RTS-83).

## 5. Not built, said plainly

- Auto-cast toggles for spells (the engine has `cast` with `auto`; no capability).
- `load` and `unload` of transports (the engine has no handlers).
- A second game in the same journal (G-RTS-124); save slots (host work, G-RTS-64); a spectator or replay mode (G-RTS-65).
- Sound.
- Cheat flags of the AI (R5 has them) are not on the setup panel; computer style and difficulty are.
- Income per minute and other history-based readouts (R4 notes the same).

## 6. Gaps and requests

Rows G-RTS-120 to G-RTS-129 in `<repo>/.crew/rts/platform-gaps.md`: resign in the sim, hotkey conflicts by archetype, card refresh on engine ticks, icon resolver, one game per journal, reload resumes at the last mark, placement ghost vs engine, palette filter, host mounting, golden journals as an alarm. Requests with the exact change wanted: `<repo>/.crew/surface-requests-r3.md`. Host instructions: `<repo>/.crew/rts/host-wiring.md` (mount call, `tick` prop, Reset, IndexedDB, art studio and CSP as an owner decision, save and load, probes, e2e notes).

## 7. Commits (R3 only, no `git add -A`)

`084d44b` first domain integration, `7a9c0ff` AI setup through `attachAi`, timed orders and the main tests, `d37cf5e` browser adapter, state and save tests, host guide, requests and gaps, `479da81` engine view, hotkey, fog, palette and placement tests, `b7066a1` axe and labelled seed field, plus the commit holding this report.

Skipped or not checked: a browser run, real IndexedDB, bundle size, the 400 unit match with the runtime in the loop (the engine perf is R1's and R2's numbers). Risk: the golden journals pin the engine; any change to the rules, the map generator or the snapshot schema turns `golden.test.ts` red on purpose, and the stream that changes them must version it. The host test file `apps/host/src/domains.test.ts` is red until the host updates its stub assertion.
