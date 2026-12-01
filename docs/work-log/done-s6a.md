# S6a done: host persistence, code-splitting, bundle budget, storage banner

Date: 2026-11-29. Scope: `apps/host` only (plus `docs/work-log/core-requests.md`, this file). `host.css`, `packages/**`, `e2e/**`, `infra/**` untouched.

## What changed
1. **Persistence (F1-37, X7).** `src/persist.ts`: one versioned key `dc:host:v1` = `{v:1, domain, theme}`. `parseHostPrefs` validates field by field (bad JSON, wrong version, unknown domain/theme, wrong types are ignored, the other field is kept). `App.tsx` reads it for initial state and writes on change; storage that throws is tolerated. Selection is not stored here (S6b, surface).
2. **Code-split (F1-44, X11).** `domains.ts`: each domain is a dynamic import (`film` = domain-film + widget-timeline, `crew`, `aws`). `App.tsx` `loadCore(entry)` loads the chunk, then creates the core (one per domain, R-i; cores, view state and theme stay above the switch). Failed loads are not cached, so Retry re-imports.
   **When `window.__dc` appears:** when `DirectorSurface` mounts for the active domain, i.e. after its chunk has loaded, the core exists and React has committed. Probe contract unchanged. Before that, `data-testid="domain-loading"` shows. Specs that wait for `window.__dc` / `data-domain` on `surface` are unaffected.
3. **Loading and error UI.** `src/Loadable.tsx`: loading state; error boundary for load failures and render errors with a plain message ("<Domain> could not be loaded: <reason>. Your saved work is untouched.") and a Retry button.
4. **Storage banner.** C1 landed (`6dbd603`). `src/StorageBanner.tsx` maps `core.storageHealth()` (re-read on `core.subscribe` and once a second, since a failed save changes no state): `failed` => "Changes are not being saved: <message>...", `quarantined` => "N saved records were unreadable and set aside...". Fixed overlay at the bottom, so it never shifts the layout. Styles in new `src/hostStatus.css` (host.css is not mine).
5. **Bundle budget.** `apps/host/scripts/check-bundle.mjs`, `pnpm --filter @directorcraft/host run check:bundle`: builds with `DC_MANIFEST=1` into `.tmp/bundle-check-dist` (never `apps/host/dist`), walks the manifest, fails if the initial chunk set or any route (initial + that lazy chunk closure) exceeds 500 kB gzip. Verified to fail (exit non-zero) with a 100 kB budget. Root wiring is requested in `docs/work-log/core-requests.md`.

## Bundle sizes (gzip)
| | before | after |
|---|---|---|
| Initial JS (every route) | 413.5 kB (single 1,491 kB chunk, `apps/host/dist` at 15:13; F1-44 reported 416.4) | 115.8 kB |
| Film route (+ timeline widget) | 413.5 | 385.5 (film chunk 273 kB gz, three/R3F) |
| Crew route | 413.5 | 125.6 |
| AWS route | 413.5 | 136.8 |
Budget 500 kB: all ok. The script lists widget-timeline as its own route (118.1); the real film route also loads it (+about 2 kB).
Vite still prints the >500 kB chunk warning for the film chunk (1,017 kB minified, 273 kB gzip). Not suppressed.

## Tests (this session, TMPDIR=$PWD/.tmp)
- `pnpm typecheck`: exit 0, all packages.
- `pnpm test`: 37 files, 294 tests passed (host project: 5 files, 19 tests: persist parsing 11, Loadable/error boundary/banner 4, App persistence 2, real-core storage banner 1, ids 1).
- `pnpm check:imports`: ran as part of typecheck/test, ok.
- `apps/host` `pnpm e2e:s6a` (own config, dev :4988, prod build in `.tmp/s6a-dist` served on :4989): 4 passed (dev and prod: reload keeps domain+theme, corrupt value falls back with no blank screen, zero cross-origin requests; blocked domain chunk shows error, Retry recovers).
- Regression of existing root specs (host-smoke, surface, crew, aws, aws-s3, film, offline-and-theme, help; 43 tests) against my own dev server on :4988 via `apps/host/playwright.s6a-regress.config.ts`: 41 passed, 1 flaky (help.spec "unavailable command explains why": passed on retry), 1 failed (surface.spec "host mounts ... film registration; themes switch": theme stayed skeleton-crew after clicking Neutral on a cold dev server). Re-run alone 4/4 passed. Likely cause is Vite dev dep re-optimisation when the lazy film deps are first discovered, not reproduced; unresolved flake, rate 1 in about 5 runs of that test.

## Not run / limits
- Root `pnpm e2e`, `pnpm build` into `apps/host/dist`, and the full production e2e were not run (another worker owns them). The regression pass above is dev only; production-build runs covered only my s6a spec.
- Root `package.json` has no `check:bundle` yet (request filed).
- The first-interaction time, 1,000-command journal load and axe parts of X11/X9 are not covered here.
- A Playwright regression config (`playwright.s6a-regress.config.ts`) is committed as a one-off helper; delete when S7c has its own.
- Unit tests do not cover Retry of a chunk that failed in a real browser's module cache; the e2e does (Chromium).
