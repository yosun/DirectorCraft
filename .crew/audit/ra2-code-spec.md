# RA2: independent re-audit of code, rulings, journal compatibility, security and gate honesty

Auditor RA2 (report only). Committed HEAD `8e14022`, 2026-11-29. Nothing in the main tree was edited. All work ran in a clean `git archive HEAD` copy at `<repo>/.tmp/ra2-src` (installed with `pnpm install --frozen-lockfile --offline`, `TMPDIR` inside `.tmp/`). No dev server, `vite preview` or Playwright was started. No cloud call was made. File:line references are to that copy, which equals HEAD. Evidence is in `<repo>/.crew/audit/ra2-evidence/` (probes in `probes/`, mutation log `mutations.txt`, probe output `probe-results.txt`).

## 1. Verdict

No Critical and no High finding. The headline claims hold up under independent re-run: typecheck exit 0, 521 tests in 57 files pass three times in a row (also under CPU load), import rules hold (six hostile mutations all caught), all three golden journals really come from the old code, AWS golden still replays to the identical hash, capacity/undo/replay/dedup/authz invariants are guarded by tests that fail when I break the code (26 of 31 mutations killed; the 5 survivors are listed in section 6).

Five Medium findings remain, all in the persistence edge or in what the tests actually prove:

1. Two browser tabs overwrite each other's journal, and a stale tab resurrects a journal that another tab Reset (F-1).
2. Reset on a journal the app cannot read (newer version, or quarantined records) exports nothing and then deletes it (F-2).
3. A journal event that passes the schema but crashes a domain reducer makes the domain impossible to load, with only a Retry button (F-3).
4. Domain probes on `window.__dc` still return live state references: earlier finding A3-1 is only half fixed (F-4).
5. The Film golden-journal test does not prove "replays to the same state". Dee's start position changed twice since the golden was recorded and the test passes anyway (F-5).

Earlier Medium findings A2-2, A2-3 (store atomicity, quarantine, version) are fixed and well tested. A2-1 is deferred by R-u and unchanged. A3-2 is open (rated Low here, see F-9).

## 2. What I re-ran (quality.md 1, 2, 6, 14)

| Check | Command (in the clean copy) | Result |
| --- | --- | --- |
| 1 typecheck | `pnpm typecheck` | exit 0 (`evidence/typecheck.log`) |
| 2 unit and property | `pnpm test`, then `npx vitest run` twice more | 57 files, 521 tests passed, three runs (`test.log`, `test-rerun.txt`). Also passed with 6 busy loops running; the append-cost test showed 889 ms vs 90 ms (9.9x). |
| 6 import rules | `pnpm check:imports` | `import rules ok`. Mutations M14a-f (deep import into `core/src`, aws imports film, relative cross-package, core imports react, dynamic deep import, crew imports widget-timeline) were all caught. |
| no-driving | `pnpm check:no-driving` | ok on the real specs. Checker itself is weak, see section 6. |
| build | `pnpm build` | exit 0 (`build.log`) |
| 14 bundle | `pnpm check:bundle`, plus my own gzip -9 script `probes/bundle-independent.py` | Script: initial 124.5 kB, film route 396.0, timeline 126.8, crew 143.0, aws 154.2 kB (budget 500). Mine: 124.2 / 394.8 / 126.6 / 142.7 / 153.9. All JS 445 kB gzip. The 586 kB `woman-casual.glb` is not JS and is outside the budget. |
| journal load | `apps/host/src/journal-load.test.ts` (in the 521) | reload of 1,000 commands: film 169 ms, crew 100 ms, aws 344 ms (`.tmp/ra2-src/.tmp/journal-load.json`). I also measured what that test leaves out (`probes/load-extra.probe.test.ts`): `seededIds` 2 ms, first append after load 6 ms, whole load 119 ms for the 3.6 MB crew journal. No hidden cost. |

Not re-run: checks 3 (e2e on build), 4, 5 (as an e2e), 7, 8, 9, 10, 11, 12, 13, 15 (e2e part), 16 (e2e part), 17. See section 9.

## 3. Findings

Severity is my own. "Carry" means it was in `.crew/audit/SUMMARY.md`.

| # | Sev | Finding | Where | Evidence | Suggested fix |
| --- | --- | --- | --- | --- | --- |
| F-1 | Medium | **Concurrent tabs lose data.** Each tab's `createStorageStore` keeps its own cache and its own `written` envelope text, and nothing listens for `storage` events, locks, or reloads before append. Tab B's append rewrites the key from its own stale cache. Tab A's command is gone. If tab A did Reset first, tab B writes the whole old journal back, undoing the Reset. | `packages/core/src/store.ts:135-145` (appendBatch), `:150-155`; no `addEventListener('storage')`, `BroadcastChannel` or `navigator.locks` anywhere (grep) | `probe-results.txt` P1: after A wrote `a1` and B wrote `b1`, storage holds `["b1"]`. TABRESET: after Reset in A then a command in B, storage holds `["a1","b1"]`. Present before the incremental-append change too (the full rewrite used the same stale cache), so not a regression. | Before each write compare the stored text to `written`; on mismatch re-read, merge by `seq`, or refuse and show the banner. A `storage` event listener that marks the other tab read-only is the cheaper option. |
| F-2 | Medium | **Reset can destroy a journal it did not export.** `journalExport` exports `core.probe.journal()`, which is `store.load()`. For a journal from a newer version the store is `blocked` and loads `[]`, so the export has 0 events and the dialog says "0 commands". Reset then runs `clearDomainStorage`, which removes the journal key and the `:quarantine` key. Quarantined records are never in the export either. Latent today (`JOURNAL_VERSION` is 2 and nothing writes 3), real the first time a v3 build ships and a user opens a stale v2 tab. | `packages/surface/src/ResetDialog.tsx:5-9`, `apps/host/src/persist.ts:91-99`, `apps/host/src/App.tsx:85-91`, `packages/core/src/core.ts:560` | `probe-results.txt` P2: `journal()` visible to export = 0, health `failed` with the newer-version message, and the key is gone after the Reset removals. | Disable Reset (or export the raw stored text) while the store is `blocked`, and include quarantined raw records in the export. |
| F-3 | Medium | **One bad record can make a domain unloadable, with no in-app recovery.** `restore()` folds every stored event with no guard. The store only validates the event envelope (`JournalEventSchema`: `domain` payload is `z.unknown()`), so a record with a valid envelope and a payload the domain reducer cannot read passes. `createCore` then throws inside `loadCore`. The host shows "could not be loaded ... Your saved work is untouched" with a Retry button that can only fail the same way. Reset lives on the surface, which never mounts. R-o says a corrupt record is quarantined, but only schema-level corruption is. | `packages/core/src/core.ts:125-131` (no try/catch around `foldEvents`), `packages/core/src/schema/events.ts:38` (`payload: z.unknown()`), `apps/host/src/Loadable.tsx:34-42` | `probe-results.txt` C1: Crew `document-added`, `worker-added`, `assignments-added`, `result-recorded` with `payload: null` each throw `Cannot read properties of null`. P4: same with the fixture domain. Film and AWS reducers happened to tolerate my forged payloads (F2, A1), so it depends on the reducer. | Fold event by event; on a throw quarantine that record and continue (or load read-only). At minimum add "Start over" (remove this domain's keys, after offering the raw text) to the error screen. |
| F-4 | Medium (carry A3-1) | **`window.__dc` is read-only only for the built-in names.** `state()`, `groups()`, `queue()` etc. are deep-cloned now (`DirectorSurface.tsx:538-551`). Domain probes are passed through unchanged (`:553`). The film probe `shotCues` returns the live array from authored state. Pushing to it changes the authored hash without the dispatcher. | `packages/domain-film/src/register.tsx:18`, `packages/surface/src/DirectorSurface.tsx:553` | `probe-results.txt` F1: authored hash changed after mutating the probe result. Needs same-origin script access, so exposure is limited to injected script or an extension. | Clone every domain probe result in the surface wrapper (`structuredClone`), and `Object.freeze(probe)`. |
| F-5 | Medium | **The Film golden test does not prove what its name says, and the state it replays is no longer the old state.** Dee's (`perf-4`) start moved from (-8, 7) when the golden was recorded, to (-5, 3.5) in `e1fd66d`, to (-4, 3.5) at HEAD (`3270402`). Replaying the golden now gives full hash `1d991035947c4d` where the pre-S3 code gives `109af6ae31a1c1`. The only structural diffs are Dee's start, plus the additive `durationBy` and `performerSeq` (`film-state-old.json` vs `film-state-new.json`). The test passes because it checks only the cues of `perf-1..3`, `duration` and `performerIds`. A user whose journal has Dee unmoved, or a Dee move that was undone, now sees her elsewhere. Crew's golden has no stored hash either (old `0c2ab98816beea`, new `0b29d574bf0a43`, additive fields), and its test checks projections. Only AWS stores a hash and it matches (`0177e76ac47f2a`). | `packages/domain-film/src/shot.ts:66`, `packages/domain-film/src/model.test.ts:24-35`, `packages/domain-crew/src/crew.p1.test.ts:496-540` | Section 5. | Pin each golden's authored-state hash for the fields that must not change, or assert Dee's start in the test. State explicitly if moving Dee was intended. |
| F-6 | Low | **`core.dispatch` can throw for hostile entity ids.** The surface now guards with `Object.hasOwn` (`DirectorSurface.tsx:51`), but core still uses plain object lookups (`core.ts:138, 384, 389`, `state.ts:105`) and `resolveArgs` runs outside the try block (`core.ts:347`). Film `move` with `entityIds: ['constructor']` throws `performer has no cues` instead of rejecting. Core, AWS and Crew reject cleanly with no state change. Crew's reason text reads "undefined is not a worker". A3-3 is half fixed. | `packages/core/src/core.ts:347, 384`, film `resolveArgs` at `film.ts:223-227` | `probe-results.txt` F3, P5, A5, C4. | `Object.hasOwn` in core lookups; wrap `resolveArgs` in the same try as `execute`. |
| F-7 | Low | Film `Object.hasOwn` pruning sites are untested: replacing the check with `in` at `panels.tsx:180`, `panels.tsx:225`, `stage/Scene.tsx:174` leaves all 521 tests green (`stage/Stage.tsx:276` not mutated). The surface site is tested and killed (M10). | `packages/domain-film/src/panels.tsx:180,225`, `stage/Scene.tsx:174`, `stage/Stage.tsx:276` | `mutations.txt` M11, M11b, M11c. | One unit test with a selection containing `constructor`. |
| F-8 | Low | Storage banner and rejection text mislead for a blocked journal: "Free browser storage, then reload" and "storage is full or unavailable" appear for a newer-version journal. | `apps/host/src/StorageBanner.tsx:28`, `packages/core/src/core.ts:66` | Code read. | Use `health.message` alone when the store reports `blocked`. |
| F-9 | Low (carry A3-2, was Medium) | The journal is not authenticated: a forged `entity.created` replays with 0 commands in the ledger. I downgrade it because there is no journal import path (grep: no file or paste import; the only file input is Crew documents, `documents.tsx:99`). Writing localStorage already needs same-origin script. | `packages/core/src/store.ts:123-128`, `core.ts:125-131` | `probe-results.txt` A2: forged bucket present, 0 accepted commands. | Check that every effect event has an accepted `cause` and that `seq` is contiguous on restore. Only matters if journals ever become importable. |
| F-10 | Low (carry A3-5) | `?fixture=1` still adds the test domain in production builds. | `apps/host/src/App.tsx:13-14` | Code read. | Gate on a build flag. |
| F-11 | Low (carry A2-4) | AWS profile name and account ID are committed in `infra/hosting.config.json:4-5` (`<profile>`, account ending 2750). `infra/` is unchanged since `34fa0f5` (`git log 34fa0f5..HEAD -- infra` is empty), so it needs no new review, but the exposure stays. TLS floor and deploy role remain owner items (R-u). | `infra/hosting.config.json:4-5` | Code read. | Move to env or a gitignored file. |
| F-12 | Low | Crew document import reads the whole file into memory before the 20 KB check (`await f.text()`), so a huge file freezes the tab. The 20 KB limit is enforced by the command schema in bytes (20480 accepted, 20481 and 6,827 three-byte characters rejected, `probe-results.txt` C2). | `packages/domain-crew/src/documents.tsx:55` | Code read. | Check `f.size` first. |
| F-13 | Low | `openCapacityJob` orders by `localeCompare` (host-locale dependent), at `domain-aws/src/state.ts:65`. Moot while only one capacity job can be open (R-p) and tested (M12 killed). | `packages/domain-aws/src/state.ts:65` | Code read. | `numeric: true` or compare by seq. |
| F-14 | Low (carry A1-4, A2-11, A2-12) | Minimal-host unit test imports `./index`, not the package name (`host.test.ts:8`). Default session grants `['*']` and `create/edit/delete-*` declare no `requires`, so the UI cannot show a denied actor. `passWithNoTests: true` in `vitest.config.ts:4,18,19`. | as listed | Code read. | As in SUMMARY.md. |
| F-15 | Info | A2-1 (per-job observation order) is unchanged and deferred by R-u. Crew `run-queue` takes `seq: base + 1 + i` from the ledger at issue time (`capabilities.ts:316`) and AWS provisioning takes `nextProvisionSeq` at issue time (`capabilities.ts:23,159`). Correct with the synchronous simulator, wrong for overlapping async jobs. | as listed | Code read. | Per R-u. |
| F-16 | Info | Not defects: no `fetch`, `XMLHttpRequest`, `WebSocket` or `sendBeacon` in any source file; Live Kiro backend only returns `unavailable` (`domain-crew/src/backend.ts:56-62`); the built JS contains no cross-origin URL other than namespace and error-doc strings (no `gstatic`); `@axe-core/playwright` is a `devDependency` of `e2e/package.json:17` and appears in no bundle; `pnpm audit` and `pnpm audit --prod` report no known vulnerabilities (`pnpm-audit.txt`); no key-shaped strings in the tree. | | | |

## 4. Rulings R-a..R-u and INV-001..016

"Verified" means I read the code and either ran a test that fails when I break it (mutation id in brackets) or ran my own probe.

| Item | Result | Evidence |
| --- | --- | --- |
| Determinism (tech.md) | Verified | `nondeterminism-grep.txt`: no `Date.now`, `Math.random`, `new Date(` in any reducer, executor, replay or core file. The clock is injected (`App.tsx:42`). `performance.now` and `requestAnimationFrame` are only in the AWS renderer (`AwsIsoView.tsx:605`, `engine.ts:25`); `setInterval` only in the UI auto-advance (`aws/panels.tsx:26`) and the storage banner. All entity, job and cue ids come from `derive` (`${commandId}:${suffix}`, `core.ts:405`). One `localeCompare` (F-13). |
| R-g / INV-004, 011, 013: rejected commands change nothing | Verified | Property test `dispatcher.test.ts:135`, and per-domain rejection assertions. Mutation M20 (an `ineligible` rejection also touches an entity) killed by 13 tests across core, aws, crew. Probes: constructor/`__proto__` ids rejected with the authored hash unchanged in core, AWS, Crew (F-6 exception: film throws). Id reuse with a different payload gives `payload_mismatch`. |
| INV-012, R-k: observations once by (source, eventId), stale seq journaled not projected | Verified | M19 (dedup removed) killed by 6 tests. Authz: `capacity.test.ts:198-199` (`unauthorized` for scale-in and terminate, hash unchanged, zero adapter calls). |
| INV-014: replay/reload/scrub submit zero jobs and zero adapter calls | Verified, with a blind spot | Independent adapter spy `mkAws` (`domain-aws/src/testkit.ts:6-12`) used for every AWS job-producing capability: reinforce, scale-in, terminate (`capacity.test.ts:206-230`), create/edit/delete bucket and RDS (`resources.test.ts:98-113, 219-243`), advance (`fleet.test.ts:231`). Crew `run-queue` (`crew.p1.test.ts:488-562`). Film has no jobs. Mutation M6a (restore re-submits in a microtask) killed. **Blind spot:** M6 (restore re-submits through `setTimeout(0)`) survived all 521 tests, because the AWS and film reload tests read the counters synchronously and never wait a task. |
| R-a, R-p: capacity commands write no observed state; one open job; min 1, max 4 | Verified | `reinforce.execute` returns only a job (`capabilities.ts:65`). Probe A3: the events caused by Reinforce are `command.accepted, job.submitted, job.updated`, no `domain` event. M8 (Reinforce also writes observed desired) killed by 8 tests. M9 (terminate below 1) and M12 (second open job) killed. Property test over random capacity sequences (`capacity.test.ts:236+`). |
| R-p: "N of T ready" only when T are in service | Verified | `objectiveLabel` (`state.ts:114-117`). M1 (`>=` instead of `===`) killed by `capacity.test.ts` and, separately, by `apps/host/src/spec-text.test.tsx` (M1b). |
| R-j, R-s: S3 on the shore, RDS in a private subnet, names, duplicates, delete frees the name, replay never deletes twice | Verified | `s3.ts:40-55`, `rds.ts:59-72`; probe A4: duplicate name rejected, delete then re-create with the same name accepted, a second delete of the same entity rejected `ineligible`, replay hash equal with zero new adapter calls. M7 (delete projector keeps the entity) killed by 3 tests. Bucket has no subnet edge (`observations.ts:142`). Known: names accept `xn--` and `-s3alias` (commented shortcut, `s3.ts:9`). |
| R-h, R-n: undo is a compensating event; Ctrl+Z never skips an irreversible command; redo uses a fresh id; undo/redo/undo same hash | Verified | `core.ts:517-553`; `surface/src/history.ts:22-35`. M15 (redo drops the target) and M16 (undo skips past an irreversible command) both killed by `undo.test.tsx`. Film probe F4: undo returns the authored hash to the pre-command value. Film undo is refused when a later command edited the same performer (`film.ts:176-186`), a documented limit. |
| R-q: ids never reused, removal restores entity and cues | Verified | F4: after add, undo, add again, the second performer is `ap2:performer`. `performerSeq` and Crew `workerSeq` are monotonic. `core.newCommandId` skips used ids (`core.ts:580-585`). M17 (host `seededIds` restarts at 1) survives because the core skip loop already guarantees uniqueness; the seeding is redundant, not a bug. |
| R-q / R-r: `Object.hasOwn` pruning | Partial | Surface tested (M10 killed). Film sites untested (F-7). Core lookups not own-property (F-6). |
| R-r: 20 KB user documents, detail line, numeric worker order, cancel is not effective | Verified | Probe C2 (bytes, not characters). M13 (cancelled counts as effective) killed. `orderWorkers` (`workers.ts:19-22`) sorts by creation number, because core sorts `entityIds` as strings (`core.ts:315`). |
| R-m: Reset is a new session | Verified in code, e2e not run | `App.tsx:85-91` awaits `settled()` before clearing. Data-loss edge in F-2. |
| R-o: journal compatibility | Mostly | Section 5. |
| R-t, R-u | Verified | "Clear finished" is view state (surface); "Start new round" is `start-new-round` (`capabilities.ts:325`). A2-1 not built, per R-u (F-15). |
| INV-001, 002, 005, 006, 008, 010 | Verified by import check and reading | `check:imports` plus 6 mutations. One dispatcher: `core.dispatch`; `ingest` and `undo` are the only other writers and both journal. New hooks `describe`, `irreversible`, `card` are plain optional fields on `CapabilityRegistration` (`registry/types.ts:119-126`) with no domain names. Surface applies them through `commandLabel` inside try/catch (`logic.ts:26-35`). |
| INV-003, 007, 009, 015, 016 | Not independently proven | Need a browser (shot time capture is in the payload, `core.ts:360`; theme continuity and widget behaviour are e2e). |

## 5. Journal compatibility (R-o)

**Golden fixtures come from the old code.** I did not rely on the commit messages. For each golden I checked out the commit before the change into `.tmp`, installed it, and re-drove the golden's recorded commands (accepted, rejected from the canonical payload, undone) through a fresh core built from the old code. Script: `probes/regen-golden.test.ts`. Results (`regen-*-oldcode.json`):

| Golden | Old code used | Result |
| --- | --- | --- |
| `packages/domain-aws/src/fixtures/journal-v1.golden.json` | `88f23ec` (parent of `8030493`) | 36 of 36 events identical (ignoring `at`). Old and new code both replay to full hash `0177e76ac47f2a`, which is the stored hash. |
| `packages/domain-crew/src/fixtures/journal-v1.golden.json` | `8030493` (parent of `9cf9646`) | 39 of 39 identical. |
| `packages/domain-film/src/fixtures/golden-journal-v1.json` | `8c1cb17` (parent of `e1fd66d`) | 12 of 12 identical. Against `e1fd66d` itself it differs at seq 9, which shows the golden was recorded before the film change. |
| `packages/core/src/testing/journal-v1.fixture.json` | `cb43ad1` (parent of `6dbd603`) | 13 of 13 identical, hash `058026a7579d1c` matches. |

So the fixtures are genuine. What they prove is limited by F-5 for Film and Crew.

**Versioning, quarantine, atomic batch.** `JOURNAL_VERSION` 2; a bare array is v1 and loads (`store.ts:42, 105`). A corrupt record is moved to `<key>:quarantine` and the rest load (`:121-129`); if the quarantine copy cannot be saved the store refuses writes (`:86-91`). Tests: `store.test.ts` (atomic batch with one `appendBatch`, quota failure with rollback, v1 upgrade on first write, newer-version read-only with the stored text untouched, corrupt middle record in v1 and v2, property over any corrupted subset, seq unique after a gap). M5 (no rollback on store failure) killed by 5 tests; M18 (seq after a gap uses `length`) killed. My probe P3 (quota error mid-append, then success, then reload) passed with equal hashes.

**Incremental append.** The stored text equals a full re-serialisation byte for byte (`store.test.ts` S8 test compares the two stores' text; M4b, reverting to full rewrite, is killed by the relative timing assertion). The first write after a load serialises the whole cache once (`store.ts:139-140`), measured at 6 ms for 3.6 MB. Not covered: concurrent tabs (F-1), newer-version Reset (F-2), reducer-crashing records (F-3).

## 6. Gate honesty

### Mutations run (private copy, reverted with `git checkout` after each; log in `mutations.txt`)

| Id | Break | Outcome |
| --- | --- | --- |
| M1, M1b | "N of T ready" shown when in service >= T | killed (aws and host spec-text) |
| M3a, M3b, M3c | no-driving: drop `dispatch` verb, drop localStorage rule, drop `getByTestId` rule | all killed by `scripts/check-no-driving.test.mjs` |
| M4a | journal load made 1.3 s slower | killed (3 tests in `journal-load.test.ts`) |
| M4b | incremental append reverted to full rewrite | killed (`store.test.ts` timing test) |
| M5 | no rollback when the store throws | killed (5 tests) |
| M6a / M6 | restore re-submits jobs via microtask / via `setTimeout(0)` | killed / **survived** |
| M7 | delete projector keeps the entity | killed |
| M8 | Reinforce writes observed desired | killed |
| M9, M12 | terminate below 1; second open capacity job | killed |
| M10 | surface `Object.hasOwn` replaced by `in` | killed |
| M11, M11b, M11c | film panels/scene `Object.hasOwn` replaced by `in` (3 sites) | **all survived** |
| M13 | cancelled assignment counts as effective | killed |
| M14a-f | six forbidden imports | all killed by `check:imports` |
| M15, M16 | redo drops target; undo skips past an irreversible command | killed |
| M17 | `seededIds` restarts at 1 | survived (redundant defence, see section 4) |
| M18 | seq after gap | killed |
| M19 | observation dedup removed | killed |
| M20 | rejection also changes authored state | killed |

### Weak or vacuous tests

1. **`scripts/check-no-driving.mjs` is bypassable.** I ran 17 adversarial snippets through `checkSource` (`probes/nodriving-adversarial.mjs`, output `nodriving-adversarial.txt`). Missed: bracket access `window['__dc']['dispatch']`, an alias (`const d = window.__dc; d.dispatch()`), an alias across two `evaluate` calls, mutation of a probe result, a multi-line `read(page, (p) => { p.dispatch() })` body (only the first line, 240 characters, is scanned: `check-no-driving.mjs:79-83`), `read(page, function(p){...})`, `Storage.prototype.setItem.call`, `page.dispatchEvent(...)` and `locator.dispatchEvent(...)` outside `evaluate` (the `dispatchEvent` rule only applies inside evaluate bodies), and any driving code in an imported helper (`user-helpers.ts`, `aws-helpers.ts` are not scanned; only `task-*.spec.ts`, `first-run.spec.ts`, `keyboard-walk.spec.ts` are). The real specs are clean: I read every `evaluate`/`addInitScript` in them, and they are reads, a `window.print` stub, and `navigator.clipboard.readText`. The file header admits "a text heuristic, not an AST". production-bar section 2 says "a check script fails" a driving spec, which is stronger than what it does. Low to Medium.
2. **`disabledButtonsWithoutReason` (`e2e/user-helpers.ts:67-80`) accepts a disabled button that gives no reason** whenever its nearest `div`/`li`/`section` contains more than 12 other characters. Demonstrated in jsdom with a disabled "Reinforce" button next to unrelated text: it reports nothing (`probes/disabled-heuristic.mjs`, `disabled-heuristic.txt`). X3 ("disabled means explained") is therefore only weakly gated by the first-run spec that uses it.
3. **Film golden replay test** (`model.test.ts:24-35`): passes although Dee's start changed (F-5). Crew golden test: no hash, projections only.
4. **Reload tests read adapter counters synchronously**: a `setTimeout`-deferred resubmit passes (M6).
5. **Film `Object.hasOwn` sites** (M11, M11b, M11c).
6. **`viewport.spec.ts` `clippedCardText` (lines 52-72)** has no assertion that any card exists, so an empty Commands panel passes; it checks the default state only (no selection, no open form, no queue rows); the overlap check covers interactive controls only, not text blocks. Static read, not run.
7. **`keyboard-walk.spec.ts` `tabTo` (lines 24-31)** proves a control is reachable within 160 Tab presses. It does not check focus order or trapped focus, so a control that takes 150 presses passes. It is otherwise real keyboard input (no `.focus()`, no click). Static read, not run.
8. **`journal-load.test.ts`** times a reload of a journal that the same code wrote a moment earlier, in node/jsdom (so R-o old-format loading at that size is not covered), and not React mount. The parts it skips cost little (section 2). M4a shows it does fail when the load slows down.
9. **`passWithNoTests: true`** at `vitest.config.ts:4,18,19`: a misconfigured project root would pass silently.
10. **Perf spec** (`e2e/perf.spec.ts`): the 60 fps budget is asserted on the default headless CPU raster; the suite's own SwiftShader flags give about 18 fps and are "recorded, not asserted" (stated in the file's comment). First interaction is measured on a local preview with no network.

## 7. Security (item 4)

| Topic | Result |
| --- | --- |
| A3-1 probe refs | Half fixed, F-4. |
| A3-2 unauthenticated journal | Open, F-9. No import path exists, so there is no "imported journal" injection route; the Reset export is write-only (a download). |
| 20 KB document, report, print | React renders documents and report entries as text (`<pre>`, `<code>`, `<span>`). The only `document.write` is the print window, fed by `reportPrintHtml`, which escapes `& < > "` for every line and the title (`report.ts:78-103`). Probe C3 with `<script>`, `<img onerror>`, `</title><svg onload>` in document title, text and worker name: no unescaped markup in the page. Saved `.md` is plain text. |
| `dangerouslySetInnerHTML` | One use, `surface/src/art.tsx:82`, for archetype art strings authored in bundled domain code; none contains user text (bucket and RDS names are restricted by their own rules, crew art is static `domain-crew/src/art.ts`). `svgArt.ts:27` escapes `&` and `<` but not `"`; not exploitable today. |
| Dependencies | `pnpm audit` and `--prod`: no known vulnerabilities. `@axe-core/playwright` dev-only (`e2e/package.json:17`), absent from the build. |
| Secrets | No key-shaped strings (the only matches are the deploy validator's own patterns and its tests). Account ID and profile in `infra/hosting.config.json` (F-11). |
| Network | No `fetch`/XHR/WebSocket in source. Live Kiro adapter returns `unavailable` without calling out. Built JS has no third-party hosts. |
| CSP | Set only by the CloudFront response-headers policy in `infra/hosting.config.json:16`; `apps/host/index.html` has no meta CSP. The policy allows `style-src 'unsafe-inline'`, no inline script. Not re-checked live (no cloud call). |
| Hostile ids | Core, AWS, Crew reject `constructor`, `__proto__`, `toString` and use them as command ids without state change; film throws (F-6). |

## 8. Import rules and scope (item 5)

`check:imports` passes and detects all six injected violations. Package `exports` maps expose `.` only (`check-imports.mjs:72-74`). The `describe`, `irreversible` and `card` hooks live in `core/src/registry/types.ts:115-126` and are domain-agnostic. Asset licences: `git diff 34fa0f5 HEAD` shows no change to `packages/domain-aws/assets/*`, `packages/domain-film/assets/*` or any `LICENSE-NOTE.md`. `infra/` has no commit since `34fa0f5`. `e2e/package.json` gained one devDependency (`@axe-core/playwright`) and the lockfile matches. `apps/host/e2e-s6a/` and two `playwright.s6a*.config.ts` files exist inside `apps/host`, wired only to an `e2e:s6a` script (`apps/host/package.json:15`) and `tsconfig` include; I did not review them.

## 9. quality.md checks 1-17

| # | Check | Status |
| --- | --- | --- |
| 1 | typecheck | **Re-run, pass** |
| 2 | `pnpm test` | **Re-run, pass**: 521 tests, 3 runs |
| 3 | build, and Playwright against the build | Build **re-run, pass**. Playwright **NOT RUN** (RA1 owns servers). |
| 4 | e2e, all domain flows | NOT RUN (browser) |
| 5 | minimal-host test | Part of the 521, passes. Imports `./index` (F-14). |
| 6 | import-rule check | **Re-run, pass**, plus 6 mutations |
| 7 | offline, zero cross-origin | NOT RUN. Static support only: no network calls in source, no third-party host in the built JS. |
| 8 | RTS visual acceptance | NOT RUN (needs a person and a browser) |
| 9 | user-task e2e, real input | NOT RUN. The checker that guards it is weak (section 6). |
| 10 | first-run gate | NOT RUN |
| 11 | viewport matrix | NOT RUN (static read only, section 6) |
| 12 | axe, both themes | NOT RUN |
| 13 | keyboard-only walk | NOT RUN (static read only) |
| 14 | performance budget | Bundle numbers **re-run and independently recomputed, pass**. Journal load **re-run in jsdom, pass**. First interaction and 60 fps NOT RUN (preview server). |
| 15 | journal compatibility | Unit part **re-run**, goldens verified against old code. e2e corrupt-store part NOT RUN. Gaps F-1, F-2, F-3, F-5. |
| 16 | spec-text parity | Unit parity **re-run and mutation-checked** (M1, M1b). e2e text NOT RUN. |
| 17 | manual UX acceptance by another person | NOT RUN, and nobody has done it |

## 10. Unrun or BLOCKED, by name

- Playwright, dev server, `vite preview`: not started, by instruction. Every e2e-dependent item above (3, 4, 7-13, e2e parts of 15 and 16, first interaction and fps in 14) is unrun. Mutations M-viewport, M-keyboard-walk and M-first-run were therefore only reviewed by reading, not run.
- Cloud: no call made. The live CSP, TLS floor, headers and deploy role (A3-H1..H7) were not re-checked.
- Real GPU, Firefox, Safari: not available to me.
- Concurrent-tab and Reset behaviour were shown with two cores on one in-memory `Storage` double, not two real tabs. The code path is the same (`createStorageStore` per core), but I did not observe it in a browser.
- `infra/` internals not read (unchanged since `34fa0f5`).

Not checked and a risk: INV-003/007/009/015/016 and the visible-text rulings (R-m dialog text, X1-X10) depend on the e2e suite, which I could not run; I only confirmed that the unit-level halves pass.
