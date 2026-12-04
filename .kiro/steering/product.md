---
inclusion: always
---

# Product

DirectorCraft is a standalone, embeddable RTS control surface: shared selection, command cards, queue and inspector. Three domains plug in through SDK registrations and appear in a domain switcher. Authoritative spec: `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/DIRECTORCRAFT_SPEC.md`. Derived files (`north_star.md`, `roadmap.md`, `tasks.md`) must not reduce its scope.

## Domains

- **FilmCraft**: block performers in a 3D viewport, preview in a director camera, optionally open a timeline widget to retime cues.
- **CrewCraft**: assign work to agent workers on a project map, run a queue, read a Markdown report.
- **AWSCraft**: AWS architecture as an isometric RTS base (two-zone VPC). Set the desired capacity of an Auto Scaling group; build resources from a palette.

## Demo (all must run locally, no credentials)

- Film: time 0, timeline unmounted. Box-select 3 performers, group 1. 4 s move, right-click B, play. Open timeline, scrub to 2 s, Place at playhead at C. Drag cue 2 s to 3 s, close widget, replay: at C at 3 s, at B at 4 s, other two paths unchanged.
- Crew: box-select 3 workers, group 1, 4 fixture docs. Queue W1/D1, W2/D2, W3/D3 and wait for **Run queue**. Replace W2 doc with D4. Run. Report lists W1/D1, W2/D4, W3/D3 with a verifiable detail each; D2's detail absent.
- AWS: select 2 EC2 instances, group 1. **Set desired capacity to 3**: requested 3, observed desired 2. Advance: **2 of 3 ready**, then **3 of 3 ready**. Group 1 recalls the original 2 IDs. Replay: zero capacity writes. Creation: palette, search S3, Bucket, valid name, place, inspect; replay makes no second bucket.

Input: click select, Shift-click toggle, drag box-select, Ctrl+1 assign group, `1` recall (surface focused). Typed direction ("move group 1 to mark B") is equivalent; a local phrase parser is allowed and labeled "command shortcuts".

## Status labelling rules

- Every result shows its source label. Default and only label available without a verified gateway: **Local simulator**.
- **Live Kiro** appears only after the installed gateway returned an identifiable result using the app's intended credential. Model listing, a fake backend response or a contract-test pass never qualifies.
- Denied, unavailable or unsupported live operations are recorded as such (outcome `failed` or `unresolved` with reason) and the local demo continues.
- UI never shows a confirmed outcome that came from a scripted screen transition. AWS readiness is derived from observations.
- Phrase-parser input is labeled "command shortcuts", not AI.

## Out of scope this run (roadmap only)

Full AWS console and live AWS adapter; full nonlinear editing and branching; boxed-game landing page; production integrations with Aperture (optional host), WOM.quest, AI3D API/EdenLive, TimeLord.
