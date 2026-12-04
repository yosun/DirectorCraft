# H3 done: cleanup of the defects the real-browser passes left

Paths are absolute under `<repo>`. Edited: `packages/surface` (`DirectorSurface.tsx`, `rts.css`, two test files), `packages/domain-rts` (panels, `register.ts`, their tests), `apps/host/src` (`App.tsx`, `rts/session.ts`, `rts/artPackAdapter.ts`, `rts/ArtDrawer.tsx`, tests), `.crew/rts/platform-gaps.md`, `.crew/evidence/h3/`, `.crew/screenshots/rts-h3-*.png`, this file. Not touched: `infra/`, `.crew/surface-requests.md` (another session's edit), lockfile. No `pnpm add`. My dev server on 5181 is stopped; nothing is left running.

## 1. What landed

| Item | Commit | Test that fails before the fix |
| --- | --- | --- |
| G-RTS-151 (surface): the card goes back to the root page when the selected kinds change (same kinds, more or fewer units: the page stays) | `5070617` | `packages/surface/src/cardPage.test.tsx` "a page opened for workers is left for the root when the selection becomes footmen" |
| G-RTS-152 (surface): after any card page change focus goes to the surface root if it was on `<body>` or inside the card | `5070617` | `cardPage.test.tsx` "opening a page and Back both leave focus on the surface root, and a hotkey works" |
| Host: re-journaled pause removed from `mountSession`; `indexedDB as unknown as ...` cast removed; `hooks.onRetryStorage` set (store `retry()`); recolour passed with every pack (`makeRecolour` on addon-art `extractTeamMask` and `recolourTeam`, mask read once per strip, one repaint per strip and team colour); game menu "New skirmish" bumps a counter passed as `resetRequest`, the DOM click on `reset-open` is gone | `8acf1c2` | `session.test.ts` "a paused game stays paused after a reload" (now also: exactly one pause command in the journal), "...Try again can unblock the IndexedDB store"; `artPackAdapter.test.ts` (3, new); `App.rts.test.tsx` "the game menu asks for the Reset dialog through the surface resetRequest prop" |
| G-RTS-160: supply note shortened for the bar ("Build a Granary."), the full sentence is the tooltip (`title`); the strip keeps its content width (`min-width: min-content`) and takes a second row if it cannot fit; RTS top bar gap 4 px | `599ae28`, `8ac6cb8` | `panels.test.tsx` ResourceBar, `selectors.test.ts` (`supply.short`), `layout.test.tsx` "keeps its content width" |
| G-RTS-161: 24 selected units fit the band: grid of 8 columns, buttons 24 px high (not squares), the domain's summary beside the grid; the selection box keeps `tabindex=0` | `599ae28` | `layout.test.tsx` "the selection wireframes are short buttons...", `register.test.ts` (columns 8) |
| G-RTS-165 (new row): speed radios use roving focus (one tab stop, arrows choose and move focus, wrap, Home, End) | `599ae28` | `panels.test.tsx` "GameControls speed radios use roving focus" (2) |
| Gap statuses, this report, scripts and screenshots | this commit | |

Not changed on purpose: the surface's own `text-overflow: ellipsis` rule for a note longer than the room that is left (other domains may rely on it). The recolour hook is unit-tested with a fake pixel environment; it has not been seen on screen with a real generated pack.

## 2. Real-browser proof (Chromium, private dev server on 5181, stopped)

| Script (in `<repo>/.crew/evidence/h3/`) | Result |
| --- | --- |
| `h3.mjs rts-fantasy` and `rts-scifi`: resource bar whole at 1280x720 and 1024x768, tooltip present, band does not scroll with none, 4 and 24 selected (24 real workers, started through a test-only route rewrite of the start-worker limit, because the setup dialog offers 4), 24 wireframes at least 24x24 px, selection box focusable, speed radios (tab stop, ArrowRight, ArrowLeft, wrap), reload and domain switch return paused with the clock still, game menu "New skirmish" opens the Reset dialog with 0 DOM clicks on `reset-open`, no console errors | fantasy 31 PASS, 0 FAIL of 31; scifi 31 PASS, 0 FAIL of 31 (`results-rts-*.json`) |
| `cardpage.mjs <domain>`: Train page by click leaves focus on the surface root; recalling the workers shows their root card; Back by click leaves focus on the root; hotkey `1` works at once | 4 of 4 PASS in each ruleset. Before the fix, F1's run recorded both defects as FAIL in the same scenario (`.crew/evidence/f1/results-*.json`) |
| D3 matrix `<repo>/.tmp/d3/matrix.mjs` (96 checks per domain), run after the last CSS change | rts-fantasy 96 PASS, 0 FAIL; rts-scifi 96 PASS, 0 FAIL (`matrix-rts-*.log`). A first run after the min-content change had 1 FAIL (fantasy, Neutral, 1280x720: map 67.1% because the bar wrapped to two rows); fixed by the 4 px gap (`8ac6cb8`) |
| F1's real-input script (`.tmp/f1/e2e.mjs`) | rts-fantasy 22 of 22 PASS, rts-scifi 22 of 22 PASS (`f1-rerun-*.json`). Its focus check only runs when the card is stuck, so it no longer runs; `cardpage.mjs` covers G-RTS-152 |
| `alert.mjs rts-scifi`: workers build a Conduit Spire with real input, 4x speed | the engine's `complete` event reached the alerts feed: "Conduit Spire is ready." (`Done:` row with Go), inside the map and above the band. `rts-h3-rts-scifi-alert-1280x720.png` |

Engine alert not provoked: "under attack" (the AI did not attack within the run); only the building-complete alert was seen. Units raise no `complete` event. Screenshots: `rts-h3-rts-fantasy-24sel-1280x720.png`, `rts-h3-rts-scifi-24sel-1280x720.png`, `rts-h3-rts-scifi-alert-1280x720.png`.

## 3. Checks (shared tree, `TMPDIR=$PWD/.tmp`, about 10 GB free)

| Command | Result |
| --- | --- |
| `npx vitest run` (whole repo) | 164 files, 1788 tests, all passed (45.9 s). No flake seen in this run |
| `pnpm typecheck` | exit 0, every package |
| `pnpm check:imports` | `import rules ok` |
| `pnpm check:no-driving` | `check-no-driving: ok` |
| `node scripts/check-colors.mjs` | exit 0 |
| `pnpm build` | built |
| `pnpm check:bundle` (gzip, budget 500 kB) | initial 143.5; FilmCraft 415.4; timeline widget 145.8; CrewCraft 162.8; AWSCraft 173.5; RTS engine 244.1; with `RtsDialogs` 250.3; with `ArtDrawer` 281.1; with `session.ts` 246.8; with `RtsGate` 247.2. All ok (H2: 142.7, 414.6, 145.0, 162.0, 172.7, 242.9, 249.1, 279.5, 245.6, 246.0). Growth is the recolour code, the Resource strip text and shell changes: 0.7 to 1.9 kB |

## 4. Remaining defects

| Defect | Owner |
| --- | --- |
| G-RTS-162: RTS e2e specs and viewport/a11y lists must press the drawer toggles | R7 |
| G-RTS-164: host header is 57 px tall | host (decision) |
| A single selected unit with a long detail list (stats, orders) can still scroll in the focusable selection box; only up to 24 selected units were made to fit | domain-rts, low |
| The strip's width margin in the Neutral theme at 1280 is about 6 px; a wider font or longer unit name wraps the bar to two rows (note stays whole, map loses about 3%) | surface, low |
| "Under attack" alert not provoked in a browser; recolour with a real generated pack not seen | R7, none |
| Hover tooltip of a card button covers its neighbour for an instant click (scripts use hotkeys or move first) | surface, low |
| Chromium only; no touch | R7 |
