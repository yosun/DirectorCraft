# D3 done report (surface owner, fixes from the first real-browser smoke)

Scope: `packages/surface/**`, this file, `docs/work-log/surface-requests-d3.md`, an RTS note in `docs/contracts/surface-contract.md`, status cells of G-RTS-146 and 147 and new gap rows G-RTS-160..164 in `docs/rts/platform-gaps.md`. Not touched: `packages/domain-rts/**`, `apps/host/**`, `e2e/**`, `surface.css` (the layout is one block at the end of `rts.css`). No `pnpm add`, no root build, no root `pnpm e2e`. My dev server on port 5181 is stopped.

## What landed

| Item | Commit | Tests |
| --- | --- | --- |
| H2-D2-1 focus returns to the surface root when the opener is outside the surface or gone (Help, Keys and overlays share `focusBack.ts`); Reset confirm also focuses the root. G-RTS-147 fixed. | `fb4a72a` | `focusAndReset.test.tsx` 4 |
| H2-D2-3 `resetRequest?: number` on `DirectorSurface`: opens the same Reset dialog when the value changes after mount (needs `onReset`; the mount value is ignored); the button stays. | `fb4a72a` | `focusAndReset.test.tsx` 3 |
| H2-D2-2 RTS layout mode, opt-in: any domain that registers `surfaceOptions` gets `data-layout="rts"` (`layout: 'stacked'` opts out). G-RTS-146 fixed. | `ba04681` | `layout.test.tsx` 7 |
| Docs, requests, gap rows | this report's commit | |

Layout, in short: a one-row top bar (resources from the `hud-top` slot, the domain's `controls` slot, Orders / Queue / Units / Details toggles, `?`, Reset); the map takes everything else; a bottom band of `clamp(112px, 16.6vh, 26vh)` (hard cap 26vh) holds minimap (left), selection (centre, keyboard-focusable because it can scroll) and a 3-column command card (right, 26 px cells: icon, label, cost, key badge); hint, last result and alerts are a short message stack over the foot of the map (left, clear of the renderer's top-right controls); the typed-order box, Queue, Units list and Inspector open in a drawer column beside the map (closed at first). Overlays (setup, game menu, game over) are `position: fixed`, centred in the window, with a scrim, and scroll only when the window is smaller than the dialog (checked at 1024x400). The setup dialog's selects no longer overflow it. At 760 px and below the old stacked layout stays (toggles hidden, every panel shown). The CSS adds no colour literal, no animation, and every selector of the layout block starts with `.dc-surface[data-layout='rts']` (a test enforces it).

## Before and after (rts-fantasy and rts-scifi, identical numbers)

Map viewport height in px (window height in brackets), measured in Chromium against my dev server:

| Window | Before (H2) | After skeleton | After neutral |
| --- | --- | --- | --- |
| 1280x720 | 240 (33%) | 509 (70.7%) | 511 (71.0%) |
| 1024x768 | 240 (31%) | 521 (67.8%) | 523 (68.1%) |
| 390x844 | 300 (stacked, kept) | 300 (stacked, kept) | 300 |

Map width 982 -> 1268 at 1280, 766 -> 1012 at 1024. Bottom band 120 px at 1280 (16.7%), 127 px at 1024 (16.5%), under the 26% cap. The top bar is 30-32 px at 1280 and wraps to two rows (58-60 px) at 1024. The band is shorter than the "22-26%" in the brief because the 70% map bar at 1280x720 leaves no room for more once the host header (57 px) is paid; the cap is 26vh. With a drawer open the map is 962 px wide at 1280 and 706 px at 1024 (height unchanged).

## Browser matrix (`.tmp/d3/matrix.mjs <domain>`, 96 checks per domain, both pass 96/96)

Per theme (Skeleton Crew, Neutral) and size (1280x720, 1024x768, 390x844), run for rts-fantasy and rts-scifi:
- Setup dialog fits with no internal scroll or clipping, inside the window, centred; axe on the page with the dialog open: 0 serious or critical.
- F6 selects an idle worker right after Start skirmish (the H2-D2-1 repro).
- Map height at or above the bar (70% at 1280, 60% at 1024); no horizontal overflow; no overlapped interactive controls (same rule as `e2e/viewport.spec.ts`); no cut-off text in the band, top bar and dialogs.
- Axe on the running HUD and again with all four drawer panels open: 0 serious or critical (real Chromium, includes colour contrast).
- 1280 and 1024 only: minimap sits in the band, left; a click on the minimap moves the camera (`surfaceCamera` probe, [19.75, 12.5] -> [44.25, 48] at 1280); command card cells are at least 24 px high, 10.5 px type, no cut label (labels wrap to two lines); tooltip inside the window and not clipped; alerts region present; the 2x speed radio works from the keyboard (Enter) and shows an outline; drawer open has no overflow and no overlap.
- Alerts rows (synthetic rows put into the live region, `.tmp/d3/alerts.mjs`): inside the map, above the band, "Go" buttons hit-testable, no overlap with other buttons, map controls clear of them, at 1280 and 1024 in both themes (4 of 4). A real alert was not raised in the browser (none occurs in the first seconds of play); D2's jsdom tests cover the feed itself.
- No console errors in any run.

Screenshots (34 files): `docs/screenshots/rts-d3-<domain>-<theme>-<size>.png` (game running), `-setup.png` (dialog open), `-drawer.png` (1280 and 1024), one `-tooltip.png`. Theme words are `skeleton` and `neutral`. Domains `rts-fantasy` and `rts-scifi`.

## Existing domains (Film, Crew, AWS): no change

- Playwright `a11y`, `viewport`, `surface-usability`, `help` specs (32 tests) against a private dev server on port 5181 with `.tmp/d3/playwright.d3.config.ts`: before my layout change 32 passed (2.4 min), after 32 passed (60 s).
- Rects of surface, viewport, HUD and main for film, crew, aws at the three sizes in both themes: identical before and after in 18 of 18 (`.tmp/d3/before/rects.json` and `after/rects.json`). Pixels: 4 of 18 PNGs are byte-identical; the others differ only inside the animated map canvas, the same boxes in which two runs of the same tree differ from each other (`.tmp/d3/pdiff.mjs`; crew-neutral-1280 differs in a 1-px scroll shadow of the Queue). `surface.css` is untouched and the layout CSS is scoped to `data-layout='rts'`; a unit test checks both the scoping and that a domain without options has no `data-layout`, no drawer and no message layer.
- Existing unit tests of the surface (239) passed unchanged after the layout change; only new files were added.

## Checks (final run, shared tree)

- `npx vitest run` whole repo: 162 files, 1776 tests; 1775 passed, 1 failed: `scripts/check-imports.test.mjs > flags deep import...` timed out at 5000 ms (12.3 s under full-suite load). It passes alone (3 of 3, 1.3 s). Not from my change; flake named below.
- `npx vitest run packages/surface`: 28 files, 246 tests, all passed (D2 end: 26 files, 232; D3 adds `focusAndReset` 7 and `layout` 7).
- `pnpm -r --workspace-concurrency=1 --no-bail run typecheck`: all 11 projects clean (e2e, infra, core, addon-art, surface, domain-aws, domain-crew, domain-film, domain-rts, widget-timeline, host).
- `pnpm check:imports`: import rules ok. `node scripts/check-colors.mjs`: exit 0 (its CLI prints nothing); `scripts/check-colors.test.mjs`: 3 of 3.

## Flakes

- `packages/surface/src/renders.test.tsx` "a keystroke, a drag, a hover and a camera move re-render only what they change": timed out at 5 s once while the whole surface suite ran with my Playwright run in the background (passes alone in 1.4 s).
- `scripts/check-imports.test.mjs` "flags deep import...": timed out once in the full run (above).

## Remaining defects

| Defect | Owner | Where |
| --- | --- | --- |
| The resource bar's trailing note is cut with an ellipsis at 1280 px; the figures stay whole | F1 (domain-rts) | G-RTS-160, D3-F1-1 |
| The `selection` slot panel is taller than the band and scrolls (focusable, axe clean) | F1 | G-RTS-161, D3-F1-2 |
| Specs and scripts that type or read the Queue must press the Orders / Queue / Units / Details toggles; RTS domains are not in `viewport` or `a11y` specs; the H2 smoke scripts need the toggles | R7 | G-RTS-162, D3-R7-1 |
| Host still clicks `reset-open` through the DOM; can pass `resetRequest` | H2 | G-RTS-163, D3-H2-1 |
| Host header is 57 px tall | H2 | G-RTS-164, D3-H2-2 |
| The minimap is about 95 px square (the band is 120 px high; the domain asks for 200 px). Click-jump and frame placement work. A taller band would cost map height | surface (by design), product decision | |
| Alerts were checked with synthetic rows in a real browser, not with an engine-raised alert | R7 | |
| Arrow-key navigation inside the domain's speed radio group was not checked (Enter works) | F1 | |
| Real hardware or touch was not tried; Chromium only | R7 | |
