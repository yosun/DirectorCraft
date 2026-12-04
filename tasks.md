# DirectorCraft Tasks

One checkbox per requirement or acceptance check in `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/DIRECTORCRAFT_SPEC.md`. Format: `T-id (INV) requirement. Owner. Proof.`

Owners (see `.kiro/steering/rulings.md`): **B** docs, **C** core/foundation (packages/core, root config, apps/host skeleton), **D** surface (surface, themes, host integration, build palette, Playwright smoke), **E** film (domain-film, widget-timeline), **F** crew (domain-crew), **G** AWS (domain-aws, assets, S3 spec), **H** integration/e2e/build.
Proof: `unit`, `prop` (property test), `pw` (Playwright). Blocked checks are recorded as `[~] BLOCKED: reason`, never silently dropped.

## 1. Deliverables and build

- [x] T-001 Runnable local app with one documented launch command. H. pw smoke + manual command recorded in final report.
- [x] T-002 Static production build. H. build step + pw run against the built output.
- [x] T-003 Domain switcher lists FilmCraft, CrewCraft, AWSCraft. D. pw.
- [x] T-004 All three demos run locally without credentials. H. pw with no env credentials.
- [x] T-005 Type checks pass across workspace. C. `tsc` / `pnpm typecheck`.
- [x] T-006 Core importable in a headless test (no DOM, no React). C. unit (Vitest node env).
- [ ] T-007 Build only modules the demo exercises; first get a browser interaction working. C. review checklist in R3.
- [ ] T-008 Inspect repo and reuse working components; follow repo stack if present, else TS/React/Vite/pnpm/Zod/Vitest/Playwright; Three.js or R3F for film stage. C. review.
- [x] T-009 Shared contract kept in project steering; ONE coordinator owns command and event types in `packages/core/src/schema`. C. review + import-rule lint (T-110).

## 2. Surface input and shared controls (D)

- [x] T-010 Click selects; Shift-click toggles; drag box-selects. D. unit + pw (all 3 domains).
- [x] T-011 Ctrl+1 assigns group 1; `1` recalls it, only while the surface has focus. D. unit + pw (including no-op when unfocused).
- [x] T-012 Selection outlines and target feedback shown. D. pw.
- [x] T-013 Shared selection, command cards, queue and inspector exist as one exported React surface. D. pw.
- [x] T-014 Typed direction equivalent to clicking ("move group 1 to mark B") produces the same dispatcher command payload. D. unit/prop (payload equality, see T-062).
- [x] T-015 Local phrase parser is limited and labeled "command shortcuts" in the UI. D. pw (label visible).
- [~] T-016 Language-model path (if available) submits the same validated command through the dispatcher; no separate path. D. unit with fake model. BLOCKED: no language model is available and none was built. Proven instead (u `core/src/registration.test.ts` › T-016 / T-050): `origin: 'model'` is a valid origin, goes through the same `core.dispatch`, records the same canonical payload as click/typed/sdk, and is validated and rejected like any other call. A real model driver is not covered.
- [x] T-017 Group save/recall stores entity IDs; recall returns exactly the saved IDs. D. unit/prop.

## 3. Domain registration (INV-001, 005, 006, 008)

- [x] T-020 (INV-001) Core knows only SDK registrations; no domain-specific import in core. C. unit + import-rule check (T-110).
- [x] T-021 (INV-001) Public registration interfaces exist for: entity archetypes, entity instances, capabilities, target types, relationships, resources, adapters, observations, widgets, renderers. C. unit (each registered via public import). Proof: u `packages/core/src/registration.test.ts` (8 tests pass).
- [x] T-022 (INV-005) Relationships are first-class typed edges between stable entity IDs with domain-defined semantics and validation. C. unit (invalid edge rejected).
- [x] T-023 (INV-005) AWSCraft routing and fleet membership use these edges, not decorative lines. G. unit (membership change from edge, render reads edges) + pw.
- [x] T-024 (INV-006) Capabilities declare accepted targets, parameter schemas, prerequisites, effects, executor. C. unit.
- [x] T-025 (INV-008) Performers and workers have stable IDs. E, F. unit (IDs survive reload/replay).
- [x] T-026 (INV-008) A stage point and a work objective are distinct target types. E, F. unit (cross-type target rejected).
- [x] T-027 Domains define actors, facilities, resources, interactions in extensions only (verbs, renderers, panels). D, E, F, G. import-rule check.

## 4. Entity discovery, creation, placement (INV-016)

- [x] T-030 (INV-016) Domains register searchable entity archetypes and creation capabilities incl. artwork, parameter schemas, placement constraints, prerequisites, executors. C, G. unit.
- [x] T-031 (INV-016) Shared surface exposes a searchable build palette. D. pw.
- [x] T-032 (INV-016) Selecting an archetype enters a domain-defined placement/configuration interaction. D, G. pw.
- [x] T-033 (INV-016) Creation goes through the same validated dispatcher as other authored edits. C. unit.
- [x] T-034 (INV-016) Domain decides whether placement means spatial position, logical organization or external provisioning. G. unit (S3 placement is non-VPC).
- [x] T-035 (INV-016) Created entities get stable IDs and are selectable, inspectable, eligible for registered capabilities. C, G. unit + pw.

## 5. Timeline add-on widget (INV-009)

- [x] T-040 (INV-009) RTS surface exposes a public SDK slot for optional widgets. D. unit (widget registered via public import).
- [x] T-041 (INV-009) Any domain with editable timed content can supply data to the timeline. E. unit (second fake domain feeds the widget).
- [x] T-042 Film shot model stores each performer's movement cues with shot-relative times. E. unit/prop.
- [x] T-043 Widget presents tracks, clips, keyframes and scrubbable playhead. E. pw.
- [x] T-044 First demo edits a position keyframe. E. pw (film flow).
- [x] T-045 Viewport and widget read the same shot model. E. unit + pw.
- [x] T-046 Retime command identifies shot, specific cue and new time. E. unit (payload shape).
- [x] T-047 Scene player plays the shot with widget unmounted. E. pw (T-091).
- [x] T-048 Dragging a keyframe changes the cue time in the shot model (authored state). E. unit + pw.
- [x] T-049 Scrubbing previews the shot at chosen time and changes view state only. E. unit (no events appended) + pw.

## 6. Commands and state (INV-002, 003, 004, 007)

- [x] T-050 (INV-002) Command card, viewport, widgets, typed input and SDK call all use ONE dispatcher for authored edits. C. unit (each entry point spied; no alternate write path). Proof: u `packages/surface/src/entrypoints.test.tsx` (spies core.dispatch/undo/ingest/replay; one dispatch per entry point with origins command-card, viewport, widget, typed, sdk) + u `core/src/registration.test.ts` (public write API is dispatch/undo/ingest/replay/setSession).
- [x] T-051 (INV-003) Capture at issue time: command ID, domain, capability, selected entity IDs, typed target, arguments. C. unit.
- [x] T-052 (INV-003) Film commands editing a timed action capture the applicable shot time. E. unit.
- [x] T-053 (INV-004) Ineligible group rejected before any effect, with an explanation shown. C, D. unit (state unchanged, no journal entry beyond rejection record) + pw.
- [ ] T-054 (INV-007) Renderers read state and submit edits only through validation. C. unit + import-rule check.
- [x] T-055 (INV-007) Selection, viewport orbit and playhead are view state, not authored state; excluded from authored journal. C, D. unit.

## 7. Execution and replay (INV-011 to 014)

- [x] T-060 (INV-011) Resolved command payload captured immutably. C. unit (mutating input after issue does not change record; frozen). Proof: u `packages/core/src/registration.test.ts` › T-060 (mutating input leaves the record unchanged; payload, target, entityIds and args are frozen).
- [x] T-061 (INV-011) Same ID + same payload returns recorded outcome with no new effects. C. unit + prop.
- [x] T-062 (INV-011) Equivalent command payloads from click, typed input, SDK call and widget compare equal. C, D. prop.
- [x] T-063 (INV-011) Same ID + different payload rejected, state unchanged. C. unit + prop.
- [x] T-064 (INV-011) Reassigning queued work is a new edit with its own new ID. F. unit (CrewCraft W2 D2 to D4).
- [x] T-065 (INV-012) Jobs resulting from commands tracked in a separate job record. C. unit.
- [x] T-066 (INV-012) Each verified adapter observation applied once by (source, eventId); duplicates ignored. C. unit + prop.
- [x] T-067 (INV-012) Observations link to a command or job when known. C. unit.
- [x] T-068 (INV-012) Outcome states distinguished: requested, running, confirmed, failed, unresolved. C. unit (all five reachable; surfaced in UI).
- [x] T-069 (INV-013) Authorization checked before any external work; denial produces no adapter call. C. unit (fake adapter call count 0).
- [x] T-070 (INV-013) Label the source of each result (Local simulator vs Live Kiro etc.). C, D. unit + pw.
- [x] T-071 (INV-014) State restores deterministically from recorded events. C. prop (random event sequences, replay equals live state).
- [x] T-072 (INV-014) Reload, replay and scrub submit zero new jobs. C. unit + pw (job count unchanged, fake backend call count unchanged).
- [x] T-073 (INV-014) Undo for a local blocking edit. E. unit + pw.

## 8. Embedding and themes (INV-010, 015)

- [x] T-080 (INV-010) Same exported React surface mounts in a minimal host with any one of the three domain registrations. D. unit/pw (host mounts each alone).
- [x] T-081 (INV-010) Domain-specific verbs, renderers, panels live only in extensions. D. import-rule check.
- [x] T-082 (INV-015) Skeleton Crew treatment: beveled panels and skeletal crew portraits. D. pw (visual snapshot / presence check).
- [x] T-083 (INV-015) Neutral token preset for the same components. D. pw.
- [x] T-084 (INV-015) Theme switch preserves selection and active work (queue, running jobs, open widget). D. pw.

## 9. FilmCraft demo (E)

- [x] T-090 Start at shot time 0 with timeline unmounted (verified absent from DOM). E. pw.
- [x] T-091 Box-select three identifiable performers around A; save and recall group 1. E. pw.
- [x] T-092 Set a 4-second move; right-click B issues the command. E. pw.
- [x] T-093 Play shot in director-camera preview; each performer keeps starting offset from formation anchor. E. unit/prop (offset invariant) + pw.
- [x] T-094 Blocking verified before timeline mounts (state exists, timeline still absent). E. pw.
- [x] T-095 Open timeline, scrub to 2 s, select one performer. E. pw.
- [x] T-096 **Place at playhead** + click C inserts position cue at 2 s. E. unit + pw.
- [x] T-097 Existing 4-second endpoint preserved after insertion. E. unit.
- [x] T-098 Piecewise-linear interpolation between cues. E. prop.
- [x] T-099 Drag cue 2 s to 3 s via retime command; close widget; replay. E. pw.
- [x] T-100 After replay: performer at C at 3 s, at formation position of B at 4 s. E. pw (sampled positions).
- [x] T-101 The other two performers' paths match their originals. E. pw + unit.
- [x] T-102 Reopen widget; the edited cue is inspectable at 3 s. E. pw.
- [x] T-103 Rigged performers use available assets, preferably Quaternius CC0; license noted. E. review + asset notes.
- [x] T-104 Typed "move group 1 to mark B" yields same result as the right-click. E, D. pw + prop.

## 10. CrewCraft demo (F)

- [x] T-120 Project map with three workers; box-select three; save/recall group 1. F. pw.
- [x] T-121 Four short fixture documents D1-D4 supplied. F. unit (fixtures present, D2 has distinctive detail).
- [x] T-122 Right-click report objective queues W1/D1, W2/D2, W3/D3; three assignments await **Run queue**; no work started yet. F. pw + unit (job count 0).
- [x] T-123 Replace W2's queued document with D4 as new authored edit with new ID. F. unit + pw.
- [x] T-124 **Run queue** runs the effective assignments (W1/D1, W2/D4, W3/D3). F. unit + pw.
- [x] T-125 Local simulator processes fixture documents without credentials. F. unit + pw.
- [x] T-126 Inspector and Markdown report identify W1/D1, W2/D4, W3/D3. F. pw.
- [x] T-127 Each report entry gives a verifiable detail from its assigned document. F. unit (detail substring in source doc).
- [x] T-128 D2's distinctive detail absent from report. F. unit + pw.
- [x] T-129 CrewCraft runs without importing the timeline or the app shell. F, C. import-rule check + test that builds/loads domain-crew in a bare host.
- [x] T-130 Gateway adapter contract tests run against a fake execution backend (see upstream contract tests PR 41913). F. unit.
- [~] T-131 Operation labeled **Live Kiro** only after installed gateway returns an identifiable result with the app's intended credential; model listing or a fake response does not qualify. F, C. unit (fake never yields Live Kiro label). BLOCKED: Live Kiro not verified. No installed gateway result with the app credential was obtained; the unit proof (fake/unavailable never labeled Live Kiro) passes, and the UI reads "Live Kiro: not verified".
- [x] T-132 Denied, unavailable or unsupported live operations are recorded and the local demo finishes. F. unit + pw (no credentials path).

## 11. AWSCraft demo and fixtures (G)

- [x] T-140 Reuse a minimal-host capability test if one exists, else create the smallest public-import test exercising the registered Reinforce card. G. unit.
- [x] T-141 Reinforcement capability registered through public imports in a minimal host and exercised against the in-memory fixture. G. unit.
- [x] T-142 Local simulator seeded with two-zone VPC map. G. unit + pw.
- [x] T-143 Topology via typed edges: Route 53 alias to ALB gate; listener uses target group to route to EC2 units; EC2 units query RDS storehouse; ASG is barracks; launch template is its unit blueprint. G. unit.
- [x] T-144 Isometric RTS battlefield renders the VPC. G. pw (visual acceptance, T-160s).
- [x] T-145 Box-select two original EC2 units; save/recall group 1. G. pw.
- [x] T-146 Select Auto Scaling barracks and invoke **Reinforce to 3** through its registered command card. G. pw.
- [x] T-147 Unit weights are 1; fleet maximum is 4; request above 4 rejected with explanation. G. unit/prop.
- [x] T-148 UI shows requested size 3 and the last observed fleet desired size 2 (and in-service, healthy counts) independently. G. pw.
- [x] T-149 Local clock advances observations automatically; a single-step control is offered. G. pw.
- [x] T-150 Three distinct fleet members in service with two healthy: objective reads **2 of 3 ready**; third target warming up. G. pw + unit.
- [x] T-151 New EC2 unit rolls out on the in-service observation. G. unit + pw.
- [x] T-152 Third healthy target observation: objective reads **3 of 3 ready**. G. pw + unit.
- [x] T-153 Fleet desired size, in-service membership and target health arrive as independently testable observations; readiness derived from observed state, not scripted screen transitions. G. unit/prop (feed each observation alone, any order).
- [x] T-154 Group 1 still recalls exactly the two original IDs after reinforcement. G. pw + unit.
- [x] T-155 Journal replay issues zero capacity writes. G. unit + pw.
- [x] T-156 Fixture runs in memory with timeline unmounted. G. pw (timeline absent from DOM) + unit.

## 12. AWSCraft creation fixture (G, D)

- [x] T-170 Open shared build palette; search "S3"; select Bucket. D, G. pw.
- [x] T-171 Configure a valid bucket name; place service icon on the map. D, G. pw.
- [x] T-172 Local simulator creates a selectable bucket with inspectable configuration. G. pw.
- [x] T-173 Visual position distinct from logical AWS relationships: bucket not inside a VPC subnet. G. unit + pw.
- [x] T-174 Invalid creation (bad name) causes no side effects (no entity, no journal effect, no job). G. unit + pw.
- [x] T-175 Replaying the creation command does not create another bucket. G. unit + pw.

## 13. RTS visual acceptance and assets (G)

- [ ] T-160 Battlefield dominates the screen; reads as a late-1990s/early-2000s isometric RTS, not an enterprise dashboard. G. pw screenshot + reviewer sign-off.
- [x] T-161 Persistent bottom HUD: minimap, selected-unit portrait, inspector, contextual command grid. G. pw.
- [x] T-162 Selection rings and tactical minimap on the same game screen. G. pw.
- [ ] T-163 Terrain, spatial depth, placement previews, deployment animation, visible command feedback present. G. pw (animation/preview states observable).
- [~] T-164 AWS artwork forms the actual selectable in-world bodies; not badges on generic cards. G. pw (hit-test on art element) + reviewer. BLOCKED: official AWS artwork not bundled (terms do not clearly allow extruded in-world use; see packages/domain-aws/assets/LICENSE-NOTE.md). In-world bodies are original placeholder art, selectable via hit-test.
- [ ] T-165 No dashboard-style card grids as primary interaction. G. reviewer.
- [~] T-166 Simple Icons silhouettes in-world; current Architecture Icons in inspector; parent service identified when a resource shares a badge. G. pw. BLOCKED: official AWS Simple Icons (2011 shaded set no longer offered) and Architecture Icons not bundled; placeholders name the parent service. Terms in packages/domain-aws/assets/LICENSE-NOTE.md. Asset-swap path: assets/official/.
- [x] T-167 Verify AWS artwork availability and usage terms BEFORE bundling; report any licensing/asset blocker explicitly. G. written license note in `docs/` or final report.
- [x] T-168 Artwork bundled locally; static build works offline with no runtime CDN request. G, H. pw (network requests all same-origin).

## 14. Verification step 4 (H, R3)

- [x] T-180 Type checks run and reported. H.
- [x] T-181 Production build runs and reported. H.
- [x] T-182 Playwright for all three domain flows runs and reported. H.
- [x] T-183 Playwright verifies blocking before the timeline widget mounts. E. pw.
- [x] T-184 Playwright verifies playback after the widget closes. E. pw.
- [x] T-185 Playwright verifies edited cue at 3 seconds when widget reopens. E. pw.
- [x] T-186 Playwright checks other performers' paths. E. pw.
- [x] T-187 Playwright checks CrewCraft report contents. F. pw.
- [x] T-188 Playwright checks theme continuity (Skeleton Crew <-> neutral) in each domain. D. pw.
- [x] T-189 Unit/property tests: equivalent command payloads. C. prop (= T-062).
- [x] T-190 Unit/property tests: rejection without side effects. C. unit + prop (= T-053, T-063, T-174).
- [x] T-191 Unit/property tests: zero new submissions during replay. C. prop (= T-072).
- [x] T-192 Minimal host registers AWSCraft reinforcement via public imports and exercises it in memory. G. unit (= T-141).
- [x] T-193 CrewCraft runs without importing timeline or app shell. F. (= T-129).
- [x] T-194 Playwright: searchable S3 discovery, configuration, placement, selection, inspection. G. pw (= T-170..172).
- [x] T-195 Playwright: invalid creation without side effects; replay without duplicate creation. G. pw (= T-174, T-175).
- [x] T-196 Independently test fleet membership observation, target-health observation and derived readiness. G. unit (= T-153).

## 15. Final report and honesty

- [x] T-200 Finish this run when required local checks pass. H.
- [x] T-201 Report every failed, blocked or unrun check explicitly. H.
- [x] T-202 Return local launch command. H.
- [x] T-203 Return build and test results. H.
- [x] T-204 Return exact live or simulated status of each adapter (Film, Crew gateway, AWS). H, F, G.
- [ ] T-205 Independent reviewer re-reads spec and signs off each T-id. H.

## 16. Roadmap items (tracked, NOT built this run)

- [ ] T-300 Full AWSCraft console and live AWS adapter. Roadmap R4.
- [ ] T-301 Full nonlinear editing and branching. Roadmap R5.
- [ ] T-302 Boxed-game landing page. Roadmap R6.
- [ ] T-303 Production integrations: Aperture, WOM.quest, AI3D API/EdenLive, TimeLord. Roadmap R7.
- [ ] T-304 Reuse accessible first-party components through adapters where they help the demo; Aperture stays an optional host. D. review.

## 17. Repo hygiene (derived)

- [x] T-110 Import-rule check in CI/test: core imports nothing domain-specific; domain-crew imports neither widget-timeline nor apps/host; only core owns `schema`; no package forks command/event types. C. unit/lint script.

## 18. Plan-review additions (see `.crew/plan-review.md` and `.kiro/steering/rulings.md`)

Adds to, and never replaces, the lines above.

- [x] T-210 (plan F4) Playwright smoke (host + stub domain: box-select, Ctrl+1 group, recall) lands at R2 start, before domain flows; each domain owner writes its own e2e spec, H integrates only. D (smoke), E, F, G (own specs), H. pw.
- [x] T-211 (plan F6) Read-only `window.__dc` probe (`state()`, `shotPositionAt(performerId, t)`) plus `data-*` attributes on HUD, selection, queue, objective, inspector; present in the production build; cannot dispatch. D. unit + pw (e2e positions asserted via probe, not pixels).
- [x] T-212 (plan F7) `EventStore` interface with memory and localStorage implementations; reload replays from it with zero new jobs. C. unit + pw (reload).
- [x] T-213 (plan F8) Renderer contract types in core: `hitTest(point)`, `entitiesInRect(rect)`, `pick(targetType, point)`; surface owns the pointer state machine. C, D. unit (stub renderer drives select/box-select).
- [x] T-214 (plan X3) Placement contract `placement: {previewRenderer(point) -> valid | invalid + reason, onPlace}`; D lands the palette with a stub archetype before G's S3 spec; G owns the S3 spec after D merges. C, D, G. unit + pw.
- [x] T-215 (plan X4) Widget-contributed commands ("Place at playhead") use the same command-card arming API as domain commands; the click on C from the R3F stage completes the armed command. D, E. pw.
- [x] T-216 (plan X5) `TimedContentProvider` (tracks, clips, keyframes, retime-command builder) in core; widget consumes it; domain-film feeds it; no direct domain-film/widget-timeline import. C (contract), E (impl). unit + import-rule check.
- [x] T-217 (plan X6) Minimap is renderer-provided `renderMinimap(canvas)`; archetype art = `{world, portrait, inspector}`; HUD portrait and inspector use the matching art. D, G. pw.
- [x] T-218 (plan X7) Simulator clock control (auto-advance, single-step) lives in G's adapter with its UI in a D-owned slot; typed-phrase shortcut patterns are registered by domains into D's input box. D, G. unit + pw.
- [x] T-219 (plan X8) Renderers read theme through CSS variables only; Skeleton Crew portraits are original SVGs. D (E, F, G comply). pw (theme switch changes renderer colours) + grep check for hard-coded theme colours. Proof: u `scripts/check-colors.test.mjs` (grep check over surface, film, crew, timeline and aws sources, plus a fixture that proves it flags hex/rgb()/named colours) and pw `surface.spec.ts` › 'renderer colours follow the theme variables' and `aws.spec.ts` › 'renderer follows the CSS tokens'. Documented exceptions are listed with reasons in `scripts/check-colors.mjs`: AWSCraft keeps literal colours in `render/terrain.ts` (water blues, ripple rgba), `render/AwsIsoView.tsx` (edge-type hues) and `render/minimap.ts` (dot hues), plus art files and `domain-film/src/shot.ts` performer shirt colours (data). The three AWS renderer exceptions are not yet token-derived (follow-up for G).
- [x] T-220 Offline cross-origin check: Playwright request listener on the production build fails on any request whose origin differs from the app origin (covers fonts, decoders, icons). H. pw.
- [x] T-221 "D2 never submitted as a job": after Reassign W2 to D4 and Run queue, the adapter/job table has zero jobs referencing D2; the original W2/D2 assignment is `superseded` (R-d). F. unit + pw (job count via probe).
- [x] T-222 **Place at playhead** with 3 performers selected is rejected with an explanation and no state change (needs exactly one selected performer). E. unit + pw.
- [x] T-223 Retime bounds (R-b): rejects time <= previous cue, >= next cue, outside [0, 4], or equal to an existing cue time; no effect on rejection; one command per drop, not per mouse-move. E. unit/prop + pw.
- [x] T-224 S3 bucket name rules (R-j): 3-63 chars, lowercase/digits/hyphen/dot, alphanumeric ends, not IP-like; duplicate name rejected without side effects; entity ID derived from command ID. G. unit/prop + pw.
- [x] T-225 Authz denied-actor test (R-k): a session actor lacking `aws:capacity:write` is denied Reinforce before any adapter call; no job, no capacity write. G (fixture), C (mechanism). unit.
- [x] T-226 Package `exports` maps expose public entry points only; a test fails on a deep import from another package. C. unit/lint script (complements T-110).
- [x] T-227 Observation ordering (R-k): per-source monotonic `seq`; stale seq journaled, not projected; out-of-order desired/in-service/health observations still derive the same readiness; entities born from observations get deterministic IDs. C (mechanism), G. unit/prop.
- [x] T-228 Reinforce edge cases (R-a): requested equal to observed desired, below minimum and above 4 are handled and explained; readiness = |inService ∩ healthy| / T; job `confirmed` only on desired=3, in-service=3, healthy=3. G. unit/prop.
- [x] T-229 Move/Place/Retime cue model (R-b, R-c): Move writes cues {0: start, 4: B + offset} with anchor = group centroid captured in payload; undo is a compensating event for Move, Place at playhead, Retime, pre-run Reassign; not for Reinforce, Run queue, Create bucket. E, F, G (own commands), C (mechanism). unit/prop.
- [x] T-230 `AssignDocuments` expands at issue time into three assignments with deterministic IDs (R-e); documents are enum params D1-D4; fixtures each hold one `Key fact:` line returned verbatim (R-f). F. unit.
- [x] T-231 Rejected commands recorded as `CommandRejected` with no state change; state hash equal before and after; payload equality = canonical JSON of resolved payload excluding command ID/timestamp (R-g). C. unit/prop.
- [x] T-232 One core instance per domain with its own event log; switcher swaps instances; theme and groups (IDs only, localStorage, never auto-extended) live above it (R-i). C, D. unit + pw.
- [x] T-233 Crew map includes decoy entities so box-select of 3 workers is non-trivial; worker-to-document mapping is explicit (plan section 3). F. pw.
- [x] T-234 `ExecutionBackend` interface plus Live Kiro adapter that returns `unavailable` without calling out and without inventing the gateway API; UI status reads "Live Kiro: not verified". F. unit + pw (extends T-130..132).
- [ ] T-235 Host env: `.npmrc` store-dir, `TMPDIR`, `PLAYWRIGHT_BROWSERS_PATH`, Vite cacheDir in project-local gitignored dirs; `df -h .` before install and e2e; ENOSPC recorded as BLOCKED; Node 26 smoke (`pnpm install && vite build`) on the skeleton; `packageManager` and `engines` pinned; deps (incl. fast-check, three, R3F, drei, playwright) declared up front; workers use `pnpm install --frozen-lockfile --offline` only. C. script/review.
- [x] T-236 WebGL in headless Chromium via swiftshader flags; if unavailable, the Film Playwright check is recorded BLOCKED and the probe-based state checks still run. E, H. pw.
- [~] T-237 Asset policy: AWS icons and Quaternius only after verified terms, otherwise labeled original placeholders and BLOCKED; GLB <= 3 MB; no CDN-fetched decoders. G (AWS), E (film). review + `LICENSE-NOTE.md`. BLOCKED: AWS half: official icons not bundled (see T-166). Quaternius half verified CC0 via poly.pizza and noted in packages/domain-film/assets/LICENSE-NOTE.md.
- [x] T-238 Traceability matrix keys each test to the spec group text (INV ids are a derived split). B. review. Written: `TRACEABILITY.md` (root), keyed by spec group text, quoting existing test titles. Not checked automatically: renames can leave it stale.
- [ ] T-239 Git protocol: C runs `git init` and first commit; no worktrees; each worker commits only its own package paths; merge order D, E, F, G, H. All. review of `git log`.


## 19. Production bar (owner request 2026-11-29; see `.kiro/steering/production-bar.md` and rulings R-m..R-u)

Adds to, and never replaces, the lines above. Stream to owner letter: C1 and S6a = C, S1b/S1c/S2/S6b = D, S3 = E, S4 = F, S5 = G, S7 = B, S7c = H. User-task proofs use real pointer and keyboard input and on-screen text; `window.__dc` is read-only. Superseded by the production bar: T-007 reading "build only modules the demo exercises".

### 19.1 Process, gates and core (S7, S7c, C1, S6a)

- [x] T-400 Production bar recorded: supersession of the demo-only scope rule named (spec step 2, date 2026-11-29, "owner request: production-ready complete"); `production-bar.md`, rulings R-m..R-u, quality additions. B. review.
- [x] T-401 `e2e/user-helpers.ts` plus a check script that fails any user-task spec using `__dc` to drive (dispatch, select, set time, place). H (S7c). unit (script fixture that proves it flags a violation).
- [x] T-402 First-run gate: per domain, clean storage, goal completed from visible text only, no `data-testid`. D, E, F, G. pw (`e2e/first-run.spec.ts`).
- [x] T-403 Viewport matrix at 1280x720, 1024x768, 390x844: screenshots, no horizontal overflow, no overlapped controls (X10). D. pw (`e2e/viewport.spec.ts`).
- [x] T-404 axe run per domain, both themes, zero serious or critical (X9). D. pw (`e2e/a11y.spec.ts`). Needs the axe dependency declared by C1 first.
- [ ] T-405 Manual UX acceptance: a named person who did not build it completes the section 4 lists on a clean profile, screen-recorded. H. manual record; report unrun until it exists. STATUS (S7c 2026-11-29): UNRUN. No named person has done this; nothing is recorded.
- [x] T-406 Performance budget (X11): gzip bundle per route under 500 kB, first interaction under 2.5 s, 1,000-command journal loads under 1 s. C (S6a). script + pw, numbers recorded. STATUS (S8 2026-11-29): MET. Bundle per route 124.5 to 396.0 kB gzip; 1,000-command journal load under 1 s; FilmCraft first interaction on the production build, median of 5 cold runs 1,331 ms (3,175 / 1,331 / 1,285 / 1,359 / 1,316; was 2,345 ms median over 5 runs before S8); CrewCraft 280 ms; AWSCraft 291 ms. `.crew/evidence/perf-prod.json`, `.crew/done-s8.md`.
- [x] T-407 Spec-text parity: quoted UI strings ("2 of 3 ready" only when three are in service; "Reinforce to N") checked against rulings. G, D. unit + pw.
- [x] T-408 Journal version and compatibility (R-o): journal carries a version; each domain has a golden old-journal fixture that replays to the same state with zero jobs and zero adapter calls. C (C1), E, F, G. unit.
- [x] T-409 Atomic batch append and storage-failure rejection code (A2-2): a full or failing store rejects with a code, records nothing for the id, throws nothing out of `dispatch`. C (C1). unit.
- [x] T-410 Corrupt-record quarantine (A2-3) and host recoverable-error banner (X7): a bad record never truncates the journal; the page shows a recoverable error. C (C1, S6a). unit + pw.
- [x] T-411 Args-UI hint on capabilities and inspector field hints (hide internal fields such as `decoy`, raw coordinates, composite ids). C (C1). unit.
- [x] T-412 Code split (R3F and domains lazy) with a full dev e2e pass before commit. C (S6a). pw.
- [ ] T-413 One production build and production e2e per wave, run by one stream at a time; independent review per wave. H. pw + review. STATUS (S7c 2026-11-29): one production build and the full production e2e (128 passed) ran; the independent review per wave has not run.
- [x] T-414 Persist active domain, theme, selection (pruned against state), groups, open widgets and playhead across reload (X7). C (S6a), D (S6b). pw.

### 19.2 Surface (S1b, S1c, S2)

- [x] T-415 Help `?` control and first-run overlay generated from registered capabilities (X1). D. pw.
- [ ] T-416 Empty states with a next step in every panel; an empty palette hidden or explained (X2). D. pw.
- [x] T-417 Disabled controls show an on-screen reason and what to do (X3). D. pw (first-run gate also fails on a disabled control without a reason).
- [x] T-418 Plain-word rejections near the action with the entity highlighted; no `no-op`, `no-target`, `ineligible` in user strings; one unit test per domain over reason strings (X4). D, E, F, G. unit + pw.
- [x] T-419 Undo and redo toolbar, `Ctrl+Z`, `Ctrl+Shift+Z` (R-n); irreversible last command: nothing happens and the reason is shown; redo uses a fresh id; undo, redo, undo restores the same hash. D. unit + pw.
- [x] T-420 Irreversible commands labelled before running (X5). D, G. pw.
- [x] T-421 Reset = new session (R-m): confirm, journal export offered, remount after settled; no log truncation in the live core. D (`onReset`), C (S6a host). unit + pw.
- [x] T-422 Surface Queue bounded with view-only "Clear finished" (R-t), human row labels, never touches the journal. D. unit + pw.
- [x] T-423 Palette: human validation text (no raw Zod output), closes after place, command-card argument forms for enum, number, text, boolean. D (S1c). unit + pw.
- [x] T-424 Keyboard-only operation (X8): generic entity list, roving tabindex, arrows, Enter to arm and confirm, visible focus ring; every section 4 task walked. D (S2). pw. STATUS (S8 2026-11-29): `e2e/keyboard-walk.spec.ts`, 22 tests, page.keyboard only (check-no-driving enforces it), walks every task in 4.1 (9), 4.2 (7), 4.3 (6); passed on dev and production. Pointer-only conveniences with a keyboard equivalent are listed in `.crew/done-s8.md`.
- [x] T-425 Accessibility basics (X9): names, roles, states, entity-list alternative to each canvas, contrast 4.5:1, reduced motion. D (S2). pw + axe (T-404).
- [x] T-426 Live Kiro status shows a one-line explanation beside "Live Kiro: not verified" (X12). D. pw.

### 19.3 FilmCraft user tasks (S3, owner E)

- [x] T-430 Select one, several, all; save and recall groups. E. pw (`e2e/task-film.spec.ts`).
- [x] T-431 Free stage point (R-q): click, right-click and drag to any floor point; visible destination marker; `{x,y}` quantised to 0.05 and clamped; `{mark}` payloads byte-identical to old journals. E. unit/prop + pw.
- [x] T-432 Move duration argument (default 4); shot length authored state (1..60 s, default 4); retime bounds [0, length]; shrinking below an existing cue rejected; one command per drop. E. unit/prop + pw.
- [x] T-433 Add, rename and remove performer (ids from `derive`, never reused, undoable removal restores entity and cues, view state pruned); every performer visible or findable; Dee decision applied (default: labelled on camera). E. unit + pw.
- [x] T-434 Multi-waypoint paths for one performer or a group; delete cue (not first or last); move a waypoint in space and time; path segments stay ordered and cover [0, length]. E. prop + pw.
- [x] T-435 Transport: play, pause, loop, step, scrub; viewport and timeline agree on time and positions. E. pw.
- [ ] T-436 Camera orbit, pan, zoom, reset view; hide or move the director inset; inset does not hide marks at 1280x720. E. pw.
- [ ] T-437 Undo and redo for every film edit; Reset shot is a new session. E. unit + pw.
- [ ] T-438 Typed shortcuts extended ("move Ada to mark C", "move all to mark B", "undo", "help") and labelled "command shortcuts". E. unit + pw.
- [x] T-439 Film user-task spec ends with reload and continue exactly where I was. E. pw.

### 19.4 CrewCraft user tasks (S4, owner F)

- [x] T-440 Add and remove a worker (ids from `derive`; numeric or creation order, W2 before W10; removal undoable; groups and selection pruned). F. unit + pw (`e2e/task-crew.spec.ts`).
- [x] T-441 Add own document (paste or import, 20 KB cap with a clear error, id from `derive`); read any document in full; document chips open a viewer. F. unit + pw.
- [x] T-442 Simulator detail (R-r): `Key fact:` line if present, else first non-empty line, verbatim. F. unit/prop.
- [x] T-443 Assign any worker to any document at assign time through a picker, several at once; explicit documents list is additive and old payloads still replay. F. unit + pw.
- [x] T-444 `CancelAssignment{assignmentId}` (R-r): own id, status `cancelled`, excluded from effective assignments, job count 0, source "Operator edit", undoable before Run queue. F. unit + pw.
- [x] T-445 Run queue with per-assignment progress; "Start new round" authored command runs again without stale duplicates (R-t). F. unit + pw.
- [x] T-446 Report: copy, save as `.md`, print; panel readable at full height; no raw Markdown underscores in empty state. F. pw.
- [x] T-447 Explanations for no documents, worker busy, objective in selection, nothing queued; reason strings free of jargon. F. unit + pw.
- [x] T-448 Live Kiro button shows why it is unavailable; a denied attempt is recorded in the Queue as `failed` or `unresolved` with reason. F. unit + pw.
- [ ] T-449 Worker and own-document archetypes registered in the palette (INV-016). F. pw.
- [ ] T-450 Crew map: pan, zoom, keyboard selection, W4 role stated. F. pw.
- [x] T-451 Crew user-task spec ends with reload and continue. F. pw.

### 19.5 AWSCraft user tasks (S5, owner G)

- [x] T-460 Reinforce to N (1..4) with a size control on the card; card, queue row and objective read the real N. G. unit + pw (`e2e/task-aws.spec.ts`).
- [x] T-461 Scale-in to a smaller N (minimum 1) with a "removes units" confirm; terminate a single unit; never below 1. G. unit/prop + pw.
- [x] T-462 Capacity job rules (R-p): jobs plus observations only; one open capacity job, second rejected with a reason; confirm = desired=N, in-service=N, healthy=N; pure generalised `nextObservation`; `aws:capacity:write` required; zero capacity writes on replay for each new capability. G. unit/prop.
- [x] T-463 Ready label (R-p): "N of T ready" only when T are in service, otherwise "x of T in service, y healthy"; existing demo e2e updated accordingly. G. unit + pw (with T-407).
- [x] T-464 Per-archetype placement table (R-s): S3 on the shore, RDS in a private subnet; invalid preview with a reason elsewhere; no subnet creation, no standalone EC2. G. unit + pw.
- [x] T-465 Create an RDS instance through the palette with human validation text; created entities come from observations; replay creates none twice. G. unit + pw.
- [x] T-466 Edit a created resource: bucket versioning and encryption only (never the name), as job plus observation. G. unit + pw.
- [x] T-467 Delete a created resource with confirm; job plus observation; frees the name; duplicate-name check uses live entities; replay never deletes twice. G. unit + pw.
- [x] T-468 Pan, zoom, minimap click-to-jump, reset view; labels do not collide at 1024x768. G. pw.
- [ ] T-469 AWS queue grouped and bounded (one row per Step is collapsed); `Step` shows an inline reason when disabled; auto-advance shows what a tick is. G. pw.
- [x] T-470 AWS user-task spec ends with reload and continue. G. pw.

### 19.6 Roadmap and open items (tracked, NOT built this run)

- [ ] T-480 A2-1 per-job observation order. Deferred until a real async backend exists; needs a core adapter-contract decision. C. Roadmap.
- [ ] T-481 Infra: TLS floor above TLSv1 (custom domain, ACM) and a scoped deploy role. Owner-only (credentials, money, account changes). Roadmap.
- [ ] T-482 AWS subnet creation and standalone EC2 archetypes; "move unit" dropped. G. Roadmap (R4 edge).
- [ ] T-483 Owner ruling on Dee, the fourth performer outside the demo box. Owner. Open item.

## 20. RTS vertical: user-task e2e and production-bar gates (R7, letter H; run 2026-11-30)

Plan and feature floor: `.crew/rts/plan.md`. Two rulesets, RealmCraft (`rts-fantasy`) and OutpostCraft (`rts-scifi`); every item below runs for both unless it says otherwise. A task is ticked only where its named proof exists and passed in this session (dev server and production build, `.crew/done-r7.md` has the counts; F3 re-ran the fixed ones on 2026-11-30, `.crew/done-f3.md`). `[~] BLOCKED` would name an open row in `.crew/rts/platform-gaps.md`; none is open any more, and the expected-failure switch (`RTS_KNOWN_DEFECTS`) is gone.

- [x] T-500 The no-driving check scans the RTS suite (`task-rts-shared.ts`, run by `task-rts-fantasy.spec.ts` and `task-rts-scifi.spec.ts`), `first-run-rts`, `keyboard-walk-rts` (keyboard only), `a11y-rts`, `viewport-rts` and `rts-gates`, and flags RTS driving verbs (start, build, train, research, cast, resign, advance, fast-forward, a method on a probe result). H. unit (`scripts/check-no-driving.test.mjs`, 5 new tests).
- [x] T-501 RTS user tasks with real pointer and keyboard: start from the setup dialog; select by click, Shift-click, box, double-click; control groups, Shift+N, double-tap centre; right-click move, harvest, Shift-queue; attack-move and move by key; Esc cancels; build from the palette with plain-words ghost reasons, cost paid, repair, completion alert and its Go button; train by card and by key, cancel with refund, rally point; research and cast (the tech chain); pause, resume, step, speed; minimap jump and camera keys; fast-forward at 4x to the game-over overlay; game menu, resign with confirm, Play again with the journal export offer, New skirmish; undo explained; save to a file and load it; reload; a failing store. H. pw (`e2e/task-rts-fantasy.spec.ts`, `e2e/task-rts-scifi.spec.ts`).
- [x] T-502 Reload mid-game continues at the same tick with the same hash (G-RTS-171 fixed: the pause carries the engine tick). H. pw (`task-rts-shared.ts` 12b and 12b2, both rulesets, plain checks; re-ran green 2026-11-30 on the dev server) + `e2e/first-run-hold.spec.ts` (reload with the help open comes back at the same tick).
- [x] T-503 The ghost of an Outpost building that needs power says so outside the power field, and agrees with the order (G-RTS-173 fixed). H. pw (`task-rts-shared.ts` 5b, OutpostCraft, plain check; re-ran green 2026-11-30).
- [x] T-504 First-run gate for both rulesets: clean storage, the help read and dismissed, the goal "start a skirmish, train a unit, build a structure, give a move order" done from the words on screen. H. pw (`e2e/first-run-rts.spec.ts`).
- [x] T-505 axe, zero serious or critical, both rulesets, both themes, on the setup dialog, the running HUD, the HUD with a selection, the four drawer panels, Keys, Build palette, game menu, Saved games, Art Studio and the game-over overlay; no `no-op`, `no-target`, `ineligible`, markup or `undefined` on any of them. H. pw (`e2e/a11y-rts.spec.ts`).
- [x] T-506 axe on the RTS help overlay: the scrolling key list has a keyboard stop (G-RTS-175 fixed), both rulesets and themes. H. pw (`a11y-rts.spec.ts` "help overlay"; re-ran green 2026-11-30).
- [x] T-507 Window sizes 1280x720, 1024x768, 390x844, both rulesets, both themes: the setup dialog fits, no horizontal overflow, no overlapped or cut-off controls, with the drawers open at the wide sizes; 32 screenshots `.crew/screenshots/rts-r7-*.png`. H. pw (`e2e/viewport-rts.spec.ts`).
- [x] T-508 The minimap at 390 px: the stacked layout has one, a click and the arrow keys move the camera (G-RTS-176 fixed). H. pw (`viewport-rts.spec.ts` "the minimap is still there", `rts-surface-d4.spec.ts`; re-ran green 2026-11-30).
- [x] T-509 Keyboard-only walk of the RTS task list, both rulesets, both themes: ruleset and theme by Tab and Enter, setup by typing, pause, speed radio arrows, entity list (Enter, Space), Build…, crosshair placement with Enter, a move by key, Esc routing (armed order, selection, game menu), five dialogs and drawers (focus in, Tab stays in, Esc out, focus kept), one Tab cycle with a visible focus ring on nearly every stop, resign, Play again, confirm, new setup. H. pw (`e2e/keyboard-walk-rts.spec.ts`, page.keyboard only).
- [x] T-510 Closing the Build palette with Esc leaves focus in the game (G-RTS-177 fixed). H. pw (`keyboard-walk-rts.spec.ts` "closing the Build palette ...", both rulesets; re-ran green 2026-11-30).
- [x] T-511 Offline: both rulesets load and play with zero cross-origin requests and keep working with the network off; the Art Studio makes no data request and no request at all while open and idle; with the deployed Content-Security-Policy (production build) pressing the first Generate button shows the plain-words sentence and sends nothing to fal.ai (the dev run skips that one test). H. pw (`e2e/rts-gates.spec.ts`).
- [x] T-512 Journal compatibility in the browser build: the golden journal of each ruleset, loaded as a saved game, replays with zero jobs and zero adapter calls to the recorded tick (760 in both) with the recorded engine, authored and full hashes. H. pw (`rts-gates.spec.ts`) + u (`domain-rts/src/golden.test.ts`).
- [x] T-513 Spec-text parity for RTS wording: "Food 4 / 4 (full)" only when full and gone after a supply building; "N of M hit points" never N above M; "Local simulator", "Live Kiro: not verified", "AI generated (fal.ai)", "Export the journal first"; every disabled card button says "Not available: ..." and no card reason holds an internal word. H. pw (`rts-gates.spec.ts`).
- [x] T-514 Performance numbers for both rulesets, production build (`PERF=1 PROD=1`, `.crew/evidence/perf-rts-prod.json`): first interaction median of 5 cold contexts under 2.5 s; a journal of 1,000 commands played with real input reloads in under 1 s of extra time; frame time, long tasks and main-thread time per tick with 300 starting workers (software WebGL: a lower bound, real GPU fps UNVERIFIED); IndexedDB MB and sync and snapshot counts after 10 game minutes at 4x; gzip bundle per route from `pnpm check:bundle` (largest RTS route 281.1 kB, budget 500). H. pw (`e2e/perf-rts.spec.ts`).
- [ ] T-515 Manual UX acceptance of the RTS task list: a person who did not build it completes it on a clean profile, screen-recorded. H. manual record. STATUS (R7 2026-11-30): UNRUN. Nobody has done this; nothing is recorded.
- [x] T-516 A game that ends in Victory by play: the workers harvest, one worker builds the supply building and the barracks (card and pointer), four soldiers are trained with the card, F7 selects them, the typed shortcut sends them at the practice target at 4x; the card reads Victory, "Every opposing side was eliminated.", "You (yours) Won", "Practice target (enemy) Eliminated" and the game length. H. pw (`task-rts-shared.ts` 13, both rulesets, 1.1 and 2.5 minutes on the dev server, 2026-11-30).
- [ ] T-517 Real GPU frame rate, a real fal.ai generation with a real key, Firefox, Safari and touch input: UNVERIFIED. Roadmap (`roadmap.md`, RTS unbuilt items).
- [x] T-518 (F3, final review F-01) The game-over card shows its heading (Victory or Defeat), sentence, game length and results table, not only its two buttons, at 1280x720, 1024x768 and 390x844, both themes, both rulesets: each part lies inside the window, is not cut by a scrolling ancestor, and `elementFromPoint` at its centre hits it. H. pw (`e2e/rts-gameover.spec.ts`, 12 cases; failed before the fix).
- [x] T-519 (F3, F-02) Edge scrolling is on in the shipped game: the real pointer at each of the four map edges moves the camera (read through the probe) and stops when it leaves; it waits while a dialog is open, over the HUD, and after the window loses focus. H. pw (`e2e/rts-edge-scroll.spec.ts`) + u (`RtsView.test.tsx`, `session.test.ts`). No settings switch to turn it off (open).
- [x] T-520 (F3, F-04, F-05, F-11) Larvae count, cap and next hatch on the Hollow Brood nest and in the train refusal; the supply label counts queued units; Ctrl+P pauses and resumes; F8 brings the camera back to the town hall; the ghost over a tree says "A tree is in the way."; "an Anchor Platform". H. pw (`e2e/rts-f3-play.spec.ts`) + u. Not done: distinct card badges for Lattice Lab and Launch Cradle and the word "confirmed" for local orders (platform-gaps G-RTS-183, 184).
- [x] T-521 (F3, F-06, F-07, F-10) A saved game with millions of bogus events is refused at once (cap 100,000 events, stop at the first damaged one), in `parseSave`, the host's Saved games loader and the game menu's Load; the `DC_ALLOW_FAL=1` policy and the add-on's key hosts agree (`api.fal.ai` opened, `fal.run` dropped); the game clock is held while the help is open, also for a game started under it. u (`save.test.ts`, `saves.test.ts`, `csp.test.ts`, `credentials.test.ts`, `runtime.test.ts`) + pw (`e2e/first-run-hold.spec.ts`).
