# Workstream E (FilmCraft + timeline widget): done

Commits: `341ad1d`, `ce5d4dc`, `e6c47e2` (paths: `packages/domain-film/**`, `packages/widget-timeline/**`, `e2e/film.spec.ts`, `e2e/film.playwright.config.ts`).

## Shipped

- **Shot model** (`packages/domain-film/src/shot.ts`, headless): shot `shot-1`, 4 s; marks A/B/C; performers `perf-1..3` around A plus extra `perf-4`; per-performer cues `{id,time,x,y}`; piecewise-linear `positionAt`; `planMove` (R-c: target = B + (start - centroid)); `validatePlace`, `validateRetime` (R-b: rejects <= previous cue, >= next cue, outside [0,duration], onto an existing cue; the t=0 start cue is pinned).
- **Capabilities** (`film.ts`, through the single core dispatcher): `move` (target `stage-point`, `duration` default 4, group of >= 1 performer), `place-at-playhead` (exactly 1 performer, captures `shotTime`, inserts a cue at C, keeps the 4 s endpoint), `retime-cue` (`{shotId, performerId, cueId, newTime}`). Domain events `cues-set` / `cues-restored` with a pure reducer. Undo (R-h) is a compensating `cues-restored` event from reducer-held snapshots; out-of-order undo is refused with a reason.
- **Scene player + stage**: R3F stage with ground, marks A/B/C, rigged Quaternius performers, selection/hover rings, pulsing marks while a stage-point pick is armed, camera-bound renderer contract (`hitTest`, `entitiesInRect`, `pick`), second Canvas as the **director camera** preview, orbit view state (middle-drag, wheel). Transport panel (Play shot / Stop). Playback lives in the renderer (`scenePlayer`), so it runs with the timeline unmounted and keeps playing after the widget closes. Scrub previews only.
- **Typed shortcut** `move group 1 to mark B` (labelled "Command shortcuts" by the surface); produces the same canonical payload as the right-click.
- **Probes** (`window.__dc`, read-only): `shotPositionAt(id,t)`, `shotCues(id)`, `stageRendered(id)` (position the viewport last drew), `filmPlayer()`.
- **Timeline widget** (`packages/widget-timeline`): tracks per performer, clips (movement segments), keyframes, scrubbable ruler + playhead, numeric playhead input, "Place at playhead" (arms the C pick through the surface arming API with `needsPlayhead`), track selection, keyframe drag with ONE retime command on drop (keyboard arrows also retime), rejection reason shown. **`withTimelineWidget(reg)` is exported from the public entry** and already wired in `apps/host/src/domains.ts` by D: `register: () => withTimelineWidget(registerFilm())`. Default unmounted; open/close does not change the shot.

## Asset status (T-103, R-l)

Quaternius CC0 verified and bundled: `packages/domain-film/assets/woman-casual.glb` (586 KB, rigged, `Female_Walk`/`Female_Idle` clips, no glTF extensions so no Draco/KTX decoder, no CDN). Source page https://poly.pizza/m/jpKRgGDxhk lists "Public Domain (CC0)". Details and verification date in `packages/domain-film/assets/LICENSE-NOTE.md`. One character is reused for all four performers (Shirt material tinted per performer, name labels). Caveat recorded in the note: quaternius.com's own pack page text we could fetch says "free to use in personal and commercial projects" and did not show the CC0 badge; the CC0 claim rests on the poly.pizza listing. T-103 is not BLOCKED. The procedural capsule fallback was removed.

## Evidence (commands run in this session, all from `<repo>`)

`export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`; `df -h .` showed 50Gi free before each run (no ENOSPC).

| Command | Result |
| --- | --- |
| `pnpm typecheck` | exit 0 (import-rule check plus tsc for all packages) |
| `pnpm check:imports` | `import rules ok` |
| `pnpm test` | 20 files, 161 tests passed (whole repo). Film share: domain-film 21 (`shot.test.ts` 7, `film.test.ts` 7, `stage/geometry.test.ts` 4, `register.test.ts` 3), widget-timeline 2 |
| `pnpm build` | ok; `dist/assets/woman-casual-*.glb` 586 kB emitted locally |
| `npx playwright test -c e2e/film.playwright.config.ts` (dev server, own port 5198) | 4 passed |
| `PROD=1 npx playwright test -c e2e/film.playwright.config.ts` (`vite preview` of the production build, port 5197) | 4 passed |

Film e2e tests (`e2e/film.spec.ts`): (1) full demo: timeline absent at t=0, box-select 3, Ctrl+1 save, clear, `1` recall, right-click B issues the 4 s move, offsets and endpoint asserted against B + (start - centroid), timeline still absent after blocking, play in the director preview with rendered position == model at 4 s, open timeline, scrub to 2, select perf-2, Place at playhead + click C (cues [0,2,4], endpoint unchanged, midpoint linear), drag cue 2 to 3 s (exactly one `retime-cue` queue row, nothing authored mid-drag, same cue id), close widget (DOM absent), replay: every rendered frame equals the retimed model and brackets 3 s, C at 3 s, B + offset at 4 s, other two paths identical to originals, reopen widget shows the cue at 3 s, `stats()` jobs 0 and adapter calls 0; (2) typed shortcut vs right-click: identical paths and identical captured payloads; (3) Place at playhead ineligible for a 3-performer selection with state hash unchanged; (4) zero cross-origin requests while the stage loads (GLB served from the same origin).

WebGL worked in headless Chromium with the swiftshader flags; nothing is BLOCKED for Film.

## Not run / limits

- `pnpm e2e` (root script, whole suite) not run by me. I ran only the film spec with my own config on private ports (5198 dev, 5197 preview) because other workers share port 5173 and the shared dev server was killed under me mid-run. Other workers' specs (`crew.spec.ts`, `surface.spec.ts`) had failures when the whole suite ran once early on; not investigated, not mine.
- `Move` duration is limited to the shot length (4 s); a longer move is rejected (shortcut: no shot-length edit command; add one if a longer shot is needed).
- Undo restores a per-command snapshot and refuses out-of-order undo (shortcut: no merge of interleaved edits).
- Mannequin foot sliding is cosmetic (walk cycle time = distance / fixed stride).
- Orbit has no on-screen controls (middle-drag and wheel only); not covered by a test.
- RTS visual acceptance screenshot for Film not taken as a formal review; `.tmp/film3.png` shows the stage with rigged performers.
- The GLB is imported with Vite `?url`; `domain-film/src/assets.d.ts` declares the type.
