# RTS host wiring (R3, for the host stream)

Everything below is in `apps/host` or in the page around it. R3 changed nothing there. The domain is finished and tested headless and in jsdom with a fake scheduler (`packages/domain-rts/src/host.test.tsx` is the minimal host: copy its `mount` function). It has not been seen in a browser: no `pnpm build`, e2e or dev server was run for this stream.

Paths are absolute under `.`.

## 1. What a host gets from the package

```ts
import { registerRtsFantasy, registerRtsScifi, rtsHandleOf, mountRts, importSave, parseSave } from '@directorcraft/domain-rts';
```

| Export | Use |
| --- | --- |
| `registerRtsFantasy(opts?)`, `registerRtsScifi(opts?)` | A fresh `DomainRegistration` per call (RealmCraft `rts-fantasy`, OutpostCraft `rts-scifi`). The no-argument call is what `domains.ts` already does. Options: `art`, `artLabel`, `hooks`, `edgeScroll`, `scheduler`, `runtime`. |
| `mountRts(registration, core, win?)` | One call per core: attaches the runtime to the core (loads the game found in the journal), starts it on `requestAnimationFrame`, pauses it while the tab is hidden. Returns `{ runtime, tick, dispose }`. |
| `rtsHandleOf(registration)` | `{ runtime, renderer, setArt(pack), hooks }` behind a registration. |
| `parseSave(text, { rulesetId, rulesetHash })`, `importSave(store, save)` | Load a saved game file into an EMPTY store. |
| `sim`, `render`, `panels` | Namespaces for the engine, renderer and panels (the package `exports` map is unchanged). |

## 2. Domain list (`apps/host/src/domains.ts`)

The two entries stay as they are (`id`, `label`, lazy `import`). `App.tsx` calls `register()` inside `createCore({ registrations: [register()] ... })`, which loses the registration object. Change `loadCore` so it keeps it:

```ts
const reg = register();                                   // keep this object
const c = createCore({ registrations: [reg], clock: { now: () => Date.now() }, ids: seededIds(store), store });
const mount = mounts.get(entry.id) = entry.mount?.(reg, c);   // new optional hook on DomainEntry
```

and give the two RTS entries a `mount`:

```ts
{ id: 'rts-fantasy', label: 'RealmCraft', load: ..., mount: async (reg, core) => (await import('@directorcraft/domain-rts')).mountRts(reg, core) }
```

(`mountRts` is synchronous; load the module in `load()` and call it from `mount`.) Then:

- pass `tick={() => mount?.tick()}` to `<DirectorSurface>`. Recommended, not required: an order without the stamp carries the engine tick in its own arguments (`args.at`), so replay is the same either way;
- on a domain switch, Reset, Load or unmount call `mount.dispose()` BEFORE the core is dropped (it stops the frames and detaches from the core);
- the switcher keeps one core per domain (R-i). A hidden domain must be disposed or the game keeps running behind the other one: dispose when the surface for that domain unmounts, mount again when it shows (the journal makes that a reload: resumes at the last sync, at most 2 s of game time back).

Also update the comment above the two entries (they are no longer stubs) and `apps/host/src/domains.test.ts` line 13: it still asserts the R0 stub (`expect(reg.capabilities).toEqual([])`); with this stream both rulesets register more than 30 capabilities. Suggested: `expect(reg.capabilities!.length).toBeGreaterThan(30)`. That is the only failing test in the full `npx vitest run` (2 cases, both host).

## 3. The real scheduler

`mountRts` uses `createBrowserScheduler(window)` from `runtime-browser.ts`, the only file in the package that touches `requestAnimationFrame`, `performance.now` and `document.visibilityState`. Nothing runs at import. A host that wants its own timer passes a `Scheduler` (`{ now, request(cb), cancel(h) }`) with `runtime.useScheduler(s); runtime.start()`. The runtime's driver is the fixed-step accumulator of `sim/driver.ts`: 10 ticks per second of game time, at most 8 ticks per frame, a frame longer than 250 ms counts as 250 ms, a hidden tab accumulates nothing and its first frame back is discarded. Pause and speed (0.5x to 4x) are journaled commands (`pause`, `resume`, `set-speed`) that the runtime follows. An open overlay that says `pauseClock` holds the game (the game menu and the result screen do). The engine runs on the main thread (shortcut: a worker is the upgrade if play-testing at 400 units shows long frames).

## 4. Storage

- The journal of a 30 minute game is about 5.5 MB (a snapshot of 80 to 190 KB per minute of game time, see G-RTS-81). `localStorage` (about 5 MB for the whole origin) is not enough: use core's IndexedDB store for the two RTS domains: `openIndexedDbStore(window.indexedDB, { name: 'dc:journal:rts-fantasy', legacy: localStorage })` (async preload: `await` it before `createCore`), and flush on `pagehide`. Request H-1 in `docs/work-log/surface-requests-c2.md` has the details.
- A failed write (full storage, another tab) pauses the game: the runtime sets `status().kind === 'storage-failed'` with a sentence, the Game panel shows it with a "Try again" button (`runtime.retry()` re-commits the same sync). The host's own banner (`StorageBanner`, `core.storageHealth()`) shows the store's reason at the same time; when the host's store retry succeeds, call `runtime.retry()`. Nothing is dropped: the failed commit is kept and repeated with the same id.
- A recorded hash that the engine does not reproduce on reload is flagged on screen by the surface's own engine banner (`core.engineHealth()`, "The game and its saved record disagree.") and `runtime.status().diverged`; the game continues from what the engine computed and the journal is left as recorded.
- Keys: `dc:journal:<domain>`, `dc:groups:<domain>`, `dc:camera:<domain>` (D2-H-3) belong to the session. R-m Reset removes all three and keeps `dc:settings`.

## 5. Reset, new skirmish, save and load

- One `start-skirmish` per journal (G-RTS-124). "New skirmish" is the host's Reset (R-m): confirm, offer the journal export, `mount.dispose()`, remove the keys, remount. Give the package the hook: `rtsHandleOf(reg).hooks.onNewSkirmish = () => openResetDialog(domain)` (the game menu and the result screen call it; without it they say "use Reset on the page").
- Save: the game menu has "Save game to a file" (downloads `<domain>-save.json`, the whole journal plus a header: format, version, ruleset id and hash). Nothing for the host to do.
- Load: set `hooks.onLoadSave = (save) => { ... }`. The host creates a fresh store for the domain, `importSave(store, save)` (refuses a non-empty store), remounts the domain. The file is validated by `parseSave` (format, version, ruleset id; a different ruleset hash only warns: the engine then reports the snapshot as unreadable and the game as unavailable, journal untouched). The game then resumes from the last snapshot like any reload.
- Save slots (G-RTS-64) are host work on the same format: keep named copies of the journal text under `dc:save:<domain>:<name>` (or in IndexedDB) and load them through `onLoadSave`.

## 6. Art Studio and art packs

`addon-art` is composed by the host (domain-rts never imports it). Mount the studio as `docs/rts/art-addon.md` section 2 says. To use a pack in the game:

1. `parseArtPack(text)` gives `pack.lookup(slotId)`: a data-URL strip with `frames`, `cell`, `team` and `mirrored`.
2. The renderer wants decoded images: wrap it once, `decode(strip)` to an `ImageBitmap` or canvas (cache per slot id), and optionally `recolour(image, teamRgb)` with addon-art's `extractTeamMask` and `recolourTeam` (G-RTS-114, host or R6).
3. `rtsHandleOf(reg).setArt(adapter)` (or pass `art` to `registerRts*`). Missing slots return `undefined`: the renderer draws R4's placeholders and says "Placeholder art (not generated)". Pass `artLabel: 'AI generated (fal.ai)'` for generated packs; any other art keeps its own label.
4. Card icons stay initials until the surface can resolve art refs (G-RTS-123).

The studio makes no network call until the person presses Generate; the offline check must pass with it idle.

## 7. CSP (owner decision, G-RTS-90)

The deployed policy is `connect-src 'self' blob:`. With the studio mounted every call to fal is blocked. The origins the add-on uses: `https://queue.fal.run` (jobs), `https://rest.fal.ai` (uploads), `https://api.fal.ai` (the connection check) for requests and `https://*.fal.media` (images) for downloads. `fal.run` is not called and is not on the key list. The `DC_ALLOW_FAL=1` build opens exactly these four and `apps/host/src/csp.test.ts` checks they match the add-on's `KEY_HOSTS`. Whether to open them is the owner's decision (key handling is in `art-addon.md` 3.1: the key stays in memory unless "Remember on this device" is ticked). Until then the studio shows the error in plain words and the game is unaffected. Keep `connect-src` closed in the build used for the offline check.

## 8. e2e and probes

- `window.__dc.rts()` (read only) returns `{ ruleset, status, tick, hash, paused, speedPermille, local, players[{ resources, supply, units, buildings }], entities, gameOver, diverged }`. `hash` is the engine's own hash (engine state between syncs is not in `core.probe.hash()`).
- The map is a canvas (`data-testid="rts-battlefield"`, attributes listed in `docs/work-log/done-r4.md`); counts come from the probe and the panels, never from pixels.
- A user-task spec starts with the setup dialog that opens by itself when the domain has no game ("New skirmish", labelled fields, "Start skirmish"). Typed command shortcuts are fixed phrases ("command shortcuts", not an AI); examples are listed under the typed box.
- The e2e domain lists (`e2e/a11y.spec.ts`, `viewport.spec.ts`, `first-run.spec.ts`, G-RTS-03) need the two ids.
- Keys: command keys are on the card (T train, U research, B build, M move, ... for RealmCraft; the Q W E / A S D / Z X C grid for OutpostCraft); F6 idle worker, F7 army, F8 town hall; Esc opens the game menu when nothing else is open. The Keys panel lists every binding and the surface's own probe `surfaceKeys()` has no conflicts for either ruleset (checked in `host.test.tsx`).

## 9. Requests to others (summary; full text in `docs/work-log/surface-requests-r3.md`)

D2: key conflicts by archetype (R3-1), refresh on engine ticks (R3-2), icon resolver (R3-3), palette filter (R3-4). R4: placement judged by the engine (R3-5). Core: epoch in the engine commit id (R3-7). R2: resign in the sim (R3-9). Host: this file.
