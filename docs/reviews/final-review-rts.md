# Independent review: RTS vertical (RealmCraft, OutpostCraft, Art add-on)

Reviewer: independent worker, did not build it. Report only: no source, test, doc or steering file was edited, nothing committed or pushed.
Audited commit: `f9416c1` (HEAD when I started, exported with `git archive` to `.tmp/review-rts-src`). HEAD moved to `559bd0a` during the review (a surface prompt-punctuation fix, three e2e test titles, `hint.ts`); none of my findings touch those files.
Date: 2026-11-30. Browser: headless Chromium, SwiftShader (software WebGL), macOS M1 Max. Preview of the production build on port 4981 (default build) and 4982 (`DC_ALLOW_FAL=1` build). All servers and daemons are stopped.
Evidence: `docs/work-log/review-evidence/rts/` (scripts, logs, outputs), screenshots `docs/screenshots/review-rts-*.png` (117 files).
Real fal calls: none. Every fal host was intercepted with `page.route` and answered by a stub.

## 0. Verdict per area

| Area | Verdict | One line |
| --- | --- | --- |
| 1 Feature completeness vs plan section 2 | **PARTIAL** | Both games are playable for a whole skirmish by mouse and card, but edge pan is absent in the shipped build and the game-over card is clipped so the Victory or Defeat words cannot be seen. |
| 2 Correctness | **PASS** | Determinism, snapshot, fast-forward, replay with zero adapter calls, journal versions, quarantine, rejected commands: all hold under my own tests. One hostile-file memory problem (F-06). |
| 3 Honesty | **PARTIAL** | Status words and labels are right. `tasks.md` section 20 still lists five fixed defects as BLOCKED, and its axe claim is false for any multi-unit selection. |
| 4 fal add-on | **PASS** | Key found in exactly one place (the documented localStorage entry, only when ticked). Zero requests on idle, mount, reload. Large list of UNVERIFIED items remains (section 6). |
| 5 Production bar | **PARTIAL** | No overflow at three sizes, no console errors, offline clean, bundle under budget. axe serious on every multi-unit selection; game-over unreadable; manual UX acceptance and real-GPU numbers not done. |
| 6 Architecture | **PASS** | Import rules, no cycles, public-only exports, core headless, `pnpm audit` clean. |
| 7 Visual acceptance | **PARTIAL (weak)** | Reads as a top-down tile game with a HUD band; it does not yet read as Warcraft II or StarCraft. Details in section 7. |
| 8 Gates | **PASS** | All commands green. `e2e:prod`: 238 of 241 in one full run, the 3 failures passed 12 of 12 on rerun (they ran while I loaded the machine). |

Overall: **the RTS vertical does not yet meet the production bar and does not fully meet the plan's feature floor.** It is close. Shortest list of things that must change is in section 9.

## 1. Findings (ranked)

| Id | Sev | Area | Finding | Evidence | Suggested fix | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | **High** | 1, 5, 7 | **The game-over card is clipped.** On defeat, victory or resign the only visible things are the two buttons "Play again" and "Keep looking at the map". The heading (Victory, Defeat), the sentence, the game length and the results table are cut off. Screen-reader text is intact, so every e2e and axe check passes. Reproduced at 1280x720 (both themes), 1024x768 and 390x844. | `go1.mjs` output: `.dc-overlay` box 480x43 px with `overflow:auto`, `scrollHeight` 295, `clientHeight` 39; `.rts-gameover-card` at y=98..393, outside the 43 px panel. Screenshots `review-rts-gameover-1280x720-Ske.png`, `-Neu.png`, `-1024x768-Ske.png`, `-390x844-Ske.png`, plus `review-rts-RealmCraft-assault.png` (a real Victory) and `review-rts-RealmCraft-ai-timeline.png` (a real Defeat). CSS: `packages/surface/src/rts.css:255-268` (`.dc-overlay`, `transform`, `overflow:auto`, `max-height`) and `:612-618`; card `packages/domain-rts/src/panels/panels.tsx:384`, `panels.css:276`. Likely cause: the full-window `.rts-gameover` wrapper is positioned inside a transformed, scrolling overlay, so its box is the 43 px panel. | Render the card as the overlay itself (no nested absolute wrapper), or give the wrapper `position: fixed` outside the transformed parent. Add a pixel check (`elementFromPoint` on the heading, or a screenshot diff), not `toBeVisible`. | surface + domain-rts |
| F-02 | **High** | 1 | **Edge pan is missing in the shipped game.** Pointer at all four map edges for 1.2 s: camera unchanged. The surface supports it (`options.camera.edgeScroll`), RealmCraft and OutpostCraft register it as `edgeScroll: opts.edgeScroll ?? false`, and the host calls `registerRtsFantasy` and `registerRtsScifi` with no options. `platform-gaps.md` G-RTS-58 says "fixed", the plan floor lists "scroll and edge pan". | `snip/s19.js` run: `edge right/left/top/bottom {"x":19,"y":18,...} -> same`. `apps/host/src/domains.ts:36-37`, `packages/domain-rts/src/register.ts:163`, `packages/surface/src/DirectorSurface.tsx:746-790`. | Pass `{ edgeScroll: true }` from `domains.ts`; add an e2e that moves the pointer to an edge and reads `surfaceCamera()`. | host |
| F-03 | Medium | 5 | **axe `label-content-name-mismatch` (serious) on every multi-unit selection**, in both games, at all three sizes, in the HUD, each drawer, and help. Selection-grid buttons show "S7" or "F1" but are named "Serf 78, Serf. Click to select only this one...". `a11y-rts.spec.ts` only selects one unit, so T-505 "zero serious or critical" is not true for the normal play state. The visible labels (initial plus id) are also cryptic for a first-time user. | `vp1.mjs` output (`vp1-RealmCraft.txt`, `vp1-OutpostCraft.txt`); `axe2.mjs`: one unit gives no violation, four serfs give 4 nodes. Button source `packages/surface/src/HudParts.tsx:34`. | Put the unit name in the visible text (or a unit icon plus name), or start the `aria-label` with the visible text. Extend the axe spec to a box selection. | surface |
| F-04 | Medium | 1 | **Hollow Brood larvae are invisible.** The setup text promises "Units hatch from larvae", the sim refuses training with "No larva is ready yet" (`sim/reasons.ts:44`), but no panel shows how many larvae a nest has (`grep -i larva` over `panels/`, `render/`, `reasons-ui.ts`: no hit). The selected Brood Nest panel lists Trains, Accepts, Supply, nothing about larvae. | `snip/o8.js`, `snip/o9.js` outputs; screenshot `review-rts-OutpostCraft-hollow-nest.png`. | Show larva count (and cap) on the nest panel and on the train card. | domain-rts |
| F-05 | Medium | 1 | **Supply display ignores queued units.** With 6 of 8 food used and 2 Shieldsmen queued the bar says "Food 6 / 8, 2 free"; the third train is refused with "Not enough supply. Build more supply buildings." The sim counts queued supply (`queuedSupply`), the label does not (`panels/selectors.ts:39-40`: `cap - used`). | `snip/s8.js` output; screenshot `review-rts-RealmCraft-supply-block.png`. | Subtract `queuedSupply` in the label, or show "(2 reserved)". | domain-rts |
| F-06 | Medium | 6 | **A saved game of about 10 MB can exhaust the heap.** The size cap is 64 MB, but `parseSave` hands `events: z.array(JournalEventSchema)` an array of millions of invalid entries; zod builds one issue per entry. In Node: 800k bogus entries (1.6 MB file) take 1.1 s; 5M entries (about 10 MB) abort with "JavaScript heap out of memory" at 4 GB. A tab would hang or crash on "Load a saved game". No data is lost (the import happens after validation), nothing is written. I did not run this in the browser. | `adv-journal.test.ts` test 2, `BOMB=50000/200000/800000` timings; first run crashed (FATAL ERROR: Ineffective mark-compacts). `packages/domain-rts/src/save.ts:25`. | Cap `events.length` before schema parsing (a 33-minute game is about 2,250 events; 100,000 is generous) and use `safeParse` per record with early exit after N failures. | domain-rts |
| F-07 | Low | 4 | The `DC_ALLOW_FAL=1` build adds only `queue.fal.run`, `rest.fal.ai` and `*.fal.media`. The add-on's key hosts and `host-wiring.md` section 7 also list `api.fal.ai` and `fal.run`. In that build a fetch to `api.fal.ai/v1/models/pricing` (the `checkConnection` call) and `fal.run` is blocked. | `csp1.txt`: `api.fal.ai blocked`, `fal.run blocked`. `apps/host/src/csp.ts:19`, `packages/addon-art/src/credentials.ts:15`. | Either add the two origins to the opt-in policy or drop them from `KEY_HOSTS` and the docs. | host / addon-art |
| F-08 | Low | 3 | **Stale claims.** `tasks.md` T-502, 503, 506, 508, 510 are still `[~] BLOCKED` although G-RTS-171, 173, 175, 176, 177 are fixed and I verified 171, 173, 176 live. T-516 ("Victory by play") says unrun; I won a game by play (below) but no spec does. `e2e/task-rts-shared.ts:60-61` keeps a dead `KNOWN_DEFECTS` constant and its comment (no `test.fail` use remains); `a11y-rts.spec.ts:42` still has a RTS_KNOWN_DEFECTS comment. | `tasks.md:342-350`; `grep KNOWN_DEFECTS e2e`. | Update `tasks.md`, delete the constant and comments, add a Victory spec. | docs / e2e |
| F-09 | Low | 3 | The Reset dialog says "The 1139 commands you issued in this domain" and "395 commands" after about 60 real orders. The count includes the system sync and snapshot commands. | `snip/s22b.js`, `snip/s28.js`; `packages/surface/src/ResetDialog.tsx:55`. | Count player-origin commands only. | surface |
| F-10 | Low | 1 | First-run help and the setup dialog both open, and the game clock runs while a first-time user reads help (tick 18 when the help is on screen; G-RTS-178 is still open). | `explore1.mjs`, screenshot `review-rts-RealmCraft-start.png`. | Hold the clock while the first-run help is open. | host / surface |
| F-11 | Low | 1 | Small text and convention items seen while playing: Space does not pause (no pause hotkey); F8 selects the town hall but does not centre the camera; the placement ghost says "Something is already built there." over a tree or a mine; two different Outpost buildings both show the badge "BL" (Lattice Lab, Launch Cradle); "Raise a Anchor Platform"; command cards use two-letter badges instead of icons (G-RTS-123 open); an accepted local order reads "confirmed" (for example "Attack: confirmed. Source: Local simulator."), which says the order was accepted, not that anything happened. | Outputs of `s18.js`, `s3.js`, `o4.js`. | Copy and key fixes. | domain-rts / surface |
| F-12 | Low | 1 | The Build card page stays open after a train or build, so the next `T` means a different command. In `s16.js` pressing `T` then `B` on the Muster Hall twice trained a Stonehurler (140 gold, 100 lumber, 3 food) instead of a Bowman. Same for `T` on the research page (Tempered Steel). A person pressing keys quickly will do this. | `s16.js` output (`u98 Stonehurler`). | Return the card to its root page after a successful train, research or build. | surface / domain-rts |
| F-13 | Info | 2 | Journal growth is linear and unpruned. 33 game minutes: 4.4 MB save file, 2,246 events, 999 syncs, 34 snapshots at about 52 KB each (40 percent of the size). Pretty-printed export 11.4 MB. 2000 accepted orders in 108 ms add 4,000 events. The 64 MB load cap is about 8 game hours. | `adv-journal.test.ts` (1.93 MB at 7,749 ticks, 389 syncs, 14 snapshots; Outpost 0.79 MB, 252 syncs, 10 snapshots), `perf4.mjs`, `adv-cmd.test.ts`. | Keep only the last N snapshots after a newer one is confirmed, or accept and document. | domain-rts |
| F-14 | Info | 5 | A cold first game start costs 1.8 to 2.3 s of native time (no JS long tasks; 1.89 s of 2.26 s was "(program)") in RealmCraft under SwiftShader, 0.13 s for the next launch in OutpostCraft. Load to the setup dialog is 0.5 s. Likely software-GL shader work; real GPU not checked. | `perf2.mjs`, `perf3.mjs`. | Measure on a real GPU. | h (integration) |
| F-15 | Info | 8 | Three e2e failures in the first full `e2e:prod` run, while my own vitest runs were using the machine: `keyboard-walk-rts` RealmCraft/Neutral (814 ms), `task-aws` "2 of 3 ready" group recall (selection empty after pressing `1`), `task-rts` test 7 resource amount (110 not below 105). All three passed 12 of 12 on `--repeat-each=3` alone. | `e2e-prod-run1-final.txt`, `e2e-prod-rerun.txt`. | Make those three waits poll on the state they read. | e2e |

No Critical finding. No resource, supply or hit-point value went negative, no duplicate entity id appeared, no entity left the map, and no rejected command changed a hash in any test I ran.

## 2. Feature floor (plan.md section 2), played in the browser with real mouse and keyboard

Test method: RealmCraft was played from setup to Victory by play (practice target, 12 Shieldsmen, typed shortcut "attack selection to enemy base", Victory at tick 18,766, screen `review-rts-RealmCraft-assault.png`) and to Defeat twice (Easy and Normal computer). OutpostCraft: Halcyon (conduit, power ghost, train) and Hollow Brood (nest, train) started and driven; the combat, spell and tech chain on both rulesets come from the repo's e2e test 7 and 10, which I re-ran (see section 8).

| Floor item | RealmCraft | OutpostCraft | How tested |
| --- | --- | --- | --- |
| Tile map, terrain, passability | PRESENT | PRESENT | water, trees, mines seen on screen; sim tests |
| Fog of war and shroud | PRESENT | PRESENT | black unexplored, lit vision circle; "You have not explored that ground yet." on the ghost. The explored-but-dark memory was not separately judged. |
| Minimap click-to-jump, pings | PRESENT (jump), PARTIAL (pings) | same | camera went (19.75,12.5) to (48,44.8) on a minimap click. Alerts have "Go" buttons; a ping on the minimap was not checked. |
| Scroll, edge pan, zoom, camera hotkeys | **PARTIAL** | **PARTIAL** | arrows, buttons, wheel zoom 1 to 1.57, minimap drag work. **Edge pan missing (F-02).** F8 selects the hall, no centre. |
| Idle worker (F6), army (F7) | PRESENT | PRESENT | F6 picked a worker, F7 picked 7 army units |
| Two or three resources, supply, harvest loops, drop-off | PRESENT | PRESENT | gold +100 per 400 ticks for 3 workers, lumber, food cap 4 to 16 |
| Depletion | PARTIAL | PARTIAL | alert exists in sim (`resource-exhausted`); I did not deplete a mine |
| Build costs, refunds on cancel | PRESENT | PRESENT | costs paid on placement; train/cancel cycles gave no gain (`adv-engine.test.ts`) |
| Build menu, ghost valid/invalid with plain reason | PRESENT | PRESENT | "Something is already built there.", "You have not explored that ground yet.", "Build inside the power field of a power building." (G-RTS-173 verified fixed) |
| Construction progress | PRESENT | PRESENT | "Construction 59 percent" on the panel; "Granary is ready." alert with Go |
| Production queues (cap 5 with a reason), rally | PRESENT | PRESENT | "The production queue holds 5 items. Cancel one or wait."; rally order accepted |
| Research, tech prerequisites | PRESENT | PRESENT | Keen Sight 100 gold paid, "already being researched"; Lore Hall needs Muster Hall |
| Click, Shift-click (toggle), box, double-click kind, control groups, Shift+N | PRESENT | PRESENT | `s1.js` selection results |
| Attack-move, patrol, hold, stop, repair | PRESENT | PRESENT | each accepted; attack-move killed the practice target |
| Follow | PARTIAL | PARTIAL | engine command exists; no card or click path tried by me |
| Formation move | PARTIAL | PARTIAL | engine `formation` flag; nothing visible to judge |
| Queue with Shift | PRESENT | PRESENT | "Repair (queued)"; an engine chain of build then build with `queue:true` built both (`adv-queue.test.ts`, RealmCraft) |
| Command card with hotkeys, rebindable Keys panel | PRESENT | PRESENT | |
| Damage and armour types, range, projectiles, splash, spells with cooldown and mana, corpses, high ground, line of sight | PRESENT (code and tests) | PRESENT | sim files and rules data present; spell cast is exercised by e2e test 7 which passed on rerun x3 for each ruleset. I did not watch splash or corpses. |
| Skirmish AI: build order, harvest, expansion, waves, difficulty | PRESENT | PRESENT | Normal AI: 5 units at 0:50, 25 units and 12 buildings at 9:34; it killed 2 of 4 idle workers at about 3.5 min and the town hall at about 9.5 min. Easy killed my weak bot (3 Shieldsmen) at 11:55 with 14 units left. Expansion was not looked for. |
| New skirmish setup, win and lose, pause, speed | **PARTIAL** | **PARTIAL** | Victory and Defeat both occur and the result is correct; **the result card is clipped (F-01)**. Pause button and 0.5x to 4x work; no pause hotkey. |
| Save and load through the journal, reload, reset (New skirmish) | PRESENT | PRESENT | Save to file (4.4 MB), reload while paused: same tick 19989, same hash `1615136a75de20fc`. Load of the file: 19961 ticks in 484 ms. Reload of a 20k-tick journal: 606 ms. New skirmish asks first and offers "Export journal first". |
| Replay | PRESENT | PRESENT | reload and golden replay (section 3) |
| Undo | PRESENT (explained) | PRESENT | "Orders are final here, so there is no Undo." |

**Playable by a first-time user from on-screen text alone?** Yes for the core loop in both games: the setup dialog is labelled, the help overlay lists mouse and keyboard, every card button says what it does and costs, disabled buttons say why ("Not available: A required building or upgrade is missing."), the resource bar says "Build a Granary." when food is full, refusals are plain words. Weak spots: unit and building portraits are the same figure for everything, card icons are letter badges, the selection grid says "S7 S8", larvae are not shown (F-04), supply reads wrong when units are queued (F-05), and nothing tells a new player how to win beyond the game-over text that cannot be seen (F-01).

**What a Warcraft II or StarCraft player would find missing or wrong:**
- No edge scrolling (F-02). This is the first thing they will try.
- No pause hotkey, no F-key map locations that centre, a Build submenu that keeps hotkeys alive after use (F-12).
- Hotkeys differ from both games: RealmCraft harvest is `G`, hold is `H`; OutpostCraft uses a Q/W/E, A/S/D, Z/X/C grid, which is the StarCraft grid layout and fine. Self-destruct is a single key (`K` on RealmCraft, `C` on OutpostCraft) next to Stance and Move; the tooltip says "Cannot be undone"; I did not test whether it asks first.
- Workers are shown with a spear. All army units share a silhouette family; there is no unit-type read at a glance.
- Fog is a smooth round blur, not tile steps; the explored-dark memory is faint.
- Start values (500 gold, 250 lumber; 400 minerals) and the 4-worker start are low-key but the Easy AI still has 14 units and 10 buildings at 12 minutes. A human cannot tell from the setup text how hard Easy is.
- No sound was observed (headless run, so sound itself is untested; G-RTS-60 says the hook is the domain's job).
- Hollow Brood has no visible larva or creep information on the panels (creep exists in the terrain renderer).

## 3. Correctness (my own tests, `docs/work-log/review-evidence/rts/adv-*.test.ts`, run on `f9416c1`)

| Check | Result |
| --- | --- |
| Same seed and commands, three runs, 3,000 ticks, two AIs plus random player orders | identical hash, both rulesets (`43a28793acd3a27f` x3, `53248ed6579c4656` x3) |
| Snapshot at tick 1500, JSON round trip, `restore`, `fastForward` to 3,000 vs the straight run | identical (`d3be7ade7e64af55`, `a89dbc96c4342cbc`) |
| 8,000 ticks AI vs AI with random orders, invariants every 50 ticks (integer non-negative resources, supply, unique ids, key equals id, finite positions inside the map, hp not above max) | 0 problems, both rulesets |
| 22 kinds of garbage commands x 40 ticks (dead ids, enemy ids, negative or huge tiles, unknown defs, wrong player slot, cancel index out of range) | none threw, 0 invariant problems, enemy entities untouched |
| Rejected engine commands vs an idle step | identical hash (`088d0677712308f8`, `a22cebd785c9eb1b`) |
| 30 train and cancel cycles | resources and supply unchanged (500/250/0 and 400/0) |
| My own spy test: 3,000-tick AI game, three reloads | `{commandsAccepted:0, jobsSubmitted:0, adapterCalls:0}`, spy calls 0, same engine hash each time, same full hash |
| Journal versions: golden fixture as v1 bare array, v2 envelope, v3 envelope | all three load to the recorded engine and full hashes |
| Newer journal (v9) | not loaded, `storageHealth` "failed, readOnly", stored text untouched |
| One record made schema-invalid (a sync, a player order, the start command, a snapshot) | each quarantined (`quarantined:1`, `k:quarantine` written), the game still loads at tick 760, not diverged |
| A wrong hash in one sync | `diverged: true`, `engineHealth` status "mismatch" with the tick |
| Core dispatcher: dead id, enemy id, NaN point, attack a non-attackable | rejected with a reason, authored hash unchanged. A move to (-50, 1e9) is accepted and journaled (the engine clamps it; Info). |
| IndexedDB failure | e2e `rts-durability` and test 12c (a store that cannot save: banner, game stops, Try again recovers) passed in my `e2e:prod` run |
| Banned APIs in the sim | `grep` over `sim/`, `ai/`, `ruleset/`: no `Date.now`, `Math.random`, `performance.now`, timers or DOM. Only `Math.sqrt` in `fixed.ts` (integer-corrected). `Math.random` is only in `register-panels.tsx:183` for the random seed button; the seed is journaled. |
| Tick model "L" | journal records start, tick-stamped orders, a sync every 20 ticks (2 s), a snapshot about every 60 s. Real sizes: section 1, F-13. |
| Sim cost with many units (node, one core) | 224 units: median 0.6 ms per tick; 424 units: median 1.2 to 1.4 ms, p95 7.7 to 9.1 ms, max 15.5 ms. Budget is 100 ms at 1x, 25 ms at 4x. |

Not found as bugs: units stuck forever (no case in 8,000-tick runs; units were not tracked individually), double-click races (the repo's e2e covers a double-tap with a retry; I did not race it), pause and reload at odd times beyond the cases below.
Pause then reload: same tick and same hash (G-RTS-171 verified fixed). Reload while running resumes at the last sync (tick 19960 vs 19961 before), which is the documented design.

## 4. fal art add-on (no real call was made)

Method: `art1.mjs default` and `art1.mjs fal`. A fake key `FAKEKEY1234:SECRETSECRET5678abcdef` was typed into the field; every fal host answered from a stub that returned a queue response and a 64x64 PNG; every request, header and body was recorded; after each step I searched the DOM, `localStorage`, `sessionStorage`, every IndexedDB store, `document.cookie`, the URL, the console and all request URLs.

| Question | Result |
| --- | --- |
| Network on idle, mount, studio open and close | **0 cross-origin requests** while playing, opening the Art Studio and sitting idle 3 s (`art1-default.txt`). **0** fal calls after a reload with a remembered key and after reopening the studio. |
| Where the key is found | Remember off: nowhere (DOM, storage, IndexedDB, console, URLs, bodies). Remember on: only `localStorage["directorcraft.addon-art.fal-key"]`. After "Forget key": nowhere. The key field is cleared after Save. |
| Requests after pressing "Generate style anchor options" | 9 calls: POST `queue.fal.run/fal-ai/nano-banana-pro`, GET status, GET result (each with `Authorization: Key <present>`), GET `v3.fal.media/...png` with **no** Authorization. Key in no URL and no body. |
| Console errors | none |
| Art pack export | the button gave no download without a result (nothing to export); the pack schema forces `label: "AI generated (fal.ai)"` (`cache.ts:220`). |
| Default CSP | unchanged: `infra/hosting.config.json` has had one commit since the first deploy; the default build has no CSP tag in its HTML (the header comes from the hosting stack). |
| `DC_ALLOW_FAL=1` build | the HTML differs from the default by exactly one `<meta>` CSP: the deployed policy with `connect-src 'self' blob: https://queue.fal.run https://rest.fal.ai https://*.fal.media` and without `frame-ancestors` and `upgrade-insecure-requests`. Blocked in that build: `api.fal.ai`, `fal.run`, any other host (`csp1.txt`). See F-07. |
| Prompts and model plan | `DEFAULT_MODEL_PLAN` (`models.ts:340-352`) matches `docs/rts/art-models.md` section 7 except that direction variants use the documented fallback (`nano-banana/edit`) instead of the "multiple-angles" model. I did not diff every prompt template against the brief. |

Still UNVERIFIED because no live key was used (from `art-addon.md` section 4, confirmed by this review): any authenticated call end to end, the real response shapes and URLs, CORS with an `Authorization` header from the deployed origin, the proxy header `x-fal-target-url`, data-URI references, reference-count caps, seed determinism, strip layout and slicing, chroma-key quality on real output, prices, content-filter behaviour, the browser codec on real PNGs (`createImageBitmap`, `OffscreenCanvas`), the quality thresholds, pixel-art fidelity. The stub also does not test a 429 retry or a cancel in flight.

## 5. Production bar

| Item | Result |
| --- | --- |
| Viewport matrix 1280x720, 1024x768, 390x844, both themes, both games | no horizontal overflow at any size in setup or HUD (`vp1-*.txt`); 390 px has the stacked layout with the minimap (G-RTS-176 verified fixed); the four drawer buttons are not offered at 390 px. Screenshots `review-rts-vp-*.png` (setup, hud, selection, drawer, help, saved, art, menu), `review-rts-gameover-*.png`. |
| axe on setup, HUD, drawers, keys, build palette, game menu, saved games, Art Studio, help, game over | zero serious or critical **except** `label-content-name-mismatch` on multi-unit selection (F-03). The game-over page passes axe while the card is clipped (F-01). |
| Contrast | covered by axe (no `color-contrast` hit). Canvas pixels not covered by axe: the Neutral theme's pale tiles and grey fog read low-contrast by eye. |
| Keyboard-only core tasks, focus traps, Esc routing | the repo's `keyboard-walk-rts` (6 tests) passed in my run, one flaked once (F-15). I did not walk it myself. |
| Reduced motion | emulated `prefers-reduced-motion: reduce`: 0 running CSS animations or transitions (`perf1.txt`). Canvas animation not judged. |
| Offline / cross-origin | 0 cross-origin requests in every browser session I ran against the default build (including full games). `rts-gates` offline spec passed. |
| Initial JS under 500 kB gzip per route | `pnpm check:bundle`: initial 143.7, Film 415.7, timeline 146.1, Crew 163.0, AWS 173.8, RTS 244.8, with dialogs 251.1, with Art drawer 282.0, session 247.6, gate 248.0 kB. |
| First interaction under 2.5 s | load 330 ms, domain button 350 ms, setup dialog 0.5 s (met). Start skirmish to playable: 2.26 s cold RealmCraft, 0.13 s Outpost (F-14). End-to-end including Playwright actions: 2.3 to 4.9 s. |
| 1,000-command journal under 1 s | 20,000-tick journal (about 1,060 commands, 2,246 events): file load 484 ms, reload to playable 606 ms. |
| Frame and long-task profile | real 4-player game at 4x for 45 s (24 units): 60 fps, p50 16.7 ms, p95 16.8 ms, max 150 ms, **0 long tasks**, JS heap 26 MB. **SwiftShader numbers are lower bounds; real GPU frame rate is UNVERIFIED.** 200 to 400 units cannot be reached by play; the simulation cost at 424 units is in section 3, rendering of 400 units was not measured by me (the repo's perf spec reports 9.4 fps for 600 units under SwiftShader). |
| Film, Crew, AWS e2e specs | all in the 241-test production run; no regression (the AWS flake is F-15). |
| Manual UX acceptance by someone who did not build it, screen-recorded | **unrun** (T-515). My own play is not that. |

## 6. Architecture and security

- `pnpm check:imports`: "import rules ok". `domain-rts` imports only `core` and `surface`; `addon-art` imports nothing of the workspace. Cycle scan (`cycles.mjs`): 0 cycles in `domain-rts` (97 files), `addon-art` (13), `surface` (38), `core` (19). Package `exports` maps are `{".": "./src/index.ts"}` only. Core has no DOM, React, timers (comment confirms; grep found none in code).
- The RTS vertical uses the platform: one core dispatcher, journal, surface, Queue, Keys, Saved games, Reset. Its own code is the engine, rules data, renderer, panels, AI, save format.
- `pnpm audit`: "No known vulnerabilities found" (prod and full).
- Hostile files (`adv-journal.test.ts`, node, through `parseSave`, `importSave` and `mkGame`):
  1. `__proto__` and `constructor.prototype` keys in the save and in an event: parsed and loaded, `Object.prototype` untouched.
  2. Oversize and empty files: "That file is 65.0 MB. Saved games here are at most 64.0 MB..." and "That file is empty." Size is checked before reading.
  3. Stack bomb (`[` x 200,000), `null`, `[]`, a string, `1e999`: all return "That file is not a saved game of this program." No throw.
  4. Schema-valid journal with a start command of `mapSize 1,000,000` and 4,000 AIs, and a snapshot with mismatched tiles: the game still loads from the snapshot (`running`, tick 760). The bad start values are ignored, not used.
  5. Wrong ruleset, version 99, wrong rules hash, events not an array, one event with a 2 MB extra field: refused or accepted with the plain sentences in `reasonWords`; the rules-hash case warns "saved with different rules data".
  Plus the event-count bomb in **F-06**: this is the only hostile input that hurt.
- The `Load a saved game` path in the browser asked "Load the saved game? This replaces the game you are playing... Download the current game first | Cancel | Replace the game" before touching anything.
- Journal compatibility store code (`store.ts`, `store-idb.ts`): corrupt records go to a quarantine, a newer version blocks writes, two-tab writes are refused. Read, not fuzzed, apart from the tests above.

## 7. Visual acceptance (my own screenshots)

Judged as a designer who knows Warcraft II and StarCraft.

- **Terrain:** flat two-tone checker with speckles. Trees, water and mines exist but are sparse and soft; nothing reads as a place. The Neutral theme is pale grey-green on grey fog and loses all depth (`review-rts-vp-OutpostCraft-1280x720-neutral-hud.png`).
- **Buildings:** distinct silhouettes per type with a team stripe, a good start (hall with towers, huts, workshops). Scale and shading are flat, no ground shadows beyond a dark ellipse.
- **Units:** one humanoid figure family with small colour changes. Workers carry spears. A group of Shieldsmen, Bowmen and an Adept cannot be told apart at a glance. Selection rings, hit-point bars and the team ring work.
- **Fog:** a smooth round blur around vision. Clear to read, not the tile shroud of either reference game.
- **HUD band:** the layout is right and genre-correct: resource bar on top, minimap bottom left, selection in the middle, command card at the bottom right with hotkeys, drawers on the right, alerts in the lower left with Go buttons. The card shows letter badges ("MO", "ST", "BU") where an RTS has pictures. The selection grid shows "S9 S9 S1" (F-03).
- **Minimap:** 95 px at 1280x720, shows terrain and the camera box; small but works.
- **Resource bar:** readable, with a one-line hint ("Food 4 / 4 (full) Build a Granary.").
- **Game over:** unreadable (F-01).
- **At 390 px:** a stacked page that scrolls; the map shrinks to 380x300 and the card is below the fold.
Does it read as an RTS? As a prototype of one, yes (HUD, build menu, fog, minimap, health bars). As Warcraft II or StarCraft, no: art direction, unit variety and feedback (no sound, no unit acknowledgements, no attack effects judged) are far from it. This is expected of generated placeholders; the plan accepts it ("Placeholder art (not generated)" is on screen).

## 8. Commands run (all on the exported `f9416c1`; outputs in `docs/work-log/review-evidence/rts/`)

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline --store-dir <repo>/.pnpm-store` | done in 3.1 s (`install.txt`) |
| `pnpm typecheck` | exit 0, 7.5 s (`gate-pnpm_typecheck.txt`) |
| `npx vitest run` | **164 files, 1829 tests passed**, 41.7 s, exit 0 (`vitest-full.txt`) |
| `pnpm check:imports` | ok |
| `pnpm check:no-driving` | "check-no-driving: ok" |
| `node scripts/check-colors.mjs` | exit 0, no output (`gate-colors.txt`) |
| `pnpm build` | exit 0 |
| `pnpm check:bundle` | all ok, see section 5 |
| `pnpm e2e:prod` | **241 tests, 238 passed, 3 failed, 10.0 min** (`e2e-prod-run1-final.txt`). Rerun with `--repeat-each=3` of those three specs: **12 of 12 passed** (`e2e-prod-rerun.txt`). The repo config cannot be pointed at my 4981 preview for this suite: the specs use `?fixture=1`, which only a `VITE_DC_FIXTURE=1` build carries, so the config builds and serves its own copy on port 5301 (`playwright.config.ts:30-33`). It was the same exported commit. |
| `pnpm audit` | no known vulnerabilities |
| Mutations on the exported copy (restored and diffed against `git show f9416c1`) | 10 of 10 caught, see below |

**Mutation check** (`mutate.mjs`, `mutation.txt`): doubled cancel refund (6 tests fail); supply cap ignored (1 fails; weakest of the ten); power field always true (5); save ruleset check removed (1); key sent to any host (2); redaction removed (4); nobody ever eliminated (12); fog placement rule dropped (3); engine hash ignores resources (7); journal quarantine bypassed (6). The tests are not vacuous at those points.

**`tasks.md` section 20 spot-check (re-run in this session):** T-500 (`check:no-driving`), T-501 (both `task-rts-*` suites), T-504 (first-run), T-505 (a11y; true only for the states it selects, F-03), T-507 (viewport), T-509 (keyboard), T-511 (offline, Art Studio idle; my own network log agrees), T-512 (golden journals: vitest plus my own reloads), T-513 (spec text), T-514 (perf: I did not re-run `PERF=1`; my own numbers are in section 5 and agree in order of magnitude). T-502, 503, 506, 508, 510 are marked BLOCKED but are fixed (F-08). T-515 unrun, T-517 unverified: both correctly labelled.

## 9. Platform gaps still open (from `docs/rts/platform-gaps.md`, 96 rows, status verified where I could)

| Gap | My status | Basis |
| --- | --- | --- |
| G-RTS-50, 51 clock and quiet system origin | **fixed** | pause, resume, step, speed work; Queue lists player commands only |
| G-RTS-55 constant-time ledger | **fixed** | 2,000 orders in 108 ms |
| G-RTS-56, 64, 182 IndexedDB store, saves, tail copy on pagehide | **fixed** | journal in IndexedDB, save and load verified, pause-reload exact |
| G-RTS-57 queue, double-click, groups | **fixed** | played |
| **G-RTS-58 camera and edge scroll** | **open** (marked fixed) | camera and locations work; edge scroll is off (F-02) |
| G-RTS-59 HUD slots | fixed | 390 px minimap present |
| G-RTS-60 alerts | fixed (partly) | Go buttons, notes; "under attack" wording exists in code, not seen |
| G-RTS-61 `visibleTo` | fixed (light check) | no enemy entries in the entity list at start |
| G-RTS-62 core part, 65, 69, 71, 72, 74, 80-83, 91, 95, 100-105, 110-113, 115, 120-122, 126-134, 150, 164, 180, 181 | **open** per the file; I did not re-verify | not exercised |
| G-RTS-63 undo and redo hidden | fixed | "Orders are final here, so there is no Undo." |
| G-RTS-90 CSP | **accepted / owner decision**; opt-in build exists | default CSP unchanged; opt-in lacks two documented origins (F-07) |
| G-RTS-114 team recolour | open | not tested |
| G-RTS-123 card icons | **open** | cards show letter badges |
| G-RTS-124 one start per journal | accepted (worked around) | New skirmish is a Reset |
| G-RTS-170 tooltip over the card | fixed (not checked in detail) | |
| G-RTS-171 reload at pause | **fixed, verified** | same tick, same hash |
| G-RTS-172 failure banner timing | fixed (e2e) | |
| G-RTS-173 ghost and power | **fixed, verified** | ghost shows the power-field sentence on 19 of 66 probed tiles |
| G-RTS-174 click on own extractor | fixed (e2e test 7 passes) | |
| G-RTS-175, 176, 177 help list, 390 px minimap, Build palette Esc | fixed (176 verified by screenshot, 175 and 177 by e2e) | |
| G-RTS-178 first-run help and setup | **open** | F-10 |
| G-RTS-179 s3 property test | fixed | full vitest green |

## 10. What I could not run

| Item | Reason |
| --- | --- |
| Any real fal call, live generation, CORS from the deployed origin, pricing API | forbidden by the brief; no key |
| Real GPU frame rate; Firefox; Safari; touch | headless Chromium with SwiftShader only |
| 200 to 400 units rendered in the browser | cannot reach that by play; the start-parameter seam in `perf-rts.spec.ts` was not used; `PERF=1 PROD=1` not re-run (11 minutes, single worker) |
| Manual UX acceptance, screen-recorded, by another person | not possible in this session (T-515) |
| Hostile-file memory behaviour inside a browser tab | tested in Node only (F-06) |
| Second factions (Thornveil, Hollow Brood) played through combat; expansion; resource depletion; splash, corpses, spell effects by eye | time; Hollow Brood and Thornveil were started and driven only briefly |
| `pnpm e2e:prod` against my own 4981 preview | the suite needs a fixture build and a managed server on 5301 (section 8) |
| Keyboard-only play done by me | relied on the repo's `keyboard-walk-rts` (passed) |
| `pnpm e2e` (dev server) | not asked; not run |

## 11. Overall statement and the shortest change list

**Meets the plan's feature floor?** Not fully: edge pan is missing (F-02) and win or lose cannot be seen (F-01). Everything else on the floor is present in some form for both rulesets, and the simulation is sound.
**Meets the production bar?** Not yet: one serious axe finding in the normal play state (F-03), an unreadable result screen (F-01), manual acceptance unrun, real-GPU numbers unmeasured.

Must change before I would call it done:
1. Fix the clipped game-over card (F-01) and add a test that fails on clipping.
2. Turn on edge scroll in the host and test it (F-02).
3. Fix the selection-grid labels so axe is clean on multi-unit selection, and widen the axe spec (F-03).
4. Show larvae for Hollow Brood and count queued units in the supply label (F-04, F-05).
5. Cap the event count in `parseSave` (F-06).
6. Bring `tasks.md` section 20 and `platform-gaps.md` in line with what is fixed; delete the dead `KNOWN_DEFECTS` code (F-08).
7. Have someone who did not build it do the manual acceptance run (T-515).

## 12. Five-line summary

1. Typecheck, 1,829 unit tests, imports, no-driving, colours, build, bundle (largest RTS route 282 kB gzip) and `pnpm audit` are green; `e2e:prod` was 238 of 241, and the 3 failures passed 12 of 12 on rerun.
2. The simulation is deterministic and robust: 3 identical runs, snapshot and fast-forward match, replay makes zero adapter calls, corrupt records are quarantined, no negative or duplicate state under 8,000-tick and garbage-command tests, 10 of 10 mutations caught.
3. The fal add-on keeps the key in the one documented place, makes no request unless Generate is pressed, and the CSP default is untouched; everything that needs a live key stays UNVERIFIED.
4. Real defects: the game-over card is clipped (only the buttons show), edge pan is not enabled, axe serious on multi-unit selection, larvae and queued supply are not shown, a ~10 MB hostile save can exhaust memory.
5. Verdict: PARTIAL on completeness and production bar, PASS on correctness, add-on and architecture; the RTS vertical is close but not done.
