# A2 audit: code, architecture, licensing and test quality

Auditor: A2 (report only). Repo state: `main` at `34fa0f5` (clean tracked tree; untracked `.crew/` review artefacts only). Date 2026-11-29.
Nothing under `packages/`, `apps/`, `e2e/`, tests, docs or steering was edited. No dev server, preview or Playwright was started.

## Verdict

**Pass with findings. No Critical or High issues.** The architecture matches `structure.md` and `contract.md`. I found no violation of the import rules, the determinism rules or the single-dispatcher rule. All invariants and rulings have implementing code and at least one test that can fail.

The weaknesses are at the edges of the core, not in the demo path:

- Three durability and ordering gaps in the event store and observation handling (A2-1..A2-3). Each is reproduced by a probe in `.crew/audit/a2-evidence/probes/`.
- Unreviewed scope added at HEAD (`34fa0f5`): about 1,740 lines of CDK and deploy code in `infra/`, plus an unused deployment-manifest mapper in `domain-aws`. The AWS account ID is committed (A2-4, A2-5).
- Bundle shape, unused dependencies and a handful of weak tests (A2-6..A2-12).

Checks I ran (this session, `TMPDIR=$PWD/.tmp`, raw output in `.crew/audit/a2-evidence/`):

| Command | Result |
| --- | --- |
| `pnpm check:imports` | `import rules ok`, exit 0 (`check-imports.txt`) |
| `pnpm typecheck` (7 workspace packages, plus import check) | exit 0 (`typecheck.txt`) |
| `pnpm test` | 31 files, **253 tests passed**, exit 0 (`test.txt`). This includes 70 infra/script tests. The earlier review counted 183. |
| `pnpm exec vitest run --config .crew/audit/a2-evidence/probes/vitest.config.ts` | 3 audit probes, all confirm findings A2-1..A2-3 (`probes/run.txt`) |

Static greps (no matches means clean):

- `Date.now`, `Math.random`, `new Date(`, `performance.now`, `randomUUID`: only `apps/host/src/App.tsx:29` (the injected clock) and `domain-aws/src/render/engine.ts:25` (a renderer frame-time default). Nothing in core, reducers, executors or replay.
- `setTimeout`, `setInterval`, `requestAnimationFrame`: only React effects in `domain-aws/src/panels.tsx:20` and `render/AwsIsoView.tsx:544`. None run at import.
- `.only`, `.skip`, `.todo`, `fixme`, snapshot matchers: none anywhere.
- `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`: none. `: any` appears once (`core/src/registry/types.ts:7`, with a lint comment).

## INV / R coverage table

Strength key: **S** = strong (specific assertions that fail if the behaviour breaks; property or multi-path), **M** = adequate (one direct test), **W** = weak or partial (see the finding).
Line numbers are for the files as read at `34fa0f5`.

### Invariants

| ID | Implementing code | Tests | Strength |
| --- | --- | --- | --- |
| INV-001 registrations | `core/src/registry/registry.ts:16-86` (ten kinds, duplicate refusal, `searchArchetypes`); `core/src/registry/types.ts` | `core/src/registration.test.ts:19-56` (all ten kinds, duplicate ids refused); `core/src/dispatcher.test.ts:52-67` | S |
| INV-002 one dispatcher | `core/src/core.ts:227` (`dispatch`); surface calls it only at `surface/src/DirectorSurface.tsx:93`. `.dispatch(` has no other non-test caller outside panels going through `SurfaceApi`. | `surface/src/entrypoints.test.tsx:30` (card, viewport, widget, typed, SDK each reach `core.dispatch` once); `core/src/registration.test.ts:95-129` (origins give equal payloads; Core's function list is pinned) | M. The "write entry points" test pins the function names of `Core`, so adding a write method fails it. It does not prove nothing else writes. See A2-11 for `ingest`/`setSession`. |
| INV-003 capture at issue | `core.ts:261-283` (payload draft: id, domain, capability, sorted unique entity ids, target, args, shotTime) | `core/src/dispatcher.test.ts:70`; `core/src/registration.test.ts:58-92`; `domain-film/src/film.test.ts:33` (centroid anchor captured in the payload) | S |
| INV-004 ineligible rejected first | `core.ts:306-318` (unknown entity, min/max, archetype, `each`) | `core/src/dispatcher.test.ts:106` (names the entity, hash unchanged); `domain-crew/src/crew.test.ts:54`; `domain-aws/src/host.test.ts:35` | S |
| INV-005 typed edges | `domain-aws/src/model.ts:73-163` (11 relationship types with validators); `core.ts:162-176` validates every edge effect | `domain-aws/src/model.test.ts:10-70`; `domain-aws/src/fleet.test.ts:200,209`; `render/render.test.ts:43` (renderer edges are copied from state) | S |
| INV-006 capability contract | `core/src/registry/types.ts` (targets, args schema, prerequisites, effects, executor); resolution in `core.ts:236-290` | `core/src/dispatcher.test.ts:60,135,170`; `domain-crew/src/crew.test.ts:66` | S |
| INV-007 view state vs authored | `surface/src/viewState.ts:50-86`; timeline drop issues one retime `widget-timeline/src/Timeline.tsx:45,62` | `surface/src/viewState.test.ts:14,33` (recall property; no store touched); `domain-film/src/film.test.ts:58`; no unit test for the timeline drag (e2e only, owned by A1) | M. See A2-12. |
| INV-008 stable ids; distinct target types | `domain-film/src/film.ts:28,33`; `domain-crew/src/register.ts:31` (`work-objective`) | `core/src/dispatcher.test.ts:60` (cross-type target rejected); `domain-crew/src/crew.test.ts:290`; `domain-crew/src/map.test.ts:27` | S |
| INV-009 widget slot, shared shot | `domain-film/src/film.ts:162-187` (`shotProvider`); `widget-timeline/src/index.ts:14-24` (`withTimelineWidget`) | `domain-film/src/film.test.ts:154`; `widget-timeline/src/index.test.ts:8,14`; `surface/src/DirectorSurface.test.tsx:71` | M. `Timeline.tsx` (203 lines) has no unit test. |
| INV-010 same surface, any one registration | `apps/host/src/App.tsx:37-45` (one registration per core) | `domain-crew/src/barehost.test.tsx:12` (React mount, crew only); `domain-aws/src/host.test.ts:14-58` (core-level, public imports); `surface/src/DirectorSurface.test.tsx:11` (fixture domain). **No unit-level React mount for film or aws alone.** | W (A2-12). E2E covers it. |
| INV-011 immutable payload, idempotency | `core.ts:293-299` (same id, same canonical returns recorded; different payload rejected); `core.ts:320` (`deepFreeze(cloneJson(...))`); `core/src/canonical.ts:1-58` | `core/src/dispatcher.test.ts:83,94,115,190`; `core/src/registration.test.ts:58-92` (frozen payload); `domain-crew/src/crew.test.ts:77` | S |
| INV-012 jobs, observations, outcome states | `core.ts:339-356` (jobs), `core.ts:395-430` (`ingest`), `core/src/state.ts:56-90` (legal transitions, aggregate outcome) | `core/src/observations.test.ts:45-107` (five states, async, terminal states final), `:110-195` (once by key, stale, links, duplicate property) | S |
| INV-013 authz first, source label | `core.ts:221-225,302-304` (grant check before any effect or adapter call); label at `core.ts:339-342`; adapter calls only at `core.ts:376-390` | `core/src/observations.test.ts:30`; `domain-aws/src/fleet.test.ts:103`; `domain-crew/src/crew.test.ts:231` | S for authz. M for labels (A2-10). |
| INV-014 deterministic restore, zero jobs | `core.ts:109-114` (`restore` folds events, no adapter, no job); `state.ts:fold/reduce` pure | `core/src/dispatcher.test.ts:204,223` (property: live equals replayed); `core/src/observations.test.ts:197`; `domain-aws/src/fleet.test.ts:220,253`; `domain-crew/src/crew.test.ts:180-228`; `domain-film/src/film.test.ts:140`; `apps/host/src/ids.test.ts:5` | S |
| INV-015 themes | `surface/src/surface.css`, `surface/src/art.tsx`, theme state above the core in `App.tsx:53-55` | `surface/src/DirectorSurface.test.tsx:17` (theme switch keeps selection and work); `scripts/check-colors.test.mjs` (no hard-coded colour in renderers); e2e `offline-and-theme.spec.ts` (A1) | M |
| INV-016 palette, creation | `domain-aws/src/s3.ts:51-69` (archetype, placement); `capabilities.ts:58-103`; `surface/src/Palette.tsx`; `core.ts` entity-created validation | `domain-aws/src/s3.test.ts:36-139`; `core/src/dispatcher.test.ts:179`; `surface/src/viewState.test.ts:42` (param forms) | S |

### Rulings

| ID | Implementing code | Tests | Strength |
| --- | --- | --- | --- |
| R-a Reinforce to 3 | `domain-aws/src/capabilities.ts:19-42` (command writes only a job; no observed desired); `state.ts:61-67,92-112` (`isConverged`, `selectFleet`); `observations.ts:19-24` (confirm only when converged) | `domain-aws/src/fleet.test.ts:22,33,148,169`; `host.test.ts:25` | S. The shuffled-order property test at `fleet.test.ts:148` is the strongest. |
| R-b Interpolation, retime | `domain-film/src/shot.ts:61-75,142-172` (piecewise linear; retime rejects at or before prev, at or after next, outside `[0,4]`, onto an existing time; start cue pinned) | `domain-film/src/shot.test.ts:12-70` (properties for interpolation and for the open interval); `film.test.ts:58` (demo: C at 3 s, B+offset at 4 s) | S |
| R-c Formation anchor | `domain-film/src/film.ts:102-107` (centroid captured in payload via `resolveArgs`); `shot.ts:114-134` | `film.test.ts:19,33`; `shot.test.ts:80` (property: B + (start − centroid)) | S |
| R-d W2 replacement | `domain-crew/src/capabilities.ts:80-110` (new command, original `superseded`); `model.ts:122-130` (effective is a projection) | `domain-crew/src/crew.test.ts:90-127,137,158` (D2 job count 0, D2 absent from report) | S |
| R-e Command to queue | `domain-crew/src/capabilities.ts:24-77` (one command, sorted workers, derived ids) | `crew.test.ts:38` | M |
| R-f Key fact | `domain-crew/src/fixtures.ts` (`extractKeyFact`); `backend.ts:39-49` | `crew.test.ts:29,158` | S |
| R-g Rejected commands | `core.ts:214-221` (`reject` journals `command.rejected`, changes ledger only); order at `core.ts:293-318` | `dispatcher.test.ts:135` (hash before and after, adapter calls 0); `film.test.ts:77`; `s3.test.ts:88` | M. The "property" at `dispatcher.test.ts:135` draws from `fc.constant` cases, so it is a table test (A2-12). An envelope with no `commandId` is not journaled (`core.ts:232-235`); it cannot be keyed. |
| R-h Undo | `core.ts:435-478` (compensating `command.undone` plus effects; refuses commands that submitted jobs); per-domain `undo` in `film.ts:76-82`, `capabilities.ts:105-109` | `dispatcher.test.ts:257-290`; `film.test.ts:119`; `crew.test.ts:104`; `s3.test.ts:110` | S |
| R-i One core per domain, groups are view state | `apps/host/src/App.tsx:20-45`; `surface/src/viewState.ts:50-86` | `viewState.test.ts:13-40`; `ids.test.ts:5`; e2e (A1) | M |
| R-j S3 placement and names | `domain-aws/src/s3.ts:11-49`; `capabilities.ts:58-103` (id derived from command id, `in` edge, no subnet edge); `model.ts:100-104` (`placed-in` excludes buckets) | `s3.test.ts:15-139` (`it.each` names, property, preview, replay, zero side effects) | S |
| R-k Seq ordering, authz | `core.ts:402-415` (duplicate check, then `seq <= last` is stale and journaled); `core.ts:221-225` | `observations.test.ts:124,197`; `fleet.test.ts:103,180` | S for core. A2-1 for a gap. |
| R-l Quaternius | `domain-film/assets/LICENSE-NOTE.md`; GLB 586,108 bytes; no extensions, no embedded images | No unit test on the GLB cap. It is enforced only by `infra/deploy/validate-site.mjs:18,59` at deploy time. | W (see Licensing and assets, Gap) |

## Findings

Severity scale: Critical = breaks a stated invariant on the demo path or leaks data. High = breaks a stated invariant off the demo path. Medium = latent defect or hygiene issue with a concrete failure. Low = cleanup, hardening or test quality.

### Medium

**A2-1. Out-of-order adapter completion loses results (stale seq).**
`domain-crew/src/capabilities.ts:123-126` assigns each job an observation `seq` in submission order (`base + 1 + i`). `core/src/core.ts:408-414` marks any observation with `seq <= lastSeq[source]` as stale and does not project it. With an asynchronous backend, a later job that finishes first advances `lastSeq`, so earlier jobs' results are dropped and those jobs stay `running` forever.
Probe P3 (async backend resolved in reverse order): `r#job2:confirmed`, `r#job0:running`, `r#job1:running`, 2 stale observations.
The Local simulator completes in order, so the demo is unaffected. A real Live Kiro backend would hit this.
Fix: give each job its own source (for example `crew-sim:<jobId>`) or have the backend adapter assign `seq` at completion time. Add a test that completes jobs in reverse order.

**A2-2. A failing store write leaves a command half committed, and a retry reports success.**
`core/src/core.ts:339-356` emits `command.accepted`, then effects, then jobs, each with its own `store.append`. `emit` appends before reducing (`core.ts:131-137`). If an append throws after the first (for example a `localStorage` quota error), the ledger holds an accepted command with `outcome.state: confirmed` and no effects.
Probe P2: the dispatch throws once; the retry with the same id returns `{ ok: true, replayed: true, outcome: confirmed }` and the authored state is unchanged. The edit is lost and reported as done.
Fix: write the command's events as one batch (`append(events[])`), or catch the failure and journal a compensating `command.outcome: failed`. At minimum, catch store errors in `dispatch` and return a rejection that does not record the id.

**A2-3. The localStorage store drops everything after one bad record and then overwrites it.**
`core/src/store.ts:36-50`: `createStorageStore` stops reading at the first record that fails `JournalEventSchema` (`break`). The next `append` rewrites the whole array from the shortened cache (`store.ts:52-55`), so the remaining records are deleted from storage. There is no version field, so any future change to a journal event schema triggers the same silent loss.
Probe P1: 6 events stored, one corrupted in the middle, 2 events load, and after one new command storage holds 4 events. Four valid events are gone.
`core/src/dispatcher.test.ts:245-255` only tests whole-file garbage (`'{not json'` yields `[]`).
Related: each append rewrites and re-serialises the entire array (`store.ts:52-55`), which is O(n²) over a session, and a thrown `setItem` is not handled (see A2-2).
Fix: on a bad record, keep the raw text under a `…:corrupt` key and refuse to append (or start a new key), add a journal schema version, and add a mid-file-corruption test.

**A2-4. AWS account ID and profile name are committed.**
`infra/hosting.config.json:4-5` holds `"awsProfile": "<profile>"` and `"expectedAccountId": "********2750"`. `infra/README.md` also prints the live CloudFront URL. The same commit's `.gitignore` comment says the manifest "holds account and resource identifiers, so it stays local", which the committed config contradicts. `infra/deploy/validate-site.mjs` checks that the built site contains no account ID, so the project treats it as sensitive.
An account ID is not a credential, but it aids targeting and the repo's rules are "no secrets in code".
Fix: read both from env (`DC_AWS_PROFILE`, `DC_EXPECTED_ACCOUNT_ID`) or from a gitignored `hosting.config.local.json`. If the repo is or may become public, treat the ID in git history as exposed.

**A2-5. Unreviewed scope at HEAD: hosting stack and a dormant manifest mapper.**
Commit `34fa0f5` (after the commit the final review covered; `.crew/final-review.md` does not mention `infra` or `hosting`) adds:

- `infra/` (CDK stack, deploy, publish, verify-live scripts, 1,744 lines excluding README and `cdk.json`, 70 tests that now run in `pnpm test`), plus `deploy`, `infra:*` and `verify:live` root scripts.
- `domain-aws/src/deployment.ts` (112 lines) and `deployment.test.ts`, the `cloudfront-distribution` archetype (`model.ts:28`), the `serves` relationship (`model.ts:162`) and CloudFront art. `deploymentScene` and `DeploymentManifestSchema` are exported (`index.ts:46-47`), but nothing in `apps/`, `packages/` or `e2e/` calls them.

The spec says to build "only the modules exercised by the demo" and keeps the live AWS adapter on the roadmap. `quality.md` scope discipline says the same. The hosting work may be wanted, but it is outside the spec, `tasks.md` has no item for it, and no independent reviewer has seen it.
Fix: either record it in `tasks.md` and `roadmap.md` as an approved addition and have it reviewed, or move `infra/` out of the workspace and delete the unused mapper and archetype until a consumer exists.

### Low

**A2-6. Docs against reality.** `tasks.md` still has 14 open boxes. Four have proof in the repo and should be checked or explained: T-054 (`surface/src/entrypoints.test.tsx:30` plus the import check), T-205 (`.crew/final-review.md` exists), T-235 and T-239 (`.npmrc` exists; `git log` shows the protocol). T-160, T-163 and T-165 (RTS look) are unchecked, which is consistent with the reviewer's "partial pass". T-300..T-304 are roadmap items by design. `TRACEABILITY.md` is accurate: of 133 quoted test titles I checked, 7 did not match as exact strings, and all 7 are elided titles (the `…` convention) or a Playwright describe-prefix, not missing tests. `pnpm test` does not check this file (its own header says so). Hosting (`infra/`) appears in neither `tasks.md` nor `roadmap.md`.

**A2-7. Unused and misdeclared dependencies.** `react-dom` is declared in `surface`, `domain-film`, `domain-crew`, `domain-aws` and `widget-timeline` but imported by none of them (only `apps/host/src/main.tsx` uses `react-dom/client`). `zod` is declared in `surface` and `widget-timeline` and imported by neither. `apps/host/package.json` exports `"."` as `./src/index.ts`, which does not exist. `check-imports.mjs` only checks that `"."` is present, not that the file exists.

**A2-8. One 1.48 MB script chunk.** `apps/host/dist/assets/index-*.js` is 1,484,810 bytes (411,448 gzip). three, R3F and drei load for all three domains, and the Crew and AWS demos never use them. No `import()` splitting in `apps/host/src/domains.ts`. Fix: `register: () => import('@directorcraft/domain-film')` style lazy registration, if load time matters. Not needed for the local demo.

**A2-9. Type escapes in domain reducers.** `domain-crew/src/model.ts:84-108` casts payloads with `as never as Record<…>` and `as unknown as {…}` in five places, even though the event schemas (`model.ts:56-63`) already validate them. Others: `core/src/registry/registry.ts:38,53` (`as unknown as CapabilityRegistration`), `surface/src/DirectorSurface.tsx:202`, and `domain-film/src/film.ts:110,128` (`target as unknown as`). Fix: export `z.infer` types from the same schemas and cast once.

**A2-10. Source labels and observation provenance depend on adapter code.** `core.ts:395-403` verifies only that `obs.source` names some registered adapter. It does not bind the source to the adapter that submitted the job, so one adapter can emit observations under another's id (the AWS simulator relies on this, which is fine for that domain). The crew result's `sourceLabel` is a free-form string in the observation payload (`backend.ts:108`). `resultLabel` (`backend.ts:32-35`) grants "Live Kiro" to any `live-kiro` backend that returns an `identity` object, and does not check that `gateway` or `credential` are non-empty. The current stub never returns one, so "Live Kiro" cannot appear today. Fix when a real gateway lands: validate the identity and set the label in core from the registered adapter, not from the payload. Also, a rejection has no source label of its own (`outcome.ts` `CommandRejected`); the surface derives one in `surface/src/logic.ts:19-23` from the capability or the first adapter.

**A2-11. Authorization is only reachable from tests.** The session defaults to `{ actor: 'operator', grants: ['*'] }` (`core.ts:100`). `setSession` is public with no guard and no caller outside tests. Only `reinforce` (`GRANT_CAPACITY_WRITE`) and `run-queue` (`crew:run`) declare `requires`; `create-bucket`, which provisions an external resource, and `advance-simulator` do not. This satisfies R-k as written ("one test actor lacks `aws:capacity:write`"), but a reader should know the UI cannot exercise a denied actor. `Core.ingest` (`core.ts:395`) is public and unauthenticated by design (adapters feed it); nothing outside core and tests calls it.

**A2-12. Test-quality gaps (none are skipped or snapshot-only).**
- `core/src/observations.test.ts:161-171` ("each observation kind alone moves only its own slice, in any order") asserts only the final values after both observations, not independence. The AWS version at `domain-aws/src/fleet.test.ts:119-167` does assert independence.
- `core/src/dispatcher.test.ts:135-169` calls itself a property test, but its inputs are `fc.constant` cases, so it is a table test. It is still a valid check of R-g.
- `core/src/dispatcher.test.ts:37-50` ("headless import") checks that the Vitest env is node and that `setTimeout` is not called; the DOM and Date rules are enforced by `scripts/check-imports.mjs` (which has its own test).
- INV-010 has React mount tests only for crew and the fixture domain. Film and aws are mounted in e2e only.
- No unit test for `Timeline.tsx` (drag issues exactly one retime command on drop).
- No test for store failure or mid-file corruption (A2-2, A2-3).
- Every Vitest project sets `passWithNoTests: true` (`vitest.config.ts:4`), so a project that stops matching its files passes silently.
- e2e uses 16 fixed `waitForTimeout` sleeps (for example `e2e/aws.spec.ts:96`, `e2e/aws-s3.spec.ts:78` at 2,200 ms). Those are flake risks. A1 owns running e2e.
- Positive: 6 files use `fast-check` (interpolation, retime interval, formation offset, name rules, delivery-order independence of fleet readiness, live equals replayed). No skipped tests anywhere.

**A2-13. Small correctness and coupling risks.**
- `domain-crew/src/capabilities.ts:129` rebuilds the job id as `` `${ctx.commandId}#job${i}` ``, which duplicates the format at `core.ts:344`. If core changes it, the `queue-run` event silently points at the wrong jobs. Core could pass the id in the context.
- `domain-aws/src/state.ts:55-59`: "latest by job id" uses `localeCompare` (`cmd-10` sorts before `cmd-9`). Harmless today because the Reinforce prerequisite allows one open job (`capabilities.ts:33`), but the comment is wrong.
- `domain-film/src/film.ts:183` hard-codes `'shot-1'`; `shot.ts:7` exports `SHOT_ID`.
- `domain-aws/src/observations.ts:62` derives the zone from the subnet id string (`subnet.includes('-a-')`).
- `core/src/core.ts:179-186`: the `domain` effect check lets a capability in one domain write another registered domain's state (the second condition is redundant with `registry.domainEvent`). One core holds one domain today, so there is no practical effect.
- `core/src/core.ts:148-186`: the dry-run `reduce` in `validateEffects` passes no `cause`, so a domain reducer sees `commandId: undefined` during validation and a real id afterwards (`film.ts:49` falls back to `'unknown'`). Harmless now.
- `domain-aws/src/render/svgArt.ts:27` `esc()` escapes `&` and `<` but not `"`, and the result goes into `aria-label="…"`; `surface/src/art.tsx:82` injects inline SVG with `dangerouslySetInnerHTML`. Inputs are static keys today, and the deploy CSP forbids inline script, so this is hardening only.
- `apps/host/src/ids.ts` (`seededIds`) is redundant: `core.newCommandId` (`core.ts:495-500`) already skips ids that exist in the ledger. It is a regex over serialized JSON that a reader must trust.

**A2-14. Test fixtures and probes ship in the production bundle.** `?fixture=1` adds the surface fixture domain to the switcher in any build (`apps/host/src/App.tsx:8`). `createFixtureDomain` is part of core's public index (`core/src/index.ts:12`). `window.__dc.state()` exposes the full state (this is by ruling (v)). All are intentional or harmless; listed so nobody is surprised.

### Licensing and assets (item 4): result

- **Quaternius GLB.** One bundled model, `packages/domain-film/assets/woman-casual.glb`, 586,108 bytes (cap 3 MB). `LICENSE-NOTE.md` records source URL, direct URL, license, verification date 2026-11-29, decision and swap path. I fetched the poly.pizza page and it reads "Public Domain (CC0)" with author Quaternius, matching the note. The note itself says the CC0 claim rests on poly.pizza's listing, not on quaternius.com. I parsed the GLB: glTF 2.0 from FBX2glTF, no `extensionsUsed`, no images, one embedded buffer, 11 clips including `Female_Walk` and `Female_Idle`, a `Shirt` material. So no Draco, meshopt or KTX decoder is needed. `useGLTF(url, false, false)` (`domain-film/src/stage/Scene.tsx:36`) disables the CDN decoders.
- **Dormant CDN string.** The production JS holds one literal `https://www.gstatic.com/draco/versioned/decoders/1.5.5/` (drei default). It is never requested here, and `infra/deploy/validate-site.mjs:109` reports it as a warning. Other URLs in the bundle are namespace URIs, error-page links and package metadata, not fetches.
- **Source tree.** No `http(s)://` fetch URL in `packages/*/src` or `apps/host` (only `xmlns` attributes). No `@font-face`, `@import` or CSS `url(` anywhere, so no fonts are bundled and there is nothing to license. No `fetch(`, `XMLHttpRequest` or `import()` from a URL.
- **AWS artwork.** Not bundled. `packages/domain-aws/assets/LICENSE-NOTE.md` lists sources, a quoted guideline scope, the decision (placeholders) and the swap path. `assets/official/` holds only a README. `render.test.ts:79` fails if an SVG, PNG, JPG or WebP appears there. All art is original, generated in code (`render/art.ts`, `render/svgArt.ts`, `domain-crew/src/art.ts`, `surface/src/art.tsx`). The inspector footer labels it "placeholder art".
- **Gap.** The 3 MB GLB cap is enforced only by the deploy validator, not by `pnpm test` or `pnpm build` (R-l row). Skeleton Crew portraits and other original SVGs have no licence note, which is acceptable for own work; `structure.md` asks for notes on "bundled third-party art" only.

### Other results for the six audit items

1. **Import rules.** `scripts/check-imports.mjs` enforces the matrix at `scripts/check-imports.mjs:14-33`: core imports no workspace package, React or Three, and (for non-test files) no DOM globals, `Date.now`, `new Date`, `Math.random`, `performance.now` or `crypto.randomUUID`; surface imports core only; film, aws, crew and timeline import core and surface only; host may import all; e2e imports none. It also checks `package.json` workspace deps, that `exports` expose only `"."`, and that no `@directorcraft/x/deep` import exists. It has its own test (`scripts/check-imports.test.mjs`). I confirmed with grep that `surface/src` and `core/src` contain no film, crew or AWS names outside `testing/` fixtures. Crew has an extra guard (`domain-crew/src/imports.test.ts:11-25`). Gap: `exports` is not checked for a file that exists (A2-7).
2. **Determinism.** Clean (see the greps above). Clock and ids are injected (`core.ts:43-45`, `core/src/clock.ts`); executors get `now` and `derive` from context; reducers are pure (`state.ts:96-180`). The core test at `dispatcher.test.ts:196-255` and the AWS test at `fleet.test.ts:253` (two runs give identical hashes) cover it.
3. **Single dispatcher, no alternate write path.** State changes happen only in `emit` (`core.ts:131`), reached from `dispatch`, `undo`, `ingest` and job responses. The window probe returns a JSON clone (`DirectorSurface.tsx:310`), and domain probes receive a `StateView`, never a dispatcher. Reducers and domain state are not deep-frozen at runtime; `readonly` on `StateView.state` is a type-level promise only, so an executor could mutate state in place (low risk: executors are in-repo code).
4. **Licensing.** See above.
5. **Dead code, scope, deps, bundle, escapes, test quality.** A2-5, A2-7, A2-8, A2-9, A2-12.
6. **Docs against reality.** A2-6.

## Not checked

- **Browser behaviour, e2e, visual acceptance, offline check and screenshots.** Not run, by instruction: A1 owns dev server, `vite preview` and Playwright. I read `e2e/*.spec.ts` only for sleeps, skips and imports. I did not judge whether the e2e assertions are strong.
- **`pnpm build`.** Not run (it rewrites `apps/host/dist`, which A1 may be serving). I inspected the existing `dist` (rebuilt 14:54 today) for size and URLs only.
- **`infra/` internals.** Not reviewed beyond file size, config and the README. I did not read the CDK stack, deploy or verify scripts line by line, and I made no AWS calls. I ran only its unit tests through `pnpm test`.
- **Live Kiro.** Cannot be verified here and is not claimed; the stub never calls out (`backend.ts:55-62`).
- **Quaternius site terms.** I could not check quaternius.com's own CC0 statement; I verified only the poly.pizza listing. The model name on the poly.pizza page was not in the fetched text, so I did not match it to the file name beyond the clip names and the note's source URL.
- **`domain-aws/src/render/*` drawing code and `domain-film/src/stage/*` R3F scenes.** Read only for imports, timers and URLs. Not reviewed for rendering correctness (needs a browser and GPU).
- **Accessibility, Firefox and Safari, real GPU, security testing beyond the greps above.**
- **Whether the traceability titles are exactly right.** I matched 126 of 133 mechanically; the remaining 7 I judged by reading.

Evidence files: `.crew/audit/a2-evidence/check-imports.txt`, `typecheck.txt`, `test.txt`, `probes/a2.probe.ts`, `probes/vitest.config.ts`, `probes/run.txt`.
