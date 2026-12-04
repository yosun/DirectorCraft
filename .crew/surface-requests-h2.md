# Requests from H2 (host owner, RTS vertical)

Paths are absolute under `<repo>`. H2 changed only `apps/host/**`, `.crew/done-h2.md`, this file, gap rows G-RTS-140 and up (and the Status cells of G-RTS-03, 56, 64, 90, 92, 93, 94, 114) in `.crew/rts/platform-gaps.md`, and, to give the host a workspace link to `@directorcraft/addon-art`, the host `package.json` and its importer entry in `pnpm-lock.yaml` (no new package: `pnpm install --frozen-lockfile --offline` reports "Lockfile is up to date"). Every defect below was seen in the real production build in Chromium (Playwright, real pointer and keyboard). Screenshots are in `<repo>/.crew/screenshots/`.

## To R3 (domain-rts: capabilities, runtime, register, save)

### H2-R3-1 (P0, blocks the mouse) Orders that need a target are refused before the player can give a target
`packages/domain-rts/src/capabilities.ts` lines 275 to 286 (`order-would-take-effect`). The surface checks a capability's prerequisites when it builds the command card and when it handles a right-click, and it does so with no target yet. `commandsFor(ctx)` then returns `'no-target'`, `dryRun` is skipped, the prerequisite answers "Choose a place or a target for this order.", and the surface treats the order as ineligible:
- every card button that needs a place or target (Move, Attack, Harvest, Repair, Rally point, Land, Build Granary and the other build buttons) is `aria-disabled` with that reason and clicking does nothing (nothing arms);
- the hotkey (M, A, ...) dispatches the order unaimed and gets "not sent";
- right-click on the map with a worker selected answers "Move cannot run: Choose a place or a target for this order. Other commands here: Attack: Choose a place or a target for this order."

Repro (fantasy and scifi, same result): start a skirmish, click the map, F6, right-click the ground. `window.__dc.last()` is `{ok:false, reason:"Move cannot run: Choose a place or a target ..."}`. The same orders work from the typed Command shortcuts box ("move selection to 20, 18", "build granary near base", "attack selection to 40, 22"): the engine is fine, the check is early. Wanted: when the command has no target yet, the prerequisite must return `true` for kinds that take a target (`ctx.command.target === undefined` and `cmds === 'no-target'`), and only the real dispatch (with the target) runs the dry run. Unit tests passed because they always dispatched with a target. Gap G-RTS-142. Evidence: smoke checks "MOUSE right-click move is accepted" (FAIL, both rulesets).

### H2-R3-2 (P1) Attach starts the driver unpaused when the journal says paused
`packages/domain-rts/src/runtime.ts` `resume()` line 259: `setPaused(this.driver, false)` while `this.clock = st.clock` holds `paused: true`. After a reload or a domain switch the probe says `paused: true` and the clock still runs (tick 40 to 55 in 1.5 s, measured in the browser). The host works around it (`mountSession` journals the pause again; see the `shortcut:` comment in `apps/host/src/rts/session.ts`). Wanted: `setPaused(this.driver, st.clock.paused || this.hold)`. Remove the host workaround afterwards. Gap G-RTS-143.

### H2-R3-3 (P2) Art options
`RtsRegisterOptions` has no `recolour` (renderer dep `recolour?: (img, team) => ArtImage`), so a pack that carries addon-art's magenta team ramp shows the ramp in every player's colour. Wanted: `recolour` in `RtsRegisterOptions` (and in `RtsHandle.setArt` as an optional second argument), passed to `createRtsRenderer`. The host would answer with addon-art's `extractTeamMask` and `recolourTeam`. Gap G-RTS-140.

### H2-R3-4 (P2) Storage failure from the game panel
The Game panel's "Try again" calls `runtime.retry()` only. With the IndexedDB store the store itself is blocked after a failed write (`health().blocked`), so the retry cannot succeed until `store.retry()` ran. The host's banner button does both and works (verified in the browser). Wanted: `hooks.onRetryStorage?: () => Promise<void>` called by the panel before `runtime.retry()`. Gap G-RTS-145.

### H2-R3-5 (P2) Loading from the game menu
`register-panels.tsx` line 310: the file is read with `f.text()` and parsed with no size limit (a 2 GB file freezes the tab), and `parseSave` appends the first schema issue in brackets to its error ("(events.0.seq: Invalid input: expected number, received undefined)"), which is not plain words. The host's own Saved games drawer checks size first and strips the bracket (`apps/host/src/rts/saves.ts`); the game menu path cannot. Wanted: a size check before `text()` and no schema text in `parseSave` errors. Gap G-RTS-145.

## To R4 (renderer) and D2 (surface)

### H2-R4-1 (P0 for building by mouse) Placement judges the wrong tile
Build palette, pick Granary, hover anywhere on the map: the placement banner says "That spot is off the map." over the explored ground next to the town hall and "You have not explored that ground yet." elsewhere, so no building can be placed with the pointer (the ghost is drawn at the pointer, only the tile the check uses is wrong). `render/placement.ts` line 85 is the source of the sentence. Probable cause: the world point the surface hands `previewPlacement` and `toCommand` is not in the renderer's tile units (camera is `{x: 15.28, y: 12.5, zoom: 1}`), or `snap` is not applied. Repro: `<repo>/.tmp/h2/explore11.mjs`. Evidence: smoke check "MOUSE palette placement is accepted" (FAIL both rulesets). Gap G-RTS-144.

### H2-D2-1 (P2) Hotkeys are dead after the first overlay closes
The setup dialog opens by itself when the page shows the domain, with focus on the host's switcher button. When the dialog closes (Start skirmish) focus goes back to that button, which is outside the surface root, so F6, F7, F8, B, Ctrl+1 and the rest do nothing until the player clicks the map. Wanted: when the element that had focus before the overlay opened is outside the surface root, give focus back to the surface root. Repro: `<repo>/.tmp/h2/explore14.mjs`. Gap G-RTS-147.

### H2-D2-2 (P2) Layout at 1280x720
The map is 980 by 240 px (a third of the window): the HUD rows, the shortcuts row and the bottom panels (minimap, selection, inspector, commands) take the rest. The setup dialog lives inside that 240 px map area: it is clipped (the "Difficulty" field and the Start skirmish button are below the fold of the dialog and need a scroll inside it). Screenshot `<repo>/.crew/screenshots/rts-fantasy-00-setup-clipped-1280x720.png`. At 1024x768 and 390 px the layout stacks correctly (see the `-05-` and `-06-` screenshots). Gap G-RTS-146.

### H2-D2-3 (P3) Let the host open the Reset dialog
The game menu's "New skirmish" must open the surface's Reset dialog (confirm and export). The host closes the menu and presses the surface's own button through the DOM (`App.tsx`, `document.querySelector('[data-testid="reset-open"]')?.click()`). Wanted: a `DirectorSurface` prop such as `resetRequest?: number` (a counter the host bumps) that opens the same dialog.

## To R6 (addon-art)

### H2-R6-1 (P3) `IdbFactoryLike` is not assignable from the DOM's `IDBFactory`
`packages/addon-art/src/cache.ts` types `onupgradeneeded` and friends with an `unknown` event, which a real `indexedDB` does not satisfy under `strictFunctionTypes`; the host needs `win.indexedDB as unknown as IdbFactoryLike` (`apps/host/src/rts/ArtDrawer.tsx`). `art-addon.md` section 2 shows the call without the cast. Wanted: callbacks typed with `any` (as core's `IdbFactoryLike` does, which the real factory satisfies). Gap G-RTS-141.

## To the owner (infra, G-RTS-90)
Nothing changed. The deployed policy stays `connect-src 'self' blob:`. The Art Studio detects it (a same-site HEAD of the page header, `<meta>` policies and the browser's own violation report) and says: "Art generation needs network access to fal.ai; this site's security policy blocks it. Run locally or ask the owner to allow queue.fal.run." Local preview builds can opt in with `DC_ALLOW_FAL=1 pnpm --filter @directorcraft/host run build` (adds `https://queue.fal.run https://rest.fal.ai https://*.fal.media` to `connect-src` of a `<meta>` policy; default off). The owner's ask in G-RTS-90 should also name `https://api.fal.ai` only if the studio's connection check is ever surfaced (the host never calls it).
