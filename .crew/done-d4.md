# D4 done report (surface owner: four R7 surface defects)

Paths are absolute under `<repo>`. Touched: `packages/surface/**`, three e2e specs (guard lines only), one new e2e spec, four `rts-r7-*-390x844.png` screenshots, status cells in `.crew/rts/platform-gaps.md`, this file. Not touched: `packages/domain-rts`, `packages/domain-aws` (F2), `.crew/surface-requests.md`, `e2e/user-helpers.ts`, `e2e/task-rts-shared.ts`. No `pnpm add`, no root build, no `pnpm e2e` or `pnpm e2e:prod`. My dev server on port 5181 (`vite --bypass-lock`, `apps/host`) is stopped (port checked). Nothing deployed.

## 1. What landed

| Gap | Commit | Change | Regression tests (fail before, pass after) |
| --- | --- | --- | --- |
| G-RTS-175 | `a79ad12` | `<repo>/packages/surface/src/Help.tsx`: the `.dc-help-keys` region gets `role="region"`, `aria-label="Keys and shortcuts"`, `tabIndex={0}`. It renders only for domains with opt-in keys (RTS), so other domains are unchanged. | `hotkeys.test.tsx` (1 new, fails before). `e2e/a11y-rts.spec.ts` "help overlay": 4 tests (2 rulesets x 2 themes) were expected failures, now plain passes. |
| G-RTS-177 | `a2b3670` | `Palette.tsx` remembers what had focus when it opened (same `rememberFocus`/`restoreFocus` as Help, Keys, overlays) and restores it on Esc, Close and Create; falls back to the map via a new `returnFocus` prop passed from `DirectorSurface.tsx`. Placement by click is untouched. | `buildFlow.test.tsx` (2 new; the first fails before). `e2e/keyboard-walk-rts.spec.ts` "closing the Build palette with Esc..." (2 tests) now plain passes. |
| G-RTS-170 | `0b62c4d` | `CommandCard.tsx`: the tooltip is placed above the whole card grid (below it when less than 160 px is free above), left edge clamped to the window; `rts.css`: `.dc-cc-tip { pointer-events: none }`. Still `position: fixed` (not clipped by HUD panels), still shown on focus, Esc still dismisses. | `commandCard.test.tsx` (2 new, fail before). New `e2e/rts-surface-d4.spec.ts`: 6 tests (2 rulesets x 1280, 1024, 390: for every card cell, the tooltip is inside the window, covers no cell, and no cell centre is under it) plus 2 (pointer from a cell straight to the cell above; tooltip on keyboard focus covers no cell; computed `pointer-events` is `none`). All 8 failed before, all pass after. |
| G-RTS-176 | `75ae34e` | `rts.css`, inside the existing `max-width: 760px` RTS block only: the HUD minimap shows (`display: block`, canvas `min(100%, 200px)` wide at the domain's aspect ratio) and the stacked order is map, minimap, selection, commands, then Orders, Inspector, Queue, Entities (`.dc-main { display: contents }` with `order`). The minimap already carries the domain's pointer and arrow-key handlers (role application, tab stop). | `e2e/rts-surface-d4.spec.ts` 2 tests at 390x844 (visible, inside the window, at least 100 px wide, no horizontal overflow, under the map, click moves the camera, ArrowLeft moves it); both fail before. `e2e/viewport-rts.spec.ts` "the minimap is still there" (2 tests) now plain passes. |
| status cells | this commit | `.crew/rts/platform-gaps.md` rows 170, 175, 176, 177: `fixed (D4, <commit>)`. Four 390x844 screenshots refreshed (they show the minimap). | |

Guards removed (only the `test.fail(process.env.RTS_KNOWN_DEFECTS !== '0', 'BLOCKED G-RTS-...')` line, one each): G-RTS-175 in `e2e/a11y-rts.spec.ts`, G-RTS-176 in `e2e/viewport-rts.spec.ts`, G-RTS-177 in `e2e/keyboard-walk-rts.spec.ts`. G-RTS-170 had no guard. Each spec was run on port 5181 as a plain check (section 3). The test titles still say "BLOCKED G-RTS-..." and the header comment in `a11y-rts.spec.ts` still says it is expected to fail: outside the authorised lines, so left for the conductor.

## 2. Stacked layout at 390 px (what changed and why)

The minimap alone, shown in its old HUD place, sat 810 px down a 844 px window after Orders, Inspector, Queue and Entities. A phone-sized window would have had to scroll past all of them to jump. So the RTS stacked order now puts the HUD (minimap, selection, commands) right under the map. The minimap is at y 515 (fantasy) and 494 (scifi, neutral) at 390x844, 200x200 px. The map, the side panels and every control keep their content; only their order changes, and only under `[data-layout='rts']` at 760 px and narrower. The tooltip, palette and keys changes are focus or `pointer-events` only. Screenshots: `<repo>/.crew/screenshots/rts-r7-rts-fantasy-skeleton-390x844.png` and the other three.

Same pattern elsewhere (G-RTS-175 "check the others"): axe `scrollable-region-focusable` run in a real browser over 114 states (setup dialog, Help, Keys, Build palette, four drawers or the stacked page; RealmCraft, OutpostCraft, Film, Crew, AWS; both themes; 1280x720, 1024x768, 390x844): 114 of 114 clean, and every element that really scrolls is a tab stop or holds a control. Script: `<repo>/.tmp/d4/scroll-probe.mjs`, output `.tmp/d4/scroll-probe.out`.

## 3. Checks (shared tree, `TMPDIR=$PWD/.tmp`, 171 GB free, own dev server on 5181, `BASE_URL`, `--output=.tmp/d4/...`)

| Command | Result |
| --- | --- |
| `npx vitest run` | 164 files, 1828 tests, all passed (33.8 s). `npx vitest run packages/surface`: 29 files, 256 tests passed (D3 ended at 246; 5 of the new ones are mine) |
| `pnpm typecheck` | exit 0, 0 `error TS` |
| `pnpm check:imports` | `import rules ok` |
| `pnpm check:no-driving` | `check-no-driving: ok` (includes the new spec) |
| `node scripts/check-colors.mjs` | exit 0 |
| `a11y-rts.spec.ts` | before: 4 expected failures (G-RTS-175), 4 passed; after: 8 of 8 plain passes |
| `keyboard-walk-rts.spec.ts` | after: 6 of 6 (the two Build palette tests now plain) |
| `viewport-rts.spec.ts` | before: 12 passed, 2 expected failures; after: 14 of 14 |
| `rts-surface-d4.spec.ts` (new) | 10 tests; 10 of 10 fail with the fix removed, 10 of 10 pass with it |
| `task-rts-fantasy`, `task-rts-scifi`, `rts-gates`, `surface`, `keyboard-walk` | 74 passed, 1 skipped (the CSP test needs the production build), 0 failed, 6.3 min. F2's uncommitted edits to `e2e/task-rts-shared.ts` and domain-rts were in the tree during this run |

Dev server only; the production-build e2e (`pnpm e2e:prod`) was not run, as instructed.

## 4. Existing domains (Film, Crew, AWS): pixel-neutral

- The four named specs on port 5181, `a11y`, `viewport`, `surface-usability`, `help`: **before 32 passed (46 s), after 32 passed (1.2 min)**.
- Rects of surface, viewport, HUD and `.dc-main` plus document width for film, crew, aws, both themes, three sizes, before and after (fix reverse-applied for "before"): **identical in 18 of 18**. Pixels: the PNGs that differ differ only inside the animated map canvas and, for crew-neutral at 1280, the same box (1003,134 to 1246,229) by which two runs of the same tree differ from each other (after versus after2: same 6829 pixels, same box). Files: `.tmp/d4/before`, `.tmp/d4/after`, `.tmp/d4/after2`.
- The Build palette now returns focus in Film, Crew and AWS too (it shares the component): probe shows focus on the Build button after Esc in all five domains, and F6 still selects in both RTS rulesets. No layout effect.

## 5. Flakes and notes

- `keyboard-walk-rts` RealmCraft Neutral failed once in the baseline run with `--workers=2` ("not reachable by Tab within 120 presses: Neutral"); it passed in 3 later runs including the final one. Not caused by these changes (it ran before them).
- `a11y-rts` OutpostCraft skeleton "every screen" failed once in a 5-spec run (workers 2) and passed in the next three runs.
- `first-run-rts` with my changes: 4 failures in the first 9 runs (game did not finish a build or training within 90 to 150 s at 4x: "Granary is ready." not shown, or units 4 instead of 5), then 0 failures in the next 6. With my changes reverse-applied: 7 of 7 passed. The failures came while F2 was editing `domain-rts` and `core` in the same working tree (the dev server hot-reloads them) and machine load average was about 30. I found no cause in these changes, but the sample does not exclude one. Rerun it on a quiet tree before relying on it.
- A tooltip with `pointer-events: none` can no longer be hovered. WCAG 1.4.13 "hoverable" is met in spirit: the same text is always in the card button's accessible description (`aria-describedby`) and in the status line, the tooltip is dismissible with Esc and persists on focus. Say so if a stricter reading is wanted.
- Limit in code: the "below the grid" fallback uses 160 px as the tooltip's height (comment `shortcut:` in `CommandCard.tsx`); a taller tooltip could reach the top of the window only when the card is within 160 px of it.

## 6. Remaining defects

- `e2e/user-helpers.ts` `pointerClick` still carries the G-RTS-170 workaround (move away and back); it can be removed now. Outside my paths.
- (Closed in section 7: the BLOCKED titles and the stale comment are renamed.)
- Still open from R7, not in scope: G-RTS-171 to 174, 178 to 182 (domain-rts, host, domain-aws, and the surface's 178 first-run help versus setup dialog and 180 generic "Run / play" help line).
- Unchecked: real touch and a real phone; Firefox and Safari (Safari does not focus a button on click, so the Build palette falls back to the map there; unit test covers that path); production build e2e.

## 7. Follow-up: double full stop in armed prompts (G-RTS-174 row note) and BLOCKED leftovers

**Defect.** Armed prompts that already end in a full stop (every RTS card prompt, e.g. "Click a resource to harvest.") showed `Harvest: Click a resource to harvest.. Esc to cancel.`, because the surface appended `.`.

**Fix.** `<repo>/packages/surface/src/hint.ts` has one helper, `endSentence(s)`: trims trailing spaces, commas, semicolons and colons, then adds `.` only when the text does not already end in `.`, `?`, `!` or `…`. Both joins use it and the join no longer adds its own stop: the hint bar (`computeHint`, armed branch) and the "Nothing to target at that spot. ... Esc cancels." reason in `<repo>/packages/surface/src/DirectorSurface.tsx`. An earlier commit (`f9416c1`) had stripped only trailing `.`; `endSentence` replaces its `withoutFinalStop` so `?`, `!`, `…`, `,` and `:` cannot double either. `computeHint` is now exported from `<repo>/packages/surface/src/index.ts` so the host test can use it.

**Tests.**
- `<repo>/packages/surface/src/hint.test.ts`: the armed hint with and without a final stop is identical; `endSentence` cases for `.`, `...`, `?`, `!`, `…`, `,`, `:`; a no-double-punctuation sweep.
- `<repo>/apps/host/src/hint-text.test.ts` (new): for every capability with a pick target in all five domains (Film, Crew, AWS, RealmCraft, OutpostCraft), the armed hint equals `<label>: <prompt without its final stop>. Esc to cancel.` and has no two adjacent punctuation marks after the label.
- Fails before: run against the pre-`f9416c1` `hint.ts`, both RTS cases and both new unit tests fail (the double stop); after: pass. `vitest --project surface --project host`: 46 files, 379 tests pass. `pnpm check:imports` ok; `pnpm -r typecheck` clean. (`renders.test.tsx` failed once in a full run under load and passed alone and in the rerun; the same flake class as section 5.)

**Film, Crew, AWS unchanged.** Film's three prompts have no final stop (`...send the group there`) and still read `<prompt>. Esc to cancel.`. Crew and AWS register no click-to-target command, so their armed hint is only the `click a <pick>.` fallback (not reached by any capability); the idle, selected, placing and result texts were not touched. The host test asserts the exact string for Film and both RTS rulesets, so only the removed duplicate stop differs.

**BLOCKED guards.** `grep -rn "BLOCKED G-RTS" e2e` now prints nothing, and `grep -rn "test\.fail(" e2e` prints nothing: no `test.fail(... 'BLOCKED G-RTS-...')` guard remains. The three test titles that still said BLOCKED (G-RTS-175, 176, 177 in `e2e/a11y-rts.spec.ts`, `e2e/viewport-rts.spec.ts`, `e2e/keyboard-walk-rts.spec.ts`) and the stale "expected to fail" comment in `e2e/a11y-rts.spec.ts` were renamed. Not run: the e2e specs with the new titles (title and comment edits only). `e2e/task-rts-shared.ts` still defines an unused `KNOWN_DEFECTS` constant (line 61), not a guard; left alone.
