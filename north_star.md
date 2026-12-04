# DirectorCraft North Star

Derived from `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/DIRECTORCRAFT_SPEC.md`. The spec stays authoritative. If this file and the spec differ, the spec wins and this file is fixed.

## Purpose

A standalone, embeddable RTS control surface with shared selection, command cards, a queue and an inspector. One set of controls drives three domains through SDK registrations. Deliverables: a runnable local app and a static production build, both working without credentials.

## The three domains (in the domain switcher)

- **FilmCraft**: the director blocks performers for a shot in the viewport. An optional, standard video-editing timeline widget (tracks, clips, keyframes, scrubbable playhead) adjusts when a performer hits a mark. Viewport and widget read the same shot model. The scene player plays the shot with the widget unmounted.
- **CrewCraft**: the same RTS controls let an operator assign work to agents and inspect what they produce. Runs on a **Local simulator** that processes fixture documents. Must not import the timeline or the app shell.
- **AWSCraft**: AWS architecture as an RTS base on a playable isometric battlefield (two-zone VPC). Runs on a **Local simulator** in memory with the timeline unmounted.

Input (all domains): click selects, Shift-click toggles, drag box-selects, Ctrl+1 assigns group 1, `1` recalls it, while the surface has focus. Selection outlines and target feedback are shown. Typed direction ("move group 1 to mark B") is equivalent to clicking; a limited local phrase parser is allowed and must be labeled "command shortcuts". A language model, when available, submits the same validated command. Film performers use rigged assets, preferably Quaternius CC0.

## The demo that must work

| Operator action | FilmCraft | CrewCraft | AWSCraft · Local simulator |
| --- | --- | --- | --- |
| Select and group | Start at shot time 0 with the timeline unmounted. Box-select three identifiable performers around A. Save and recall group 1. | Box-select three workers on the project map. Save and recall group 1. Supply four short fixture documents. | On the two-zone VPC map, box-select the two original EC2 instances. Save and recall group 1. |
| Give a direction | Set a 4-second move and right-click B. Play the shot in the director-camera preview. Each performer keeps their starting offset from the formation anchor. | Right-click the report objective to queue W1/D1, W2/D2, W3/D3. The three assignments await **Run queue**. | Select the Auto Scaling group and invoke **Set desired capacity to 3**. Show requested size 3 and the last observed group desired capacity 2. |
| Intervene | Open the timeline, scrub to 2 seconds, select one performer. Choose **Place at playhead** and click C to insert a position cue. Preserve the existing 4-second endpoint; interpolate piecewise-linearly. | Replace W2's queued document with D4 as a new authored edit. Run the effective assignments. | Advance the simulator until three distinct fleet members are in service. The third target is warming up and the objective reads **2 of 3 ready**. |
| Inspect the result | Drag that cue from 2 to 3 seconds, close the widget, replay. The performer hits C at 3 s and their formation position at B at 4 s. The other two paths match their originals. Reopen the widget and inspect the cue. | The inspector and Markdown report identify W1/D1, W2/D4, W3/D3. Each entry gives a verifiable detail from its assigned document. D2's distinctive detail is absent. | Advance the target-health observation. The objective reads **3 of 3 ready**. Group 1 still recalls exactly the two original IDs. Journal replay issues zero capacity writes. |

Also required in AWSCraft: the **creation fixture** (build palette, search "S3", Bucket, valid name, place service icon, selectable inspectable bucket, visual position distinct from logical relationships, replay creates no second bucket).

## RTS visual acceptance (AWSCraft)

- The battlefield dominates the screen; it looks like a playable late-1990s/early-2000s isometric strategy game, not an enterprise dashboard.
- Persistent bottom HUD: minimap, selected-resource portrait, inspector, contextual command grid. Selection rings and tactical minimap on the same game screen.
- Terrain, spatial depth, selection rings, placement previews, deployment animation, visible command feedback.
- AWS artwork forms the actual selectable in-world bodies of units and facilities (Simple Icons silhouettes in-world, Architecture Icons in the inspector). Not badges on generic cards. Parent service identified when a resource shares its badge.
- No dashboard-style card grids as the primary interaction.
- Artwork bundled locally (offline static build, no runtime CDN). Licensing/usage terms verified before bundling; any blocker reported explicitly.

## Completion criteria

Done when all hold, with every failed, blocked or unrun check reported explicitly:

1. All three demos run locally without credentials; one local launch command is returned.
2. Type check, production build and Playwright for all three domain flows pass.
3. Unit/property tests pass for equivalent command payloads, rejection without side effects, zero new submissions on replay.
4. AWSCraft set-desired-capacity capability registered through public imports in a minimal host and exercised against the in-memory fixture.
5. CrewCraft verified to run without importing the timeline or the app shell.
6. Playwright covers: blocking before widget mounts, playback after it closes, edited cue at 3 s on reopen, other performers' paths, report contents, theme continuity, S3 discovery/configuration/placement/selection/inspection, invalid creation with no side effects, replay without duplicate creation.
7. Fleet membership and target-health observations and derived readiness tested independently.
8. Final report gives: local launch command, build and test results, and the exact live or simulated status of each adapter. **Live Kiro** is claimed only after the installed gateway returns an identifiable result with the app's intended credential.
9. Out-of-scope items stay in `roadmap.md`; scope is not reduced.

## Production bar (added 2026-11-29)

Owner request: production-ready complete. The demo above is the floor, not the ceiling. A person who did not build the app must be able to finish each task list in `.kiro/steering/production-bar.md` section 4, using real pointer and keyboard input and on-screen text only, with help, explained errors, undo and redo, reset, persistence, keyboard access and small-window layouts. The spec is unchanged and still authoritative; the demo-only scope rule is superseded as recorded in `production-bar.md`.
