# DirectorCraft Roadmap

Execution order for `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/DIRECTORCRAFT_SPEC.md`. Phases organize work; they do not reduce scope. Workstream letters match `tasks.md`.

Rule for all phases: first get a browser interaction working. Build only modules the demo exercises. Reuse working components and accessible first-party components through adapters.

Superseded 2026-11-29 (owner request: production-ready complete): the "build only modules the demo exercises" rule no longer applies. Build the control a user needs for each task; do not build adapters the product does not use. See `.kiro/steering/production-bar.md`. Phase R8 below holds the work.

## R1 Foundation (serial, one coordinator)

Owner: **WS-C Core/foundation** (letters per `.kiro/steering/rulings.md`; WS-B docs).
- Scaffold pnpm workspace per `.kiro/steering/structure.md` (TypeScript, React/Vite, Zod, Vitest, Playwright).
- `@directorcraft/core` contracts: command and event types in `packages/core/src/schema` (single owner), registration SDK interfaces (archetypes, instances, capabilities, target types, relationships, resources, adapters, observations, widgets, renderers), single dispatcher, idempotency ledger, event journal and replay, job table, observation applier (by source + eventId), outcome states, authz hook, undo, source labels, view-state store.
- Headless core tests (Vitest, property tests) green before R2 starts.
- Exit: other workstreams can import types and the dispatcher; no further type forks allowed.

## R2 Parallel workstreams (start after R1 exit; import core, never fork it)

- **WS-D Surface, themes, host, build palette**: `packages/surface` (selection, box-select, groups Ctrl+1/1, command card, queue, inspector, typed input and command-shortcut parser, searchable build palette, placement/config interaction), Skeleton Crew theme and neutral token preset with selection/work continuity on switch, `apps/host` minimal host with domain switcher and a bare embedding mode.
- **WS-E Film domain + three stage + timeline widget**: `packages/domain-film` (shot model, cues, piecewise-linear paths, formation offsets, Move/Place-at-playhead/Retime), R3F stage with director camera and rigged performers (Quaternius CC0), scene player working with widget unmounted, `packages/widget-timeline` (tracks, clips, keyframes, scrubbable playhead, cue drag).
- **WS-F Crew simulator**: `packages/domain-crew` (workers W1-W3, objective, fixture docs D1-D4, queue, Run queue, replace-queued-doc edit, Markdown report, Local simulator, gateway adapter behind a fake execution backend). No import of timeline or app shell.
- **WS-G AWS domain + isometric RTS + assets**: `packages/domain-aws` (two-zone VPC fixture, typed edges for routing and fleet membership, Reinforce to 3, independent observations for desired/in-service/health, derived readiness, clock + single-step, S3 creation fixture), isometric battlefield renderer, HUD (minimap, portrait, inspector, command grid), AWS artwork license check then local bundling.
- Exit per stream: its unit/property tests green and its flow runnable in the host.

## R3 Integration, Playwright, production build, independent review

Owner: **WS-H** with an independent reviewer who did not write the code under review.
- Wire all three domains into `apps/host`; domain switcher; theme switch continuity.
- `e2e/` Playwright for all three flows plus S3 creation and RTS visual acceptance checks.
- Type check, production static build, offline check (no runtime CDN requests).
- Independent review against the spec table and `tasks.md`; each check recorded pass/fail/blocked.
- Final report: local launch command, build/test results, adapter status (Local simulator vs Live Kiro).

## R8 Production bar (owner request 2026-11-29)

Bar, user-task lists, rulings R-m to R-u and stream ownership: `.kiro/steering/production-bar.md`. Tasks are `T-400` and up in `tasks.md`.
- Wave 0 (parallel, now): C1 core store durability and journal version; S7 docs; S6a host persistence and code split.
- Wave 1: S1b surface state (help, undo/redo, reset, reasons, empty states), S1c forms. Domain streams S3 film, S4 crew, S5 aws start phase 1 (model and capabilities) after rulings are committed.
- Wave 2: domain phase 2 (UI wiring), S2 keyboard, a11y and responsive, S6b selection persistence.
- Wave 3: user-task and first-run gates, viewport and axe, performance budget, one production build per wave, independent review, manual UX acceptance.

## Out of scope for this run (kept on the roadmap, do not build now)

- R4 Full AWSCraft console and live AWS adapter.
- R5 Full nonlinear editing and branching in the timeline.
- R6 Boxed-game landing page.
- R7 Production integrations: Aperture (remains an optional host), WOM.quest, AI3D API / EdenLive, TimeLord.
- Live Kiro execution beyond what the installed gateway demonstrably returns; blocked/denied/unsupported operations are recorded and the local demo finishes regardless.

## Open items and deferred (production bar)

- A2-1 per-job observation order: deferred until a real async backend exists (needs a core adapter-contract decision).
- Infra: TLS floor above TLSv1 (custom domain and ACM) and a scoped deploy role are owner-only (credentials, money, account changes).
- AWS: subnet creation and standalone EC2 archetypes; "move unit" dropped (an ASG member cannot move).
- Dee, the fourth performer outside the demo box: the owner has not ruled; default is to keep her labelled and on camera.

## RTS vertical: unbuilt items (R7, 2026-11-30)

The RTS vertical (RealmCraft and OutpostCraft, `.crew/rts/plan.md`) is built and tested for one skirmish against the computer. Not built, kept here so nobody mistakes them for done:

- Campaign (scripted missions, briefings, carry-over between missions).
- Multiplayer (a second human, lockstep or relay, a lobby).
- Map editor (the maps are generated from a seed; there is no way to draw one).
- A third faction per ruleset (each ruleset ships two).
- Transports as a played feature: done in `sim/transport.ts` with Load and Unload on the Special card page, a cargo list with per-unit unload, and tests (`sim/finish-core.test.ts`, `capabilities-fc.test.ts`). No e2e plays a full boarding: it needs a dockyard, oil and a long build (fc-a done report).
- Spell auto-cast toggles: done (`SpellDef.autoCast`, an Auto-cast switch per spell on the Special page and in the selection panel).
- Building upgrade chains: done for Highmark, Thornveil and Halcyon (two steps on the town hall, `BuildingDef.upgradesTo`, Special card page, e2e `task-rts-fc-a.spec.ts`). Hollow Brood has none (the larva hook names its spawner by id).
- A second game per journal (one journal holds one game; New skirmish is Reset, R-m).
- Sound (no audio anywhere; alerts are text and a camera jump).
- Hierarchical pathfinding (one flat A* grid; a 128 tile map with many units is the stress case).
- Fog sight-blocking by terrain beyond what the rules data marks (`blocksSight`), and high-ground vision rules.
- Naval AI: done in `ai/naval.ts` (shipyard, oil, warships, coast defence, attacks on ships and shore buildings, one transport ferry) for RealmCraft when the sea reaches the enemy; the generated maps rarely have such a sea (1 of 40 seeds at size 64 in a probe), so a map with a shared sea is still a map-generator item.
- Live fal.ai verification: the Art Studio is tested offline and with the deployed policy blocking the call; a real generation with a real key is UNVERIFIED.
- Real GPU frame rate: every frame number is from headless Chromium on software or CPU raster. UNVERIFIED on hardware.
- Firefox and Safari: all RTS specs run in Chromium only. No touch input was tried.
- Manual UX acceptance of the RTS task list by a person who did not build it, screen-recorded: UNRUN (T-515).
