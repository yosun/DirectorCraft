# Plan review: production-ready fix plan (report only)

Reviewer: R1. Date: 2026-11-29. Repo HEAD `34fa0f5` plus U1's uncommitted working tree (17 modified, 6 untracked files, read with `git diff`, not audited).
Read: `.crew/audit/functional-audit.md` (sections 3, 6, 7 and the F1 rows around them), `.crew/audit/SUMMARY.md`, `.kiro/steering/structure.md`, `rulings.md`, `quality.md`, spec "Build and verify", `packages/core/src` (`core.ts`, `store.ts`, `schema/*`, `registry/types.ts`), `packages/surface/src` (`contract.ts`, `params.ts`, `Palette.tsx`, `viewState.ts`, `logic.ts`, `DirectorSurface.tsx` greps), `apps/host/src/App.tsx`, `ids.ts`, `packages/domain-crew/src/capabilities.ts`, `domain-aws/src/sim.ts`, `domain-film/src/film.ts`. Nothing was run or edited.

## 1. Verdict

The order U1, S1, then S3/S4/S5 in parallel, then S2 does not hold as written. Six things break it:

1. S1 is "surface+core contract" with no owner. `structure.md` gives each package one owner, and the coordinator (C) owns core.
2. The rulings (R-a, R-b, R-d, R-e, R-f, R-h, R-j) are binding and the new features contradict them. Amending them has to land before S3/S4/S5 start, not in parallel with them (section 3, D1).
3. S7's "amend the scope rule" cannot work through steering alone (section 2, P6).
4. Two suggested fixes rest on false premises: A2-1 and "core schema change for free stage point".
5. S2 is not surface-only. As written it reaches into three renderers that S3/S4/S5 are editing.
6. Every stream changes shapes that are already persisted in users' localStorage on the live site, and no stream owns journal compatibility.

Minimal safe parallel set today: C1 (core store durability), S7a (docs proposal, no code), S6a (host code only). Section 8 has the order and file ownership.

## 2. Wrong or unsafe premises

| # | Premise in the plan | What is actually true | Consequence |
|---|---|---|---|
| P1 | "Free stage-point target type" sits in S1, and audit §7 says S3 depends on a "core schema change for free stage point". | The target type is film-local. `film.ts` registers `STAGE_POINT` with `mark: z.enum(MARK_IDS)`. Core `TargetSchema` is a `looseObject({type})`. The surface arming path is already generic (`arming.pick`, renderer `pick(targetType, point)`). | Move it to S3. No core schema change, no coordinator needed. S3 changes the film target schema, `planMove`, the Stage `pick`, and `shot.ts`. |
| P2 | "Archetype registration for Film/Crew" is S1 work. | Archetypes, art (`ArtRef {world, portrait, inspector}`) and create capabilities are domain registrations. S1 can only hide or explain an empty palette. | Move to S3 (performer) and S4 (worker, document). A performer also needs a model and a timeline track. |
| P3 | S1 is one stream, "surface+core contract". | It spans `packages/surface` and `packages/core`, and U1 has already edited `core/registry/types.ts` (`arming.cardLabel`). | Split into C1 (core) and S1b/S1c (surface), section 6. U1's core edit should be recorded as a coordinator-accepted change. |
| P4 | A2-1 fix: per-job source `crew-sim:<jobId>`. | `core.ingest` finds the domain by `registrations.find(r => r.adapters.some(a => a.id === obs.source))`. A dynamic source id returns `unverified_source`. Also `run-queue` computes `seq` at issue time and bakes it into the job input (`capabilities.ts:123-126`). | The suggested fix fails verification, and the alternative changes the persisted `run-queue` payload. It needs a core adapter-contract decision (per-job ordering), so it is not "core/host". Defer it until a real async backend exists. Local simulator is in order and no live backend is verified. |
| P5 | A2-2 and A2-3 are core fixes. | They need `EventStore` to gain an atomic batch append, a new rejection code (`schema/outcome.ts`, coordinator-owned), and a host display for failure. S6's "storage-failure handling" is the same problem. `reject()` also journals, so it fails too when the store is full. | One owner (C1) defines the interface first. S6 consumes it. Do not run them in parallel against a guessed interface. |
| P6 | S7 amends the scope rule in steering. | The rule lives in the spec ("Build only the modules exercised by the demo", spec step 2). `rulings.md` says the spec text wins over rulings. `quality.md` says "Do not edit `DIRECTORCRAFT_SPEC.md`". The spec also keeps "the full AWSCraft console" on the roadmap (T-300, R4). | A steering edit cannot override the spec. The owner must record the supersession (a new always-on steering file naming spec line and date, or an explicit approval to edit the spec). S5's resource types, edit/delete and terminate sit at the R4 edge, and the owner has to say where the line is. |
| P7 | S5/audit 6.4: "move a unit to another subnet or AZ"; "edit a bucket (name where allowed)". | An ASG member cannot be moved. The group launches and terminates members per its subnet list. S3 bucket names are immutable. A simulator edge swap would be an authored "confirmed" transition with no observation, which `product.md` forbids ("UI never shows a confirmed outcome that came from a scripted screen transition"). | Drop "move unit", or reframe as terminate plus launch via a job and observations. Bucket edit covers versioning and encryption only, never the name. |
| P8 | "Reset hook" is a core/surface contract item. | Reset can be host-only: remove `dc:journal:<id>` and `dc:groups:<id>`, drop the entries from the `cores` and `viewStates` maps in `App.tsx`, remount with a new key. The surface only needs an `onReset` prop and a confirm. | No core change. It is still a policy question (truncation, R-h wording, new id sequence), see D3. |
| P9 | S1 "param-form pickers for enum/number args" covers what S3/S4/S5 need. | `params.ts` introspects static Zod (`text/number/boolean/enum`) for archetype params only. The command card disables anything whose args schema rejects `{}` (`defaultArgs`). Dynamic options (the document list, which user documents make dynamic; selectable terminate targets) cannot come from a Zod enum. | Either add an args-UI hint to `CapabilityRegistration` (core types, C1) or let domains use their own panels (the Crew panel already has a "replace with" select). Decide before S4. |
| P10 | S2 (keyboard, a11y, responsive) is `packages/surface` plus host CSS and runs last. | F1-39/F1-41 need focusable entities on a canvas (`Stage.tsx`), an SVG map (`CrewMap.tsx`) and the AWS renderer. Fixing them in each renderer collides with S3/S4/S5 and with U1's `Stage.tsx` and `CrewMap.tsx` edits. | Make S2a a generic surface entity list built from core state (roving tabindex, arrows, Enter selects, Delete/Esc), so no renderer changes are needed. Domain-specific focus rings go into each domain stream. |
| P11 | S6 "code-split" and "persist selection" are host-only. | Selection is surface view state (`viewState.ts`, S1b files). Lazy domains make `coreFor` async in `App.tsx` and change when `window.__dc` appears, which all 41+41 e2e tests assume. | Persisting domain and theme is host-only (S6a). Persisting selection is a surface change after S1b. Code-split needs a full dev e2e pass before commit. |
| P12 | S6 infra: TLS min version, scoped deploy role, in parallel with code. | A1/A3 say a TLS floor above TLSv1 needs a custom domain and ACM cert. The deploy profile has full account access. | Case (a)/(b): needs a domain, credentials and account changes only the owner can give. Not a worker stream. `infra/hosting.config.json` (profile and account id) also needs an owner decision (A2-4/A2-5). |

Also noted: `e2e/zz-dbg.spec.ts` and `DirectorCraft.code-workspace` are untracked and look like leftovers. `e2e/help.spec.ts` is U1's. The first should not be committed.

## 3. Missing dependencies between streams

| Id | Dependency | Why |
|---|---|---|
| D1 | S7b (ruling amendments approved by the owner) before S3, S4, S5 start. | Rulings are binding and the plan contradicts them. R-a: confirm = observed 3/3/3 and Reinforce adds only; scale-in and terminate need a general T and confirm rule. R-b: cues `{0, 4}`, retime bounds `[0, 4]`, cue set; duration, shot length and waypoint delete change all three. R-c: anchor target must accept a free point. R-d: needs a Cancel pattern. R-e: documents are enum D1-D4, not entities; user documents break it. R-f: "Key fact:" line; user documents have none. R-h: undoable list and Reset. R-i: groups are never auto-extended; removal needs pruning. R-j: S3-only placement table; more archetypes need per-archetype rules. |
| D2 | Journal compatibility rule before any stream changes persisted shapes. | The live site keeps `dc:journal:<domain>` in users' browsers. `foldEvents` applies domain events through `reg.reduce` with no payload re-validation, and `command.accepted` stores args verbatim. Rule: new args and event fields are additive with defaults, reducers tolerate old payloads, and C1 adds a journal `version` (A2-3). |
| D3 | C1 storage durability before S4 own documents. | Document text goes into the `queue-run` job input and the supply event, hence the journal and the roughly 5 MB localStorage quota. Needs a size cap and a graceful failure path. |
| D4 | Arg-UI contract (P9) before S4 document picker and S5 size control, or those streams use their own panels. | Otherwise S4 and S5 file core requests back to C and wait. |
| D5 | S1b merged before S2a, S2b and S6b (selection persistence). | Same files (`DirectorSurface.tsx`, `viewState.ts`, `surface.css`). |
| D6 | U1 committed before anything touches surface, film `Stage.tsx`/`film.ts`, `domain-crew` register/map, `domain-aws` index/resources, or `core/registry/types.ts`. | Shared working tree, no worktrees. U1's diff touches all of those. |
| D7 | Per-stream e2e before S7c "user-task gates". | `rulings.md` says each domain owner writes its own e2e and H integrates. S7 cannot write 6.2-6.4 tests for features that do not exist yet. S7 owns the helper and the "no `__dc` to drive" check only. |
| D8 | Only one stream runs prod build and prod e2e at a time. | `apps/host/dist` and ports are shared (`playwright.config.ts` is modified by U1; per-domain configs exist). Concurrent builds clobber each other. |

## 4. Two streams, one artifact

| Artifact | Writers in the plan | Resolution |
|---|---|---|
| `packages/surface/src/DirectorSurface.tsx` (702 lines), `surface.css`, `contract.ts`, `logic.ts`, `viewState.ts` | U1 (now), S1, S2, S6 (selection persistence), indirectly S3-S5 contract requests | Strictly sequential: U1, S1b, then S2a/S2b. Domain streams never edit surface; they file requests in `.crew/core-requests.md` (existing convention). S1c uses new files (`ParamForm.tsx`, `forms.css`) plus `Palette.tsx` and `params.ts`. |
| `packages/core/src/registry/types.ts`, `core.ts`, `store.ts`, `schema/*` | U1 (already), S1 contract, A2-1..A2-3 | C1 only. Anything else is a request to C1. |
| `apps/host/src/App.tsx`, `domains.ts`, `main.tsx`, vite config | S6, S1 (reset hook), S2 (host CSS) | S6a owns all of `apps/host/src` except `host.css`. S2b owns `host.css` and `surface.css` after S1b. |
| `.kiro/steering/*`, `tasks.md`, `north_star.md`, `roadmap.md` | S7 and every stream ticking boxes | S7 adds all new items once. Streams then only tick their own `T-` lines in one small edit at the end. No stream edits steering. |
| `e2e/` and `playwright.config.ts` | S7 (gates), S2 (viewport/axe), each domain stream, U1 | Each stream adds its own new file (`e2e/task-film.spec.ts`, `task-crew.spec.ts`, `task-aws.spec.ts`, `a11y.spec.ts`, `viewport.spec.ts`). S7 owns `e2e/user-helpers.ts` and the config. Nobody edits another stream's spec. |
| `packages/domain-*/src/register.*` | U1 (help), then each domain's S3/S4/S5 | Sequential per package: no overlap once U1 commits. |
| `DIRECTORCRAFT_SPEC.md` | S7 (scope amendment) | Forbidden by `quality.md` unless the owner says so (P6). |
| "Clear finished" | S1 (queue view) and S4 (crew report round) | Two different things with one name. Surface "Clear finished" is view state that hides rows, never journal. Crew "Start new round" is an authored command. Name them differently. |

## 5. Steps that will bounce work

1. S2 after S3/S4/S5 reopens three domain renderers (P10). Fix: generic entity list in the surface.
2. Plain-language reasons (F1-23). The surface can map `code` to words, but the real causes are domain prerequisite strings. If S1 owns "plain language" it bounces to each domain. Fix: S1b renders `reason` verbatim and, for "no eligible command", shows the reasons of the candidate capabilities accepting that target. Each domain stream rewrites its own prerequisite and `each` strings. Add one unit test per domain: every returned reason is free of `no-op`, `no-target`, `ineligible`.
3. S7 gates last. They fail against missing features and go back to S3-S5. Fix: each stream's definition of done is its own 6.x task list as a real-input spec.
4. S6 storage handling before C1. Produces a guessed API that C1 then changes.
5. Domain streams blocked by S1 arg forms. Phase them: phase 1 model, capabilities, reducers and unit tests (no UI dependency), phase 2 UI wiring once S1 lands.
6. A2-1 fix applied in crew first, then rejected by core ingest (P4).
7. Independent review after every stream is expensive. Review per wave, after the wave's prod build.

## 6. Risks to determinism, replay and rulings, per feature

Common checks every stream must keep: no `Date.now()` or `Math.random()` in reducers or executors; new ids come from `ctx.derive` (command id based); replay and reload give zero jobs and zero adapter calls (extend the existing adapter-spy tests to each new job-producing capability); rejected commands change no authored hash (R-g); payload canonical JSON equal across click, typed and sdk.

| Feature | Risk | Required handling |
|---|---|---|
| Free stage point (S3) | Pointer floats are persisted (the inspector already showed `18.76172878317637`). Click and typed payloads then never compare equal, and the stage has no bounds. | Quantise in the renderer `pick` (for example 0.05 units) and clamp to floor bounds. The target schema is a union `{mark}` or `{x,y}` with min/max. Keep the `{mark}` payload byte-identical so old journals and demo e2e stay valid. R-c anchor formula is unchanged (`B` becomes the point). Keep it one target type (INV-008). |
| Move duration, shot length (S3) | R-b hard-codes `[0, 4]` bounds and retime rejects; `SHOT_DURATION` is a constant; `shot-1` is hard-coded. Old journals imply 4 s. | Shot length becomes authored shot state with default 4. `TimedContentProvider.duration(view)` already reads state. Retime bounds become `[0, length]`. Shrinking below an existing cue is rejected. Undoable (local blocking edit). |
| Waypoints, delete cue (S3) | R-b interpolation was specified for insert and retime only. | Delete cue and move waypoint are new commands (not Retime), undoable. Rule for deleting the first or last cue must be written (recommend: forbidden). Add a property test: path segments stay ordered and cover `[0, length]`. |
| Add/remove performer (S3) | INV-008 stable ids; ids must not be reused after removal; stale ids in groups, selection, timeline tracks; removal while playing; Dee's seed. | Id from `derive`. Remove is an authored effect with an `undo` that restores entity and cues. Surface prunes view state on missing ids (use `Object.hasOwn`, per A3-3). R-i still holds: groups never auto-extend. |
| Cancel assignment (S4) | R-d keeps the original as `superseded`. | `CancelAssignment{assignmentId}` with its own id, status `cancelled`, excluded from "effective assignments", source "Operator edit", undoable before Run queue, job count 0. |
| Doc picker (S4) | Today `AssignDocuments` takes omitted documents as D1..Dn by worker order (R-e). | Make the document list an explicit arg, keep the omitted-args expansion for the shortcut and existing payloads. New field additive. |
| Own document / add worker (S4) | R-e says documents are enum D1-D4, not entities. R-f needs a "Key fact:" line the simulator returns verbatim. Worker sort order is string order (`W10 < W2`). | Needs an owner ruling (D-list). Cap text size. Define the fallback when no Key fact line exists (for example first non-empty line). Ids from `derive`. Sort numerically or by creation order. |
| A2-1 per-job observation order (crew) | See P4. | Defer. If done, change the adapter contract in core with a test that reverses completion order. |
| Reinforce to N, scale-in, terminate (S5) | R-a's formula and "Reinforce adds only" prerequisite (`capabilities.ts`, `sim.ts`) assume one open job and growth. Scale-in or terminate during Reinforce would break "one open capacity job". Undo is not allowed for capacity changes (R-h list). Capacity writes need `aws:capacity:write` and the replay guarantee. | New capabilities submit jobs only (never an effect). `nextObservation` generalises from observed state (membership shrinks, health follows) and stays pure. Prerequisite: no other open capacity job. Confirm rule generalised to observed desired = N, in-service = N, healthy = N. Fleet min decided by the owner (D-list). Label shows the real N (F1-30). Extend the zero-capacity-writes-on-replay test to each new capability. Not undoable, labelled irreversible before running (X5). |
| Move unit (S5) | P7. | Drop, or terminate plus launch through a job. |
| EC2/RDS/subnet archetypes (S5) | INV-016 create capability = external job. R-j allows S3 only on the shore. "Unit weight 1, fleet max 4" and a standalone EC2 conflict with the ASG model. A subnet changes the two-zone fixture layout and edges. | Per-archetype placement table in the ruling. Recommend first slice: RDS and S3 (shore or private subnet, as relevant). Defer subnet creation and standalone EC2. Entities created by observation, not by the command. |
| Edit/delete resource (S5) | Delete frees the bucket name; duplicate-name rule R-j must check live entities; delete is external, not undoable; replay must not delete twice. | Job plus observation, confirm dialog, entity removal projected from the observation. |
| Undo/redo, Ctrl+Z (S1b) | Undo ids are not commands (`ledger.undos`), so "undo of undo" does not exist. Redo is a new command with the original payload. `resolveArgs` runs again for a new id (Film Move recomputes the anchor only if absent, so safe as long as the payload carries it). | Redo = re-dispatch the stored payload with a fresh id. The redo stack is view state and clears on any new authored command. Ctrl+Z undoes the last accepted command only if it is undoable; otherwise it says why (do not skip over Reinforce silently). Test: undo, redo, undo restore the same authored hash. |
| Reset (S1b/S6a) | Journal truncation vs INV-014 and "never log truncation" (R-h is about undo). The id sequence restarts (`seededIds`). A pending async adapter result could land in the old core. | Ruling R-m: Reset starts a new session, with confirm, optional export first. Remount with a new core after `settled()`. |
| Persist selection (S6b) | Stale ids. | Prune against state on restore. View state only (INV-007). |
| Storage failure (C1) | `reject()` journals, so it also throws when the store is full. Partial command events when append throws mid-command (A2-2). | Batch append (one `setItem`), no throw out of `dispatch`, new rejection code, nothing recorded for the id. |

INV check: INV-002 holds if every new edit is a command (no UI-side authored writes, which is why "Clear finished" must stay view state). INV-011 holds if redo uses fresh ids. INV-012 holds for scale-in, terminate and delete if they are job plus observation. INV-014 is at risk from reset and from payload shape changes (D2). INV-016 is satisfied for Film and Crew only if S3/S4 register real archetypes. INV-005 is at risk from "move unit" as an edge write.

## 7. Owner decisions the plan needs but does not name

1. Scope line: record that the production bar supersedes spec step 2 "build only the demo modules" (P6), and where R4 starts (which AWS resource types and edit/delete are in).
2. Fleet minimum (1 or 0) and whether terminate may drop below it.
3. Reset meaning: new session with journal clear (recommended: confirm, offer export), or a compensating "reset" event that keeps history.
4. "Move unit": drop (recommended) or terminate plus launch.
5. User documents and workers: R-e and R-f amendments (fallback detail line, size cap, id scheme).
6. Ctrl+Z when the last command is irreversible (recommended: do nothing and say why).
7. Dee: keep as an on-camera fourth performer outside the demo box, or drop; the box-select exclusion test (`geometry.test.ts`) depends on her.
8. F1-36: R-a deliberately shows "2 of 3 ready" before three units are in service. Keep R-a and relabel (what it counts), or change the formula. `rulings.md` says the spec text wins on conflict, so the owner should say which reading of the spec is authoritative.
9. Infra: custom domain and ACM, deploy role, and whether `infra/` stays in this repo (A2-4, A2-5, A3-H1, A3-H2). Credentials, money and account changes. Case (a)/(b).
10. A2-1: defer until a real async backend exists (recommended).

## 8. Split of S1 and recommended dispatch

### S1 split (disjoint files)

| Piece | Owner role | Files | Items |
|---|---|---|---|
| S1a / C1 core | coordinator | `packages/core/src/store.ts`, `core.ts`, `schema/outcome.ts` (new code), `registry/types.ts`, core tests, root `vitest.config.ts` | A2-2 atomic batch and storage rejection, A2-3 quarantine and journal version, inspector field hints on archetype (F1-28), optional args-UI hint on capability (P9). Types.ts edits wait until U1 commits. |
| S1b surface state | surface | `DirectorSurface.tsx`, `viewState.ts`, `logic.ts`, new `reasons.ts`, `surface.css` | Undo/redo toolbar and Ctrl+Z / Ctrl+Shift+Z, `onReset` prop, bounded queue and view-only clear, empty states, reasons for "no eligible command", disabled-with-reason (X3, X4), error line near the action, selection persistence hook. |
| S1c surface forms | surface | `Palette.tsx`, `params.ts`, new `ParamForm.tsx`, `forms.css`, `Palette` tests | F1-34 (Zod text, close after place), hide or explain an empty palette, command-card arg form for static enum/number/text/boolean. Frozen props interface so S1b can mount it with one line. |

S1b and S1c can run together because they share no files. S1b owns the single mount line in `DirectorSurface.tsx`. C1's part 1 (store, `core.ts`, schema) does not conflict with U1; part 2 (`registry/types.ts`) waits for U1's commit.

### Order and ownership

| Step | Stream | Starts when | Owns (writes only here) | Does not touch |
|---|---|---|---|---|
| 0 | U1 | running | its current working tree | Must drop `e2e/zz-dbg.spec.ts` and not commit `DirectorCraft.code-workspace`. |
| A1 | C1 (core store durability) | now | `packages/core/src/{store,core}.ts`, `schema/outcome.ts`, core tests | `registry/types.ts` until U1 commits |
| A2 | S7a (docs proposal) | now | `.kiro/steering/production-bar.md` draft, `tasks.md` new items, ruling amendment text R-m onward as a proposal | spec, code, e2e. No steering edits to existing rulings until the owner approves (gate G1). |
| A3 | S6a (host) | now | `apps/host/src/{App,main,domains}.tsx/ts`, host vite config, host tests: persist domain and theme, code-split, storage-failure banner once C1 lands the API | `host.css`, surface, selection persistence |
| G1 | Owner decisions 1-8 recorded; S7b commits the ruling amendments | after A1-A3 | `.kiro/steering/rulings.md`, `production-bar.md` | |
| B1 | S1b | U1 committed, C1 part 1 merged | surface state files above | Palette/params/ParamForm |
| B2 | S1c | U1 committed | surface forms files above | `DirectorSurface.tsx` except the agreed mount line |
| B3 | S3 film (phase 1 model and capabilities, phase 2 UI) | G1, U1 committed | `packages/domain-film/**`, `packages/widget-timeline/**`, `e2e/task-film.spec.ts` | surface, core |
| B4 | S4 crew | G1, U1 committed, C1 | `packages/domain-crew/**`, `e2e/task-crew.spec.ts` | surface, core |
| B5 | S5 aws | G1, U1 committed | `packages/domain-aws/**`, `e2e/task-aws.spec.ts` | surface, core |
| C1' | S2a entity list and keyboard, S2b responsive CSS and a11y e2e | S1b merged | `packages/surface/src/**`, `host.css`, `e2e/a11y.spec.ts`, `e2e/viewport.spec.ts` | domain renderers |
| C2 | S6b selection persistence | S1b merged | surface hook plus host call | |
| D | S7c (user-task helper, "no `__dc` to drive" check, gate wiring), G-D manual acceptance, one prod build, independent review per wave | after B3-B5 | `e2e/user-helpers.ts`, `playwright.config.ts`, `tasks.md` ticks | |
| E | Infra (TLS, deploy role) | owner provides domain, credentials and approval | `infra/**` | Not a worker task until then |

B3, B4, B5 touch disjoint packages and can run together once G1, U1's commit, and S1a's types are in. Phase 1 of each (model, capabilities, reducers, unit and property tests) has no dependency on S1b/S1c. Run dev-server e2e per stream with its own config and port. Only the wave integrator runs `pnpm build` and the prod e2e (D8).

### Minimal set that is safe to dispatch right now (U1 still running)

1. **C1 part 1** (core store durability: A2-2, A2-3, version field, new rejection code, tests). Files are disjoint from U1.
2. **S7a** (docs proposal, no code): the scope supersession text, ruling amendments R-m onward, task lists 6.2-6.4 as `T-` items, and the decision list in section 7. Needs the owner before it is committed.
3. **S6a** (host: persist domain and theme, code-split, tests). Files are disjoint from U1. Run its dev e2e only after U1's e2e finishes, to avoid port and `dist` collisions.

Not now: S1b, S1c, S3, S4, S5, S2 (U1's files and unamended rulings), the infra stream (needs the owner), A2-1 (P4).

## 9. Not checked

- No code was run, no tests were run, and U1's diff was read but not audited.
- I did not read `domain-aws/src/render/*`, `Stage.tsx` or `CrewMap.tsx` internals, so the claim that S2a needs no renderer change assumes the entities and ids in core state are enough for a list view. They appear to be (entities carry `label`, `archetype`, `props`).
- I did not check what the redo path does with `resolveArgs` in every capability. Film's is safe when the payload already carries `anchor`; Crew and AWS were not read.
- `spec` conflict for F1-36 depends on a reading of the spec text for "2 of 3 ready" that I did not re-derive.
- Estimates and sizes are taken from the audit, not re-estimated.
