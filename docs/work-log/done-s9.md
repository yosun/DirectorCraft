# S9 done: RA2 re-audit fixes (F-1..F-8, F-10, F-12)

Base: `8e14022`. Commits (by path, in steps): `8fb3ba3` + `8976a22` core, `589a346` surface, `e4a7679` host + playwright config, `54a0829` film/crew, `594161a` M6 tests.
Every new test below was run against the old code first (core and surface by restoring the old source files, film by mutation) and failed there, then passed after.

## Findings

| # | Status | What changed | Test |
| --- | --- | --- | --- |
| F-1 two tabs | Fixed (refuse, not merge) | `store.ts`: before each write the stored text is compared with the text this store last read or wrote. On mismatch (another tab appended, or Reset removed the key) the store goes read-only (`blocked`), the command is rejected `storage_failed` with "changed in another browser tab ... Reload this tab", the stored journal is untouched. | `packages/core/src/s9.test.ts` F-1 (two stores over one shared storage; stale append; Reset in A then write in B; sole writer unaffected) |
| F-2 Reset deletes unexported text | Fixed | `ResetDialog`: if the store is read-only, has set-aside records or skipped events, Reset stays disabled (with an on-screen reason) until the export has been made; the export then carries `raw: {journal, quarantine}`, the exact stored text, via a new `rawStored` prop that the host fills from localStorage. Without `rawStored` Reset stays unavailable and says why. | `packages/surface/src/s9.test.tsx` F-2 (3 tests) |
| F-3 reducer throws on restore | Fixed | `core.ts restore()` folds per event; an event whose domain reducer throws is skipped and counted (`storageHealth().skipped`), the journal still holds it, loading continues. Banner says "N saved records could not be applied and were skipped". Host load-error screen has "Export saved data" and "Start over" (locked until exported). | `core/src/s9.test.ts` F-3; `apps/host/src/s9.test.tsx` (Start over, banner) |
| F-4 probe refs | Fixed | Domain probe results are cloned (`structuredClone`, JSON fallback) and `window.__dc` is `Object.freeze`d. | `surface/src/s9.test.tsx` F-4 (authored hash unchanged after mutating a result; frozen object) |
| F-5 Film/Crew goldens | Fixed for moved/undone Dee; one case not preservable (below) | Film reducer: the first edit of a seed performer records, as undo history, the start the event carries (cue 0), not today's seed. The pre-S3 golden (Dee moved from (-8, 7) then undone) replays to the old state again, field for field. New `fixtures/golden-state-v1.json` is the old code's state (history, lastEditBy, cues, length, performers) and the test asserts equality, plus Dee's start explicitly. Crew: golden pinned to authored `1648646dfbcc55` / full `0b29d574bf0a43` (old code: `17bf32526be20d` / `0c2ab98816beea`; RA2 found additive fields only). | `domain-film/src/s9.test.tsx` F-5, `domain-crew/src/s9.test.ts` F-5 |
| F-6 hostile ids | Fixed | `own()` (Object.hasOwn) for every entity/job/ledger/edge lookup in `core.ts` and `state.ts`; `resolveArgs` runs inside a try (unknown entity falls through to "unknown entity", other throws become `invalid_args`). Crew now says `unknown entity "constructor"`, not "undefined is not a worker". | `core/src/s9.test.ts` F-6 (4 ids x 2 capabilities, throwing resolveArgs, hostile command ids), `domain-crew/src/s9.test.ts` F-6 |
| F-7 Film hasOwn sites | Fixed | One helper `cuedIds()` in `shot.ts` used at all four sites (panels x2, Scene, Stage). Test fails (3 tests) if `in` replaces `Object.hasOwn` in it. | `domain-film/src/s9.test.tsx` F-7 (helper, Waypoints panel, CuePicker) |
| F-8 blocked-journal text | Fixed | `StorageHealth.readOnly`; health message prefers the store's own text; `storage_failed` rejection says `Could not save: <store text>` for a blocked store; banner no longer says "Free browser storage" for it. | `core/src/s9.test.ts` F-8, `host/src/s9.test.tsx` |
| F-10 `?fixture=1` | Fixed | Only when `import.meta.env.DEV` or `VITE_DC_FIXTURE=1`. `playwright.config.ts` builds the e2e prod bundle with `VITE_DC_FIXTURE=1`. Checked: `pnpm build` output has no "Fixture timeline"/fixture domain strings; the flagged build has them. Specs that use it: a11y, surface, surface-usability, surface-session, viewport. | bundle grep; surface.spec on dev (16 pass) and on flagged build |
| F-12 import size | Fixed | `readImportFile()` checks `f.size` against 20 KB before `f.text()`. | `domain-crew/src/s9.test.ts` F-12 |
| Section 6 survivors | M6, M11, M11b, M11c killed; M17 not | M6: reload/replay tests now wait a macrotask and `settled()` (core and AWS); re-ran the mutation (restore resubmits via setTimeout): both new tests fail. M11/M11b/M11c: F-7 test. M17 (`seededIds` restarts at 1) left: RA2 found it a redundant defence (core skips used ids), so no test can distinguish it. | |

## Plain statements
- **Dee (F-5):** the seed moved twice, so an old journal in which Dee was never moved still shows her at the current seed (-4, 3.5), not (-8, 7). Journals carry no seed version and an unmoved performer leaves no event, so that case cannot be told from a new journal. Authored data is unaffected: any Move or Place of Dee carries her start in the event, and now undo history agrees. No test was weakened; the old Film golden test is unchanged and a stricter one was added.
- **F-1** refuses instead of merging by seq (a merge would run reducers over events this tab never saw). Tested with two stores over one in-memory storage double, not two real browser tabs.
- **F-3** keeps a skipped event in the journal and does not copy it to the `:quarantine` key. It is reported through the banner and the Reset export carries the raw journal text.
- Each append now does one extra `storage.getItem` (an O(size) copy in a real browser, same order as the `setItem` already done). The 1,000-command append test still passes (incremental 97 ms vs full rewrite 802 ms in the run).

## Checks (this session, `TMPDIR=$PWD/.tmp`, `df -h` first: 21 Gi free, 100%)
- PASS `pnpm typecheck` (exit 0)
- PASS `pnpm test` (runs check:imports "import rules ok" and check:no-driving "ok" first): 62 files, 560 tests (RA2 baseline 57 files, 521 tests)
- PASS `pnpm build` (exit 0, `apps/host/dist`, log `.tmp/s9-build.log`)
- PASS e2e build with fixture flag: `cd apps/host && VITE_DC_FIXTURE=1 npx vite build --outDir ../../.tmp/s9-dist` (exit 0)
- PASS e2e on my own preview, port 4991, dist `.tmp/s9-dist`: `BASE_URL=http://localhost:4991 PROD=1 npx playwright test -c playwright.config.ts journal-recovery task-crew surface-session first-run surface.spec surface-usability`: 54 passed
- PASS e2e on dev, port 4992 (`vite --bypass-lock`): `BASE_URL=http://localhost:4992 npx playwright test -c playwright.config.ts surface.spec surface-session`: 16 passed
- Servers on 4991 and 4992 stopped (my pids only). Nothing under `.tmp/ra1-*` or port 4981 touched.

## Not run
- Full `pnpm e2e` / `e2e:prod` suites, a11y, viewport, perf, keyboard-walk, first-run on dev. `a11y` and `viewport` use `?fixture=1` and so depend on the e2e build flag, but were not run here.
- No real two-tab browser test for F-1; no e2e for the new Start over screen, the locked Reset or the new banner texts (unit tests only).
- Not addressed (not in the request): F-9, F-11, F-13, F-14, the weak no-driving checker, `disabledButtonsWithoutReason`.
- `docs/work-log/surface-requests.md` was already modified before this work and was not committed by me.
- Risk: the stale-tab guard also refuses when something outside the app edits the journal key between two commands in the same tab (for example a test that rewrites localStorage mid-session); the specs run here did not hit it.
