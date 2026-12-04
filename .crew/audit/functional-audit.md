# F1 Functional audit: DirectorCraft as a first-time user

Auditor: F1 (report only). Date: 2026-11-29. Build under test: committed HEAD `34fa0f5` (`git archive HEAD` into `.tmp/f1-src`, `pnpm install --frozen-lockfile --offline --store-dir <repo>/.pnpm-store`, `pnpm build`, `vite preview --port 4977 --strictPort` started by the Playwright `webServer`). The working tree has 17 modified files from worker U1 (help, hint bar, surface and film edits). None of that is audited here.

Method: Playwright Chromium (swiftshader), real `page.mouse` / `page.keyboard` input at pixel coordinates read off screenshots, clean `localStorage`, 1440x900 unless stated. `window.__dc` was used only to read state, never to drive. Scripts and logs: `.crew/audit/f1-evidence/` (`*.f1.ts`, `*-log.txt`, `f1-run.sh`). Screenshots: `.crew/screenshots/f1-*.png` (51 files).

Rating bar: the owner's updated bar, "production-ready complete" (steering message), not the demo bar. Severities below are against that bar.

---

## 1. Verdict

**Not functional for a first-time user. The build is a faithful demo-script player, not a usable tool.**

- Every demo cell works, as the earlier audits said. Off the script, almost every plausible goal either has no UI or fails with a one-line red message.
- Film: a performer can only go to marks A, B or C. Clicking the floor gives `Move · no-target · Local simulator · no stage-point at that point`. The move length is fixed at 4 s, the shot length is fixed at 4 s, there is no way to add or remove a performer, and the fourth performer ("Dee (extra)") is off-camera but listed in the timeline.
- Crew: you cannot choose a document when you assign. Selecting W1, W2, W3 and W4 one at a time gives `W1/D1`, `W2/D1`, `W3/D1`, `W4/D1`. Only a three-worker multi-select produces D1/D2/D3. Workers and documents are fixed fixtures, and the report cannot be copied or exported.
- AWS: the only card is `Reinforce to 3`. You cannot remove or move a unit, and the palette holds one archetype (S3 Bucket); EC2, RDS, VPC, Lambda, DynamoDB and subnet all return `No archetype matches`. The map cannot be zoomed or panned.
- Cross-cutting: no on-screen help in HEAD, no global undo or redo (Ctrl+Z does nothing), no reset, the stage/map/units are unreachable by keyboard, 390 px width overflows to 770 px, and a reload returns to FilmCraft and the default theme.
- Counts: 49 entries (F1-1 .. F1-48 plus F1-6b). Critical 3, High 18, Medium 19, Low 9.

Root cause in one line: the gates, the fixtures and the scope rule all encode the spec's demo script, and nothing in the process asks "can a stranger do something else?" (section 5).

---

## 2. User-task matrix

Legend: **OK** works and is discoverable from on-screen text. **Hidden** works but nothing on screen tells you how. **Blocked** no UI path. **Partial** works with a limit.

### 2.1 FilmCraft

| # | User goal | Result | What I did and saw (exact UI text) | Gap |
|---|---|---|---|---|
| FM1 | Understand what to do | Blocked | First screen: `Select something to inspect it.`, cards `Move select at least 1`, `Place at playhead select at least 1`, `Retime cue select at least 1`. No text says how to select (click, shift-click, drag). `f1-01-film-first.png` | F1-12 |
| FM2 | Select one performer | OK | Click on Ada: inspector shows `id perf-1 name Ada`. `f1-02-film-ada-selected.png` | |
| FM3 | Select several | Hidden | Drag box selects. `Ctrl+1` saves a group. Only the placeholder `move group 1 to mark B` hints at groups. `f1-14-film-boxselect.png` | F1-12 |
| FM4 | Send a performer to a mark | Partial | Click `Move`, hint `Move: Right-click a mark to move the group there (Esc cancels)`, right-click B. Queue shows `Move perf-1 confirmed Local simulator Undo`. Works, but only after arming. `f1-03`, `f1-06`, `f1-07` | F1-9 |
| FM5 | Send a performer anywhere on the floor | **Blocked** | With `Move` armed, click on floor: `Move · no-target · Local simulator · no stage-point at that point`. Right-click floor, not armed: `Right-click · no-op · Local simulator · no eligible command for this selection and target`. `f1-04-film-floor-click.png` | F1-1 |
| FM6 | Drag a performer to a new spot | Blocked | Mouse-down on Ada and drag: this box-selects Ada and Cy instead (`2 selected`). Nothing moves. `f1-11`, `f1-12` | F1-7 |
| FM7 | Make the group walk a path (A, then C, then B) | Partial | Only via the timeline: scrub, `Place at playhead`, click a mark. Works for marks only, one performer at a time (`select at most 1`). | F1-1, F1-4 |
| FM8 | Choose how long a move takes | **Blocked** | `MoveArgs.duration` exists (`film.ts:89`) but the card has no field. Always 4 s. | F1-2 |
| FM9 | Change shot length | Blocked | `SHOT_DURATION = 4` (`shot.ts:8`). Timeline ruler is 0 to 4 s. Typed `set shot length 8` returns `not a known command shortcut`. | F1-2 |
| FM10 | Add or remove a performer | Blocked | `Build` opens a palette that reads `No archetype matches “”.` Typed `add performer` is unknown. `f1-15-film-palette.png` | F1-3 |
| FM11 | See all performers | Blocked | Timeline lists `Dee (extra)`; she is at (-8, 7), outside the camera frame. Nothing on stage or minimap explains her (minimap has one unlabelled dot). `f1-16-film-timeline-open.png` | F1-11 |
| FM12 | Play, pause, scrub | Partial | `Play shot` and `Stop` only. Time label `4.00s / 4.0s` stays at the end. Scrub only in the timeline ruler or the `Playhead (s)` number box. | F1-13 |
| FM13 | Edit a cue time | Hidden | Timeline diamonds are draggable (spec demo). Nothing says so. `Retime cue` card is permanently disabled (`needs arguments` / `select at most 1`). | F1-10 |
| FM14 | Delete or reposition a cue | Blocked | No delete control, no Delete key, no way to change a cue's x/y. | F1-4 |
| FM15 | Undo my last edit | Partial | Per-row `Undo` button in Queue. Ctrl+Z and Delete do nothing. No Redo (0 buttons). | F1-5 |
| FM16 | Start over | Blocked | 0 buttons matching reset / clear / new shot. | F1-6 |
| FM17 | Move the camera | Hidden | Mouse wheel changes the camera (`f1-12-film-wheel.png` differs from `f1-01`). No on-screen hint, no reset-view button. | F1-14 |
| FM18 | Reload and continue | Partial | Queue and cues persist (journal). Active domain returns to FilmCraft, theme to Skeleton Crew, selection is gone. | F1-37 |

### 2.2 CrewCraft

| # | User goal | Result | What I did and saw | Gap |
|---|---|---|---|---|
| CW1 | Understand what to do | Partial | `No assignments. Right-click the report with workers selected.` and `Supply fixture documents ready` card. Better than Film, still no mention of box-select, groups or `Run queue` ordering. `f1-00-crew-initial.png` | F1-12 |
| CW2 | Assign work before supplying documents | Blocked, silent | W1 selected, right-click report: `Right-click · no-op · Local simulator · no eligible command for this selection and target`. Does not say "supply documents first". `f1-20-crew-assign-no-docs.png` | F1-23 |
| CW3 | Supply documents | OK | `Supply fixture documents` button. Panel then lists `D1 Harbor inspection memo`, `D2 Greenhouse climate log`, `D3 Archive migration note`, `D4 Observatory night report`. `f1-21-crew-docs.png` | |
| CW4 | Give worker X document Y | **Blocked at assign time** | Assign W1, then W2, then W3, then W4, each on its own: result `W1/D1`, `W2/D1`, `W3/D1`, `W4/D1` (`crew2-log.txt` D1, D2). Only afterwards can you use `replace with... D2 D3 D4` and `Replace`. Cause: `capabilities.ts:36` "shortcut: omitted documents default to D1..Dn by worker order; upgrade to a picker param when the UI collects it." Never upgraded. | F1-20 |
| CW5 | Assign three workers at once | Partial | Box-select that includes the report building also selects `Project report`; right-click then gives the same unexplained `no eligible command` (`f1-23-crew-more-assigned.png`). | F1-23 |
| CW6 | Give a worker a second document | Blocked | W1 already queued: right-click again gives `no-op ... no eligible command`. | F1-23 |
| CW7 | Cancel a queued assignment | Blocked | Rows have `replace with...` + `Replace` only. `Undo` appears only on reassign rows. No remove. | F1-22 |
| CW8 | Run and read the report | OK | `Run queue`, then panel `W1/D1 confirmed Local simulator Key fact: The Pier 7 crane passed inspection under ticket LANTERN-ORCHID-4471.` Report panel is a ~110 px scroll box; Markdown is cut at `- Detail: Key fact: The Pier 7 crane`. `f1-24-crew-report.png` | F1-25 |
| CW9 | Copy or save the report | Blocked | 0 buttons matching copy / export / download / save. | F1-25 |
| CW10 | Run a second round | Partial | After a run, assigning W1 again adds a second `W1/D1`; the report keeps all prior rows and then lists the new one. No clear. `f1-28-crew-second-round.png` | F1-24 |
| CW11 | Read a document | Blocked | `D1 ... D4` chips look like buttons; clicking does nothing, inspector unchanged. Titles only. | F1-26 |
| CW12 | Add my own worker or document | Blocked | `Build` palette: `No archetype matches “”.` Typed `add worker` unknown. `f1-25-crew-palette.png` | F1-21 |
| CW13 | Use live execution | Blocked | `Try Live Kiro` is always disabled, no tooltip or reason beside it. | F1-27 |
| CW14 | Reload and continue | Partial | Journal, report and docs persist. Domain resets to FilmCraft (I had to click CrewCraft). Selection gone. Group 1 persists (`1` recalled W1). | F1-37 |

### 2.3 AWSCraft (incl. S3 creation)

| # | User goal | Result | What I did and saw | Gap |
|---|---|---|---|---|
| AW1 | Understand the map | OK | Isometric map, labels, typed-edge legend, FLEET readout, `Idle: no Reinforce in progress`. Best-explained screen. `f1-00-aws-initial.png` | |
| AW2 | Inspect any resource | OK | Click on EC2 unit 1, unit 2, Barracks, RDS, ALB, Route 53, region flag: inspector lists id, type, service, subnet, edges (`placed-in -> subnet-a-private`, `member-of -> asg-barracks`). Read-only. | F1-33 |
| AW3 | Add capacity | Partial | Select Barracks, `Reinforce to 3`. FLEET: `3 REQUESTED / 2 DESIRED / 2 IN SERVICE / 2 HEALTHY / 2 of 3 ready` immediately, before any step. `Step` x4 reaches `3 of 3 ready`. `f1-42`, `f1-43` | F1-36 |
| AW4 | Add a 4th unit | Hidden | Card says only `Reinforce to 3`. Typing `reinforce barracks to 4` works (`4 of 4 ready`, `f1-51-aws-four-units.png`) but the queue row and result line read `Reinforce to 3 · running` for a request of 4. | F1-30 |
| AW5 | Remove units / scale in | Blocked | Typed `reinforce barracks to 3` at 4: `Reinforce adds units: requested 3 is below the observed desired size 4`. `scale in barracks to 1` unknown. No terminate control. | F1-31 |
| AW6 | Move a unit to another subnet or AZ | Blocked | Drag unit: box-selects. Right-click other subnet: no message at all (shortcut line unchanged). `f1-41-aws-unit-move-attempt.png` | F1-31 |
| AW7 | Create a bucket | OK | `Build`, type `s3`, click `S3 Bucket`, enter name, hover shore, click: bucket selected, inspector shows `status available`, edge `in -> region-us-east-1`. `f1-48-aws-bucket-placed.png` | F1-34 |
| AW8 | Invalid bucket name | Partial | Opening the form shows `name: Invalid input: expected string, received undefined` (raw Zod text). `Bad_Name` shows `use only lowercase letters, digits, hyphens and dots`. | F1-34 |
| AW9 | Place a bucket in a subnet | OK (blocked, as designed) | Hover over subnet shows invalid preview (checked in the hover steps; reason text in code `s3.ts`: `S3 buckets do not live inside the VPC...`). | |
| AW10 | Rename, configure or delete a bucket | Blocked | Inspector is read-only; `versioning Disabled`, `encryption SSE-S3` cannot change; no delete, no move. | F1-33 |
| AW11 | Create a second resource type (EC2, RDS, VPC, subnet, Lambda, DynamoDB) | **Blocked** | Palette lists one entry. Search `ec2`, `rds`, `vpc`, `lambda`, `dynamodb`, `subnet` all return `No archetype matches “x”.` | F1-32 |
| AW12 | Zoom, pan, jump via minimap | Blocked | Wheel on map and a minimap click leave the view identical (`f1-53`, `f1-54` equal `f1-51`). | F1-35 |
| AW13 | Reload | Partial | Fleet and bucket persist; domain resets to FilmCraft. | F1-37 |

### 2.4 Cross-cutting

| Goal | Result | Evidence | Gap |
|---|---|---|---|
| Keyboard only | Blocked | 30 Tab presses visit 14 controls then loop through `BODY`. Stage, map and units are never focusable; arrows, Enter and Space change nothing (`film2-log.txt` G). Esc cancels arming only. | F1-39 |
| 1280x720 | Usable, cramped | Film stage about 400 px tall; director-camera inset covers mark C and part of the floor (`f1-18-film-1280x720.png`). | F1-40 |
| 1024x768 | Usable | Panels reflow to a right column; AWS map shrinks, labels collide (`f1-55-aws-1024x768.png`). | F1-40 |
| 390x844 | Broken | `scrollWidth 770` vs `innerWidth 390`; HUD cut off, no stack (`f1-18-film-390x844.png`). No `@media` rules in `packages/surface/src` or `apps/host/src`. | F1-40 |
| Console errors | None | `PAGE ERRORS: []` in every log. | |

---

## 3. Gap list

Spec status: **spec-required** (spec text asks for it and the build under-delivers), **spec-silent** (spec does not say, a user expects it), **beyond spec** (spec explicitly defers or it is product scope). "Bar" is the production-ready bar in section 6. Size: S under half a day, M 0.5 to 2 days, L more than 2 days.

### Critical

| ID | Gap | Spec | Repro | Shot | Size |
|---|---|---|---|---|---|
| F1-1 | Film movement is limited to the three fixed marks. Floor click and floor right-click are rejected. | spec-silent (INV-008 makes "stage point" a target type; spec only shows marks) | Select Ada, `Move`, click floor at (560,420). Result `no stage-point at that point`. Source: `MARK_IDS = ['A','B','C']` `shot.ts:9`, `acceptedTargets: [STAGE_POINT]` with `mark: z.enum(MARK_IDS)` `film.ts:33,89`. | `f1-04-film-floor-click.png` | M |
| F1-20 | Crew: no document choice when assigning. Single-worker assigns always get D1. | spec-silent (demo shows D1/D2/D3 by order, then a replace) | Supply docs, assign W1, then W2, then W3 separately: `W1/D1 W2/D1 W3/D1`. `capabilities.ts:36` carries a "shortcut: ... upgrade to a picker" note that was never actioned. | `f1-22-crew-w1-assigned.png`, `crew2-log.txt` | S |
| F1-12 | No on-screen instructions at first run: how to select, group, arm a command or right-click. Disabled cards read `select at least 1` without saying how. (HEAD only; U1 is adding help in the working tree, not verified here.) | spec-silent | Open any domain, read the screen. | `f1-00-film-initial.png` | S to M |

### High

| ID | Gap | Spec | Repro | Shot | Size |
|---|---|---|---|---|---|
| F1-2 | Move duration and shot length fixed at 4 s; `duration` arg has no UI. | spec-silent ("Set a four-second move") | Click `Move`: no duration field. Typed `set shot length 8`: unknown. | `film-log.txt` T7 | S (move duration), M (shot length) |
| F1-3 | Film and Crew register no creation archetypes; `Build` opens a palette reading `No archetype matches “”.` The button looks live. | spec-required (INV-016: "Domains register searchable entity archetypes and creation capabilities"; demo only exercises S3) | Film or Crew, click `Build`. | `f1-15-film-palette.png`, `f1-25-crew-palette.png` | M per domain (performer, worker) |
| F1-4 | No multi-waypoint authoring or cue deletion. Paths need scrub + Place at playhead + a mark, one performer at a time. | spec-silent (full nonlinear editing is beyond spec) | Timeline open: no delete, no x/y edit. | `f1-16-film-timeline-open.png` | M |
| F1-5 | Undo is a per-row button in the Queue. Ctrl+Z does nothing, no Redo, no "Undo last". Reinforce, Run queue, Create bucket have no undo by design (R-h). | spec-required for undo (INV-014 "Support undo for a local blocking edit"); redo and shortcut spec-silent | Do a Move, press Ctrl+Z: queue unchanged (`film-log.txt` T8). | `f1-07-film-after-play.png` | M |
| F1-6 | No reset or new-session control in any domain; journal lives in `localStorage` `dc:journal:<domain>` forever. | spec-silent | Search all buttons for reset/clear: 0. | `film-log.txt` T8 | S |
| F1-21 | Crew has four fixed workers and four fixed documents. No own document, no add/remove worker. | spec-silent (spec: "Supply four short fixture documents") | Palette empty, typed `add worker` unknown. | `f1-25-crew-palette.png` | L |
| F1-22 | Crew: a queued assignment cannot be cancelled, only replaced. | spec-silent | Row has `replace with...` and `Replace`; no remove. | `f1-22-crew-w1-assigned.png` | S |
| F1-23 | Crew and Film failures say `Right-click · no-op · Local simulator · no eligible command for this selection and target` with no cause (docs not supplied, worker already queued, objective included in the box-select). | spec-required (INV-004 "Reject an ineligible group ... and explain why") | W1 selected, right-click report before `Supply`; or W1 assigned twice; or box-select that includes the report. | `f1-20`, `f1-23` | S to M |
| F1-24 | Crew report accumulates duplicates across rounds and cannot be cleared; same worker can be given D1 repeatedly. | spec-silent | Assign W1..W4, run, assign W1 again: second `W1/D1`. | `f1-28-crew-second-round.png` | M |
| F1-25 | Crew report cannot be copied, exported or downloaded; the report box is about 110 px tall and clips. | spec-silent (spec: "inspect what they produce", report is the product) | Run queue, look for copy/save. | `f1-24-crew-report.png` | S |
| F1-30 | AWS card is hard-coded `Reinforce to 3`. Requesting 4 by typing shows `Reinforce to 3 · running` and a queue row `Reinforce to 3` for size 4. | spec-required for the label (demo says "Reinforce to 3"); size picker spec-silent (spec states fleet max four) | Type `reinforce barracks to 4`. | `f1-51-aws-four-units.png`, `aws-log.txt` A5 | S |
| F1-31 | AWS: no terminate / scale-in / move unit to another subnet or AZ. Drag a unit box-selects; right-click on a subnet gives no message. | spec-silent (full console is beyond spec) | Drag EC2 unit 1 to (430,330); right-click it. | `f1-41-aws-unit-move-attempt.png` | L |
| F1-32 | AWS palette has one archetype (S3 Bucket). | beyond spec (spec: creation fixture is S3) but the owner asked "create a second resource type" | Search `ec2`, `rds`, `vpc`, `lambda`, `dynamodb`, `subnet`. | `f1-44-aws-palette-bucket.png` | M per type |
| F1-36 | AWS shows `2 of 3 ready` immediately after Reinforce (3 requested, 2 desired, 2 in service, 2 healthy). Spec: it reads `2 of 3 ready` when three are in service and two healthy. R-a explicitly allows the formula earlier, so this is a spec/ruling conflict that was accepted. | spec-required (text) | Click Barracks, `Reinforce to 3`, read FLEET before `Step`. | `f1-42-aws-reinforced.png` | S (label) |
| F1-39 | Keyboard-only use impossible: no focusable performers, workers or AWS units; arrows/Enter/Space inert; Tab order loops back through `BODY`. | spec-silent ("accessible first-party components" is only a roadmap item T-304) | 30 Tab presses, then arrows. | `film2-log.txt` G | L |
| F1-41 | Accessibility basics: Film `Stage.tsx` has 0 aria or role attributes (canvas); Crew has one `role="img"` on the whole map; AWS units are `role="img"` but not focusable; selection state is announced nowhere except the hint line. Contrast and screen-reader behaviour not measured. | spec-silent | `grep -c "aria-\|role=\|tabIndex"` on Stage.tsx / CrewMap.tsx / AwsIsoView.tsx = 0 / 1 / 2. | n/a | M |
| F1-7 | Film: drag starting on a performer box-selects instead of moving. A user expects drag-to-move. | spec-silent | Mouse down on Ada, drag to (560,520). | `f1-11-film-drag-performer.png` | M (depends on F1-1) |
| F1-26 | Crew: document chips `D1..D4` look clickable and are not; the text of a document cannot be read, so the "verifiable detail" cannot be checked against its source. | spec-required in spirit ("a verifiable detail from its assigned document") | Click `D3 Archive migration note`: nothing. | `f1-21-crew-docs.png` | S |

### Medium

| ID | Gap | Spec | Repro / evidence | Shot | Size |
|---|---|---|---|---|---|
| F1-9 | Film `Move` is two steps (click the card to arm, then right-click a mark). The only instruction (`Move: Right-click a mark to move the group there (Esc cancels)`) appears after arming; the card itself reads `pick target`. A left-click on the floor while armed fails (see F1-1). | spec-silent | Select Ada, click `Move`, observe the hint bar. | `f1-03-film-move-armed.png` | S |
| F1-10 | Film card `Retime cue` is permanently disabled (`needs arguments` / `select at most 1`) and `Place at playhead` appears twice (card and timeline). Looks interactive, does nothing. | spec-silent | Select Ada: `Retime cue needs arguments`. | `f1-02-film-ada-selected.png` | S |
| F1-11 | Dee (extra) is off-camera yet listed in the timeline; the minimap shows an unlabelled dot. | spec-silent (spec: "three identifiable performers") | Open timeline. | `f1-16-film-timeline-open.png` | S |
| F1-13 | Film transport has `Play shot` and `Stop` only: no pause, loop or step; time stays at `4.00s / 4.0s`. | spec-silent | `film-log.txt` T6 | `f1-07-film-after-play.png` | S |
| F1-14 | Camera wheel zoom exists but is undocumented; no reset-view; orbit not discoverable. | spec-silent (INV-007 mentions viewport orbit) | Wheel over stage. | `f1-12-film-wheel.png` | S |
| F1-15 | Director-camera inset is fixed over the stage. At 1280x720 it hides mark C and part of the floor; cannot move or hide. Label `STANDBY` never changes unless playing. | spec-silent | Resize 1280x720. | `f1-18-film-1280x720.png` | S |
| F1-16 | Typed shortcuts: Film accepts only `move group N to mark X`; `move Ada to mark C`, `move all to mark B`, `undo`, `help` return `not a known command shortcut`. Crew accepts three patterns (`shortcuts.ts:12,24,31,32`); AWS one (`reinforce barracks to N`). | spec-silent (spec allows a limited parser) | `film-log.txt` T7, `crew-log.txt` C8 | `f1-08-film-typed.png` | S to M |
| F1-17 | Queue rows show raw ids (`Move perf-1`, `Reinforce to 3 asg-barracks`) and the AWS queue grows without bound, one row per `Step`; rows clip (`Step simulator clock confirmed` cut at panel edge). | spec-silent | `f1-51` queue panel | `f1-51-aws-four-units.png` | S |
| F1-18 | Error line lives under the shortcuts input at the bottom left, far from the click. Wording is internal (`no-target`, `no-op`, `rejected`). | spec-required (INV-004 explain) | Any failed click. | `f1-04-film-floor-click.png` | S |
| F1-19 | Film: after opening the timeline the stage shrinks and pixel positions move; a selection made before opening is lost on the next click at the old position. (User-visible layout jump.) | spec-silent | `film2-log.txt` F | `f1-17-film-timeline-with-move.png` | S |
| F1-27 | `Try Live Kiro` is always disabled with no explanation next to it. Top-right `Live Kiro: not verified` has no help text. | spec-required (denied/unavailable operations recorded) | Crew panel. | `f1-00-crew-initial.png` | S |
| F1-28 | Inspector leaks internal fields (`decoy false`, `x 22`, `y 36`, `x 18.76172878317637`, `cmd-9:bucket` as bucket id). | spec-silent | Select W1; place a bucket. | `f1-48-aws-bucket-placed.png` | S |
| F1-33 | AWS inspector is read-only for every resource; a created bucket cannot be renamed, reconfigured, moved or deleted. | spec-silent | Select bucket. | `f1-48-aws-bucket-placed.png` | M |
| F1-34 | Palette: first open of the bucket form shows raw Zod text `name: Invalid input: expected string, received undefined`; after placement the palette stays open with `Placement active: move over the map, click to place` although the bucket is already created. | spec-required (usable config) | `aws-log.txt` A7 | `f1-45-aws-bucket-config.png`, `f1-48` | S |
| F1-35 | AWS map has no zoom, pan or minimap click-to-jump. | spec-silent (RTS convention; spec lists a "tactical minimap") | Wheel; click minimap. | `f1-53-aws-wheel.png`, `f1-54-aws-minimap-click.png` | M |
| F1-37 | Reload restores journal and groups but not the active domain (always FilmCraft), theme (always Skeleton Crew) or selection. | spec-silent (INV-014 restores authored state) | Reload while in Crew. | `crew2-log.txt` D6 | S |
| F1-38 | Empty states are thin: Film Queue `Nothing queued.`, Crew report `_No effective assignments yet._` (raw Markdown underscores shown), AWS `Idle: no Reinforce in progress`. No next-step prompt. | spec-silent | First screens. | `f1-00-crew-initial.png` | S |
| F1-40 | Small windows: no responsive rules. 1280x720 cramped; 390 px overflows (`scrollWidth 770`). | spec-silent | `film2-log.txt` H | `f1-18-film-390x844.png` | M |
| F1-29 | Crew map has no zoom, pan or keyboard selection; W4 in `NORTH YARD` has no stated role. | spec-silent | Crew screen. | `f1-00-crew-initial.png` | S |

### Low

| ID | Gap | Spec | Evidence | Size |
|---|---|---|---|---|
| F1-42 | `Step` button greyed with no inline reason; reason sits on the card (`the simulator has nothing to advance`). | spec-silent | `f1-00-aws-initial.png` | S |
| F1-43 | Auto-advance checkbox has no speed control or label for what a tick is. | spec-silent | AWS toolbar | S |
| F1-44 | Single JS chunk `index-CFIoHaHx.js` 1,484.81 kB (416.43 kB gzip) with Vite's chunk-size warning; no code-splitting for R3F or domains. Load time not measured. | beyond spec | `pnpm build` output | M |
| F1-45 | Theme switch buttons (`Skeleton Crew`, `Neutral`) show no state beyond a border; Neutral theme not walked (see section 7). | spec-silent | top bar | S |
| F1-46 | `Place at playhead` card error uses a parenthetical instruction (`open the timeline and scrub first`) but the card cannot open the timeline. | spec-silent | `f1-03-film-move-armed.png` | S |
| F1-47 | Domain switch buttons have no keyboard shortcut and no unsaved-state warning. | spec-silent | n/a | S |
| F1-48 | Sources are labelled `Local simulator` on every row, including pure operator edits in Film (Move); only Crew uses `Operator edit` per R-d. | spec-silent | queue rows | S |
| F1-8 | `Run` on the shortcuts input and Enter both run; the input is not labelled as the place for typed direction beyond the placeholder example. | spec-silent | explore-initial.txt | S |
| F1-6b | Storage quota failures and corrupted-journal load paths not exercised (untested, not a confirmed defect). | spec-silent | n/a | S |

---

## 4. Spec comparison

### 4.1 Where the spec asks for an RTS control surface and the build under-delivers

| Spec expectation (quote) | Delivered | Gap |
|---|---|---|
| "shared selection, command cards, a queue and an inspector" | Present, all three domains | The card shows only demo commands; disabled cards give `select at least 1`, no how-to (F1-12). |
| "Show selection outlines and target feedback" | Rings and a hint bar when armed | Feedback for a failed click is a red internal line at the bottom (F1-18). |
| "Support undo for a local blocking edit" (INV-014) | Per-row Undo | No Ctrl+Z, no redo, no "undo last" (F1-5). |
| "Reject an ineligible group before applying effects and explain why" (INV-004) | Rejects correctly | Reason often unhelpful: `no eligible command for this selection and target` (F1-23). |
| "Domains register searchable entity archetypes and creation capabilities" (INV-016) | AWS S3 only | Film and Crew register none; their `Build` palette is empty (F1-3). |
| "Created entities ... become selectable, inspectable and eligible for registered capabilities" | Bucket selectable and inspectable | No capability applies to a bucket (the card shows `Reinforce to 3 my-first-bucket is a s3-bucket`) (F1-33). |
| "Set a four-second move and right-click B" | Works | Fixed four seconds, fixed marks (F1-1, F1-2). |
| "The widget presents timed content with familiar tracks, clips, keyframes and a scrubbable playhead" | Present | No add or delete keyframe beyond Place at playhead at a mark (F1-4). |
| "A persistent bottom HUD contains the minimap, selected-unit portrait, inspector and contextual command grid" | Present | Minimap is display only (F1-35). |
| "Show ... placement previews, deployment animation and visible command feedback" | Preview present for S3 | Not walked: deployment animation (not run, section 7). |
| "Use available rigged performers" | Quaternius mannequins | Dee off-camera (F1-11). |
| "The objective reads **2 of 3 ready**" when three are in service and two healthy | Shown at 2 in service | Appears too early (F1-36). |
| "Reuse accessible first-party components through adapters" (roadmap T-304, unchecked) | Not done | F1-39, F1-41. |

### 4.2 Gaps outside the spec that a user expects

Marked in the gap list as spec-silent: free-floor movement, move duration, shot length, add/remove performers and workers, own documents, cancel assignment, copy report, scale-in, unit move, more resource types, redo, reset, help, keyboard operation, accessibility, small windows, persistence of domain and theme.

### 4.3 Beyond spec (explicitly deferred)

Full AWS console and live AWS adapter (R4), full nonlinear editing (R5), landing page (R6), integrations (R7). F1-32 (more AWS types) and F1-4 (cue deletion) touch these edges and need an owner decision on where the line sits.

---

## 5. Root cause

Short answer: the process verified "does the spec's script run", with a probe, on narrow fixtures, under a rule that forbade building anything beyond the script. Every gate passed because every gate measured the script. No gate measured "a person who did not write the script can accomplish a goal".

### 5.1 Evidence

1. **The scope rule forbids generality.**
   - `DIRECTORCRAFT_SPEC.md:40`: "Build only the modules exercised by the demo."
   - `.kiro/steering/quality.md:40`: "No new abstraction, option or module the demo does not exercise."
   - `roadmap.md:5`: "first get a browser interaction working. Build only modules the demo exercises."
   - Effect: free-floor stage points, a duration field, a document picker, a worker archetype or a size picker are all "options the demo does not exercise", so the rule reads as a prohibition. Example in code: `capabilities.ts:36` "shortcut: omitted documents default to D1..Dn by worker order; upgrade to a picker param when the UI collects it." The shortcut was recorded, never scheduled.

2. **Fixtures are exactly the demo's size.**
   - `shot.ts:9` `MARK_IDS = ['A','B','C']`; `shot.ts:8` `SHOT_DURATION = 4`; `shot.ts:41-46` four performers, three around A plus "one extra outside the box-select region".
   - `fixtures.ts` four documents D1..D4, `DOCUMENT_IDS = ['D1','D2','D3','D4']`.
   - AWS: one ASG, `FLEET_MAX 4`, one archetype `bucketArchetype`.
   - The extra performer exists only to prove box-select excludes someone (`geometry.test.ts:30`: "box-selects the three performers around A and not the extra one"); users see her only as `Dee (extra)` in the timeline.

3. **Derived docs mirror the demo, not the user.**
   - `tasks.md` (155+ items) is keyed to INV numbers and demo steps. Searching `tasks.md`, `north_star.md`, `roadmap.md` and `.kiro/steering/*.md` for "usab", "first-time", "novice", "discover" returns nothing. The only mention of a11y is `tasks.md:208` T-304, which is unchecked and roadmap-only.
   - `.kiro/steering/product.md` "Demo" section lists 3 scripts and nothing else; `rulings.md` R-a..R-l refine demo details (R-b interpolation, R-c anchor, R-e Assign expansion).

4. **Tests encode the script and read results from the probe.**
   - `e2e/film.spec.ts:4` "Positions are asserted through the read-only window.__dc probe"; `:13` `const dc = ... page.evaluate('window.__dc.${expr}')`; `:80` clicks mark B via `getByTestId('mark-B')` centre, not by finding it on screen; `:87` reads `state().domain.film.marks.B`.
   - `__dc`/probe references: film.spec 6, crew.spec 5, aws.spec 5. Test counts: aws-s3 1, aws 3, crew 4, film 4, host-smoke 1, offline-and-theme 14, surface 12. No spec uses an unscripted input.
   - Steering `rulings.md` (v) "Canvas pixels are never the proof of a position or a count" pushes tests toward state, away from what the user sees.

5. **Definition of done is "named proof exists and passes".** `quality.md:9`: "A tasks.md item is checked only when its named proof (unit, prop or pw) exists, runs and passes". A task with no usability proof cannot exist. The required checks `quality.md:13-20` list typecheck, unit, build, e2e per domain flow, minimal-host test, import rule, offline check and "RTS visual acceptance review against north_star.md with a screenshot". Item 8 judges a screenshot's look, not an operation.

6. **Reviews graded against the same script.** `.crew/final-review.md` ("all 12 demo cells met") and the A1/A2/A3 audits used the demo as the rubric. D1-D7 fixes (`.crew/done-j.md`) are defects of the script path (rejected rows after reload, Move anchor payload), not of free use.

7. **Known gaps were recorded and accepted as "not in scope".** `.crew/done-d.md` lists "the palette form handles only simple field types"; `.crew/done-h.md:57` lists unchecked items; none mention keyboard, small windows, undo shortcuts or help. The final report (memory) lists "film shortcut-input wipe flake unresolved" and "AWS partial pass on RTS look" but not "cannot move a performer anywhere".

### 5.2 Which gate would have caught each gap

| Gap group | Gate that would have caught it | Exists today? |
|---|---|---|
| F1-1, F1-2, F1-3, F1-4, F1-7, F1-20, F1-21, F1-22, F1-30, F1-31, F1-32 (missing capabilities) | A per-domain "user tasks that must work" list run as e2e with real pointer input (section 6) | No |
| F1-12, F1-9, F1-10, F1-18, F1-23, F1-38 (can't tell what to do) | First-run usability gate: a script that follows only on-screen text, with a fail on any `disabled` control that has no on-screen reason and any rejection message that names no cause | No |
| F1-5, F1-6, F1-24, F1-25, F1-37 (undo, reset, export, persistence) | Edit-lifecycle gate: every authored command must have undo/redo or an explicit "irreversible" label; reset; reload parity (domain, theme, selection) | Partial: R-h covers undo semantics, not UI reachability |
| F1-39, F1-41 (keyboard, a11y) | Keyboard-only walk of each task + `axe-core` or equivalent run | No (T-304 unchecked) |
| F1-40, F1-15, F1-35 (small window) | Viewport matrix (1280x720, 1024x768, 390x844) screenshot and no-horizontal-overflow assertion | No |
| F1-36, F1-30 (wrong labels vs spec) | Spec-text parity check on UI strings (`2 of 3 ready` timing, `Reinforce to N`) | Partial: R-a overrides |
| F1-44 (bundle) | Performance budget (bundle size and first-load time) in CI | No |
| All | Manual UX acceptance by someone who did not build it | No |

---

## 6. Production-ready acceptance bar (replaces the minimal bar)

A release passes only when every row below is demonstrated by a Playwright test driving **real pointer and keyboard input and reading only on-screen text**, plus one recorded manual run by a person who did not build the feature. `window.__dc` may be read for assertions on results, never to drive.

### 6.1 Cross-cutting (surface and host)

| ID | Requirement |
|---|---|
| X1 | **Help**: a persistent `?` control and a first-run overlay listing click, Shift-click, box-select, `Ctrl+1`/`1`, right-click, `Esc`, typed shortcuts, wheel. Content is generated per domain from registered capabilities. |
| X2 | **Empty states** with a next step in every panel (Queue, Inspector, Documents, Report, Fleet, Timeline, Palette). A palette with no entries is hidden or says why. |
| X3 | **Disabled means explained**: every disabled card and button shows an on-screen reason and what to do. |
| X4 | **Errors**: each rejection names its cause in plain words, near the action, with the offending entity highlighted. No `no-op`/`no-target` jargon. |
| X5 | **Undo/redo**: toolbar buttons plus `Ctrl+Z` / `Ctrl+Shift+Z` for every undoable command; irreversible commands (Reinforce, Run queue, Create bucket) are labelled as such before running. |
| X6 | **Reset**: per-domain "Reset" with confirm; clears journal and view state. |
| X7 | **Persistence**: reload restores authored state, active domain, theme, selection, groups, open widgets, playhead. A corrupt or full `localStorage` shows a recoverable error, not a blank screen. |
| X8 | **Keyboard**: every task in 6.2 to 6.4 is doable with keyboard only (focusable entities, arrow-key selection, Enter to arm and confirm, visible focus ring). |
| X9 | **Accessibility**: names, roles and states on all interactive elements; entity list alternative to canvas; contrast at least 4.5:1; reduced-motion respected; axe run has zero serious or critical issues. |
| X10 | **Windows**: no horizontal overflow and no overlapped controls at 1280x720 and 1024x768; at 390 px a stacked layout or a clear "desktop recommended" screen. |
| X11 | **Performance**: initial JS under 500 kB gzip per route (split R3F and domains); first interaction under 2.5 s on a 2022 laptop; 60 fps pan/zoom on the AWS map; journal of 1,000 commands loads under 1 s. |
| X12 | **Status honesty** unchanged: source labels, `Live Kiro: not verified` with a one-line explanation. |

### 6.2 FilmCraft tasks that must work

1. Select one, several, all; save and recall groups.
2. Send selection to any point on the floor (click or right-click) with a visible destination marker; marks A/B/C remain as presets.
3. Set the move duration before issuing; set the shot length (1 to 60 s).
4. Add and remove a performer (Build palette); rename; every performer is visible or findable (camera frame fits, minimap labelled).
5. Build a multi-waypoint path (A to C to B) for one performer or a group; delete a waypoint; move a waypoint in space and in time.
6. Play, pause, loop, step, scrub; time and positions agree between viewport and timeline.
7. Camera orbit, pan, zoom, reset view; hide or move the director inset.
8. Undo/redo every edit above; Reset shot.
9. Reload and continue exactly where I was.

### 6.3 CrewCraft tasks that must work

1. Add and remove a worker; add (paste or import) my own document, read any document in full.
2. Assign any worker to any document at assign time (picker), with several workers and documents at once.
3. Cancel an assignment; replace an assignment; undo/redo either.
4. Run queue with visible per-assignment progress; clear or archive a finished run; run again without stale duplicates.
5. Copy, save as `.md`, and print the report; the report panel is readable at full height.
6. Clear explanations for: no documents, worker busy, objective in selection, nothing queued.
7. Live Kiro button shows why it is unavailable and records the denied attempt in the Queue.
8. Reload and continue.

### 6.4 AWSCraft tasks that must work

1. Reinforce to N (1..4) via a size control on the card; labels read the actual size; scale in to a smaller N (with a clear "removes units" confirmation).
2. Terminate a single unit; move a unit to another subnet or AZ where valid, with a validity preview and reason.
3. Create more than one resource type (at minimum EC2 unit, RDS instance, S3 bucket, subnet) through the palette, each with a parameter form that shows human validation text (no raw Zod output).
4. Edit and delete a created resource (bucket versioning, encryption, name where allowed; delete with confirm).
5. Pan, zoom, minimap click-to-jump, reset view; labels do not collide at 1024x768.
6. `2 of 3 ready` shown only when three are in service and two healthy (or the ruling and spec are reconciled in writing and the label says what it measures).
7. Queue is bounded (collapse or scroll) with a "clear finished" action.
8. Reload and continue.

### 6.5 Process gates to add

- **G-A User-task e2e**: one spec per domain implementing 6.2 to 6.4 with real input; fails if it reaches for `__dc` to act.
- **G-B First-run gate**: a spec that opens each domain with clean storage and completes the "send/assign/reinforce" goal using only text visible on screen (locators by visible text, not `data-testid`).
- **G-C Viewport matrix** and **axe** run in CI.
- **G-D Manual UX acceptance**: a named person who did not build it completes the three task lists on a clean profile, screen-recorded.
- **G-E Scope rule amended**: replace "No new abstraction, option or module the demo does not exercise" with "build the control a user needs for the task; do not build adapters the product does not use".

---

## 7. Fix workstreams for dispatch

Sizes are rough single-worker estimates. "Depends" means another stream must land first. Gap ids refer to section 3.

| Stream | Package(s) | Items | Size | Depends |
|---|---|---|---|---|
| **S1 surface: usability layer** | `packages/surface` | F1-12 (help + first-run), F1-5 (undo/redo UI + shortcuts), F1-18, F1-23 (reason text), F1-38 (empty states), F1-9 (arm prompt consistency), F1-34 (palette Zod text, close after place), F1-3 (hide/explain empty palette), F1-17 (queue bounds, human labels), F1-28 (inspector field filtering via registration), F1-6 (reset hook), X3, X4 | L | none; contract additions need C (core) sign-off |
| **S2 surface: keyboard, a11y, responsive** | `packages/surface`, `apps/host` CSS | F1-39, F1-41, F1-40, F1-15 (layout part), X8, X9, X10 | L | S1 for shared markup |
| **S3 film** | `packages/domain-film`, `packages/widget-timeline` | F1-1 (free stage point target), F1-7 (drag to move), F1-2 (duration and shot length), F1-4 (waypoints, delete, move cue), F1-3 (performer archetype, add/remove), F1-10, F1-11 (Dee), F1-13 (pause/loop), F1-14 (camera reset), F1-15 (inset), F1-16, F1-19, F1-46 | L | core schema change for free stage point (coordinator); S1 for help text |
| **S4 crew** | `packages/domain-crew` | F1-20 (doc picker), F1-22 (cancel), F1-24 (clear run, duplicates), F1-25 (copy/export, taller report), F1-26 (doc viewer), F1-21 (worker and own-document archetypes), F1-23 (specific reasons), F1-27 (Live Kiro reason), F1-29, F1-28 | L (M without F1-21) | S1 for palette changes |
| **S5 aws** | `packages/domain-aws` | F1-30 (size control, label), F1-36 (label parity), F1-31 (terminate, scale-in, move), F1-32 (EC2/RDS/subnet archetypes), F1-33 (edit/delete resource), F1-35 (zoom, pan, minimap), F1-17 (queue) | L | coordinator for new capabilities that write capacity (R-a stays) |
| **S6 host / infra** | `apps/host`, `infra/` | F1-37 (persist domain, theme, selection), F1-44 (code split, budget), F1-45, F1-47, X7 (storage failure handling), X11 | M | none |
| **S7 process / docs** | `.kiro/steering`, `tasks.md`, `e2e/` | Scope rule amendment, user-task lists 6.2 to 6.4 as tasks, G-A..G-E gates, manual UX acceptance | M | owner decision on scope line |

Suggested order: S7 (agree the bar) then S1 and S6 in parallel, then S3, S4, S5 in parallel (each against the new surface), S2 last for the full keyboard and a11y pass, then G-D manual acceptance.

---

## 8. Not run / BLOCKED

- **Real GPU, Firefox, Safari, touch input, real mobile device**: not available. The 390x844 check is a desktop Chromium viewport resize only.
- **Screen reader, axe-core, contrast measurement**: not run. F1-41 is based on source greps and the DOM role listing, not on assistive-technology output.
- **Neutral theme walk-through**: not done beyond the initial screenshots. Theme continuity is the earlier audits' scope.
- **Film keyframe drag in the timeline**: not re-driven by me (the demo covers it). I confirmed the timeline renders `ruler`, `playhead-input`, `place-at-playhead` and four tracks; I did not drag a diamond.
- **AWS deployment animation and placement-preview art**: only the final states were screenshotted.
- **Hover preview text over a subnet** (AW9): captured the hint element but the `shortcutResult` line overwrote it in the log; the reason text comes from `s3.ts` (`previewBucket`), not from an on-screen capture.
- **localStorage quota and corrupted-journal paths**: not exercised (F1-6b).
- **Performance**: first-load time and fps were not measured; only the bundle size from `pnpm build`.
- **CloudFront URL**: not used. The local HEAD build served by `vite preview` on 4977 worked, so no fallback was needed.
- **Working-tree changes by U1** (help, hint bar, film and surface edits): excluded on purpose; the report describes HEAD `34fa0f5`. Several F1-12, F1-9, F1-10 items may already be in flight there.
- Two probe steps failed in my scripts and were rerun or replaced: `crew2` D4 first used a role selector (document chips are not buttons, which is itself F1-26), and `aws` A9/A10 timed out at 120 s in the combined script and were re-run in `aws2.f1.ts`. No product error was involved.
- No source, test, doc, steering or git state was changed. Outputs are under `.crew/audit/` and `.crew/screenshots/f1-*.png`.

Skipped or unchecked: assistive-tech behaviour, non-Chromium browsers, performance timings. Risk: severity ratings use the owner's production bar and my judgement of user expectation; F1-36 conflicts with ruling R-a and needs an owner decision.
