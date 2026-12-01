---
inclusion: always
---

# Production bar

Owner request, 2026-11-29: **production-ready complete**. The demo scripts in `DIRECTORCRAFT_SPEC.md` are the floor. They are no longer the ceiling. Sources: `docs/work-log/audit/functional-audit.md` (sections 5 to 7) and `docs/work-log/audit/plan-review-fix.md`.

## 1. Supersession (recorded here; the spec file is not edited)

- Spec "Build and verify" step 2, "Build only the modules exercised by the demo." is superseded from 2026-11-29 by owner request: production-ready complete.
- `quality.md` "No new abstraction, option or module the demo does not exercise." is replaced (see `quality.md`, Scope discipline).
- `roadmap.md` rule "Build only modules the demo exercises" is superseded the same way.
- New rule: build the control a user needs for each task in section 4. Do not build adapters the product does not use.
- Still binding: the spec's demo scripts, INV-001..016, status honesty (X12), and the Roadmap/out-of-scope list in `product.md` (full AWS console, live AWS adapter, nonlinear editing and branching, landing page, Aperture, WOM.quest, AI3D API/EdenLive, TimeLord).
- `DIRECTORCRAFT_SPEC.md` stays unedited. Where a ruling and the spec conflict, the spec text wins and the worker reports it.

## 2. User-task e2e rule

- Each user task below is proven by a Playwright test that drives **real pointer and keyboard input** (`page.mouse`, `page.keyboard`) and finds controls by **visible text, role or label**, not by `data-testid`.
- Assertions read on-screen text. `window.__dc` may be read to assert results. It is never used to drive: no `evaluate` that dispatches, selects, sets time or places entities. A check script fails a user-task spec that does.
- Canvas pixels are still not the proof of a position or a count; use on-screen text or the read-only probe for that.
- Each domain stream writes its own spec (`e2e/task-film.spec.ts`, `task-crew.spec.ts`, `task-aws.spec.ts`). Cross-cutting specs: `e2e/first-run.spec.ts`, `a11y.spec.ts`, `viewport.spec.ts`. S7c owns `e2e/user-helpers.ts`, the no-driving check and the Playwright config. No stream edits another stream's spec.

## 3. Cross-cutting requirements (surface and host)

- **X1 Help.** A persistent `?` control and a first-run overlay list click, Shift-click, box-select, `Ctrl+1` / `1`, right-click, `Esc`, typed shortcuts, wheel. Content is generated per domain from registered capabilities.
- **X2 Empty states** with a next step in every panel (Queue, Inspector, Documents, Report, Fleet, Timeline, Palette). An empty palette is hidden or says why.
- **X3 Disabled means explained.** Every disabled card or button shows an on-screen reason and what to do.
- **X4 Errors.** Each rejection names its cause in plain words, near the action, with the entity highlighted. No `no-op`, `no-target`, `ineligible` in any user-visible string. Each domain has a unit test over its reason strings.
- **X5 Undo and redo.** Toolbar buttons plus `Ctrl+Z` and `Ctrl+Shift+Z` (R-n). Irreversible commands (Reinforce, scale-in, terminate, Run queue, Create resource, Edit resource, Delete resource) are labelled before running.
- **X6 Reset** per domain (R-m): confirm, offer journal export first, then a new session.
- **X7 Persistence.** Reload restores authored state, active domain, theme, selection, groups, open widgets and playhead. A corrupt or full `localStorage` shows a recoverable error, never a blank screen.
- **X8 Keyboard.** Every task in section 4 works with keyboard only: focusable entities (generic entity list in the surface), arrow-key selection, Enter to arm and confirm, visible focus ring.
- **X9 Accessibility.** Names, roles and states on interactive elements; an entity list alternative to each canvas; contrast at least 4.5:1; reduced motion respected; axe run with zero serious or critical issues.
- **X10 Windows.** No horizontal overflow and no overlapped controls at 1280x720 and 1024x768. At 390 px: a stacked layout or a clear "desktop recommended" screen.
- **X11 Performance.** Initial JS under 500 kB gzip per route (R3F and domains split); first interaction under 2.5 s on a 2022 laptop; 60 fps pan and zoom on the AWS map; a journal of 1,000 commands loads under 1 s.
- **X12 Status honesty** unchanged: source labels, "Live Kiro: not verified" with a one-line explanation beside it.

## 4. Per-domain tasks that must work

Owner decisions applied. Rulings R-m onward in `rulings.md` hold the detail.

### 4.1 FilmCraft

1. Select one, several or all; save and recall groups.
2. Send the selection to any point on the floor (click, right-click or drag) with a visible destination marker. Target is `{mark}` or `{x,y}` (R-q). Marks A/B/C remain presets.
3. Set the move duration before issuing. Set the shot length (default 4, 1 to 60 s).
4. Add and remove a performer (Build palette); rename. Every performer is visible or findable (camera frame fits, minimap labelled).
5. Multi-waypoint paths for one performer or a group. Delete a waypoint (not the first or last cue). Move a waypoint in space and time.
6. Play, pause, loop, step, scrub. Time and positions agree between viewport and timeline.
7. Camera orbit, pan, zoom, reset view. Hide or move the director inset.
8. Undo and redo every edit above. Reset shot (new session).
9. Reload and continue exactly where I was.

### 4.2 CrewCraft

1. Add and remove a worker. Add (paste or import) my own document, up to 20 KB; read any document in full.
2. Assign any worker to any document at assign time (picker), several at once.
3. Cancel an assignment. Replace an assignment. Undo and redo either.
4. Run queue with visible per-assignment progress. "Start new round" (authored) runs again without stale duplicates.
5. Copy, save as `.md`, print the report. The report panel is readable at full height.
6. Clear explanations for: no documents, worker busy, objective in selection, nothing queued.
7. The Live Kiro button shows why it is unavailable and a denied attempt is recorded in the Queue.
8. Reload and continue.

### 4.3 AWSCraft

1. Reinforce to N (1 to 4) with a size control on the card; labels read the real N. Scale in to a smaller N (minimum 1) with a "removes units" confirmation.
2. Terminate one unit. The fleet cannot go below 1. There is no "move unit" (an ASG member cannot move).
3. Create more than one resource type through the palette (S3 bucket, RDS instance), each with a parameter form that shows human validation text. Per-archetype placement table: S3 on the regional services shore; RDS in a private subnet. Subnet creation and standalone EC2 are not built this run (roadmap).
4. Edit a created resource (bucket versioning and encryption only, never the name). Delete a created resource with confirm.
5. Pan, zoom, minimap click-to-jump, reset view. Labels do not collide at 1024x768.
6. "2 of 3 ready" appears only when three are in service and two healthy. Before that the label states what it counts (R-a amended).
7. The Queue is bounded (collapse or scroll) with a view-only "Clear finished" (R-t).
8. Reload and continue.

## 5. Journal compatibility rule

The live site keeps `dc:journal:<domain>` in users' browsers. Every stream follows this:

- New command args and event fields are additive and have defaults.
- Reducers tolerate old payloads. Old `{mark}` Move payloads, `AssignDocuments` without a documents list, and Reinforce without a size all replay to the same state.
- The journal has a version. C1 (core) delivers it. Each domain adds one golden old-journal fixture and a replay test.
- Redo, undo and new ids come from `ctx.derive`. No `Date.now()` or `Math.random()` in reducers or executors.
- Replay and reload submit zero jobs and make zero adapter calls. Every new job-producing capability extends the adapter-spy test.
- A rejected command changes no authored hash (R-g).

## 6. Streams, file ownership and order

A stream writes only inside its own paths. Anything else is a request to the owner in `docs/work-log/core-requests.md`. Letters follow `rulings.md`; stream names follow the plan review.

- **C1 core** (letter C): `packages/core/src/{store,core}.ts`, `schema/outcome.ts`, `registry/types.ts` (after U1's commit), core tests, root vitest config. Journal version, atomic batch append, storage-failure rejection code, corrupt-record quarantine, args-UI hint on capabilities, inspector field hints. Declares any new dependency (for example the axe Playwright package) up front. No worker runs `pnpm add`.
- **S1b surface state** (D): `DirectorSurface.tsx`, `viewState.ts`, `logic.ts`, new `reasons.ts`, `surface.css`. Help, undo and redo, `onReset` prop, bounded queue and view-only clear, empty states, reasons, errors near the action.
- **S1c surface forms** (D): `Palette.tsx`, `params.ts`, new `ParamForm.tsx`, `forms.css`. Human validation text, close after place, empty palette, command-card argument forms. S1b owns the single mount line.
- **S2 keyboard, a11y, responsive** (D): `packages/surface/src/**` after S1b is merged; `host.css`; `e2e/a11y.spec.ts`, `e2e/viewport.spec.ts`. A generic entity list, so no domain renderer changes.
- **S3 film** (E): `packages/domain-film/**`, `packages/widget-timeline/**`, `e2e/task-film.spec.ts`.
- **S4 crew** (F): `packages/domain-crew/**`, `e2e/task-crew.spec.ts`.
- **S5 aws** (G): `packages/domain-aws/**`, `e2e/task-aws.spec.ts`.
- **S6a host** (C, host only): `apps/host/src/{App,main,domains}`, host vite config, host tests. Persist domain and theme, code split, storage-failure banner. **S6b** persists selection (surface hook plus host call) after S1b.
- **S7 process and docs** (B): `docs/rulings/*`, `tasks.md`, `roadmap.md`, `north_star.md`. S7c (H): `e2e/user-helpers.ts`, the no-driving check, Playwright config, tick-offs, manual acceptance, wave builds.

Order:

1. U1 working tree committed first. No stream touches surface, film `Stage.tsx` or `film.ts`, crew register or map, aws index or resources, or `core/registry/types.ts` before that.
2. Now, in parallel: C1 part 1 (store durability), S7 (this document set), S6a (host code only).
3. After rulings R-m onward are committed: S1b and S1c (S1b also needs C1 part 1). S3, S4, S5 start phase 1 (model, capabilities, reducers, unit and property tests, no UI dependency), then phase 2 (UI wiring) once S1 lands.
4. S2 and S6b after S1b is merged.
5. S7c gates, manual acceptance, one production build and production e2e per wave, independent review per wave.
6. Only one stream at a time runs `pnpm build` or production e2e (shared `apps/host/dist` and ports). Dev-server e2e uses each stream's own config and port.

## 7. Definition of done additions

A task is done only when, in addition to `quality.md`:

- **First-run gate.** A spec per domain starts with clean storage and completes the "send / assign / reinforce" goal using only text visible on screen.
- **User-task proof.** The task's real-input e2e from section 2 passes on the dev server, and the full suite passes on the production build.
- **Viewport matrix.** 1280x720, 1024x768 and 390x844 screenshots, with no horizontal overflow assertion.
- **axe.** Zero serious or critical issues on each domain, both themes.
- **Performance budget.** Gzip bundle check per route, first-interaction time, 1,000-command journal load, recorded as numbers.
- **Manual UX acceptance.** A named person who did not build the feature completes the section 4 lists on a clean profile, screen-recorded. Until that exists, report the item as unrun, not passed.
- **Spec-text parity.** UI strings that the spec quotes ("2 of 3 ready", "Reinforce to N") are checked against the rulings in a test.

## 8. Roadmap and open items (not built this run)

- A2-1 per-job observation order: deferred until a real async backend exists. It needs a core adapter-contract decision.
- Infra TLS floor above TLSv1 (custom domain and ACM) and a scoped deploy role: owner-only (credentials, money, account changes).
- Subnet creation and standalone EC2 archetypes. Move unit (dropped). Full AWS console (R4).
- Dee (the fourth performer outside the demo box): default is to keep her as a labelled, on-camera performer because the box-select exclusion test depends on her. The owner has not ruled on this.
