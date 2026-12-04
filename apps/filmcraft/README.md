# FilmCraft

A director blocks performers for a shot with RTS controls, previews it in a director camera, and retimes cues in an optional timeline.

This is one of the two Skeleton Crew applications built on the DirectorCraft skeleton. The other is [AWSCraft](../awscraft/README.md). The full site with every domain is [`apps/host`](../host).

## Run

```sh
pnpm install --frozen-lockfile
pnpm dev:filmcraft      # http://localhost:5181
pnpm build:filmcraft    # static build in apps/filmcraft/dist, works offline
```

## What it is made of

`src/main.tsx` is the whole app. It uses only public package entries:

| Piece | Package | Role |
| --- | --- | --- |
| Skeleton | `@directorcraft/core` | One dispatcher for every edit, the journal, replay, undo, validation |
| Skeleton | `@directorcraft/surface` | Selection, box-select, control groups, command card, queue, inspector, build palette, help |
| Domain | `@directorcraft/domain-film` | Shot model, cues, piecewise-linear paths, the 3D stage and director camera |
| Widget | `@directorcraft/widget-timeline` | Tracks, keyframes and a scrubbable playhead, fed through the surface widget slot |

No other domain and no paid add-on is composed. Picture and 3D generation services are left out, so the app needs no key and makes no network call.

## Try it

1. Drag a box around Ada, Bo and Cy. Press `Ctrl+1` to save group 1.
2. Right-click Mark B. The selection moves there over the shot length, keeping its formation.
3. Press **Play shot**. Open **Timeline**, scrub to 2 s, choose **Place at playhead** and click Mark C.
4. Drag the new keyframe to 3 s. Close the timeline and play again.
5. `Ctrl+Z` undoes, `Ctrl+Shift+Z` redoes. Reload: the shot replays from its journal.
