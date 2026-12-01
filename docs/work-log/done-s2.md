# S2 + S6b done: keyboard, a11y, responsive layout; host Reset and selection persistence

Paths touched: `packages/surface/**`, `apps/host/src/{App.tsx,persist.ts,persist.test.ts,App.reset.test.tsx,host.css}`, `e2e/{a11y,viewport,surface-session,surface-usability,surface,s2.playwright.config,surface-usability.playwright.config}`, `docs/work-log/core-requests.md`, this file. No domain or core edits.

## S6b host
- **Reset (R-m).** The host passes `onReset` and `resetLabel` ("Reset shot" for Film). After the surface confirmation (with "Export journal first") it does `await core.settled()`, drops the cached core and view state, removes `dc:journal:<domain>`, its `:quarantine` copy, `dc:groups:<domain>` and `dc:view:<domain>`, then remounts a new core (keyed by a per-domain epoch). Other domains are untouched. The id sequence restarts because ids are seeded from the (now empty) store.
- **Restore.** Selection (via `initialSelection`/`onSelectionChange`, ids that no longer exist are dropped), playhead and open widgets are saved per domain under `dc:view:<domain>` (versioned, parsed field by field) and restored after reload. The surface exposes no playhead/widget callbacks, so the host subscribes to the shared view state (no surface request needed). A corrupt record is ignored; a failing write is silent for view state (the journal has its own banner from S6a).
- **Playwright-visible:** the Reset button, dialog and export download are driven by real clicks in `surface-session.spec.ts`.

## S2 surface
- **Entity list** (generic, per canvas): "Entities (n)" section in the right column, `role=listbox` of `role=option`, one tab stop, Up/Down/Home/End, Enter selects, Space toggles, Ctrl+A all, click / Shift-click. Flagged entities are marked. Empty state has a next step.
- **Map keyboard.** The map box is focusable (`role=group`, `aria-roledescription=map`, long label). A visible crosshair (only for keyboard focus) moves with the arrows (Shift = big steps). Enter selects what is under it, or with a selection and an empty spot acts like a right-click, or finishes an armed command or a placement; Shift+Enter toggles; Esc cancels. Help panel documents it. Works with every renderer through `hitTest`/`pick`, no renderer change.
- **Semantics.** Surface is a labelled `region`; minimap `role=img` with a name; palette is a real `ul > li > button` (the `role=listitem` buttons are gone), search is focused on open, Esc closes it; command form closes on Esc; reset dialog is an `alertdialog` with focus on Cancel.
- **Visible focus ring** (3px accent outline, all controls). **Reduced motion** media query. **Contrast:** neutral theme tokens darkened (select, target, ok, bad, warn); unavailable cards no longer use opacity (dashed edge instead); a unit test checks every text token at 4.5:1 on every surface colour in both themes; the fixture stage labels got a panel background.
- **Responsive.** Below 1100 px the minimap column drops and the side column narrows; below 760 px the surface stacks in one column, the page scrolls vertically, the command form becomes a bottom sheet inside the window, the palette fills the width. Host nav wraps (`host.css`, one declaration plus a narrow-window rule).
- Reason-text fix found by axe: "Select an a unit first" is now "Select a unit first".

## Checks run in this session
Commands use `TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`; own build `.tmp/s2-dist` (`cd apps/host && pnpm exec vite build --outDir ../../.tmp/s2-dist --emptyOutDir`), port 4001, `--bypass-lock`; `df -h` showed 26 GiB free, no ENOSPC.
- `pnpm typecheck`: exit 0 (import rules ok).
- `pnpm test`: 51 files, 478 tests passed (surface 12 files, 69 tests; host 6 files, 24 tests, new App.reset 3, persist +2).
- `playwright test -c e2e/s2.playwright.config.ts` on a11y + viewport + surface-session: **21 passed** (with axe, below).
  - axe 4.11.4, zero serious/critical: film, crew, aws x skeleton-crew, neutral (6, entity list open) plus fixture with help, palette form, command form error and reset dialog open x 2 themes (2).
  - viewport: film/crew/aws x 1280x720, 1024x768, 390x844 (9) no horizontal overflow, no overlapped visible controls (clipped scroll areas excluded), nothing cut off; command form inside a 390 px window (1). Screenshots: `.tmp/screenshots/s2-<domain>-<w>x<h>.png` (tracked copy with `SAVE_SCREENSHOTS=1`).
  - surface-session (3): reload restores selection, group, open widget; corrupt view/group records do not blank the page; Reset cancel/export/confirm/reload.
- `playwright test -c e2e/surface-usability.playwright.config.ts`: **9 passed** (adds a keyboard-only walk: entity list, Enter arms Move from its card, crosshair finishes it, Ctrl+Z; and a focus-ring check).
- `e2e/surface.spec.ts`: 13 passed. `e2e/help.spec.ts`: 4 of 5 tests pass.

## BLOCKED, failing, unrun (by name)
- **BLOCKED: `@axe-core/playwright` is not installed** and I may not `pnpm add`. Request filed in `docs/work-log/core-requests.md` (devDependency in `e2e/`). `a11y.spec.ts` imports it dynamically, else injects the axe-core script named by `AXE_CORE_PATH`; the axe results above came from a scratch copy of axe-core 4.11.4 in `.tmp/axe.min.js` (copied from another project on this machine, nothing added to the repo). Without either, the 8 axe tests skip (verified: 1 skipped) and must be reported BLOCKED, not passed.
- **FAIL, not surface:** `e2e/help.spec.ts` "Film: select by click and by box, Move to… then a left click on mark B": expects the hint "Right-click mark A, B or C", Film now says "Right-click anywhere on the floor... Marks A, B and C are presets." (S3 text drift; the Film "Click mark A, B or C" prompt expectation after it probably drifts too). The AWS and Crew help assertions that failed earlier pass now. Owner: S3.
- `e2e/crew.spec.ts`, `film.spec.ts`, `aws.spec.ts` and the root `pnpm e2e` / production build were not run (shared host dist and ports; domains in flux).
- Not done: axe in states that need domain content (Crew documents with text, AWS RDS form, Film timeline widget open); manual screen-reader pass; keyboard-only walks of the full Film/Crew/AWS task lists (quality check 13) beyond the fixture walk; contrast of domain-owned colours (renderers, Crew/AWS panels beyond what axe's default page state shows); 60 fps pan/zoom budget.
- At 390 px the Film stage and AWS map are usable by touch/mouse only as far as their renderers allow; the stacked layout keeps the controls reachable but "desktop recommended" is not shown.
- Selection restore after reload happens before the domain's entities appear only if they exist in the replayed journal; ids missing then are dropped (by design).

## Residual risks
- Entity ids that exist only after an async adapter result are dropped from a restored selection if the result is not yet replayed at mount (replay is synchronous, so only live-only entities are affected).
- Viewport overlap check ignores overlays opened by the user (palette, forms) except the 390 px form test.
