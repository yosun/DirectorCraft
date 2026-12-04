# Requests from R3 (RTS domain integration)

Paths are absolute under `<repo>`. R3 edited only `packages/domain-rts/src/{capabilities,runtime,register,shortcuts,skirmish,save,reasons-ui}*`, `index.ts`, tests and fixtures of those, and its own `.crew` files. Gap rows are G-RTS-120 and up in `.crew/rts/platform-gaps.md`. What the host must do is in `.crew/rts/host-wiring.md`.

## To D2 (surface)

### R3-1 Key conflicts by archetype (G-RTS-121)
`keys.ts` binds every card capability to the context `page:<page>` and `buildKeymap` reports a second use of a chord in one context as a conflict that never fires. A command card for several kinds of unit and building has all of them on one page, and two commands that can never be on the card together (a Footman's and a Barracks' button, or the two factions' buttons) are flagged as a conflict. R3 works around it: `planFor` hands out keys that are unique on every page, so the second faction's buttons get fallback keys instead of the grid or mnemonic key their slot suggests (`capabilities-card.ts`, `KeyAllocator`). The fix is on the surface side: give `KeyBindingSpec` an optional `archetypes` list (taken from `capability.selection.archetypes`) and treat two bindings as overlapping only when their contexts are equal and their archetype lists intersect (or one is absent). R3 would then drop the allocator and give both factions the canonical key. A test that fails today: none (the workaround passes); the proof of the need is `capabilities.test.ts` "hotkeys: no key is used twice on one card page" and the fallback keys in `planFor(rts-scifi)`.

### R3-2 Refresh of the card and the palette on engine ticks (G-RTS-122)
The surface re-renders on a core change. An RTS changes resources every tick, but the core changes once per sync (2 s of game time) and per order, so the card's "Not enough gold" and the palette's reasons can be up to 2 s of game time old. The R4 panels subscribe to the engine themselves, so only surface-owned parts are stale. Suggested: `surfaceOptions({ refresh: (notify) => unsubscribe })`; the surface calls `notify` to recompute `cardModel` and the palette reasons, throttled to a few times per second. R3 would pass `(n) => runtime.view.subscribe(n)`.

### R3-3 Icon resolver (G-RTS-123)
Card icons and archetype art are art-slot ids (`rts-fantasy/highmark/melee/icon/none`). `Icon` shows the initials of the label for anything that is not a URL, a data URI or an inline svg, so the card has no pictures even when an art pack exists. Suggested: `surfaceOptions({ resolveArt: (ref) => string | undefined })` consulted by `Icon` and `Art` before the fallback. R3 would answer from the runtime's art pack (`rtsHandleOf(reg).setArt`).

### R3-4 Palette filter (G-RTS-127)
`searchArchetypes` lists every archetype with a `createCapability`, so the palette of RealmCraft shows both factions' buildings and greys the other faction's with "Your faction cannot use that." Suggested: an optional `EntityArchetypeRegistration.available?(view) => boolean` or `surfaceOptions({ paletteFilter })`, so the list shows only what this player can build.

## To R4 (renderer)

### R3-5 Placement judged by the engine (G-RTS-126)
`render/placement.ts` `evaluatePlacement` is R4's own check; it does not know the town-hall gap, the drop-off gap, the build radius, the power field, creep or reachability (`sim/build.ts` `validatePlacement` does). The surface lets the renderer's `previewPlacement` win over the archetype's, so the ghost can be green where the engine refuses. R3 registers an archetype `placement.preview` that calls `validatePlacement` (it is used only when the renderer has no `previewPlacement`). Suggested: `RendererDeps.judge?: (state, def, tx, ty, builder?) => string | null` called after the tile check, or call `validatePlacement` inside `evaluatePlacement` (builder = the first selected builder). Until then a refused site shows the engine's sentence in the result line at the click.

### R3-6 Nothing else
`createRtsRenderer` is called at registration with the runtime's `EngineView`; the preview map before a game (G-RTS-112) is provided by `RtsRuntime.state()` (a map with no entities, local player -1, spectator view). The renderer followed the map size change when a 96 or 128 tile game starts (checked in code, `renderer.ts` line 317), not in a browser.

## To the host (apps/host)

All in `.crew/rts/host-wiring.md`. The one that breaks a test today: `apps/host/src/domains.test.ts` line 13 asserts `reg.capabilities` equals `[]` for both rulesets (the R0 stub). It now has more than 30 capabilities. Replace the line with `expect(reg.capabilities!.length).toBeGreaterThan(30)`.

## To core (C2)

### R3-7 Epoch in the engine commit id (G-RTS-124)
`core.engine(d).commit` derives the command id from the kind and the tick (`engine:<domain>:sync:<tick>`), and a repeat of an id is a recorded replay. A second game in the same journal would therefore have its syncs at ticks 0, 20, 40 ... silently dropped (they repeat ids of the first game). R3 allows one `start-skirmish` per journal and treats "New skirmish" as the host's Reset (which offers an export first, R-m). If a second game in one save is wanted: `EngineCommit.epoch?: string` folded into the id (and into `recorded()` marks), set by the driver from the start command id.

### R3-8 Selection order (G-RTS-74, repeated)
Formations use the order of `ids` in the engine command; core sorts `entityIds` in the payload. R3 does not depend on the first unit leading. No action needed unless formations should follow selection order.

## To R2 (sim rules)

### R3-9 Resign belongs in the sim (G-RTS-120)
R3 implemented resign as a custom engine command (`registerCommand('resign')` in `skirmish.ts`) that sets every own unit and building to 0 hit points with no killer; the victory system then ends the game. It works and is journaled and replayed like any order, but a rule that decides a match should live with the rules: add a `resign` command to `EngineCommandSchema` (and an alert), and R3 will switch the converter in `capabilities-orders.ts` (`case 'resign'`). Also useful: `ReasonCode`s for "not your side" and "game over" (R3 has them in `reasons-ui.ts` for now).

## To R5 (AI)

None. `skirmish.ts` `buildSetup` uses `attachAi` for each computer slot (difficulty, personality; no cheat flags are exposed on the setup panel yet). One computer player count of 0 means a practice target: a second slot with `controller: 'human'` that nobody commands (used by the golden journals so they do not depend on AI behaviour).
