# Independent final review (reviewer wrote none of this code; report only)

Date 2026-11-29 07:10 PST. Tree at `6aff35f`. Raw output: `docs/work-log/review-evidence/`. Screenshots (1440x900, viewed): `docs/screenshots/review-*.png`.

## Verdict
The local demo is real and the central invariants hold under adversarial probing. Every demo cell I could drive passes in the browser, readiness is derived, replay makes zero adapter calls, and there are no CDN or cross-origin requests. Three things keep it from a clean pass:
1. **Official AWS artwork is not bundled** (spec: "Use genuine AWS service and resource artwork"). It is reported BLOCKED, not hidden. The licence reasoning is plausible (I fetched the AWS page). Status: MISSING, declared.
2. Rejection feedback has gaps: rejected queue rows lose their label after reload, and argument-level reasons are not shown (D1, D2 below).
3. Visual: the AWS screen is a convincing isometric battlefield, but it is original placeholder art, and the right column (queue, fleet) and text-heavy inspector lean toward dashboard. Crew and Film are weaker as "RTS".

## Fresh run (this session, after `df -h .`: 50Gi free, no ENOSPC)
| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | exit 0 |
| `pnpm typecheck` | exit 0 (22 lines, import-rule check inside) |
| `pnpm test` | exit 0, 24 files, 183 tests passed, "import rules ok" |
| `pnpm build` | exit 0, one 1.48 MB JS chunk (415 kB gzip), chunk warning only |
| `pnpm e2e` (dev, :5300) | exit 0, 40 passed (59 s), no skips/flakes in log |
| `pnpm e2e:prod` (build + preview, :5301) | exit 0, 40 passed (53 s) |
| Launch `pnpm dev` | 200 on http://localhost:5173/, entry module 200 (`launch-dev.txt`) |
| Launch `vite preview` of the build | 200 on http://localhost:4173/, `./assets/index-*.js` 200 (`launch-preview.txt`) |
| `git status` | no uncommitted source. 20 tracked `docs/screenshots/*.png` show as modified because every e2e run rewrites them (my runs did this; not reverted). Untracked: only `docs/work-log/review-evidence/` (mine). |
| My own adversarial vitest (`adv*.test.ts`, alias config) | 14 tests passed |
| My own browser script (`review-browser.mjs`) on the prod build | 0 page errors over 60 rapid domain switches, 0 cross-origin requests |

## Spec audit
Evidence key: u = vitest, e = Playwright (`e2e/`), r = my own probe, c = code read.

### Demo table (12 cells)
| Cell | Status | Evidence |
| --- | --- | --- |
| Film select/group (t=0, timeline unmounted, box-select 3, group 1) | MET | e `film.spec.ts` "full demo" asserts `widget-timeline` count 0, box-select == perf-1..3, group recall. r: Ctrl+1 / `1` OK. |
| Film direction (4 s move, right-click B, play in director camera, offsets kept) | MET (see D3) | e same test: cues [0,4], end = B + (start - centroid), `stageRendered` equals the model while playing. |
| Film intervene (scrub 2 s, Place at playhead, click C, 4 s endpoint kept, piecewise-linear) | MET | e cues [0,2,4], midpoint check; scrub changes no authored hash (r). `shot.test.ts` property tests. |
| Film inspect (drag 2 s to 3 s, close, replay: C at 3 s, B+offset at 4 s, others unchanged, reopen) | MET | e samples every rAF frame during replay against the retimed lerp (|err| < 1e-6), perf-1/perf-3 paths equal pre-edit, keyframe at 3 reappears with same cue id. Strong test. |
| Crew select/group + 4 documents | MET | e `crew.spec.ts`; decoy W4 outside box. |
| Crew queue W1/D1 W2/D2 W3/D3 awaiting Run queue | MET | e rows + `data-job-count=0`, `jobsSubmitted 0`. |
| Crew replace W2 with D4, run effective | MET | e: W2/D2 `superseded`, source "Operator edit", 3 jobs, none D2. r (adv2): same, plus id reuse with a different doc rejected. |
| Crew inspector/report W1/D1 W2/D4 W3/D3, D2 detail absent | MET | e report contains the three Key-fact tokens, no `COPPER-HERON-9082`, no `\bD2\b`; r: same in my run. Report order is W1, W3, W2 (cosmetic). |
| AWS select 2 EC2 + group 1 | MET | e `aws.spec.ts` box-select == [ec2-1, ec2-2]. |
| AWS Reinforce to 3: requested 3, observed desired 2 | MET | e `data-requested=3`, `data-desired=2`; u `host.test.ts`. |
| AWS 3 in service, 2 healthy -> "2 of 3 ready" | MET | e probe: desired 3, inService 3, healthy 2, ready 2, `converged:false`; unit `fleet.test.ts`. Third body appears on the membership observation, health `unknown` then `warming`. |
| AWS "3 of 3 ready", group 1 = original 2 IDs, replay zero capacity writes | MET (see W2) | e + `offline-and-theme.spec.ts` reload test; r adv.test with an adapter spy: replay from store and `core.replay()` = 0 adapter calls. |

### Shared contract
| Requirement | Status | Evidence / note |
| --- | --- | --- |
| Domain registration (ten registration kinds, typed edges, target types, stable IDs) | MET | u `core/registration.test.ts` (8), `model.test.ts`. Membership is `member-of` edges in `state.ts readFleet`. |
| Entity discovery/creation (palette, search, placement, dispatcher) | MET | e `aws-s3.spec.ts`; r: names `ab`, `Bad_Name`, `192.168.0.1`, 64 chars, `-lead`, `trail-`, `dup..dot` each show an error and never enter placement. |
| Timeline widget slot (data from provider, same shot, retime = shot+cue+time) | MET | `withTimelineWidget`, `shotProvider.retime`; e drag test; unmounted = `toHaveCount(0)` (really absent). |
| Commands/state (one dispatcher, capture, ineligible rejected with reason) | MET (see D1) | u `surface/entrypoints.test.tsx` spies 5 origins, one dispatch each. r: 10 ineligible Reinforce variants and the 3-performer Place all rejected with hash unchanged and 0 adapter calls. |
| Execution/replay (immutable payload, id reuse, jobs, (source,eventId) once, authz first, source labels, undo) | MET | `core.ts` read in full. r: same id + other args -> `payload_mismatch`, state hash unchanged (reducer ignores it, `state.ts:154`); duplicate/stale/unverified observation statuses; unauthorised actor -> 0 jobs, 0 adapter calls. |
| Embedding/themes (same surface in a bare host for each domain, Skeleton Crew + neutral, switch keeps work) | MET / PARTIAL | e `surface.spec` mounts each domain alone; `offline-and-theme.spec` switches with active work; r: selection survives. PARTIAL: worker portrait in Crew is a plain person outline, only the empty/performer portraits are skulls. |
| Model-submitted command | UNVERIFIED | No model exists. Only `origin:'model'` through the dispatcher is tested (tasks T-016 `[~]`). Spec says "an available model", so acceptable. |

### AWS fixture, creation, RTS acceptance
| Requirement | Status | Evidence / note |
| --- | --- | --- |
| Two-zone VPC seeded, Route 53 -> ALB -> listener -> TG -> EC2 -> RDS, ASG barracks, LT blueprint | MET | `model.ts` edges; legend and edge overlay visible in screenshot. |
| Unit weight 1, max 4, shows requested/desired/in-service/healthy separately | MET | r: size 5/0/2.5/-1 rejected; 4 reachable ("4 of 4 ready", 4 member-of edges); fleet readout boxes in HUD. |
| Single-step + auto clock | MET | `aws-clock-step`, `aws-clock-auto`; e auto-advance reaches "3 of 3 ready". |
| Readiness derived, not scripted | MET | Trap (a): `selectFleet` computes `ready = inService ∩ healthy`, the string is built from that (`state.ts`). r: health-before-membership gives the same result; job confirms only when desired=in-service=healthy=3. The simulator does choose the next observation, but only from observed state (`sim.ts`). |
| Replaying observations = zero capacity writes | MET | Trap (b): u `mkAws().capacityWrites()` spies the adapter; r repeated. e only reads the product's own `stats()`, which is zero by construction, so the unit spy is the real proof. |
| S3: palette, valid name, place, inspect, not in a subnet, replay no duplicate | MET | r: only edge is `in -> region-us-east-1`; placement in every subnet rect and the VPC footprint rejected via the SDK path, off-map rejected; same id replay and store reload keep one bucket, 0 adapter calls; duplicate name and same tile rejected. |
| Genuine AWS artwork in-world and in inspector | MISSING (declared BLOCKED) | See licence section. Inspector footer says "placeholder art". |
| RTS visual acceptance | PARTIAL | See visual verdict. |

### Build and verify 1-4
Steps 1-3 MET (repo reuse, stack, local run, Live Kiro never labelled). Trap (d): resultLabel returns "Live Kiro" only for a `live-kiro` backend with an identity; the default stub returns `unavailable`. r: Run via Live Kiro slot gives 3 `unresolved` jobs, label "Live Kiro: not verified", then the Local simulator run succeeds. Step 4: all listed checks exist and ran. Trap (c) MET. Trap (f) MET: `grep` finds no `Date.now`/`Math.random` in core or domain code (only the host injects the clock); `check-imports` bans react/three in core. Trap (g,h) MET: 0 cross-origin requests in e and r; the only binary asset is a 586 kB GLB served from the bundle. Trap (i) MET: label "Command shortcuts" in all three domains. Trap (k) MET (r): Ctrl+1 and `1` do nothing while the shortcuts input or a host button has focus, and work when the surface has focus. Trap (j) MET.

## Defects (ranked)
- **D1 (medium) rejected queue rows lose their label after reload.** Repro: AWS, type `reinforce barracks to 5`, reload, look at QUEUE: row reads "unknown command" (`surface/src/logic.ts:86`, the rejected record has no payload). Before reload the row reads "Reinforce to 3". See `review-aws-03-*.png`.
- **D2 (medium) argument-level reasons are never shown.** `reinforce barracks to 5` displays only `invalid arguments for "Reinforce to 3"`. The core rejection carries `issues` (fleet maximum is 4), but no surface file reads `issues`. INV-004 asks for an explanation; the reason is present for group/prerequisite failures, thin for argument failures.
- **D3 (low) R-c deviation.** Move's formation anchor is not in the command payload (it is computed in `execute` and stored only in the `cues-set` event). Replay is still deterministic. Click and typed payloads are equal because both omit it.
- **D4 (low) retime to a cue's own time is accepted** as a no-op authored command (`validateRetime` excludes itself). Dragging the 4 s end cue earlier is also allowed.
- **D5 (low) cold-start timing in Film.** Overlay labels sit at the top-left until the stage renders (about 2 s on SwiftShader). A box-select in that window selects nothing, silently. e2e only waits for label visibility, so a slower machine could flake.
- **D6 (low) e2e rewrites 20 tracked PNGs** each run, leaving a dirty tree. Timeline shows two "Close" buttons. The widget's Place at playhead button is enabled with 3 selected (the click is rejected with an explanation, which is acceptable).
- **D7 (low) Crew right column is cramped at 1440x900**: Report panel is clipped under the other panels; the Run queue rows are truncated.
- **D8 (info)** Single 1.48 MB chunk. AWS render loop runs about 36 rAF/s idle under SwiftShader (not profiled on a GPU).

## Weak or indirect tests
- AWS and Crew reload e2e assert `stats()` zero on a fresh core. That counter is the product's own and starts at 0, so on its own it would pass even if replay called adapters. Only the unit adapter-spy tests prove it (I re-proved it with a spy).
- Theme tests check a CSS variable changes and selection persists; they do not compare rendered pixels. Skeleton Crew "beveled" and "skeletal portrait" are checked by test-id presence, not by looks.
- `film.spec` "place needs exactly one performer" asserts the card's `data-eligible=false`, not a real dispatch. The real rejection path was only exercised by my probe (reason shown: "accepts at most 1 selected, got 3").
- `host.test.ts` expects `2 of 2 ready` from the probe at idle; the UI hides it (`objectiveActive`). Fine, but the probe string alone is not proof of the UI.
- I found no tautological probe: `window.__dc.aws()` is computed from state, not set by the product.

## Visual verdict (screenshots viewed)
- **AWS: PARTIAL pass.** Battlefield about 1140x585 of 1440x900, isometric terrain with plateau, water, shore, trees; selection rings, health bars, typed-edge overlay, "+1 EC2 deployed" animation, in-world "2 of 3 ready" banner, green/red placement ghost with reason, persistent bottom HUD with minimap, portrait, inspector, command grid. Reads as an RTS, not a card grid. Against it: bodies are original placeholders; the right-hand queue/fleet panels and a long key-value inspector (clips at the bottom) feel like a dashboard; edge labels ("member-of", "launched-from") overlap unit labels when the barracks is selected; the idle portrait is a skull with no selection.
- **Film: acceptable.** Real 3D stage with rigged Quaternius performers, marks A/B/C, director-camera inset, timeline with clips and keyframes. Not isometric and a large dark area at top; fine for a blocking tool.
- **Crew: weakest RTS look.** Top-down map with terrain regions and characters is readable, but the right column of stacked text panels reads as a dashboard.
- **Skeleton Crew treatment:** beveled/dashed panels and skull portraits are present; neutral theme is a real token swap (screenshot `review-aws-04-neutral-theme.png`). Crew worker portrait is not skeletal.

## Assets and licences
- AWS (`packages/domain-aws/assets/LICENSE-NOTE.md`): decision not to bundle. I fetched https://aws.amazon.com/architecture/icons/ and it scopes use to architecture diagrams and materials like whitepapers/presentations, consistent with the note. I did not open the PPTX deck, so the "do not rotate/reshape" quote is UNVERIFIED by me. The 2011 shaded set is not on the official page. Plausible and honest. `assets/official/` swap path exists and is empty.
- Film (`packages/domain-film/assets/LICENSE-NOTE.md`): https://poly.pizza/m/jpKRgGDxhk lists Quaternius, "Public Domain (CC0)", animated, as claimed. The note itself admits quaternius.com's CC0 label was not seen. Only binary art in the repo is that one 586 kB GLB; no Draco/KTX, no fonts, no CDN (grep of `packages/*/src`, `apps/host` found no external URL; runtime requests 0).
- Colour literals remain in AWS render files (documented T-219 exception).

## Still blocked or open
- BLOCKED: official AWS artwork (T-164, T-166, T-237 AWS half); Live Kiro verification (T-131); language model driver (T-016).
- Unchecked in `tasks.md`: T-007, T-008, T-054, T-160, T-163, T-165, T-205, T-235, T-239, roadmap T-300..T-304. T-160/T-163/T-165/T-205 are reviewer sign-offs: my view is PARTIAL for T-160/T-165 (placeholder art, dashboard-leaning side panels), MET for T-163.
- Not run by me: real GPU, Firefox/Safari, a11y audit, `pnpm e2e` per-domain configs, quaternius.com page, the AWS PPTX guidelines.

Skipped/risk: I did not revert the regenerated tracked screenshots, and one early browser run showed a Move row missing from the Film queue that I could not reproduce in two clean reruns (likely my stale click coordinates).
