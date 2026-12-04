# Audit summary (A1 verification, A2 code/architecture, A3 security/hosting)

Repo `34fa0f5`, 2026-11-29. Sources: `.crew/audit/a1-verification.md`, `a2-code-arch.md`, `a3-security-hosting.md`. This file only consolidates them; nothing was re-run.

## 1. Verdict

No Critical or High findings in any report. On a fresh run: typecheck exit 0, 253 unit/property tests passed (31 files), build exit 0, e2e dev 41/41, e2e prod 41/41, the import-rule check and the offline (zero cross-origin) check pass, and all 12 demo cells are met (A1). Replay issued zero adapter calls (proved with A1's own spy), and "Live Kiro" never appears as a result label. The live CloudFront/S3 deployment matches its IaC, is private behind OAC, is served byte-identical to the deploy record, and `pnpm audit` shows 0 vulnerabilities (A3). The open issues are durability and trust edges in the event store, unreviewed hosting scope added after the final review, and a TLS floor that cannot be raised without a custom domain.

## 2. Findings (sorted by severity)

Locations were checked against the tree at `34fa0f5`. No Critical or High findings exist.

| Severity | Id(s) | Finding | Location | Suggested fix |
| --- | --- | --- | --- | --- |
| Medium | A2-3, A3-4 | localStorage journal stops at the first bad record, and the next append overwrites storage, so valid later events are lost. No schema version. | `packages/core/src/store.ts:36-55` | Keep the raw text under a `:corrupt` key, refuse to append over it, add a version field, test mid-file corruption. |
| Medium | A3-2 | Journal in localStorage is schema-checked but not authenticated; forged `entity.*` / `observation.applied` / `job.updated` events replay with no command or authz. Seq continuity not checked (probe: forged entity restored with 0 ledger commands). | `packages/core/src/store.ts:29-60`, `apps/host/src/App.tsx:28` | On restore require each effect to have a matching accepted `cause`, require contiguous `seq`, refuse and report on mismatch. HMAC only if remote data is ever journaled. |
| Medium | A2-2 | A store append that throws mid-command leaves `command.accepted` with no effects; a retry with the same id returns `replayed: true` and the edit is lost (probe P2). | `packages/core/src/core.ts:131-137`, `:339-346` | Append the command's events as one batch, or catch store errors and return a rejection that does not record the id. |
| Medium | A2-1 | Crew observations get submission-order `seq`; an out-of-order async completion marks earlier results stale and those jobs stay `running` (probe P3). Local simulator is in order, so the demo is unaffected. | `packages/domain-crew/src/capabilities.ts:123`, `packages/core/src/core.ts:408-411` | Per-job source (`crew-sim:<jobId>`) or assign `seq` at completion; add a reverse-order test. |
| Medium | A3-1 | `window.__dc` is not strictly read-only: the film `shotCues` probe returns a live, unfrozen array from state; pushing to it changes the state hash without the dispatcher. | `packages/domain-film/src/register.tsx:34`, `packages/surface/src/DirectorSurface.tsx:325` | `structuredClone` every domain probe result in the surface wrapper and `Object.freeze(probe)`. (A3 cited `:322`; the wrapper is at `:325`.) |
| Medium | A2-4 (+A3 hard-coded IDs note) | AWS profile `<profile>` and account ID (ending 2750) committed; contradicts the project's own `.gitignore` comment. Not a credential. | `infra/hosting.config.json:4-5` | Read from env or a gitignored local config. Treat the ID in git history as exposed if the repo goes public. |
| Medium | A2-5 | `infra/` (about 1,740 lines of CDK/deploy code, 70 tests) and the unused `deploymentScene` / CloudFront archetype landed in `34fa0f5` after the final review, are not in `tasks.md` or `roadmap.md`, and A2 did not read the infra internals. | `infra/`, `packages/domain-aws/src/deployment.ts` (exported, no caller) | Record as an approved addition and review it, or move `infra/` out of the workspace and delete the unused mapper and archetype. |
| Medium | A3-H1 | Live minimum TLS is TLSv1 (default CloudFront certificate). TLS 1.0 and 1.1 handshakes returned 200. | CloudFront distribution `<distribution-id>` (`ViewerCertificate`), documented in `infra/README.md` | Custom domain with ACM cert and `TLS_V1_2_2021`. Until then, do not claim "TLS 1.2+". |
| Medium | A3-H2 | Deploy profile resolves to `AccountFullAccessRole`; no documented least-privilege deploy policy. No CDK bootstrap roles were created, and `assertAccount()` guards the account. | profile `<profile>` (account `********2750`), `infra/deploy/deploy.mjs` | Document a minimal policy and use a dedicated deploy role (`--role-arn`). |
| Low | A1-1 | After `base: '/'`, `dist/index.html` opened from `file://` mounts nothing. Intended per README; needs HTTP at the origin root. | `apps/host/vite.config.ts:8` | Document it, or restore `./` if file-open is wanted (not tested). |
| Low | A1-2 | Crew Report panel is capped at 150 px at 1440x900, so the W2/D4 entry is below the fold. | `packages/domain-crew/src/panels.tsx:133` | Raise or drop `maxHeight`, or flex the panel. |
| Low | A1-3 | "Try Live Kiro" button caption is the only unqualified "Live Kiro" text; an action, ends `unresolved`. | `packages/domain-crew/src/panels.tsx:80` | Optional: rename to "Try live backend (not verified)". |
| Low | A1-4 | Minimal-host unit test imports `./index`, not `@directorcraft/domain-aws`, so it does not prove the `exports` map (e2e does). | `packages/domain-aws/src/host.test.ts:8` | Import by package name. |
| Low | A2-8 | One 1.48 MB script chunk (411 kB gzip); three/R3F load for all domains. | `apps/host/dist/assets/index-*.js`, `apps/host/src/domains.ts` | Lazy-load domain registrations. |
| Low | A2-7 | Unused deps (`react-dom` in 5 packages, `zod` in `surface` and `widget-timeline`); `apps/host` exports `.` as a file that does not exist. | `apps/host/package.json:7` (`./src/index.ts` missing) | Remove deps; make `check-imports` verify the export target exists. |
| Low | A2-6 | `tasks.md` has 14 open boxes; T-054, T-205, T-235, T-239 have proof in the repo and should be checked. Hosting is in neither `tasks.md` nor `roadmap.md`. | `tasks.md` | Tick or explain; add a hosting entry. |
| Low | A2-9 | `as never` / `as unknown as` casts in reducers although schemas already validate. | `packages/domain-crew/src/model.ts:84-108`, `packages/core/src/registry/registry.ts:38,53` | Export `z.infer` types, cast once. |
| Low | A2-10, A3-8 | "Live Kiro" label is granted to any `live-kiro` backend result carrying an `identity` object; no such backend exists. Observation `source` is not bound to the submitting adapter. | `packages/domain-crew/src/backend.ts:33`, `packages/core/src/core.ts:395-403` | When a real gateway lands, validate identity and set the label in core from the registered adapter. |
| Low | A2-11 | Default session has grants `['*']`; the UI cannot exercise a denied actor. `create-bucket` declares no `requires`. | `packages/core/src/core.ts:100` | Optional: add a grant to `create-bucket`; expose a test actor in the host. |
| Low | A2-12 | Test gaps: `observations.test.ts` independence test asserts only final values; `dispatcher.test.ts` "property" is a table; no React mount unit test for film or aws; no `Timeline.tsx` unit test; `passWithNoTests: true`; 16 fixed `waitForTimeout` sleeps in e2e. | `packages/core/src/observations.test.ts:161`, `packages/core/src/dispatcher.test.ts:135`, `vitest.config.ts:4`, `e2e/aws.spec.ts:96` | Strengthen as time allows; set `passWithNoTests: false`. |
| Low | A2-13 | Small coupling risks: job id format duplicated, `localeCompare` on job ids, hard-coded `'shot-1'`, zone parsed from subnet id string, redundant `seededIds`. | `packages/domain-crew/src/capabilities.ts:129`, `packages/domain-aws/src/state.ts:55`, `packages/domain-film/src/film.ts:183`, `packages/domain-aws/src/observations.ts:62`, `apps/host/src/ids.ts` | Pass the job id via context; the rest is cleanup. |
| Low | A3-3 | Plain-object entity lookups treat `constructor` / `__proto__` as existing ids; film `dispatch` then throws (no state change, no pollution). Reachable via a crafted `dc:groups:film`. | `packages/core/src/core.ts:309`, `packages/surface/src/DirectorSurface.tsx:101`, `packages/surface/src/viewState.ts:55` | `Object.hasOwn(state.entities, id)` or null-prototype maps; try/catch around `core.dispatch` in the surface. |
| Low | A3-5, A2-14 | `?fixture=1` adds the test domain in production builds. | `apps/host/src/App.tsx:8-10` | Gate on a dev/e2e flag (confirm e2e needs first). |
| Low | A3-6 | `dangerouslySetInnerHTML` for inline SVG; `esc()` omits `"` and feeds `aria-label`. Not exploitable with static art. | `packages/surface/src/art.tsx:82`, `packages/domain-aws/src/render/svgArt.ts:27` | Allow-list or `<img data:>`; escape `"`. |
| Low | A3-7 | Bucket-name rule accepts `xn--` prefix, `-s3alias` suffix and `a.-b`. Already commented in code. | `packages/domain-aws/src/s3.ts:11` | Only if names go live. |
| Low | A3-H3 | CloudFront passes `x-amz-meta-sha256`, `x-amz-version-id`, `x-amz-server-side-encryption`; S3 404 bodies are XML with request IDs. | live response headers policy | Remove headers in the policy (A3 did not verify CloudFront accepts each name; check with a template diff). |
| Low | A3-H4 | Every dotless path returns 200 `index.html` (soft 404s). | CloudFront Function `infra/lib/spa-rewrite.js` | Only if real routing is added. |
| Low | A3-H5 | No access logs, no WAF, no per-project budget (account budget of 100.0 only). | CloudFront distribution, `infra/` | Per-project budget alert; optional standard logging. |
| Low | A3-H6 | Bundle has an unreached Draco path on `www.gstatic.com`; CSP has no `report-uri`. | live JS bundle, `packages/domain-film/src/stage/Scene.tsx:36` (`useGLTF(url, false, false)`) | Fail the build if Draco is enabled; add a report endpoint if wanted. |
| Low | A3-H7 | Deploy removes stale hashed assets after go-live (old tab could 404 on a deleted chunk; nil with one chunk). | `infra/deploy/publish.mjs` | None needed today. |
| Info | A1-5 | AWS inspector's last rows (`max`, `unitWeight`) are cut at the bottom of the HUD in the 2-of-3 screenshot; scrolling not measured. | `.crew/screenshots/audit-aws-03-two-of-three-ready.png` | Check HUD height. |
| Info | A1-6 | Crew report lists W1, W3, W2 (completion order). Spec only requires the three entries. | `packages/domain-crew/src/report.ts` | Optional: sort by worker id. |
| Info | A1-7 | E2E reload tests assert a counter that starts at 0 on a fresh core; the adapter-spy unit tests are the real zero-write proof. | `e2e/offline-and-theme.spec.ts:317` | None; keep the spy tests. |

Merged: A2-3 with A3-4 (store truncation); A2-4 with the A3 hard-coded ID note (`infra/hosting.config.json`); A3-2 is the trust side of the same store as A2-3/A2-2; A3-5 with A2-14; A3-8 with A2-10; A3-6 with the `esc()` note in A2-13. A2-5's sub-point "tasks.md has no hosting entry" is also under A2-6.

Dropped or corrected on verification: A3-1's `DirectorSurface.tsx:322` is the `last:` probe, the probe wrapper is at `:325` (used `:325`). A3-3's `core.ts:~309` was approximate (the unknown-entity check is at `:309`, confirmed). A1-5 and A1-6 have no source location in the reports; I did not try to locate them. `A3-H7`/`A3-H3` file or resource locations are as the reports give them; I confirmed that `infra/` exists but did not open `infra/lib/spa-rewrite.js` or `infra/deploy/publish.mjs`. Live AWS facts (TLS floor, headers, role) come from A3's read-only calls and were not re-checked.

## 3. Not run / BLOCKED

- A1: real GPU rendering (headless SwiftShader only). Not run, no reason beyond scope.
- A1: Firefox and Safari. Not run.
- A1: accessibility audit. Not run.
- A1: per-domain Playwright configs `e2e/aws.playwright.config.ts` and `e2e/film.playwright.config.ts`. Not run.
- A1: deploy to AWS and `pnpm verify:live`. Not run; needs credentials and is outside the local demo. The hosted site was not contacted.
- A1: `infra:synth` / `infra:diff`. Not run; need the CDK toolchain and AWS context. The infra unit tests are inside the 253 and pass.
- A1: real review of the AWS-licence reasoning and the Quaternius source pages. Not re-verified (A2 did check the poly.pizza CC0 listing; it did not check quaternius.com).
- A1: the deployed CSP header. The audit CSP check ran on localhost with `upgrade-insecure-requests` removed.
- A1: RTS visual acceptance (T-160, T-165). Left for a person to sign off.
- A1: the Film shortcut-input flake. Not reproduced in 7 runs; open but unconfirmed.
- A2: browser behaviour, e2e, visual acceptance, offline check. Not run, by instruction (A1 owns browsers).
- A2: `pnpm build`. Not run, to avoid rewriting `apps/host/dist` while A1 used it.
- A2: `infra/` internals. Not read line by line; no AWS calls.
- A2: `domain-aws/src/render/*` and `domain-film/src/stage/*` rendering correctness. Needs a browser and GPU.
- A3: zero cross-origin requests and CSP violations in a real browser on the live URL. Not verified (A1 owns browsers); only static analysis and the README's console check exist.
- A3: least-privilege check of the deploy path. Not possible, the profile has full account access; no policy simulation.
- A3: `pnpm audit --offline`. Not supported by this pnpm version; the online call was used.
- A3 disclosure: `cloudformation detect-stack-drift` (result `IN_SYNC`) is outside the strict describe/get/list rule. A3 also sent one unauthenticated `PUT` to the public URL (403, nothing written).

Standing blockers (not defects in the code):
- Official AWS icons are not bundled. The terms were not cleared for bundling, so the AWS art is original placeholder art labelled in the inspector. Blocked tasks: T-164, T-166, T-237.
- Live Kiro is not verified and stays "Live Kiro: not verified"; the adapter returns `unavailable` without calling out. Blocked task: T-131.
- No language-model driver (T-016).

## 4. Recommended fix order

1. **Store durability and trust (A2-3, A3-4, A2-2, A3-2), size M.** Batch appends, keep corrupt journals instead of overwriting, add a version field and a seq/cause check on restore. This is the core data-loss path.
2. **Decide on `infra/` and the account ID (A2-5, A2-4), size S.** Review and record it, or remove it; move the profile and account ID out of the committed config.
3. **Probe immutability (A3-1, A3-3), size S.** Clone and freeze probe results, use `Object.hasOwn` for entity lookups, catch dispatch errors in the surface.
4. **Per-job observation source for async backends (A2-1), size S.** Do this before any real Live Kiro backend; add the reverse-order test.
5. **TLS floor and deploy role (A3-H1, A3-H2), size L.** Needs a custom domain and ACM certificate plus a documented least-privilege deploy role. Until then, record the TLSv1 floor as an accepted risk and never claim TLS 1.2+.
