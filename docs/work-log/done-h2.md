# H2 done: host wiring for the RTS vertical (RealmCraft and OutpostCraft)

Paths are absolute under `.`. Owned and edited: `apps/host/**`, this file, `docs/work-log/surface-requests-h2.md`, gap rows G-RTS-140..147 and the Status cells of G-RTS-03, 56, 64, 90, 92, 93, 94, 114 in `docs/rts/platform-gaps.md`, screenshots `docs/screenshots/rts-*.png`. One root file was touched so the host can import the art add-on: `pnpm-lock.yaml` (the `apps/host` importer gains `@directorcraft/addon-art: workspace:*`, same three lines as the other workspace links; `pnpm install --frozen-lockfile --offline` answers "Lockfile is up to date"; no new package, no `pnpm add`). Nothing in `packages/**` or `infra/` was edited, nothing deployed. `docs/work-log/surface-requests.md` (another session's edit) was left alone.

**Headline.** The games run in the real production build in Chromium: start, train, build (typed), attack-move (typed), pause, resume, reload mid-game, switch domains, save, load, New skirmish, storage failure and retry, Art Studio under the deployed policy. Two things that matter to a player do NOT work and belong to other owners, both found only in the browser: **no order that needs a target can be given with the mouse or the command card** (G-RTS-142, R3) and **no building can be placed with the pointer** (G-RTS-144, R4/D2). Typed command shortcuts and Train work, so the games are playable but not by mouse.

## 1. What landed (host)

| Area | Where | What |
| --- | --- | --- |
| Domain list | `apps/host/src/domains.ts` | Real registrations for `rts-fantasy` (RealmCraft) and `rts-scifi` (OutpostCraft), `rts: true` flag, `load()` returns a factory that takes `{artLabel}`. Five entries. `domains.test.ts` fixed (was asserting the R0 stub). |
| Code split | `apps/host/src/rts/*` | All RTS glue is reached by dynamic import only (`session.ts`, `RtsGate.tsx`, `RtsDialogs.tsx`, `ArtDrawer.tsx`); the shell imports `rts/registry.ts` (types and a request bus). First attempt pulled the whole engine into the entry chunk through one static import (`saves.ts` from `App.tsx`); fixed, see the numbers below. |
| Scheduler and lifecycle | `rts/session.ts`, `rts/RtsGate.tsx` | `mountRts` (rAF, hidden tab pauses) runs only while the domain's surface is shown. Leaving a domain journals a pause and stops the loop; coming back finds the game paused and resumable. Reset and Load stop the loop first. |
| Storage | `rts/session.ts` `openRtsStore` | IndexedDB journal with async preload (`dc:journal:<id>`), flush on `pagehide` and when the tab hides, migration of an existing localStorage journal (old key removed once it is safe), fallback to localStorage or memory with a plain-words notice. Other domains stay on localStorage. Storage failure: the existing `StorageBanner` shows the store's reason and a "Try again" button (`store.retry()` then `runtime.retry()`); the game pauses by itself. |
| New skirmish (R-m) | `App.tsx` `resetDomain` | The surface's Reset is labelled "New skirmish" (confirm, offer journal export), the game menu's "New skirmish" and the result screen's "play again" open the same dialog. Confirm empties the IndexedDB journal; a refused clear keeps the game and says why. `dc:camera:<id>` now goes with the session; `dc:settings` (key remaps) stays. |
| Persistence | existing plus camera | Selection, groups, camera, key remaps, theme survive a reload (checked in the browser: selection and camera identical after reload). |
| Save and load | `rts/saves.ts`, `rts/RtsDialogs.tsx` | "Saved games" drawer: download the game as a file; named slots in the host's own IndexedDB database (`rts/hostDb.ts`, G-RTS-64 done in the host); load from a slot or a file. File checks: not empty, at most 64 MB (checked before reading), format, version (a newer one is refused), ruleset id, then ruleset hash (a different hash is a warning, the player decides). Loading asks first, offers the current game as a download, and a load that cannot be written puts the previous game back. The game menu's own Load goes through the same confirmation. |
| Art Studio | `rts/ArtDrawer.tsx`, `rts/artStudio.ts`, `rts/artPackAdapter.ts` | "Art Studio" button opens a drawer with addon-art's `ArtStudioPanel`: slots from `enumerateArtSlots` mapped with `slotSpecFromArtSlot` (role labels from unit and building names), a style guide written by the host from the ruleset (the ruleset has none, G-RTS-94), credentials store, fal client, pipeline, IndexedDB cache. Packs are stored in the host IndexedDB, decoded once and looked up by slot id behind `setArt` (placeholders until decoded and for missing slots; label "AI generated (fal.ai)"). Generated, imported, exported packs, "Go back to placeholder art". The studio lives outside React state, so closing the drawer does not stop a run. |
| No network until Generate | `artStudio.ts` | Nothing calls fal on creation, mount, load, model choice or estimate (fetch spy tests, and Chromium request log: 0 external requests with the drawer open). Before Generate the studio reads the page's policy (`<meta>` policies and the response header of this same page, one same-site HEAD) and the browser's violation report, and if `connect-src` blocks fal it says: "Art generation needs network access to fal.ai; this site's security policy blocks it. Run locally or ask the owner to allow queue.fal.run." Checked in Chromium under the deployed policy: message shown, 0 external requests. |
| CSP opt-in | `apps/host/src/csp.ts`, `vite.config.ts` | `DC_ALLOW_FAL=1` on a build adds a `<meta>` policy equal to the deployed one with `https://queue.fal.run https://rest.fal.ai https://*.fal.media` appended to `connect-src` (no `frame-ancestors` or `upgrade-insecure-requests`, a meta policy cannot carry the first and the second breaks plain-http preview). Default off. Default build HTML has no policy of its own (checked in the built `index.html`); a test proves the copy of the deployed policy equals `infra/hosting.config.json` and that the opt-in changes `connect-src` only. The deployed header and `infra/` are untouched (G-RTS-90 stays the owner's). `vite dev` has no policy, so it needs no flag. |
| Probes | surface + `rts` probe | `window.__dc.rts()` is present in the production build (read in Chromium) with ruleset, status, tick, hash, paused, speed, players, entities, gameOver, diverged. |
| Layout | existing nav | Five switcher buttons plus "Saved games" and "Art Studio" wrap in the existing flex nav; no overlap at 1280x720 and 1024x768, stacked at 390 px (screenshots below). No "desktop recommended" screen was needed. |
| Flake | `journal-load.test.ts` | The 1,000-move FilmCraft budget now counts this process's CPU time (`process.cpuUsage`), not the wall clock; wall time is still recorded in `.tmp/journal-load.json`. It was a wall-clock flake (1,082 ms against 1,000 ms at a load average of 27, R3's report). Last run, journal load of 1,000 commands, CPU ms (wall ms): Film 262 (191), Crew 73 (63), AWS 78 (50); the figures are CPU time of the process, which can exceed the wall time by a few ms. |

## 2. Checks (this session, shared tree, TMPDIR and PLAYWRIGHT_BROWSERS_PATH under the repo, 13 GB free)

| Command | Result |
| --- | --- |
| `pnpm typecheck` | passes for every package (check:imports first, then `pnpm -r`). |
| `npx vitest run` (whole repo) | 157 files, 1744 tests, all passed (98.7 s). Host project alone: 15 files, 108 tests passed. |
| New or changed host tests | `domains.test.ts` 5, `App.rts.test.tsx` 7, `csp.test.ts` 11, `rts/saves.test.ts` 16, `rts/session.test.ts` 14, `rts/artStudio.test.tsx` 15, `persist.test.ts` (camera key), `journal-load.test.ts` (CPU budget). |
| `pnpm build` | built (about 0.3 s; Vite 8 / rolldown). |
| `pnpm check:imports` | `import rules ok`. `pnpm check:no-driving` ok. `node scripts/check-colors.mjs` exit 0 (it does not scan `apps/host`). |
| `pnpm check:bundle` (gzip per route, budget 500 kB) | initial 142.7; FilmCraft 414.6; timeline widget 145.0; CrewCraft 162.0; AWSCraft 172.7; RTS engine chunk (RealmCraft and OutpostCraft share it, both rulesets are in one chunk) 242.9; RTS with host glue (`session.ts`) 245.6, with `RtsGate` 246.0, with Saved games 249.1, with the Art Studio opened 279.5. All ok. Baseline at HEAD with the same packages, same command: initial 140.3, Film 412.3, timeline 142.7, Crew 159.6, AWS 170.3, RTS 240.2. So the other three routes grew by 2.3 kB gzip each (shell code in `App.tsx`: request bus, notices, reset and load flow, lazy wrappers), not by any RTS code. The first build of this work had pulled the engine into the entry chunk (initial 244.4 kB, Film 516.3 kB, over budget); fixed before the numbers above. |

## 3. Browser smoke (production build, Chromium 1255 via Playwright, real `page.mouse` and `page.keyboard`, `window.__dc` read only)

Scripts (kept, not part of the suite): `.tmp/h2/smoke.mjs <ruleset>`, `smoke2.mjs`, `smoke3.mjs`, `smoke4.mjs`, served with Vite's preview API on private ports 5471 and 5472 inside the script (no server left running).

| Check | RealmCraft | OutpostCraft |
| --- | --- | --- |
| Start a skirmish with the default AI (setup dialog, "Start skirmish") | pass | pass |
| F6 idle worker (after one click on the map) | pass | pass |
| Move by right-click | **FAIL** (G-RTS-142) | **FAIL** |
| Move by typed shortcut, in the Queue | pass | pass |
| Build by palette and pointer | **FAIL** "That spot is off the map." (G-RTS-144) | **FAIL** |
| Build by typed shortcut: building placed, cost paid; completes at 4x and raises the supply cap | pass (cap 4 to 8) | pass (cap 10 to 18) |
| Train through the card (Train, Train Serf or Fabricator): unit count 4 to 5 | pass | pass |
| Attack-move (typed), Pause stops the clock, Resume continues | pass | pass |
| Reload mid-game: same game, tick within one sync, same entity counts, same selection, same camera, no divergence | pass | pass |
| 15 of 17 checks pass per ruleset. The two failures are the two defects above. | | |

Also in Chromium (`smoke2.mjs`, 16 of 16; `smoke3.mjs`, 6 of 6): journal is in IndexedDB and not in localStorage; switching to CrewCraft and back leaves the game paused at the last sync and Resume continues; a paused game stays paused after a reload (this one failed until the host workaround for G-RTS-143); named save appears in the list; exported file has format, version, ruleset id, hash and events (103 events, 130 kB); bad file, newer version, other ruleset and empty file each get a plain sentence; Load asks first and offers the current game as a download; the loaded game is the saved one; New skirmish asks, offers the export, empties the journal (stays empty after reload); Art Studio open sends 0 external requests; under the deployed policy as a response header the game runs with no violations, a failing IndexedDB write shows the banner "Changes are not being saved: could not save 2 recent changes to this browser's storage: browser storage is full. ... press Try again. A game in progress is paused until saving works." with the game paused, Try again resumes it and the banner goes away; Generate under `connect-src 'self' blob:` shows the policy sentence and sends nothing. `smoke4.mjs`: a `DC_ALLOW_FAL=1` build loads Film and OutpostCraft and plays with no policy violation.

Console: only three.js deprecation warnings and a GL driver message from Film; no error from the RTS domains.

### Screenshots (`docs/screenshots/`)

`rts-fantasy-00-setup-clipped-1280x720.png`, then per ruleset `rts-fantasy-*` and `rts-scifi-*`: `01-start-1280x720`, `02-build-placed-1280x720`, `03-orders-1280x720`, `04-after-reload-1280x720`, `05-1024x768`, `06-390x844` (twelve files), all from the final build.

What looks wrong, by owner:
- **R3 (domain-rts)**: mouse and card orders refused (G-RTS-142); paused game resumes on attach (G-RTS-143, worked around in the host); game panel "Try again" cannot unblock IndexedDB, game-menu Load has no size check and shows schema text (G-RTS-145); no recolour option (G-RTS-140).
- **R4 (render) or D2 (surface)**: placement tile wrong (G-RTS-144); the map is 980 x 240 px at 1280x720 and the setup dialog is clipped (G-RTS-146, screenshot `-00-`); focus after the setup dialog goes to a host button so hotkeys are dead until a map click (G-RTS-147). Also seen: the Inspector and Selection panels at 1024x768 wrap "Hit points 45 / 45" over two lines (`rts-scifi-05-1024x768.png`).
- **R6**: `IdbFactoryLike` is not assignable from `IDBFactory` (G-RTS-141).
- Nothing wrong found in the host's own layout: switcher, drawers, banners and notices do not overlap the surface's controls at the three sizes (drawers cover the page by design, full width at 390 px; the 390 px drawer was not screenshotted).

Requests with exact text: `docs/work-log/surface-requests-h2.md`.

## 4. Flaky behaviour (by name, repro rate)

- `apps/host/src/journal-load.test.ts` "FilmCraft: 1,000 moves of the three performers": wall-clock flake under load (one failure in R3's full run), now CPU-time based; 0 failures in 3 full host runs and 2 full repo runs this session.
- Nothing else flaked in this session's runs (full repo run once at the end, host project 4 times). Not repeated: the three RTS perf and AI wall-clock tests R3 and R5 named earlier (all passed in the one full run).

## 5. Blocked, not done, residual risks

- **Not done**: team recolour of art packs (G-RTS-140); a "desktop recommended" screen (not needed, the page stacks); axe on the two new drawers and the load dialog (jsdom or browser) was not run; the 390 px drawer and the Art Studio at 1024x768 and 390 px were not screenshotted (the drawer at 1280x720 was: `.tmp/h2/s3-art-open.png`, not copied into `docs/screenshots`); no e2e spec (the e2e domain lists are R7's, G-RTS-03); no live fal call ever made (the studio's whole generate path is unverified against fal, as in `art-addon.md` section 4); no manual UX acceptance.
- **Real IndexedDB**: quota and blocked cases were exercised with core's fake and by making `IDBObjectStore.add` throw `QuotaExceededError` in Chromium, not with a really full disk. Migration from localStorage was tested with the fake only, not in a browser with an old journal.
- **Weaker guarantee** (core, H-1): changes since the last IndexedDB drain are memory-only until written; a hard kill of the tab can lose the last second or two of orders (the journal's last sync is at most 2 s of game time back anyway).
- **Newer-version IndexedDB journal**: the page cannot export it (no raw access), so Reset is disabled with the surface's own words rather than risk losing it.
- **Start over on the load-error screen** is not offered for RTS domains (its export reads localStorage only, and deleting an IndexedDB journal after a transient chunk failure would lose a good game); Retry is.
- **Reset via a click**: the game menu's "New skirmish" closes the menu and presses the surface's own Reset button (`document.querySelector('[data-testid="reset-open"]').click()` in `App.tsx`), because the surface offers no prop to open its dialog. A prop (`resetRequest`) would be cleaner (request H2-D2-3 in `docs/work-log/surface-requests-h2.md`).
- **Workaround to remove** when G-RTS-143 is fixed: the `shortcut:` block in `mountSession`.
- Shell grew 2.3 kB gzip on every route; the RTS engine's cost is only on the RTS routes.
- Determinism and AI were exercised on Node (V8) by their owners; the browser here is also V8.

## 6. Commit

Host paths only (`git add apps/host pnpm-lock.yaml docs/work-log/done-h2.md docs/work-log/surface-requests-h2.md docs/rts/platform-gaps.md` and the twelve `rts-*` screenshots), no `git add -A`. The hash is in the final message of this stream.
