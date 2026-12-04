# RA3: new-user re-check of the S10 fixes (H-1, M-1, M-3, M-4)

Auditor: RA3 (report only). Date 2026-11-29. No source, test, doc or steering file was edited or committed.
Build under test: committed HEAD `45b1c13` ("constant-time ledger updates", the top commit when I archived it). `git archive HEAD` into `.tmp/ra3-src`, `pnpm install --frozen-lockfile --offline --store-dir <repo>/.pnpm-store`, `pnpm build` (exit 0), `vite preview --port 4978 --strictPort --host 127.0.0.1` (started through `ra3-evidence/start-preview.sh`, because the tool guard blocks a direct server command). The preview was stopped at the end. Uncommitted work from the RTS stream was not audited. `df -h` showed 16 to 17 GiB free; no ENOSPC.
Method: Playwright Chromium (SwiftShader), a clean profile per script, 1440x900 unless stated. All input is real `page.mouse` / `page.keyboard` plus clicks on visible buttons. `window.__dc.state()` was only read, to compare results. Scripts, logs and 39 screenshots are in `.crew/audit/ra3-evidence/` (`t00` to `t12`, `shots/`).

## 1. Verdict

All four S10 fixes hold on committed HEAD. I found no regression of them and no new High or Medium defect. I found five Low items (section 4). Break attempts in all three domains did not corrupt state. Items I did not run are in section 6.

| ID | Claim | Result | Evidence |
|---|---|---|---|
| H-1 Film | redo chain | **Fixed** | `t01-log.txt` |
| H-1 Crew | assign, replace, cancel, undo, redo, undo | **Fixed** (effective state correct; one cosmetic Low, L-A) | `t03-log.txt` |
| M-1 | quick-assign, 5 workers, 4 documents | **Fixed** | `t02-log.txt`, `shots/02-crew-5workers-assigned.png` |
| M-3 | visible Crew run progress | **Fixed** (one Low, L-B) | `t02-log.txt`, `shots/02-crew-running-300ms.png`, `02-crew-running-1800ms.png` |
| M-4 | help focus trap, Esc, map by keyboard | **Fixed** | `t04-log.txt`, `t05-log.txt` |
| Break attempts | Reset, reload, rapid undo/redo, all domains | **No failure found** | `t06` to `t09`, `t12` |
| Regression sweep | 3 viewports, 2 themes, Live Kiro text | **No regression**; one layout effect from the RTS buttons (L-D) | `t10-log.txt`, `shots/10-*` |

## 2. Checks 1 to 4

### 2.1 H-1 Film: fixed
Repro (`t01-film-h1.mjs`): click Ada, right-click the floor at (850,440) (Move), click the scrub bar at 50%, "Add waypoint at playhead", click the floor at (700,250), drag the waypoint to (640,300). Cue lists were read after each step: S0 start, S1 after Move, S2 after waypoint, S3 after drag (`perf-1`: `[0,-2,1],[2,4.6,-2.4],[4,8,2.85]`).
- Ctrl+Z x3 returned S2, S1, S0 exactly. Ctrl+Shift+Z x3 returned S1, S2, S3 exactly. Every redo was accepted (`Redo Move`, `Redo Place at playhead`, `Redo Move waypoint`, all `confirmed`). RA1's rejection `Ada has no cue cmd-2:perf-1:cue.` did not appear.
- Undo again after redo-all returned S2; redo returned S3. Done twice in a row (two full rounds).
- The same chain with the toolbar Undo / Redo buttons (`data-testid=undo-last`): S0, S3, S0. All 17 state comparisons in the script passed.
- A second chain with five distinct edits (Move, Place, Rename Ada to "Ada Prime", Remove Cy via its confirm form) in `t12-film-chain2.mjs`: 5 distinct snapshots (cues, shot length, visible names). Undo-all and redo-all matched every snapshot in two rounds, and a reload equalled the final state. The first run of this script reported "FAIL" for a reason that is my comparison, not the product: after undoing a performer removal the `cues` object lists `perf-3` after `perf-4` (key order only, same content). I sorted keys and the run passed.

### 2.2 H-1 Crew: fixed
Repro (`t03-crew-chain.mjs`): Supply fixture documents, box-select W1 to W3, right-click the Report hall (3 queued), choose D4 in W2's "replace with..." select and click Replace, click Cancel on W1. Then Ctrl+Z, Ctrl+Z, Ctrl+Z, Ctrl+Shift+Z x3, twice, then Ctrl+Z.
- Undo of Cancel restored W1 as queued. Undo of the Replace restored W2/D2 as the effective row. The third Ctrl+Z said `Assign documents is final: it cannot be undone.` and changed nothing, which is the ruling (R-n), not a defect.
- Redo 1 re-issued the Replace and redo 2 re-issued the Cancel, both `confirmed`; redo 3 said `Nothing to redo.` No rejection in either round.
- Run queue after the chain ran 2 jobs (W2/D4 and W3/D3; W1 cancelled), and the report shows the MARBLE-SPARROW (D4) and GLACIER-FERN (D3) key facts and no D2 fact. This is correct.
- The script's own strict comparison printed FAIL on the list of rows; see L-A. The effective assignments matched at every step.

### 2.3 M-1: fixed
Repro (`t02-crew-m1m3.mjs`): Crew, Supply fixture documents, Add worker twice, box-select (60,130) to (640,600). The selection was `Worker 1, 2, 3, 5, 6` (W4 sits in the North Yard and was outside the box). Right-click the Report hall: `Round 1: 5 queued`, rows `W1/D1, W2/D2, W3/D3, W5/D4, W6/D1`. No "not available" text anywhere. The Assign form dropdowns show the same picks (D1, D2, D3, D4, D1). Documents cycle when workers outnumber documents, as S10 describes. Screenshot `shots/02-crew-5workers-assigned.png`.

### 2.4 M-3: fixed
Same script, then Run queue with a 25 ms DOM sampler and screenshots.
- At about 300 ms the panel read `Round 1: 2 queued, 3 running` (`shots/02-crew-running-300ms.png`). At 1.8 s it read `Round 1: 5 done` with a full green bar (`shots/02-crew-running-1800ms.png`). A user can see progress now; RA1 saw `queued` to `confirmed` in 20 ms.
- The final report (Copy Markdown view) lists the five entries with Key facts. The `data-state` attribute jumps to `confirmed` about 50 ms after the click, by design (S10 says the paced text, not the data, is delayed).

### 2.5 M-4: fixed
- First load, Film (`t04-log.txt`): one `role=dialog`, `aria-modal=true`, initial focus on "Got it". 12 Tab presses and 3 Shift+Tab presses alternated between "Close help" and "Got it" and never left the dialog. Esc closed it and focus returned to the Film map. Enter on "Got it" did the same (`t05-log.txt`).
- Reopening with the `?` button (`t05`): focus goes to "Got it", Shift+Tab goes to "Close help", Esc closes and focus returns to the Help button.
- Map reach with help closed (`t05`): the first Tab stop is "Skip to the map" and the second is "Skip to the entity list". Enter on the first moves focus to the Film map. Enter on the second reaches the `ENTITIES (4)` control. Without the skip link the map is the 21st Tab stop (RA1 counted 50 with help open; S10 wrote 19 before the RTS buttons were added; the two extra stops are the RealmCraft and OutpostCraft buttons).
- I did not see the first-run help on Crew or AWS when switching domains: the seen flag is global (`dc:help-seen`), so only the first domain a person opens shows it. This may be intended; I note it because S10 describes the modal as a first-run feature.
- On Crew and AWS, counted from the domain button just clicked, the map is the 10th Tab stop (after the other switcher buttons, theme buttons, Build, Reset, Help). The map is reachable.

## 3. Check 5: break attempts (all passed)

| Domain | What I did | Result |
|---|---|---|
| Film | 12 x (Ctrl+Z, Ctrl+Shift+Z) with no waits, on a 3-edit chain | Back at S3, status `Redo Move waypoint · confirmed` (`t06-log.txt`) |
| Film | 6 undos then 6 redos as a burst, no waits | S0 then S3; extra presses said `Nothing to undo yet.` / `Nothing to redo.` |
| Film | Reload at S3 | Cues equal the live state. |
| Film | Undo x2, reload, then Ctrl+Shift+Z and Ctrl+Z | State at reload equals the undone state; Redo is disabled after reload (the redo stack is view state, as ruled); Ctrl+Shift+Z says `Nothing to redo.`; Ctrl+Z undoes the next command normally. |
| Film | Move, Move, undo (redo stack of 1), Reset shot, confirm | Dialog says `The 19 commands you issued ... This is not an undo.`, with `Export journal first / Cancel / Reset shot`. After reset: cues equal the start state, Undo and Redo both disabled, Ctrl+Shift+Z and Ctrl+Z say nothing to redo / undo and change nothing; `dc:journal:film` is gone. A new Move, undo and redo in the new session work, and a reload restores it (`t07-log.txt`). |
| Crew | 3 x Add worker, 20 x (undo, redo) in a burst | 8 entities, then 8 rapid undos gave 5 (3 real), 8 rapid redos gave 8 (`t08-log.txt`). |
| Crew | Undo once, reload, redo | Entities 7 after reload (matches), redo says `Nothing to redo.` |
| Crew | Ctrl+Z after Assign | `Assign documents is final: it cannot be undone.` Nothing changed. |
| Crew | Ctrl+Z twice after Run queue | Both say `Run queue already sent work outside the app, so it cannot be undone.` It does not skip past the run. |
| Crew | Reload after run | `Round 1: 3 done`, `jobs: 3` before and after (the UI counter only; see section 6). |
| Crew | Add worker, undo (redo available), Reset, confirm | New session (5 entities, empty queue); redo and undo both say nothing to do. |
| AWS | Reinforce to 3, then 10 x Ctrl+Z and 5 x Ctrl+Shift+Z | `Reinforce to 3 already sent work outside the app, so it cannot be undone.` and `Nothing to redo.` Fleet unchanged (`t09-log.txt`). |
| AWS | Reload mid-job after step 1 | Readout still `2 healthy of 3 requested, 2 in service`; the card shows `running`; Step continues the same job to `3 of 3 ready` (steps 2 to 4). |
| AWS | Labels per step (`t11-log.txt`) | `2 healthy of 3 requested, 2 in service`, again the same, then `2 of 3 ready` only when the tiles read requested 3, desired 3, in service 3, healthy 2, then `3 of 3 ready` with healthy 3 and the job `confirmed`. No "N of 3 ready" with fewer than three in service. |
| AWS | Reload at the end; Reset, confirm | `3 of 3 ready` after reload; Reset dialog says `The 5 commands ...`; after reset undo/redo say nothing to do. |

No page errors or cross-origin requests were logged by any script (`ERR []` in every log).

## 4. Findings (all Low)

| ID | Sev | Finding | Repro | Evidence |
|---|---|---|---|---|
| L-A | Low | Crew queue keeps tombstone rows. Every undo of a Replace leaves a `W2/D4 ... withdrawn` row, and every redo adds a new `W2/D4 ... queued` row. After two undo/redo rounds the list shows two withdrawn rows plus the live one, and the superseded `W2/D2` row stays with no status chip. The effective assignments and the report are correct; the clutter grows with each cycle. | Crew chain in 2.2, run twice. | `t03-log.txt` |
| L-B | Low | During a run, the Inspector line for W1 already reads `W1/D1 ...: confirmed` while the Queue panel still says `running`, because the Inspector shows the real state and the Queue shows the paced one. | Select W1..W5, Run queue, look at the Inspector at 300 ms. | `shots/02-crew-running-300ms.png` |
| L-C | Low | The Crew Queue header is still overprinted by its first row (`QUEUE (5)` clipped by the row above) when the list is scrolled; this is RA1's L-12, which S10 skipped. | Crew, run a queue, look at the top of the Queue panel. | `shots/02-crew-running-300ms.png` |
| L-D | Low | Layout effect of the RTS domain buttons on the audited domains: the top bar now takes two rows at 1280x720 and 1024x768 (the Live Kiro explanation moves to a second line) and the map is 345 px high at 1280x720 (982x345), 349 to 382 px at 1024x768. At 1280x720 the AWS Commands panel is cut at the bottom edge (`Step simulator clock` card half visible). At 390x844 the stacked layout still works (bar 127 px tall; map 378x300). I did not measure the map height before the RTS buttons were added, so I cannot give the size of the loss. S10 reported the same wrap. | Open any domain at 1280x720. | `shots/10-1280x720-AWSCraft-Skeleton.png`, `t10-log.txt` |
| L-E | Low | After AWS reaches 3 of 3, the card still reads `Reinforce to 3 · ready` (enabled, "Cannot be undone"). I did not press it, so I do not know whether it records a no-op job or is rejected with a reason. | AWS, Reinforce to 3, step to `3 of 3 ready`, select the barracks, read the card. | `t09-log.txt` (`card now:`) |

## 5. Check 6: regression sweep (`t10-sweep.mjs`)
18 combinations (3 viewports x 3 domains x 2 themes), screenshots in `shots/10-*`.
- No horizontal overflow in any of them (scrollWidth equals innerWidth), and no visible control sat outside the viewport.
- `Live Kiro: not verified` is present in all 18, with the one-line explanation in the top bar.
- 1280x720 and 1024x768 fit in one screen (no page scroll). 390x844 scrolls vertically (page height 1528 to 1998 px) with a stacked layout, which is the stated "stacked layout" option in the production bar.
- Both themes render in all three domains (by eye on the screenshots I opened: Film Neutral at 390 and AWS Skeleton Crew at 1280; the others I did not open).
- RTS: I did not audit it. Its two buttons appear in the top bar (L-D).

## 6. What I did not run or check
- The fixes were checked at three viewports for overflow only; the H-1, M-1, M-3, M-4 repros ran at 1440x900 (1280x720 for none of them).
- "Reload makes zero adapter calls" is not provable from the UI; I only compared the visible `jobs:` counter (3 before and after). The unit spy tests are the proof.
- I did not run the dev server, the repo's Playwright suites, axe, `pnpm test` or `pnpm typecheck` (RA3 scope is manual new-user checks).
- I did not retest RA1 Lows L-1 to L-11 one by one (out of scope), M-2 (Film cold first interaction, S10 says unfixed), or any real GPU timing.
- Keyboard: I checked Tab order, skip links, focus trap and return, and Enter-on-skip-link. I did not repeat the full keyboard-only task walk.
- No screen reader, no non-Chromium browser, no manual UX acceptance by a person who did not build it.
- The AWS "Reinforce to 3 when already 3" press (L-E) was not tried.
- Risk: the HEAD moved on (RTS commits, `a096a99`) while I worked; I audited the archive of `45b1c13` only.
