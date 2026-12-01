---
inclusion: always
---

# Quality

## Definition of done (per task)

A `tasks.md` item is checked only when its named proof (unit, prop or pw) exists, runs and passes, or it is marked `[~] BLOCKED: <exact reason>`. A passing claim without a run is not done. Production-bar additions to this definition are in `production-bar.md` section 7.

## Required checks before the run is reported complete

1. `pnpm typecheck`
2. `pnpm test` (Vitest unit + property): equivalent command payloads, rejection without side effects, zero new submissions on replay, observation de-duplication, independent fleet-membership / target-health / derived-readiness tests.
3. `pnpm build` (static production build) and a Playwright run against that build, not only the dev server.
4. `pnpm e2e` for all three domain flows: Film (timeline absent before mount, playback after close, cue at 3 s on reopen, other performers' paths), Crew (report contents, no timeline or shell import), AWS (2 of 3 then 3 of 3 ready, group 1 recall, zero capacity writes on replay), S3 creation (search, configure, place, select, inspect, invalid creation, replay), theme continuity.
5. Minimal-host test registering the AWSCraft reinforcement capability through public imports against the in-memory fixture.
6. Import-rule check from `structure.md`.
7. Offline check: production build loads with zero cross-origin requests.
8. RTS visual acceptance review against `north_star.md` with a screenshot.
9. User-task e2e per domain (`task-film`, `task-crew`, `task-aws`): real pointer and keyboard input, controls found by visible text, `window.__dc` read-only for assertions. A check script fails any such spec that uses it to drive.
10. First-run gate per domain: clean storage, goal completed from on-screen text only.
11. Viewport matrix (1280x720, 1024x768, 390x844): screenshots and no horizontal overflow.
12. axe run on each domain in both themes: zero serious or critical issues.
13. Keyboard-only walk of each task list in `production-bar.md` section 4.
14. Performance budget: gzip bundle per route under 500 kB, first interaction under 2.5 s, 1,000-command journal loads under 1 s. Report the measured numbers.
15. Journal compatibility: each domain replays its golden old-journal fixture to the same state; a corrupt or full store shows a recoverable error.
16. Spec-text parity test for quoted UI strings ("2 of 3 ready" only when three are in service).
17. Manual UX acceptance by a person who did not build it, screen-recorded. Report as unrun until it exists.

## Honest reporting

- Never label anything **Live Kiro** unless the installed gateway returned an identifiable result using the app's intended credential. A fake backend, contract test or model listing proves nothing about live execution.
- Every failed, blocked or unrun check is listed by name with the exact error or reason. No rounding up; no "should pass".
- Record denied, unavailable or unsupported operations in the app (outcome `failed` or `unresolved`) and in the final report; then finish the local demo.
- Report each adapter's exact status: Local simulator, Live Kiro verified, or blocked.
- Final report includes: local launch command, build results, test results (counts), adapter status, blocked items, residual risks.
- Do not claim a pass for a run you did not execute in this session; quote the command and its result.

## Assets and licensing

- Before bundling any AWS artwork (Simple Icons silhouettes, Architecture Icons), verify availability and usage terms from the official source and write the finding into the package's `LICENSE-NOTE.md` (source URL, license/terms, date, decision). If terms forbid bundling or cannot be verified, do not bundle; report the blocker explicitly and use clearly labeled placeholders.
- Quaternius assets: confirm CC0 on the source page and record it the same way.
- Artwork is bundled locally; no runtime CDN.

## Scope discipline

- Derived docs never reduce the spec. Roadmap items stay unbuilt but listed.
- Superseded 2026-11-29 (owner request: production-ready complete; see `production-bar.md`): build the control a user needs for each task; do not build adapters the product does not use. The spec line "Build only the modules exercised by the demo" is superseded in `production-bar.md`; the spec file is not edited.
- Do not edit `DIRECTORCRAFT_SPEC.md`.
- Playwright and Vite temp trouble: see the TMPDIR note in `tech.md`.
