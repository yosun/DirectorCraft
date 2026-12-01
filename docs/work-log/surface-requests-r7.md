# Requests from R7 (e2e and production-bar gates for the RTS vertical)

Paths are absolute under `.`. R7 changed only `e2e/**`, `playwright.config.ts`, `scripts/check-no-driving.mjs` and its test, `tasks.md`, `roadmap.md`, `TRACEABILITY.md`, `docs/rts/platform-gaps.md` (rows G-RTS-170 to 181, status of 162), `docs/work-log/surface-requests-r7.md`, `docs/evidence/r7/`, `docs/screenshots/rts-r7-*.png` and `docs/work-log/done-r7.md`. Each request below has a spec in `e2e/` that is an expected failure (reported BLOCKED) until the owner fixes it; `RTS_KNOWN_DEFECTS=0` runs them as plain checks to read the failure.

## To surface (D)

### R7-S-1 (P2, G-RTS-170) Card tooltips cover the cell above
A tooltip over a command-card cell can itself be hovered and stays under the pointer, so it covers the cell above. A pointer arriving on a cell from the row below cannot click the cell above it until it leaves the card and comes back from the map side. Make the tooltip `pointer-events: none`, or close it when the pointer leaves its cell.

### R7-S-2 (P2, G-RTS-175) The help overlay's key list has no keyboard access
`.dc-help-keys.dc-scroll` scrolls and has no tab stop: axe `scrollable-region-focusable` (serious) in the RTS help overlay, both rulesets, both themes. Spec: `e2e/a11y-rts.spec.ts` "help overlay". Give it `tabindex="0"` and an accessible name.

### R7-S-3 (P2, G-RTS-176) No minimap at 390 px
The stacked layout (window 760 px and narrower) shows no minimap. X10 allows a stacked layout or a "desktop recommended" screen; the RTS has the first without a way to jump across the map. Spec: `e2e/viewport-rts.spec.ts` "the minimap is still there".

### R7-S-4 (P2, G-RTS-177) Focus is lost when the Build palette closes
Esc on the top-bar Build palette leaves `document.activeElement` on `<body>`. Help, Keys, Saved games and Art Studio give focus back. Spec: `e2e/keyboard-walk-rts.spec.ts` "closing the Build palette with Esc leaves focus in the game".

### R7-S-5 (P3, G-RTS-178) First-run help and setup dialog are open together
On a clean profile the setup dialog sits on top of the help text and hides most of it. Open the setup after "Got it", or fold the help into the setup. Screenshot: `docs/evidence/r7/firstrun.png`.

### R7-S-6 (P3, G-RTS-180) Generic help line
The RTS help overlay lists "Run / play. Results land in the Queue. Start playback or work with the domain's own buttons." A game has no playback. Let the domain say what its first list holds.

## To domain-rts (F1)

### R7-F-1 (P3, G-RTS-172 and G-RTS-171) Storage failure and reload
(a) The failure banner says the game is paused about 2 s before the runtime stops it (ticks 21 to 40 in the recorded run); while stopped `rts().paused` is false. (b) A reload or a load from a file stands at the last sync, up to 19 ticks behind the pause (G-RTS-171, P2): keep the pause tick. (c) A pause followed by a reload within about 50 ms is lost because the journal write is still queued (G-RTS-182, P3): flush on `pagehide`. Specs: `e2e/task-rts-shared.ts` "12b reload mid-game: same tick, same hash, same counts" (expected failure), "12c" (passes with the weaker wording).

### R7-F-2 (P2, G-RTS-173) The ghost ignores the power field
Foundry Bay and the other powered Outpost buildings show "You can build here. Click to place it." outside the field and are then refused with "Build inside the power field of a power building." Spec: `e2e/task-rts-shared.ts` "5b the ghost of a building that needs power ..." (OutpostCraft only, expected failure).

### R7-F-3 (P2, G-RTS-174) No click harvests a vent under the player's own extractor
Right-click: "Nothing to repair." Armed Harvest: "Nothing to target at that spot. Click a resource to harvest.. Esc cancels." (double full stop). The typed phrase works, so the tech chain spec uses it.

### R7-F-4 (P3, G-RTS-181) Click on a unit's own spot misses
The pick area is the sprite above the unit. A click at the unit's feet misses by under half a tile.

## To domain-aws (G)

### R7-G-1 (P3, G-RTS-179) Flaky property test
`packages/domain-aws/src/s3.test.ts` "property: lowercase alnum/hyphen names with alnum ends are accepted; any uppercase letter is rejected" failed once in two full runs (seed 1768420723, counterexample "xn--0a"). The generator can build the prefix `xn--`, which S3 reserves.
