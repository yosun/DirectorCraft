# Surface requests from fc-a (RTS finish-core, worker A)

Nothing in `packages/surface/**`, `apps/host/**` or `packages/core/**` was edited. One request stands.

## SR-fc-a-1 Selection cap and live box preview (G-RTS-72)

- Need: a selection cap from the ruleset data (WC2 9 units, SC1 12) and a preview highlight while a box is dragged.
- Why the domain cannot do it: the surface selects (`pointer.ts` `entitiesInRect` on pointer up, `DirectorSurface.tsx`); domain-rts only sees the selection when an order is given. Refusing a 40-unit order would hide the cap, not enforce it.
- Wanted change: `SurfaceOptions.selectionCap?: number` (domain-rts would pass a value from rule parameters) and a `previewSelection` prop on the renderer.
- Not done in the domain: nothing. `G-RTS-74` (order of selection) is worked around: ids reach the engine in numeric order.

## Note for the surface owner (no change asked)

Casters and ground units now have a fourth kind of cell: the root card page opens "Special" at row 3, column 3 (the cell Self-destruct held; Self-destruct moved onto the Special page). The root page has no free letters (26 keys), so the new commands (tier upgrade, Load, Unload, Auto-cast, Self-destruct) share one sub-page. A surface change that scopes key conflicts by archetype (request R3-1) would let them sit on the root page again.
