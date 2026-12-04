# U1 done: on-screen guidance for selecting and directing units

Command semantics are unchanged: every action still goes through the one dispatcher. Hint bar, help and first-run state are view state only, and the `window.__dc` probe stays read-only.

## What changed
- **Context hint bar** (surface, domain-agnostic): always visible under the toolbar. Texts: nothing selected, selection with no command, armed command (its prompt + "Esc to cancel", with a Cancel button), placing, and after a result (what happened + source label, until the selection changes). Pure logic in `packages/surface/src/hint.ts`; read-only attrs `data-hint-kind` / `data-hint-source` on `hint-bar`, `data-hint` on the surface.
- **Visible command button**: the command card now shows "Move to…" (new optional `arming.cardLabel` on `CapabilityRegistration`, default `label` + "…" for targeted commands). Click arms it, a left click on the target completes it (existing arming API). Right-click path untouched. Film arming prompt now reads "Click mark A, B or C to send the group there".
- **Help**: `?` button in the hint bar and a first-run panel (`Help.tsx`) with Select / Group (Ctrl+1, 1) / Command / Run-play, one domain line from the registration (`surfaceHelp({line, idle?, selected?})`, new resource kind `surface-help`), and the registered typed-shortcut examples labelled "command shortcuts (typed phrases, not AI)". Dismissal is remembered in `localStorage` key `dc:help-seen` (global); Esc and x close it.
- **Targets and tooltips**: Film marks are always labelled "Mark A/B/C", highlight and read "Mark B · send here" on hover (uses the same pick as the click). Crew's report hall says "Click to assign here" when armed. Card tooltips: "Not available yet: <reason>" or the arming prompt. Command card has a "Commands" title.
- AWS registers its help through an inlined builder (`resources.ts`), like its other surface resources, so it keeps no runtime surface import.
- Playwright configs set `dc:help-seen` in storage so the existing suite is not covered by the first-run panel; `e2e/help.spec.ts` clears it for the first-run test.

## Files
Core: `packages/core/src/registry/types.ts` (additive `arming.cardLabel`).
Surface: `DirectorSurface.tsx`, `contract.ts`, `logic.ts`, `viewState.ts`, `surface.css`, new `hint.ts`, `hint.test.ts`, `Help.tsx`.
Film: `film.ts`, `register.tsx`, `stage/Stage.tsx`. Crew: `register.ts`, `CrewMap.tsx`. AWS: `index.ts`, `resources.ts`, `host.test.ts`.
E2E: `playwright.config.ts`, `e2e/aws.playwright.config.ts`, `e2e/film.playwright.config.ts`, new `e2e/help.spec.ts`.
Screenshots (1440x900, hint bar + help): `.crew/screenshots/u1-*.png` (film idle/armed-hover/help, crew help, aws help, neutral variants). The e2e writes them only with `SAVE_SCREENSHOTS=1`, otherwise to `.tmp/screenshots`, so tracked images are not dirtied.

## Checks (run in this session)
- `pnpm typecheck`: exit 0 (9 projects + import rules ok).
- `pnpm test`: 32 files, 259 tests passed (6 new in `hint.test.ts`; `domain-aws/host.test.ts` resource-kind list updated for the help resource).
- `pnpm build`: exit 0.
- `pnpm e2e` (dev): 43 passed, 3 failed: `aws-s3.spec.ts`, `film.spec.ts` full demo, `final-screenshots.spec.ts` Film. Re-run alone with `--workers 1`: those 8 tests passed. Load-related, see flake below.
- `pnpm e2e:prod`: exit 0, 44 passed, 2 flaky (both `help.spec.ts` Film tests, passed on retry).
- `help.spec.ts` alone (dev, 1 worker): 5 passed. It covers click and box select, "Move to…" then a left click on mark B (arrival read via `shotPositionAt`), Esc cancel, right-click path, help `?`, first-run panel shown once then not after dismiss and reload, tooltip and rejection reason, Crew/AWS help, neutral theme.

## Unresolved flake (time-boxed diagnosis, not fixed)
In Film, after the stage is ready, React often stops re-rendering the surface: DOM state (`data-selected-ids`, hint bar, `?` toggle, host theme button) stays stale while the probe shows the new state. Repro rate with 3 parallel workers on the dev server: 10 of 16 page loads on pristine HEAD (my files reverted), 8 of 16 with my changes; 0 of 16 for Crew and AWS. It also hits the pre-existing `film.spec` / `final-screenshots` specs when run in parallel (`__dc` undefined or `label-perf-1` hidden). Not caused by U1. Cause unknown (Film/R3F specific, no console or page errors). Mitigation: `help.spec.ts` retries 3 times. Follow-up: someone should find why the Film surface stops rendering under load; it could also affect real users on slow GPUs.

## Not done / unrun
- Free-point movement is out of scope (separate stream).
- The surface's Esc handling, `?` and hint bar are not keyboard-reachable beyond normal Tab focus; no axe run, no mobile layout check.
- The hint bar shows the generic "right-click the map" text for domains without an override; AWS/Crew have overrides, a new domain gets the generic text.
- Ineligible targeted commands still arm and are rejected at the target click (existing behaviour); the tooltip explains why but the click is not blocked.
- Viewport 1280x720 / 1024x768 not checked; the hint bar costs about 34 px of height.
- `apps/host` changes in the working tree belong to another stream and were included in my build and prod run unreviewed.
