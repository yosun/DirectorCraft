# Requirements: FilmCraft

Provenance: adapted on 2026-12-03 from the product spec (`DIRECTORCRAFT_SPEC.md`, which is never edited), rulings R-b, R-c, R-h, R-i and R-q in `.kiro/steering/rulings.md`, and section 4.1 of `.kiro/steering/production-bar.md`. FilmCraft blocks performers in a 3D stage, previews the shot in a director camera and optionally opens a timeline widget to retime cues. Code: `packages/domain-film` and `packages/widget-timeline`.

## Glossary

- **Shot**: authored state with a length (default 4 s, 1 to 60 s) and cues per performer.
- **Cue**: a timed position for one performer. The first and last cue cannot be deleted.
- **Mark**: a preset stage point (A, B, C). A target is `{mark}` or a free stage point `{x, y}`.
- **Director camera**: a 16:9 inset or full-screen view of the shot.

## Requirements

### R1. Select, group, send

1. THE SYSTEM SHALL let a person select one, several or all performers (click, Shift-click, box) and save and recall groups (Ctrl+N, N). Groups are view state and are never auto-extended.
2. WHEN a person sends the selection to a point (click, right-click or drag), THE SYSTEM SHALL show a destination marker and issue one command per drop, never one per mouse move.
3. Each performer's target SHALL be the point plus that performer's offset from the group centroid at issue time, captured in the payload (R-c).
4. THE SYSTEM SHALL quantise pointer values to 0.05 and clamp them to the floor. `{mark}` payloads SHALL stay byte-identical so old journals and the demo replay.

### R2. Cues, interpolation and the timeline

1. WHEN a move is issued, THE SYSTEM SHALL write cues at time 0 (start) and at the move duration (target, default 4 s). Inserting a cue between keeps the later cue and re-segments only that performer's path (R-b).
2. WHEN a retime would land on or beyond a neighbouring cue, on an existing cue time, or outside [0, shot length], THE SYSTEM SHALL reject it with a plain reason.
3. WHEN the shot length shrinks below an existing cue, THE SYSTEM SHALL reject it.
4. THE SYSTEM SHALL keep path segments ordered and covering [0, length] (property test).
5. THE SYSTEM SHALL NOT mount the timeline widget until a person opens it, and the scene player SHALL work with the widget unmounted. The viewport and the widget SHALL read the same shot.
6. WHEN auto keyframe is on (the timeline checkbox, on by default) and the playhead is past 0 and no duration is given, THE SYSTEM SHALL add a keyframe at the playhead when performers are sent somewhere, instead of replacing their whole path. The time SHALL be captured in the command payload. A person SHALL also be able to add a keyframe explicitly and double-click a track to add one.
7. THE SYSTEM SHALL support Place at playhead, drag a cue in time, delete a waypoint and move a waypoint in space and time.

### R3. Performers and stage

1. THE SYSTEM SHALL add, rename and remove performers from the Build palette. Ids come from `derive` and are never reused. Removal is undoable and restores the entity and its cues. View state prunes missing ids.
2. THE SYSTEM SHALL keep every performer visible or findable: the camera frame fits, a "show all performers" control exists and the minimap is labelled.
3. THE SYSTEM SHALL offer camera orbit, pan, zoom and reset, and let a person hide or move the director inset.
4. THE SYSTEM SHALL offer diverse cast looks and a Character Caster widget (looks, hair, hats, test poses).

### R4. Playback

1. THE SYSTEM SHALL play, pause, loop, step and scrub. Time and positions SHALL agree between the viewport and the timeline.
2. Scrubbing SHALL preview and SHALL NOT author (INV-007).

### R5. Export

1. THE SYSTEM SHALL export the director camera as a PNG at 1920 by 1080 and the shot as a 1080p MP4 from one shared export reachable from the mini camera and the timeline.
2. Moves SHALL fill the shot length.

### R6. Undo, reset, persistence

1. THE SYSTEM SHALL undo and redo every edit above with Ctrl+Z and Ctrl+Shift+Z.
2. THE SYSTEM SHALL offer Reset shot as a new session after a confirm and an offer to export the journal (R-m).
3. WHEN a person reloads, THE SYSTEM SHALL restore authored state exactly. Replay SHALL submit no job and make no adapter call. Old journals (the `{mark}` Move payloads and pre-S3 journals) SHALL replay to the same state.

### R7. Demo, kept as the floor

Time 0 with the timeline unmounted. Box-select three performers, group 1. Issue a 4 s move, right-click B, play. Open the timeline, scrub to 2 s, Place at playhead at C. Drag the cue from 2 s to 3 s, close the widget, replay. The performer is at C at 3 s and at B at 4 s, and the other two paths are unchanged.
