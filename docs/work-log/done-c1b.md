# C1b: @axe-core/playwright for e2e (workstream C)

## Changes
- `e2e/package.json`: devDependency `@axe-core/playwright ^4.14.1` (pulls `axe-core 4.14.1`; peer `playwright-core` already in the workspace).
- `pnpm-lock.yaml`: refreshed (e2e importer, `@axe-core/playwright@4.14.1`, `axe-core@4.14.1`).
- `e2e/a11y.spec.ts`: imports `@axe-core/playwright` directly (`new AxeBuilder({page}).withTags([wcag2a, wcag2aa, wcag21a, wcag21aa, best-practice]).analyze()`). The `AXE_CORE_PATH` fallback, the dynamic import and the `BLOCKED` skip were removed.
- Source not touched. The old request in `docs/work-log/core-requests.md` (S2, axe) is now resolved; that file was not edited.

## Commands and results
- `df -h .` : 25Gi free (no ENOSPC). Network/store OK.
- `cd e2e && TMPDIR=$PWD/../.tmp pnpm add -D @axe-core/playwright` -> `+ @axe-core/playwright ^4.14.1`, done in 2s (project `.npmrc` store-dir used).
- `pnpm typecheck` (TMPDIR=$PWD/.tmp, run after the spec edit) -> exit 0, all packages incl. e2e, host.
- `npx playwright test -c .tmp/c1b.playwright.config.ts` (private config, not committed; own vite dev server on port 5391, `--strictPort --bypass-lock`, output `.tmp/c1b-results`; apps/host/dist untouched) -> **8 passed (30.6s)**, exit 0. Log: `.tmp/c1b-a11y.log`.
  - film, crew, aws x skeleton-crew, neutral: 6 passed.
  - overlays (help, palette, command form, reset dialog) x 2 themes: 2 passed.

## axe violations
- Serious or critical: **none** in any of the 8 checks (the spec asserts `[]`).
- Moderate/minor violations are not asserted and were not listed.

## Not run
- Production-build run of a11y.spec (only the dev server).
- Root `pnpm e2e` and the other specs.
- Dev server was stopped by Playwright on exit; no process left on 5391.
