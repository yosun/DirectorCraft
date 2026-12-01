# Workstream F (CrewCraft) done report

Commits (own paths only): `4fc39dd`, `eaf25b9`, `dfb5ba8`. Paths: `packages/domain-crew/**`, `e2e/crew.spec.ts`.

## Shipped

- Domain model: workers W1..W3 plus decoy W4 (stable ids), one `report-objective` entity, distinct `work-objective` target type, four fixture documents D1-D4 each with one unique `Key fact:` line (R-f). `supply-documents` command loads them.
- Capabilities (single dispatcher): `assign-documents` (R-e: worker list sorted by core, expands at issue time into ids `<cmd>:assignment:<worker>`, documents default D1..Dn, no jobs), `reassign-assignment` (R-d: new command id, source "Operator edit", original stays `superseded`, effective assignments are a projection, undoable by compensating event before Run queue), `run-queue` (requires grant `crew:run`; one job per effective runnable assignment; superseded D2 gets none; a failed/unresolved job can be retried). Group ineligibility rejected with reason before effects.
- Execution: `ExecutionBackend` interface; `createLocalSimulator` (returns the `Key fact:` line verbatim, no LLM, delivered as `crew.result` adapter observations keyed `(crew-sim, <jobId>:result)` with seq from the ledger so reload never reuses a seq); `createFakeBackend` (contract tests, records calls); `createLiveKiroBackend` (returns `unavailable`, never calls out, no gateway API invented; job becomes `unresolved` with reason; label `Live Kiro: not verified`). `resultLabel` yields `Live Kiro` only for a live-kiro backend that returns an identity; fake backends never do.
- Report: `buildReport` / `reportEntries` (Markdown, effective assignments only, verbatim detail, source label), shown in the Report panel and the inspector panel.
- React (via the surface contract only): `CrewMap` top-down SVG renderer (original art, theme CSS variables only, selection rings, armed-target ring, hit-testing/box select/pick contract bound to the live size), canvas minimap, panels Documents / Work queue / Report / Crew details (inspector slot), command shortcuts ("assign group 1 to report", "replace W2 with D4", "supply documents", "run queue"), read-only probes `crewAssignments`, `crewJobs`, `crewReport`. Registered in `registerCrew(options?)`.

## Commands and results (this session)

| Command | Result |
| --- | --- |
| `npx vitest run --project domain-crew` | 4 files, 29 tests passed (crew.test.ts 21, map.test.ts 5, imports.test.ts 2, barehost.test.tsx 1; the barehost file counts 1 test) |
| `pnpm typecheck` (workspace) | exit 0 |
| `pnpm test` (earlier run, whole repo) | 14 files, 138 tests passed (import-rule check ok) |
| `node scripts/check-imports.mjs` | `import rules ok` |
| `pnpm build` | exit 0 (`vite build` ok) |
| `cd e2e && npx playwright test -c ../playwright.config.ts crew.spec.ts` (dev server) | 4 passed |
| same spec against the production build (`vite preview`, via a temp config `.tmp/pw-crew-prod.config.ts`) | 4 passed |

e2e coverage: box-select W1..W3 (decoy W4 excluded), Ctrl+1 / `1` recall, supply documents, right-click objective queues W1/D1 W2/D2 W3/D3 with 0 jobs and 0 adapter calls, replace W2 with D4 ("Operator edit"), Run queue = 3 jobs (W1/D1, W2/D4, W3/D3, none for D2), report/inspector details, D2 token absent, reload restores with 0 new jobs/commands/adapter calls, zero cross-origin requests, typed shortcut equals click path, Live Kiro unavailable path (unresolved, "Live Kiro: not verified") then local run finishes, ineligible group rejection.

Unit coverage: assignment expansion + deterministic ids, reassign as new edit/superseded/effective projection/undo before run (not after), Run queue job count 3 and none for D2, replay/reload zero jobs and zero backend calls, report contents (W1/D1, W2/D4, W3/D3 present, D2 absent), unauthorized actor rejected before backend call, same id same payload idempotent, different payload rejected, fake backend never gives Live Kiro label, denied/unsupported -> failed job, cross-type target rejected, import-graph assertion and a bare-host mount through `DirectorSurface` with only the crew registration (no timeline, no host).

## Adapter status (exact)

- Local simulator: working, verified by tests above.
- Live Kiro: **not verified**. The adapter returns `unavailable` without calling out; jobs end `unresolved`. Status text in the UI: "Live Kiro: not verified". No gateway API was invented or read from the upstream PR. Fake backend serves contract tests only.

## BLOCKED / not run / risks

- Nothing BLOCKED. `df -h .` showed 50Gi free (volume 100% full by percentage); no ENOSPC occurred.
- Production-build e2e used a temporary Playwright config under `.tmp/` because `playwright.config.ts` (owner C) only starts `pnpm dev`; the config is not committed.
- Not tested: theme switch continuity for crew (H/D), Playwright on a non-Chromium browser.
- Risk: the host's `createCounterIds` restarts at `cmd-1` after reload while the journal persists in localStorage, so a new command after a reload can collide with a recorded id (same id, different payload is rejected). My reload e2e only checks restore. Owner: C/host.
- Risk: the surface's "last result" line shows `requested` for Run queue (outcome at dispatch time); the queue panel and probes show the settled state.
- Shortcut: seq for observations is `lastSeq + 1 + i` read at issue time, which assumes the simulator answers before the next Run queue (it does; async backends could race).
