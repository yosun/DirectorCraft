# RA1: first-time-user re-audit of DirectorCraft (committed HEAD)

Auditor: RA1 (report only). Date: 2026-11-29, about 45 minutes of work.
Build under test: committed HEAD `8e14022` (`git archive HEAD` into `.tmp/ra1-src`, `pnpm install --frozen-lockfile --offline --store-dir <repo>/.pnpm-store`, `pnpm build` ok, `vite preview --port 4981 --strictPort`). Uncommitted working-tree changes are not audited.
Method: Playwright Chromium (SwiftShader WebGL), clean profile per script, 1440x900 unless stated, real `page.mouse` / `page.keyboard` input only. `window.__dc` was read for results and never used to act. I did not read source to learn the UI: I used on-screen text, the `?` help and the screenshots. Where a label is quoted below it is what the screen showed.
Evidence: scripts `s*.mjs`, logs `s*-log.txt`, screenshots in `.crew/audit/ra1-evidence/shots/` (109 files), exported files `crew-report-clip.md`, `crew-report-saved.md`, `film-export.json`.

---

## 1. Verdict

**Go-live ready: CONDITIONAL.**

Of the 25 tasks in `production-bar.md` section 4, 23 worked end to end for a person who had never seen the product, using on-screen text only. Two have a defect: 4.1.8 (redo chain, H-1) and 4.2.2 (quick-assign with more workers than documents, M-1; the picker route works). Of the 49 gaps in the earlier functional audit, 38 are fixed, 6 are partly fixed, 4 are still open at Low severity and 1 I did not test. I found no regression of an earlier fix. I found two defects that I would fix before go-live:

1. **H-1 (High): redo breaks in a normal edit chain.** Move, add a waypoint, drag it, then Ctrl+Z three times and Ctrl+Shift+Z three times. The third redo is rejected with `Ada has no cue cmd-2:perf-1:cue.` and the shot does not return to where it was. This breaks R-n ("undo, redo, undo restores the same authored hash") and task 4.1.8.
2. **M-1 (Medium): Crew refuses to assign when more workers than documents are selected**, with a wrong explanation (`Document D5 is not available. It may have been removed.`).

Everything else is Medium or Low polish. Status honesty held: `Live Kiro: not verified` with a one-line reason is on every screen, Try Live Kiro records an `unresolved` row, and AWS readiness moves only with simulator steps.

What I did not do is in section 7. Manual UX acceptance by a person who did not build it is still unrun (this audit is automated).

---

## 2. Findings

Severity is against the production bar. "Repro" lists exact input.

| ID | Sev | Finding | Repro | Evidence |
|---|---|---|---|---|
| H-1 | **High** | Redo of a waypoint drag fails after undo of an earlier command. Redo replays the stored payload, which names the cue id created by the original "Place at playhead" command. Redo gives the re-created cue a new id, so the third redo is rejected. State after the chain differs from the state before undo. | Film. Click Ada. Right-click floor at (850,440). Click the scrub bar at 50%. Click "Add waypoint at playhead", click floor (700,250). Drag the waypoint dot from (700,250) to (640,300). Press Ctrl+Z x3 (cues return to the start). Press Ctrl+Shift+Z x3, or click Redo x3. Redo 1 and 2 work. Redo 3 shows `Move waypoint · rejected · Local simulator · Ada has no cue cmd-2:perf-1:cue.` Final cues `[[0,-2,1],[2,6.65,-5.25],[4,8,2.85]]`, expected `[2,4.6,-2.4]` for the middle cue. | `s08-log.txt`, `s07-log.txt` (`undo/redo restores same cues: false`) |
| M-1 | Medium | Crew quick-assign fails when the selection has more workers than documents. 5 workers and 4 documents: right-click Report gives `Assign documents cannot run: Document D5 is not available. It may have been removed.` Nothing was removed. The same text shows inside the Assign form, whose dropdowns display D4 / D1 while the hidden default is D5. With explicit picks on every row the form works (`5 queued`). With 4 workers it works. | Crew. Supply fixture documents. Add worker x2. Box-select from (60,130) to (640,600): 5 workers. Right-click the Report hall (790,440). | `s83-log.txt`, `shots/83-five-workers.png`, `82-crew-assign-many.png` |
| M-2 | Medium | FilmCraft first interaction is 3.1 to 5.5 s (3 cold runs: 5451, 3080, 3249 ms) from navigation to a successful first selection, against the 2.5 s budget. Crew 375 to 487 ms and AWS 445 to 483 ms are fine. The environment is software WebGL (SwiftShader), so a real GPU may be faster. The earlier tasks.md already marks T-406 NOT MET; I confirm it is still not met here. | `s75-perf.mjs` | `s75-log.txt` |
| M-3 | Medium | Crew "visible per-assignment progress" (task 4.2.4) cannot be seen. Sampling the DOM every 10 ms: rows go `queued` to `confirmed` in about 20 ms and no `running` state is shown. The progress bar fills at once. A user sees no progress. | Crew. Assign 3 workers, click Run queue. | `s27-log.txt` |
| M-4 | Medium | Keyboard-only entry is long and the first-run help does not take focus. On first load the first Tab lands on the `FilmCraft` switcher while the help dialog is open (no focus trap, "Got it" not reached in 6 Tabs). The Film map is reached after 50 Tab stops from the page start (no skip link). Once there, the flows work: entity list select (Enter), arming Move, arrow keys and Enter send Ada to (5.55, 0.5), Ctrl+Z undoes it. Crew assign and AWS Reinforce also work by keyboard. | Load page, press Tab repeatedly. | `s61-keyboard.mjs`, `s62-kbd2.mjs`, `s63-kbd3.mjs`, `s64-kbd4.mjs`, `s65-kbd5.mjs` |
| L-1 | Low | Film move duration 0 or -1: the form text reads `must be at least 0` while 0 is not accepted. After "Choose stage point" and a floor click nothing happens and no message is shown. 0.01 and 3 are accepted. | Ada selected, Options for Move, duration 0, Choose stage point, click floor. | `s13-log.txt`, `shots/13-dur0.png` |
| L-2 | Low | Right-clicking the floor within about 35 px of a mark snaps to the mark (`Move Ada to mark C`). A point just beside a mark cannot be chosen with the mouse. A numeric form exists (`Move waypoint` X/Y). | Right-click (700,500) with Ada selected. | `s03-log.txt` |
| L-3 | Low | Film queue rows carry source `Local simulator` for operator edits (Move, Place, Rename, Remove). Crew labels its edits `Operator edit`. Earlier F1-48 still open. | Any Film edit. | `shots/03-film-sent-point.png` |
| L-4 | Low | The inspector shows internal fields: `id cmd-1:performer`, `color #d9534f`, AWS bucket `Name` printed twice. New worker ids are `cmd-1:worker`. | Add a performer or worker, select it. | `shots/09-film-added.png`, `s29-log.txt`, `s49-log.txt` |
| L-5 | Low | After a corrupt journal the notice `N saved records were unreadable and set aside; the rest of your work was restored.` stays on every later load, and the raw bad string stays under the `dc:journal:film` key. I saw no dismiss control. | Set `dc:journal:film` to `{{{not json`, reload three times. | `s71-quarantine.mjs`, `s70-log.txt` |
| L-6 | Low | AWS wording. Scale-in form for 0 or -1 shows an error plus `This removes 4 units: the fleet goes from 4 to 0.` Terminate card on the last unit looks enabled; its confirm says `the fleet goes from 1 to 1 units` and Run is rejected with a clear reason (fleet unchanged). During a scale-in the readout says `4 healthy of 1 requested, 4 in service`. | `s47-log.txt`, `s47b-aws-d.mjs` |
| L-7 | Low | Typed `reinforce barracks to 9` is rejected with `invalid arguments for "Reinforce to 3": size: fleet maximum is 4 units (unit weight 1)`. The `size:` prefix and the card name leak. | AWS shortcuts box. | `s80-log.txt` |
| L-8 | Low | Bucket name `xn--thing` is accepted. Amazon S3 reserves the `xn--` prefix. All the listed rules (3 to 63, case, IP-like, dots, hyphens) are enforced. | Build, S3 Bucket, type the name. | `s49-log.txt` |
| L-9 | Low | The "Nothing selected" inspector text is faint in both themes. axe reports no contrast issue; this is by eye. | `shots/40-aws-initial.png`, `shots/73-Neutral-AWSCraft.png` |
| L-10 | Low | Film "Remove performer" has no confirm and can empty the stage (it is undoable). Crew Remove asks `Yes, remove W1` / `Keep it`. | `s10-log.txt`, `s86-remove.mjs` |
| L-11 | Low | After a run with a replaced assignment the report lists W1, W3, W2 (the replacement is appended). | `crew-report-clip.md` |
| L-12 | Low | Visual overlaps: the Queue panel's first row overprints its header when scrolled (`shots/27-crew-round2.png`). Crew workers added past W4 spawn in a row across the West Lawn label and the lawn edge (`shots/82-crew-11-map.png`). The Film minimap dot labels overlap (`AdaCy`). The director-camera inset covers part of the floor at 1280x720 (hide button works). | |
| L-13 | Low | Auto-advance is a bare checkbox with no speed. It works (3 of 3 ready after about 6 s). | `s85-log.txt` |

---

## 3. Task results (production-bar section 4)

"Stuck" = how long I needed to find the control, from on-screen text only. Most of the time was spent reading the help panel (first run, about 20 s).

### 4.1 FilmCraft

| # | Task | Result | Notes |
|---|---|---|---|
| 1 | Select one, several, all; save and recall groups | Works | Click, Shift-click, box, Ctrl+1 then empty click then `1` recalls all 4 (`s03-log.txt`). First-run panel covers the stage until "Got it" (about 5 s stuck, none after). |
| 2 | Send to any floor point with a visible marker | Works | Right-click floor: dashed path, a `Send here` label, queue row `Move Ada to (10.7, 6.3)`. Marks A/B/C remain presets. Edge corners accepted (clamped to floor); clicks outside the floor said `There is nothing to command at that spot`. See L-2. |
| 3 | Move duration and shot length | Works | Options for Move: 2 s and 3 s applied; shot length 10 applied; 0, 61, -3 rejected with `The shot length must be between 1s and 60s.`; shrinking below a cue rejected (`Ada has a cue at 4s, after the new length of 1s`); a 10 s move in a 4 s shot rejected with a clear reason. See L-1. |
| 4 | Add / remove / rename performer; all findable | Works | Build, Performer, click floor: `Performer 5` at (12.45,-5.25). Rename works. Remove then Ctrl+Z restores entity and cue. Dee is on screen with the label `(extra)`. |
| 5 | Multi-waypoint, delete, move in space and time | Works | Add waypoint at playhead, drag the dot (cue moved to 4.6, -2.4), Delete: first and last cue rejected with reasons, middle deleted and undone, Retime: 4, 0 rejected (`already has a cue`), 5 and -1 rejected (`outside the shot`), 3 accepted. |
| 6 | Play, pause, loop, step, scrub | Works | `Pause` appears while playing; Step moves 0.1 s; Loop is pressed and wraps; Stop returns to 0. Timeline and stage agree. |
| 7 | Camera orbit, pan, zoom, reset; hide or move director inset | Works | Buttons and wheel hint. Hide director camera toggles. I did not verify what Move director camera does. |
| 8 | Undo / redo every edit; Reset shot | **Fails in one chain (H-1)** | Single undo and redo work for Move, Add performer, Remove, Delete waypoint. Reset shot: confirm, `Export journal first` downloads `directorcraft-film-journal.json` (parses), then Reset clears `dc:journal:film` and `dc:groups:film` (`s72-log.txt`). |
| 9 | Reload and continue | Works | Cues identical, theme, timeline open and selection restored. |

### 4.2 CrewCraft

| # | Task | Result | Notes |
|---|---|---|---|
| 1 | Add / remove worker; add own document; read in full | Works | 20,480 bytes accepted, 20,481 rejected (`Too long: shorten the text.`), 27,020 bytes of multibyte text rejected, empty rejected. `<img onerror>` text is inert (`window.__pwn` undefined). Document chips open the full text. W10 and W11 sort after W9 in the list and in the Assign form. Remove is an inline `Yes, remove W1` / `Keep it`. |
| 2 | Assign any worker to any document, several at once | Works with M-1 | Picker per worker. Explicit picks work for 5 workers. |
| 3 | Cancel, replace, undo, redo | Works | Cancel row shows `Operator edit`, Ctrl+Z / redo cycle correct (`s25`). Replace W2 to D4 works. |
| 4 | Run queue with progress; Start new round | Works, progress not visible (M-3) | Round 2 starts empty, no stale rows; round 1 report kept. |
| 5 | Copy, save `.md`, print; readable report | Works | Clipboard text and the downloaded `crew-report-round-1.md` match. Print opens the print page. `Open large report` shows a full-height panel. The report contains D1, D4, D3 and no D2 detail. |
| 6 | Clear explanations | Works | No documents, worker busy (`W1 already has queued work (D1)…`), objective in selection (`The Report hall is selected too. Select only workers…`), nothing queued; each appears near the click and in the status line. |
| 7 | Live Kiro unavailable, denied attempt in Queue | Works | `Run queue · unresolved · Live Kiro: not verified · … nothing was sent` and a worker row `unresolved`. |
| 8 | Reload and continue | Works | |

### 4.3 AWSCraft

| # | Task | Result | Notes |
|---|---|---|---|
| 1 | Reinforce to N (1 to 4); scale in with confirm | Works | Options field, labels read the real N. 0, 5, 2.5, -1 give plain text (`fleet maximum is 4 units`). Scale 4 to 1 shows `removes 3 units… cannot be brought back`. See L-6. |
| 2 | Terminate; fleet cannot go below 1; no move unit | Works | Last unit: `Terminate unit · rejected · … the fleet cannot go below 1 unit: this is the last one`, fleet unchanged. |
| 3 | Create S3 and RDS with human validation text | Works | S3 on the shore; hover over a subnet says `An S3 bucket is a regional service and cannot be placed inside subnet…`. RDS: shore invalid with reason, `Valid: private subnet` at (420,400), created with engine, size, Multi-AZ, backup. Duplicate S3 name rejected. |
| 4 | Edit and delete a resource | Works | Versioning to Enabled. Delete shows `Delete bucket "ra1-del-me"? … its name becomes free to use again.`, `Delete for good` / `Keep it`; name reusable after. |
| 5 | Pan, zoom, minimap jump, reset view | Works | Zoom and pan buttons, minimap click changes the main view. Labels at 1024x768 do not overlap (`shots/60-1024-AWSCraft.png`). |
| 6 | `N of T ready` only with T in service | Works | Sampled every 15 ms: `2 healthy of 3 requested, 2 in service`, then (3 in service, 2 healthy) `2 of 3 ready`, then `3 of 3 ready`. Both the card path and the Options path. (My first parse of this was wrong; the 15 ms sampling in `s44-log.txt` and `s45-log.txt` is the reliable record.) |
| 7 | Bounded queue, view-only Clear finished | Works | Simulator steps fold into one row. Clear finished left the journal at 9 events. |
| 8 | Reload and continue | Works | Reload mid-job: still AWSCraft, fleet `4 requested / 2 in service`, stepping finished it. A bucket created before reload was not duplicated. |

---

## 4. Earlier gaps F1-1 to F1-48 and F1-6b

Legend: **fixed** = I re-ran the repro and it now works. **open** = still there. **partial** = better, with a remaining defect. **not tested**.

| Gap | Status | Evidence / remaining issue |
|---|---|---|
| F1-1 Film marks only | fixed | `s03-log.txt` free point `(10.7, 6.3)` |
| F1-2 Fixed 4 s | fixed | `s05-log.txt`; see L-1 |
| F1-3 Empty Film/Crew palettes | fixed (Film) / partial (Crew) | Film Build offers Performer. Crew add worker and add document are panel buttons; I did not open the Crew Build button. |
| F1-4 No waypoint authoring | fixed | `s84-log.txt` |
| F1-5 Undo | partial | Ctrl+Z, Redo and toolbar work; redo chain fails (H-1) |
| F1-6 No reset | fixed | `s72-log.txt` |
| F1-6b Storage failure | fixed | `s70-log.txt`: garbage, truncated, wrong type, one bad record, quota error during an edit all give a banner and no blank screen; see L-5 |
| F1-7 Drag moves a performer | fixed (selected performer) | `s85-log.txt` `Move · confirmed`; drag from an unselected performer moved something and I did not verify which performer |
| F1-8 Typed input label | fixed | labelled `Command shortcuts` with `Run` |
| F1-9 Two-step Move | fixed | card reads `then click the target`, status line gives the instruction |
| F1-10 Dead Retime card | fixed | form with cue picker, validated |
| F1-11 Dee off camera | fixed | visible, labelled `(extra)` |
| F1-12 No help | fixed | first-run panel, `?`, hint line |
| F1-13 Pause/loop/step | fixed | `s11-log.txt` |
| F1-14 Camera hidden | fixed | buttons and text |
| F1-15 Director inset | partial | hide works; default still covers part of the floor at 1280x720; move not verified |
| F1-16 Typed shortcuts | partial | `move Ada to mark C`, `move all to mark A` work; `undo`, `help` are not shortcuts (error names a valid example) |
| F1-17 Queue raw ids, unbounded | fixed | names in rows, folded steps, Clear finished |
| F1-18 Errors far from action | fixed | tooltip at the click plus status line; jargon only in L-7 |
| F1-19 Layout jump on timeline | not tested | |
| F1-20 No document picker | fixed | but see M-1 |
| F1-21 Fixed workers/docs | fixed | `s22-log.txt`, `s29-log.txt` |
| F1-22 No cancel | fixed | `s25-log.txt` |
| F1-23 `no-op` explanations | fixed | `shots/21-crew-adddoc.png`, `31-crew-box-with-report.png` |
| F1-24 Stale duplicates | fixed | round 2 report holds only round 2 |
| F1-25 Report copy/export, clipped | fixed | copy, `.md`, print, large report |
| F1-26 Doc chips dead | fixed | click shows the text |
| F1-27 Live Kiro silent | fixed | reason beside it, attempt recorded `unresolved` |
| F1-28 Inspector leaks | partial | L-4 |
| F1-29 Crew map no zoom/pan | open (Low) | keyboard crosshair and entity list exist; no zoom or pan on the Crew map |
| F1-30 Hard-coded `Reinforce to 3` | fixed | size control; typed `to 4` reads `Reinforce to 4` |
| F1-31 No terminate/scale-in/move | fixed except move unit | move unit dropped by R-p; scale in and terminate work |
| F1-32 One archetype | fixed | S3 and RDS; EC2 and subnet are roadmap |
| F1-33 Read-only inspector | fixed | edit and delete tested |
| F1-34 Raw Zod, palette stays open | fixed | human messages, palette closes after placing |
| F1-35 No zoom/pan/minimap | fixed | `s53`, `s80` |
| F1-36 `2 of 3 ready` timing | fixed | `s44-log.txt`, `s45-log.txt` |
| F1-37 Domain/theme/selection lost on reload | fixed | domain AWS, Neutral theme, timeline open, Film selection all restored |
| F1-38 Thin empty states | fixed | every panel names a next step |
| F1-39 Keyboard impossible | partial | works (entity list, crosshair, Enter); see M-4 |
| F1-40 No responsive rules | fixed | no horizontal overflow at 1280x720, 1024x768 and 390x844 (`s60-log.txt`); 390 px stacks to a single column |
| F1-41 Accessibility | fixed (automated) | axe 0 serious or critical on all 3 domains x 2 themes plus the first-run overlay; screen readers not tested |
| F1-42 Step disabled without reason | fixed | card says `the simulator has nothing to advance` |
| F1-43 Auto-advance | open (Low) | L-13 |
| F1-44 One 1.48 MB chunk | fixed | gzip JS per direct route: Film 389 kB, Crew 140 kB, AWS 151 kB (`s81-log.txt`); the 572 kB performer GLB loads only for Film |
| F1-45 Theme state | fixed | `aria-pressed` and Neutral walked in all 3 domains |
| F1-46 Place at playhead message | fixed | now states the range |
| F1-47 Domain switch shortcut/warning | open (Low) | none seen; no unsaved state exists because every domain persists |
| F1-48 Source labels | open (Low) | L-3 |

Regressions found: none. New defects: H-1, M-1, M-3 and the Lows above.

---

## 5. Try-to-break results

| Attempt | Result |
|---|---|
| Send to the stage edge | Corners 1144,400 and 10,616 accepted at (14.3,1.7) and (-4.65,6.35); points outside the floor refused with a reason. No page error. |
| Delete first or last cue | Panel `Delete` buttons disabled; the card form rejects with `The start cue (0s)…` and `The last cue…`. |
| 20 KB + 1 document | Rejected, 20,480 accepted. |
| W10 ordering | W9, W10, W11 in numeric order in the list and the form. |
| Scale in below 1 | Form error `the fleet cannot go below 1 unit`; see L-6 wording. |
| Terminate last unit | Rejected, fleet unchanged. |
| S3 duplicate and invalid names | Duplicate: `Bucket name "ra1-bucket-one" is already taken`. Invalid: 9 cases give specific text (L-8 is the one miss). |
| Reload mid-job | Job and fleet restored, finished with steps, no duplicate resources. |
| Corrupt localStorage | No blank screen, banner, rest restored (L-5). |
| Storage full during an edit | Edit rejected with `Could not save: storage is full or unavailable`, banner `Changes are not being saved`. |
| Reset with export | Film, Crew and AWS tested. AWS Reset mid-job returns the fleet to idle. |
| Undo and redo chains | Fails: H-1. Crew cancel/redo chain and Film remove/undo work. |
| Both themes | Skeleton Crew and Neutral screenshots for every domain; axe clean. |
| Viewports | No overflow at 3 sizes x 3 domains; cards at 1024x768 are cramped but readable. |
| Tab-only | Works after a long Tab walk (M-4). |
| Reduced motion | Not meaningfully verified (section 7). |
| Cross-origin requests and console errors | None recorded in any script. |
| XSS-style document text | Inert. |

---

## 6. Status honesty

- `Live Kiro: not verified` and `No Kiro gateway has returned a verified result, so every result is from the Local simulator.` are in the top bar on every screen.
- `Try Live Kiro` is available after something is queued, writes `Run queue · unresolved · Live Kiro: not verified · … nothing was sent. Use the Local simulator.` and a worker row `unresolved · Live Kiro: not verified`. Nothing says `Live Kiro` as a source anywhere.
- AWS: the readiness text follows the observed counts at 15 ms sampling; the label never moved without a Step (or Auto-advance). `Reinforce to N: running` becomes `confirmed` only at N in service and N healthy.
- Crew queue shows an `Assign documents … confirmed` row for a command that only queued work. The same screen says `Round 1: 3 queued` and the rows read `queued`. I read this as acceptable, but a new user may wonder what is confirmed. I did not rate it.

---

## 7. Unrun, BLOCKED, or not fully tested

- **Manual UX acceptance by a person who did not build it, screen-recorded**: unrun (this audit is automated).
- **Screen reader**: not tested. axe only.
- **Reduced motion**: I emulated `prefers-reduced-motion: reduce` and found no running CSS animation in either mode (`s74-log.txt`). I did not compare canvas-drawn animations, so I cannot say whether they respect it.
- **Real GPU, Firefox, Safari, touch**: not tested (SwiftShader Chromium only). M-2 timings may differ.
- **Crew first-run help content and AWS `?` content**: I read the Film help in full. I did not open the `?` panel in Crew or AWS, and Crew/AWS show no first-run overlay of their own because `dc:help-seen` is global (the hint line did tell me what to do).
- **Crew Build button**: not opened.
- **F1-19 timeline layout jump**: not tested. **Move director camera**: not verified. **Film drag from an unselected performer**: not verified.
- **1,000-command journal load time, 60 fps pan and zoom**: not measured.
- **Replay makes zero adapter calls / zero capacity writes**: I could not observe adapter calls from the UI. I only saw that reload mid-job and reload after creation produced no duplicate resources and no new queue rows.
- **Worker-id and document cycling beyond 5 workers with user-added documents**: only the fixture case (M-1) tested.
- **Offline production-build check**: only the absence of cross-origin requests in my scripts.
- Typecheck, unit tests, the repo's own e2e and the live CloudFront site were not run (out of scope for this role; the other auditor covers code).
- No source, test, doc, steering or git state was changed. The preview server on port 4981 was stopped at the end.

Skipped or unchecked: assistive technology, non-Chromium browsers, performance on real hardware. Risk: M-2 is a SwiftShader number; H-1 and M-1 are reproducible with the exact steps above.
