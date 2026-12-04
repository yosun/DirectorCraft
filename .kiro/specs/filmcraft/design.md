# Design: FilmCraft

## Packages

```
packages/domain-film     shot model, cues, interpolation, registrations, three.js stage (rigged performers), scene player, director camera, export
packages/widget-timeline optional timeline widget: tracks, clips, keyframes, playhead. Imports core and the surface widget-slot interface, no domain package.
packages/shared          shared pieces such as the MP4 muxer
```

## Shot model

Authored state holds the shot length and, per performer, an ordered list of cues `{t, position}`. The scene player samples the cues. The timeline widget reads the same shot through the registered `TimedContentProvider` (tracks, clips, keyframes, a retime-command builder). Domains feed the widget through that contract, so any domain with editable timed content can use it.

## Commands

All edits go through the one dispatcher: move (to `{mark}` or `{x, y}`, with a duration), place at playhead, retime, delete cue, set shot length, add and remove performer, rename. Each captures the shot time at issue. Move writes cues at 0 and at the duration. Retime bounds are [0, shot length]. Undo uses compensating events. View state (selection, groups, playhead, orbit) never authors.

## Journal compatibility

New args are additive with defaults. `{mark}` Move payloads, journals from before free points and journals that begin with the seed start all replay to the same state. A golden old-journal fixture and a replay test live in the domain.

## Export

One export path serves the mini camera and the timeline. PNG is the director camera at 1920 by 1080. MP4 renders the shot one frame at a time through the browser's WebCodecs `VideoEncoder` (H.264) and writes the file with a small dependency-free muxer in `packages/shared/src/mp4` (one video track, no audio, fast-start, under 4 GB). It runs in the browser with no server. WHEN the browser cannot encode H.264, the export says so in plain words.
