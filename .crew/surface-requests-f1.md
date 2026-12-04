# Requests from F1 (domain-rts fixes)

Paths are absolute under `<repo>`.

### F1-S-1 (P3, wording only) `RendererContract.previewPlacement` says "under the pointer" but receives the snapped world point
`packages/core/src/registry/types.ts` line 341 and `packages/surface/src/contract.ts`. The surface calls `previewPlacement(world, ...)` after `toWorld` and `snap`
(`DirectorSurface.tsx` `judge`), so the argument is world tiles, snapped to the footprint origin when the renderer supplies `snap`, not viewport px.
domain-rts read it as viewport px (G-RTS-144) and judged the wrong tile. Wanted: say so in the doc comment ("the point `toWorld` and `snap` produced,
the same one `placement.toCommand` gets"). domain-rts is fixed on its side (`.crew/rts/placement-units.md`). Gap G-RTS-150.

### F1-S-2 (P2) The command card keeps the Train page when the selection changes to other units
Seen in Chromium with real input (`.tmp/f1/e2e.mjs`, both rulesets): click the town hall, open its Train page, then recall control group 1 (the workers). The card shows only "Back"
(`surfaceCard()` page `train`, cells `back`), so Move, Attack and Build are not on it and their hotkeys (M, A, Q, E) do nothing until the player presses Back.
Wanted: when the selection changes and the current page has no command for it, show the root page (or reset `cardPage` on a selection change). Gap G-RTS-151.

### F1-S-3 (P2) Focus falls to `<body>` when the card page changes, so every hotkey is dead
Same run: after a click on the card's Back button (or a page button) the button unmounts and `document.activeElement` is `BODY`. The surface's keyboard layer lives on the surface root, so
M, A, 1, F6 and the rest do nothing until the player clicks the map. Wanted: when the focused element is removed by a card page change, focus the surface root (the same fix as G-RTS-147).
Gap G-RTS-152.

