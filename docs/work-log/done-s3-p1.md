# S3 phase 1 done: Film model, capabilities, reducers, tests, render-stall fix

Scope: `packages/domain-film/**` only (plus the repro under `docs/work-log/audit/s3-stall-repro/`). No change to core, surface, host, steering or docs. Requests are appended to `docs/work-log/surface-requests.md` and `docs/work-log/core-requests.md` (left uncommitted, shared files).

## A. Render stall: cause, fix, repro rate

- **Cause.** The DOM React root was suspended, not slow. `@react-three/fiber`'s `<Canvas>` renders `<Suspense fallback={<Block/>}>` around its children; `Block` sets a never-resolving promise in the Canvas's own state and Canvas does `if (block) throw block`. While `useGLTF` (the performer GLB) was still loading, that promise was thrown into the DOM tree. The DOM tree had no `<Suspense>` boundary around `Stage`, so React marked the DOM root suspended (`pendingLanes == suspendedLanes`, no scheduled callback) and every later update (selection, hint bar, theme button, `?`) waited. The probe still moved because it reads the core store, not React. Evidence, read from the stalled page's React root: `pending: 10, suspended: 10, hasCb: false`, fibers with pending lanes `DirectorSurface:10, Stage:8`, message channel and rAF alive (10 to 20 fps), no console errors. It needs load because the race is GLB load time against first interaction.
- **Fix** (`packages/domain-film/src/stage/Stage.tsx`, `Scene.tsx`): (1) each `<Canvas>` (main and director) is wrapped in `<Suspense fallback={null}>`, so a suspension is caught inside Film and cannot freeze the root. (2) The performer GLB no longer goes through `useGLTF`/Suspense: `Scene.tsx` loads it once with a plain `GLTFLoader` (`loadPerformerModel`), the canvas mounts at once and performers appear when the model arrives; `stageReady` still waits for the model. Without (2) the boundary in (1) hides the canvas while the GLB loads (a visibility timing change that failed two e2e specs under load). Stage labels and performer colours now read the entity (label, `props.color`), so added and renamed performers show correctly.
- **Repro**: `docs/work-log/audit/s3-stall-repro/` (own dev server, port 4003, `--strictPort --bypass-lock`, 3 workers, 16 repeats; run command in its README). Each repeat opens Film, waits for `stageReady`, clicks a performer, waits up to 5 s for `data-selected-ids` to match the probe.
- **Before** (pristine HEAD behaviour, same script): 7 of 16, then 8 of 12, 4 of 9, 3 of 6 page loads stalled (22 of 43, about half); the DOM never updated even after 10 s more.
- **After**: 0 DOM stalls in 144 page loads (9 runs of 16, including 2 runs after all phase 1 changes). 5 early failures in that set were my script clicking before the stage settled (selection miss, no stall); the script now re-reads the label position on every attempt.
- Side check (re-run after the loader change): `e2e/film.spec.ts` (4 tests, 1 worker) passes 4/4 and the stall repro passes 3 more runs of 16 on a dev server on port 4003 after all phase 1 changes. `e2e/help.spec.ts` Film tests pass; its Crew/AWS and `?` tests fail on AWS help text ("Reinforce to 3" no longer there), which is S5/S1 work in the shared tree, not Film.
- The old `retries: 3` workaround in `e2e/help.spec.ts` can be dropped by its owner.

## What changed (files)

`packages/domain-film/src/`:
- `shot.ts`: free points (`quantisePoint` 0.05 + clamp to `FLOOR`), `StageTarget {mark}|{x,y}`, `planMove` (mark or point), `planPlace` (group formation), validators for delete cue, move waypoint, shot length, spot; `freeSpot`; `MAX_PERFORMERS` 12; `FilmState` gains `durationBy`, `performerSeq`; history entries gain `duration`. Dee seed moved from (-8, 7) to (-5, 3.5) so she is on camera outside the demo box.
- `film.ts`: stage-point target schema is `{mark}` or `{x,y}` (the x,y branch quantises and clamps in the schema, so click, typed and SDK payloads are equal). New capabilities: `delete-cue`, `move-waypoint`, `set-shot-length`, `add-performer`, `remove-performer`, `rename-performer`. `place-at-playhead` now accepts a group (min 1) and a free point. New domain events `duration-set/-restored`, `performer-added`, `performers-removed/-restored`. `performer` archetype gets `createCapability: 'add-performer'`, `paramsSchema {name}` and a spatial `placement` (preview and `toCommand`). Timeline track labels come from the entity label.
- `reasons.ts` (new): every user-visible rejection string, plain words.
- `shortcuts.ts` (new, used by `register.tsx`): `move group 1 to mark B`, `move group 1 to 3.5, -2`, `move Ada to (4, 1)`, `move all to mark A`. Labelled "command shortcuts" as before.
- `playback.ts` (new, pure): `advance` (loop or end), `stepTime`, `atEnd`. `player.ts`: loop flag, `tick`, `step`, `play`, and `cameraView` (orbit, zoom, pan, reset) as view state. `stage/Stage.tsx` reads `cameraView` and `scenePlayer.tick` (middle-drag orbit and wheel zoom use it).
- `stage/geometry.ts`: `pick('stage-point')` returns `{mark}` near a mark (unchanged payload) else a free point (clamped, quantised, up to 0.5 outside the floor, else null); new `toWorld`. `stage/Set.tsx`: `PLATFORM` derived from `FLOOR` (one source).
- `index.ts`: exports `cameraView`, `DEFAULT_CAMERA`, `advance`, `atEnd`, `stepTime`, `STEP_SECONDS`, `filmReasons`, `performerName`.
- Tests: new `model.test.ts` (34), new `fixtures/golden-journal-v1.json`; `film.test.ts` (one bad-case swapped), `stage/geometry.test.ts` (free-point assertions).

## Behaviour decisions (ledger)

- **Journal compat (R-o).** `{mark}` Move and single-performer Place payloads are byte-identical to the pre-S3 ones (golden fixture was generated by the pre-S3 code at HEAD 447d433, then the old files removed). Shot length defaults to 4 when no `duration-set` exists. New event fields are optional with defaults. The golden journal replays to the same cues for perf-1..3, zero jobs, zero adapter calls.
- **Free point end positions** are clamped to the floor per performer for a free target only; a mark target is never clamped, so old results do not change.
- **Move duration** keeps default 4 and is refused when longer than the shot, with the fix in the message. The typed shortcut sends `min(4, shot length)`.
- **Waypoints**: Place at playhead (group or single, mark or free point) adds a cue at the captured shot time; a group keeps its formation around the point (offsets from the centroid at that time); the whole group is refused if one performer already has a cue at that time. Delete waypoint and Move waypoint (x,y and/or time, time follows the Retime rules, position clamped and quantised at issue) are per performer, undoable. First and last cue cannot be deleted. Move (send to point) still rewrites the performer's path to {0, d}, as R-b says.
- **Shot length**: authored state, 1 to 60 s, any number in range. Shrinking below the latest cue is refused naming the performer and time. Undo is refused while a cue sits past the earlier length, or after a later length change.
- **Performers**: id = `<commandId>:performer` (never reused); label default `Performer N` from a monotonic counter, so a name is not reused after undo; max 12 on stage; free spot chosen deterministically at issue time and captured in the payload; an occupied spot is refused naming who stands there. Remove captures entity, cues, order and last editor in the payload, so undo restores all of it. Undo of an edit of a removed performer is refused with a reason. Groups and selection are not touched (surface prunes with `Object.hasOwn`). Seeds can be removed too.
- **Rename** keeps id, cues and colour. Core `entity.updated` changes props only, so rename is `entity.removed` + `entity.created` with the same id in one atomic effect list (shortcut: the entity moves to the end of the entity list; core request filed for a `label` update).
- **Dee** keeps label "Dee (extra)" and now stands at (-5, 3.5), on camera and outside the demo box. The box-select exclusion test still holds unchanged (no edit was needed). Old journals that moved Dee keep her recorded cues.
- **Transport and camera**: view-state APIs only, UI is phase 2. The probe is unchanged and read-only.

## Checks run in this session

- `pnpm typecheck` (includes the import-rule check): exit 0, all 9 projects.
- `npx vitest run packages/domain-film packages/widget-timeline` (3 runs): 6 files, 58 tests passed (film package 56: shot 7, film 8, geometry 4, model 34, register 3; widget-timeline 2). Includes: golden old-journal replay and byte-identical payloads, free point quantise/clamp/formation, group waypoints, delete/move waypoint, shot length, add/remove/rename performer with undo, replay hash and zero jobs, a fast-check property test (150 runs of random command and undo sequences: cues strictly ordered, first at 0, last within length, finite positions, replay equals live), a reason-string scan for internal codes, shortcut phrases, transport and camera.
- Mutation spot check: removing the "first cue cannot be deleted" guard made the property test fail with a shrunk counterexample.
- One flaky property found and fixed while writing tests: `advance`/`stepTime` could round a time up past the duration by 1e-6.
- Stall repro: see section A. `e2e/film.spec.ts` 4/4 and `help.spec.ts` Film tests pass on the dev server (port 4003, 1 worker).

## Not done / unrun

- No production build, no root `pnpm e2e`, no prod-build Playwright run (not allowed in phase 1). Film e2e only on the dev server.
- `e2e/film.spec.ts` test "place at playhead is rejected unless exactly one performer is selected" passes, but for a different reason now (the surface probes without a shot time). Its name is outdated; I own it in phase 2.
- UI for all new commands is not built (below). Free points can already be sent by right-click or "Move to…" on empty floor (pick now returns them), but there is no destination marker, no help text update and no duration field yet.
- Not checked: a real browser run of Add performer through the palette (no UI yet); the 1,000-command journal load time; the stall fix under a real slow GPU.

## Phase 2 UI list (S3 phase 2, after S1 lands)

1. Destination marker for a free point (and for the armed target hover); help and hint text for "click anywhere on the floor".
2. Move: duration field on the card; shot length control (`set-shot-length`) in the transport or timeline header; reflect length in timeline ruler, scrub range, playhead clamp.
3. Waypoints: Place at playhead for a group (card), Delete waypoint and Move waypoint in the timeline (select cue, delete key, drag in space on the stage), plus entity-list/inspector actions.
4. Performers: Build palette "Performer" (name param, placement on the floor with preview), Remove performer card (labelled), Rename in the inspector; labels everywhere read `performerName(view, id)` (Stage labels still use the `PERFORMERS` constant: must switch). Camera frame fits all performers; minimap labelled and shows new performers.
5. Transport panel: pause, loop (`scenePlayer.setLooping`), step back/forward (`scenePlayer.step`), scrub, `Play` from the end restarts (`scenePlayer.play`); camera: orbit/pan/zoom gestures, Reset view button (`cameraView.reset`), hide or move the director inset. Time shown in viewport and timeline must agree.
6. `e2e/task-film.spec.ts` with real pointer and keyboard input; update `e2e/film.spec.ts` outdated test name; drop `retries: 3` in `help.spec.ts`.
7. Surface requests listed in `docs/work-log/surface-requests.md` (S3 section): Suspense around renderer, args forms, playhead as `shotTime` when probing.

Skipped or unchecked: rename's entity reorder is only noted, not tested against the surface lists; risk: S1's parallel surface edits may change how `toWorld`/placement and eligibility probes behave, which phase 2 must re-verify.
