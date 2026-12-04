# Full audit: is the RTS HCI skeleton reusable for 3+ applications? (Kiroween "Skeleton Crew")

Date: 2026-12-01. Tree: HEAD `4f6cca2` plus uncommitted screenshots and audit files (other agents share the tree). Auditor: Kiro Crew session, report only. Evidence: `.crew/audit/fa-evidence/`.

## 1. Verdict

**Yes, the skeleton is reusable for at least 3 applications, and it holds a 6th unrelated one with no platform edits.** What is not ready is the submission wrapper (the public GitHub repo has a README and MIT licence but is an out-of-date snapshot unrelated to local history, and `.kiro/` is thin) and the guide that would let someone else repeat the 6th-app result.

The category text I could confirm says "two distinct applications" from one lean foundation (Kiroween 2025 page via search snippet; the 2026 Devpost page returned HTTP 403 to me, and 2026 entries paraphrase the same rule). Treat "2 distinct apps" as the bar and 3+ as your own, stricter goal.

## 2. What I ran (this session, HEAD 4f6cca2)

| Check | Result |
| --- | --- |
| `pnpm typecheck` (includes `check:imports`) | exit 0, "import rules ok" (`fa-evidence/typecheck.log`) |
| `pnpm test` (includes `check:no-driving`) | 190 files, 2182 tests passed, exit 0 (`fa-evidence/test.log`) |
| `pnpm build` | exit 0 (`fa-evidence/build.log`) |
| `pnpm check:bundle` | all routes under 500 kB gzip; worst is Film at 417.3 kB, initial 145.4 kB |
| Sixth-app experiment | 3/3 pass, `tsc` clean, `git status packages` shows 0 changes after moving the file out |

**Not run:** Playwright (dev or prod), axe, viewport matrix, perf timings, manual UX acceptance, any live AWS or Kiro call. Earlier reports (A1-A3, RA1-RA3, final-review-rts) are from 2026-11-29/30 and I did not re-verify their findings against HEAD.

## 3. Reuse evidence

**Structural (measured).**
- Dependency direction is enforced by `scripts/check-imports.mjs` and passes: `core` imports nothing, `surface` imports `core` only, every domain imports `core` + `surface` only, domains never import each other.
- Domain words in non-test `core` source: none outside the fixture and gap-id comments. Domain words in `surface`: none for film, crew or aws. One real leak: an `rts` mode (`escape.ts` flag, `rts.css`, `layout: 'rts'` default for any domain that registers options). It is a generic "real-time" feature named after one domain.
- Apps in the switcher (`apps/host/src/domains.ts`): FilmCraft, CrewCraft, AWSCraft, RealmCraft, OutpostCraft. The last two are two rulesets of one engine, so there are **4 distinct domains**, not 5.

**Behavioural (new experiment).** `fa-evidence/sixth-domain/incident-board.test.tsx` is a 3-column incident board (tickets, move-to-column with undo, a "page on-call" job with a grant, an observation that confirms it). It uses only public exports of `@directorcraft/core` and `@directorcraft/surface`, is 146 lines including a DOM renderer, and passes inside the real `DirectorSurface`:
- mounts with HUD, inspector, command card, queue, themes;
- an ineligible move is rejected with the domain's own reason and domain state is unchanged;
- undo restores the previous columns;
- an actor without the grant is rejected before the adapter is called (0 submits); with the grant, 1 submit; the observation confirms the job; a duplicate observation is ignored.

**Cost of the apps vs the platform (source lines, non-test):** core 2.5k, surface 5.6k; film 2.6k, crew 2.5k, aws 4.1k, rts 16.8k. Film, Crew and AWS are each about the size of the platform or smaller.

## 4. Why "yes" needs a caveat

1. **Film, Crew and AWS were built together with the platform.** They shaped it, so they are weak proof of reuse. RTS was the first real outside test: 31 core+surface commits mention it (film 4, crew 4, aws 2), and it logged 99 gaps. About 30 are fixed, roughly 40 are open or worked around (many are RTS-engine-only, about a dozen are platform-level).
2. **The HCI idea is narrower than "any app".** Every app is: select entities, give a command on a target, queue/jobs with observations, inspect, undo, with a spatial or columnar renderer you write yourself. That fits ops boards, dispatch, pipelines, schedulers, logistics. It does not give you tables, long forms, documents or charts.
3. **Domain backends are simulators.** Crew, AWS and RTS run on local simulators. The status line honestly says "Live Kiro: not verified". For the skeleton category this is acceptable; for "each app has its own custom functionality" it is thin on Crew and AWS.

## 5. Findings

| Id | Sev | Finding | Evidence |
| --- | --- | --- | --- |
| FA-1 | Medium (corrected) | The local tree has no `README.md`, `LICENSE` or git remote, **but a public GitHub repo exists**: `yosun/DirectorCraft`, created 2026-12-01 11:22 UTC, one squashed commit `fd34823` at 11:27 UTC, MIT licence, `README.md`, `docs/` in place of `.crew/`. It is a separate export, not pushed from this checkout: none of the 201 local SHAs exist there, so histories are unrelated. The remote lacks everything committed after the export (`platform-*`, `addon-account`, Crew look, deploy gate) and has no `.kiro/`. My first version of this finding checked only the local tree and was wrong about the repo. | `gh repo list`; `gh api repos/yosun/DirectorCraft/...`; `.tmp/remote-files.txt` (680 files) vs `git ls-files` (983) |
| FA-2 | High (submission) | No "how to build an app on the skeleton" guide. The only contract text is internal (`.crew/surface-contract.md`). The 6th-app test is the right template and nobody can find it. | no guide files; experiment file sits in audit evidence |
| FA-3 | Medium | `.kiro/` holds 7 steering files and nothing else (no specs, hooks). Kiroween judges look at how Kiro was used. | `git ls-files .kiro` = 7 |
| FA-4 | Medium | Adding an app package means editing hard-coded lists: `ALL`, `ALLOWED`, `DIRS` in `scripts/check-imports.mjs`, `PACKAGES` in `check-colors` and the X4 forbidden-words test (G-RTS-02, G-RTS-91, G-RTS-111), the host `domains.ts`, and per-spec domain lists in e2e (G-RTS-03). A new package is silently unchecked. | `scripts/check-imports.mjs` lines 7-30; gap log |
| FA-5 | Medium | Surface registration builders are only exported from the entry that loads React, so a domain cannot register headless (G-RTS-01, open). | gap log |
| FA-6 | Medium | `rts` is a mode name inside the generic surface (see section 3). Rename to something like `realtime` or move behind `surfaceOptions`. | `packages/surface/src/escape.ts`, `DirectorSurface.tsx` imports `rts.css` |
| FA-7 | Medium | Live site is not HEAD. Live entry `index-1PeuvxDy.js`; a fresh HEAD build gives `index-B5kbXhtj.js`; the deploy manifest was written 12:59 UTC and HEAD has later commits (Crew look, deploy gate, platform). I did not establish which commit is live. | `curl` of the live HTML; `infra/out/deployment-manifest.json` |
| FA-8 | Low | Gotchas hit while writing the 6th app: the default core session grants everything (authz only bites after `setSession`); `core.replay()` hash includes rejection records, so "rejection changes nothing" must compare domain state; `dispatch` returns `{ok, outcome|rejection}`. Each cost me a failed run; each belongs in the guide. | experiment history |
| FA-9 | Low (scope) | `addon-account`, `platform-server`, `platform-contract` (Clerk, Stripe, fal hosted drawing) and `infra` are larger than the story the category asks for (about 3.3k lines). Switched off in deploy, but they dilute the skeleton pitch and the account CSP is opt-in. | `infra` commits `9d7ca49`, `1d49bee` |
| FA-10 | Info | Open from earlier RTS review, not re-verified here: game-over card clipped (F-01) and edge pan missing (F-02). Specs `rts-gameover.spec.ts` and `rts-edge-scroll.spec.ts` now exist, which suggests fixes, but I did not run them. | `.crew/final-review-rts.md`, `e2e/` |

## 6. Shortest path to a credible Skeleton Crew entry

1. Settle how local and GitHub relate. Pick one: (a) add the remote and force-push local `main` over the single export commit (history becomes public, `.crew/` screenshots included unless trimmed), or (b) keep exporting snapshots and say so. Either way, bring the remote's `README.md`, `LICENSE` and `docs/` into the source of truth, and add `.kiro/` if judges should see it.
2. Promote the incident board into a real package (`packages/domain-board`, or `examples/`), write a one-page "build an app in an afternoon" guide from it, and fix FA-4 and FA-5 so adding a package needs no script edits. That turns "at least 3 apps" into 5 with a repeatable recipe.
3. Add 2-3 Kiro specs and a hook under `.kiro/` that show the build process.
4. Rebuild, run `pnpm e2e:prod` and the perf/axe gates on HEAD, deploy, then compare the live bundle hash with the local build.
5. Decide on FA-9: keep the account/art platform out of the pitch, or label it as an optional add-on.
6. Run manual UX acceptance with someone who did not build it (still unrun).

## 7. Status update (2026-12-01, commit 3d3d916)

| Id | Status |
| --- | --- |
| FA-1 | Corrected above: README and MIT licence exist on GitHub. Local and GitHub histories are unrelated; decision pending. |
| FA-2 | Done: `packages/domain-board` (IncidentCraft, 144-line registration, 4 tests) and `docs/build-an-app.md`. |
| FA-4 | Done for imports, colours, X4 text and vitest projects: any `packages/domain-*` is discovered; a package with no rule fails `check:imports`. Two new script tests prove both. Still manual: host `domains.ts`, `e2e/a11y.spec.ts`, `e2e/viewport.spec.ts`, golden journal in `e2e/journal-recovery.spec.ts`. Side effect: `domain-rts` is now in the colour guard (one documented exception, `rts-fantasy.ts` data) and is skipped by the X4 literal scan because it has its own reason-string test. Closes G-RTS-111. |
| FA-8 | Done: the gotchas are in section 4 of the guide. |
| FA-3 | Done: `.kiro/specs/skeleton-reuse/` (requirements, design, tasks; written after the build and says so) and `.kiro/hooks/skeleton-guards.json` (3 hooks, Kiro v1 schema; JSON and matchers checked, not run inside Kiro). |
| FA-5 | Done: headless entry `@directorcraft/surface/registrations`; domain-aws and domain-rts use it; test fails if React loads (mutation-checked). Rated Medium, not a blocker: nothing was broken, two domains copied one-line builders. G-RTS-01 closed. |
| FA-6 | Done: surface `rts` mode is `realtime` (option value, `data-layout`/`data-hud`, `realtime.css`, Esc state); surface, rts and host tests pass. |
| FA-9 | Done as documentation and enforcement: skeleton / apps / optional add-ons table in `docs/build-an-app.md` and the spec design; import rules already bar any domain from importing an add-on. Nothing was deleted from the repo. |
| FA-10 | Done: `rts-gameover` and `rts-edge-scroll` e2e, 16 passed on HEAD (F-01 and F-02 are fixed). |
| FA-7 | BLOCKED, nothing deployed. I deployed committed HEAD `89120d4` from a clean scratch worktree (so the other agent's uncommitted domain-rts work stayed out). The pre-publish gate passed there: typecheck, 195 test files, 2218 tests. Then the deploy's own build validator refused the bundle with 4 problems: URLs to hosts that are not on its allow-list (`clerk.com`, `dashboard.clerk.com` in the Account chunk, `fal.ai` and `v3.fal.media` in the Art Studio chunks). The live site still serves the older bundle. The validator is a deliberate gate and shipping HEAD also ships an Account button whose drawer says accounts are not configured, so this is the owner's call, not a fix I made. `infra:diff` shows no stack differences, so a deploy only uploads site files. |
| Board in host | Done (855c3a0): IncidentCraft last in the switcher, golden journal, shortcut, probe; a11y, viewport and journal-recovery read the host domain list. axe found a real contrast bug in the board (fixed). |
| Found by the full production e2e | (a) adding the sixth host button wrapped the nav at 1440 px and failed `aws.spec` (viewport 0.538 < 0.55): nav button padding 10px to 7px. (b) `first-run` Crew failed on 4f6cca2 before my changes (name plates moved under the ghosts in the Crew look): box now reaches up to the ghosts. (c) `task-account.spec.ts` needs Clerk, Stripe CLI and a platform server and failed in the default config: excluded there, still runs through its own config. |

Re-run after the change: `pnpm typecheck` exit 0; `pnpm test` exit 0, 191 files, 2188 tests (was 190 / 2182). Playwright, axe and perf were not run.

Second re-run (FA-3, FA-5): `pnpm typecheck` 0; `pnpm test` 0, 192 files, 2191 tests; `pnpm build` 0; `pnpm check:bundle` all routes ok (Film 417.3 kB, RTS 253.3 kB gzip, unchanged). Playwright, axe, perf not run.

Production e2e (`PROD=1`, whole suite, 2 workers, run while another agent was editing domain-rts): 283 passed, 5 failed. Fixed (a), (b), (c) above; aws.spec and first-run re-run: 5 passed. Not explained: `task-rts-shared` "3 control groups ... camera centred" (7.25 vs < 2.5) in the full run, and "12b reload" cases in a repeat run; both ran against a tree with uncommitted domain-rts edits, so they are not attributed to either commit. Not run: the account suite, perf specs, the full suite again after the fixes.
