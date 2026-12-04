---
inclusion: always
---

# Rulings and working agreements

Source for R-a..R-l: section 4 of `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/.crew/plan-review.md`. These are binding defaults. They refine the spec and never reduce it. Where a ruling and `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/DIRECTORCRAFT_SPEC.md` conflict, the spec text wins and the worker reports the conflict.

## Rulings

- **R-a Reinforce to 3.** Requested size lives in the command/job (outcome `requested` then `running`). Observed desired is a projection of the fleet-desired observation; the command never writes it. Readiness = |inService ∩ healthy| over T, where T = requested size of the open job, else observed desired. "2 of 3 ready" shows when 3 are in service and 2 healthy; the same formula applies before that. The job becomes `confirmed` only when observed desired = 3, in-service = 3 and healthy = 3, derived and never scripted. Amended by R-p (N 1..4, other capacity commands, label).
- **R-b Interpolation.** Move writes cues {0: start, 4: B + offset}. Inserting {2: C} keeps the 4 s cue; segments become 0-2 start to C and 2-4 C to endpoint. The path before 2 s changes for that performer only, by design. After retime to 3: segments 0-3 and 3-4; C at t=3, B + offset at t=4. Retime rejects a time <= the previous cue, >= the next cue, outside [0, 4], or onto an existing cue time. One command per drop, never per mouse-move. Amended by R-q (shot length, cue deletion).
- **R-c Formation anchor.** Anchor = group centroid at issue time, captured in the payload. B is the anchor target. Each performer's target = B + (start - centroid). "Mark A" is the start formation centred on A. Amended by R-q (free stage point).
- **R-d W2 replacement.** New `ReassignAssignment{assignmentId, documentId: D4}` command with its own ID. The original W2/D2 assignment stays in the log as `superseded`. "Effective assignments" is a projection. Run queue submits jobs only for effective items; the D2 job count is 0. Source label "Operator edit". Undoable before Run queue. Amended by R-r (Cancel).
- **R-e Command to queue.** Right-clicking the objective runs one `AssignDocuments` command with the worker list sorted by ID and a documents param. It expands at issue time into three assignments, each with its own deterministic ID. Documents are enum params D1-D4, not map entities. Amended by R-r (user documents, explicit document list, numeric worker order).
- **R-f Crew detail extraction.** Each fixture has one `Key fact:` line holding a unique token. The simulator returns that line verbatim. No LLM. Amended by R-r (fallback detail line).
- **R-g Rejected commands.** Recorded as `CommandRejected`: no state change, no job, no adapter call. The dispatcher test compares a state hash before and after. Payload equality = canonical JSON (sorted keys, undefined dropped) of the resolved payload, excluding command ID and timestamp.
- **R-h Undo.** A compensating event, never log truncation. Undoable: Move, Place at playhead, Retime, Reassign (before run). Group saves are view state. Not undoable: Reinforce, Run queue, Create bucket (external). Amended by R-n (Ctrl+Z, redo), R-m (Reset) and R-q, R-r, R-s (new undoable commands).
- **R-i Core instances.** One core instance per domain registration, event log keyed per domain. The switcher swaps the instance; theme and group state live above it. Groups are view state (IDs only), persisted in localStorage, never auto-extended by new units. Amended by R-m (Reset) and R-q, R-r (removal prunes groups and selection).
- **R-j S3 placement.** Allowed only on the "regional services shore" outside the VPC footprint. Hovering a subnet shows an invalid preview with a reason. Logical edge `bucket -in-> region/account`; no subnet edge. Names follow S3 rules: 3-63 chars, lowercase letters, digits, hyphen, dot, alphanumeric at both ends, not IP-like. A duplicate name is rejected. Entity ID is derived from the command ID so replay is idempotent. The provisioning job moves the bucket to `confirmed` on the simulator observation. Amended by R-s (per-archetype placement table).
- **R-k Observation ordering and authz.** Each source has a monotonic `seq`. A stale seq is journaled, not projected. Authorization uses a session actor with grants; one test actor lacks `aws:capacity:write`.
- **R-l Quaternius.** Not scriptable. Time-box one attempt (poly.pizza / quaternius.com). If no verifiable CC0 GLB with a walk clip is found within 10 minutes, use procedural capsule mannequins labeled as placeholders and mark T-103 `[~] BLOCKED` with the reason.

## Rulings added 2026-11-29 (production bar, owner request: production-ready complete)

Bar and supersession of the demo-only scope rule: `.kiro/steering/production-bar.md`. These rulings amend the earlier ones as marked. Existing demo behaviour stays valid. Where a new ruling and the spec text conflict, the spec text wins and the worker reports it.

- **R-m Reset = new session.** Per-domain Reset asks for confirmation and first offers an export of the journal. After the core is `settled()`, the host removes `dc:journal:<domain>` and `dc:groups:<domain>`, drops the cached core and view state, and remounts with a new core. The id sequence restarts. It is not a log truncation of the current core and it is not an undo. The Reset button needs no core change; the surface exposes an `onReset` prop.
- **R-n Undo and redo.** Ctrl+Z undoes the last accepted command if it is undoable (R-h list plus the commands R-q, R-r, R-s mark undoable). If the last command is irreversible (Reinforce, scale-in, terminate, Run queue, Create/Edit/Delete resource) Ctrl+Z does nothing and says why on screen; it never skips past it. Redo re-dispatches the stored payload with a fresh id from `derive`. The redo stack is view state and clears on any new authored command. Undo, redo, undo restores the same authored hash.
- **R-o Journal compatibility.** New args and event fields are additive with defaults. Reducers tolerate old payloads. The journal carries a version (C1 delivers it). A corrupt record is quarantined, not allowed to truncate the journal. Each domain keeps a golden old-journal fixture with a replay test.
- **R-p Capacity commands (amends R-a, R-h).** Fleet minimum is 1, maximum 4, unit weight 1. Reinforce to N (1..4), scale-in and terminate are jobs plus observations only; a command writes no observed state. One open capacity job at a time; a second is rejected with a reason. A job is `confirmed` only when observed desired = N, in-service = N and healthy = N. Terminate and scale-in cannot go below 1. Readiness stays |inService ∩ healthy| over T. The wording "N of T ready" (for example "2 of 3 ready") is shown only when T units are in service (spec text wins over the earlier R-a display). Before that the label states what it counts, for example "2 of 3 in service, 2 healthy". The simulator's `nextObservation` generalises from observed state and stays pure. All capacity commands need `aws:capacity:write` and extend the zero-capacity-writes-on-replay test. They are not undoable and are labelled irreversible before running. "Move unit" is dropped: an ASG member cannot move.
- **R-q Free stage point, shot length, performers (amends R-b, R-c).** The film target is `{mark}` or `{x,y}`. Pointer values are quantised to 0.05 and clamped to the floor in the renderer `pick`. `{mark}` payloads stay byte-identical so old journals and the demo replay. Anchor and offset formula (R-c) is unchanged with B replaced by the point. Shot length is authored shot state (default 4, 1 to 60 s). Retime bounds become [0, length]; shrinking below an existing cue is rejected. Move duration is an argument, default 4. Deleting a cue is a new undoable command; the first and last cue cannot be deleted. Add and remove performer use ids from `derive`, ids are never reused, removal is undoable and restores entity and cues, and view state prunes missing ids (use `Object.hasOwn`). Groups are still never auto-extended (R-i). Path segments stay ordered and cover [0, length] (property test).
- **R-r User documents, workers, Cancel (amends R-d, R-e, R-f).** A user document has text up to 20 KB, an id from `derive`, and is stored in the journal. The simulator detail is the `Key fact:` line if present, otherwise the first non-empty line, returned verbatim (no LLM). Workers sort by numeric or creation order, not string order (W2 before W10). `AssignDocuments` takes an explicit documents list; omitted documents keep the old D1..Dn expansion so old payloads replay. `CancelAssignment{assignmentId}` has its own id; the assignment gets status `cancelled`, is excluded from effective assignments, shows source "Operator edit", gives job count 0, and is undoable before Run queue. Adding a worker is undoable; removal prunes groups and selection.
- **R-s AWS resources (amends R-h, R-j).** Per-archetype placement table: S3 bucket on the regional services shore (R-j); RDS instance in a private subnet. Subnet creation and standalone EC2 are not built this run (roadmap). Create, edit and delete are jobs plus observations; entities appear and disappear from observations, never from the command. Bucket edit covers versioning and encryption only, never the name. Delete needs a confirm, frees the name, and replay never deletes twice. Duplicate-name checks run against live entities. None of these is undoable and each is labelled irreversible.
- **R-t Names.** "Clear finished" in the surface Queue is view state only: it hides rows and never touches the journal. "Start new round" in Crew is an authored command. Do not reuse either name for the other.
- **R-u Deferred.** A2-1 (per-job observation order) waits for a real async backend; a dynamic per-job source id fails core ingest today. Infra TLS floor and a scoped deploy role are owner-only and listed in `roadmap.md`.
- **R-v AWS vocabulary (amends R-p, R-s; owner order 2026-12-02).** AWSCraft says what AWS says. "Reinforce to N" is **Set desired capacity** (capability `set-desired-capacity`, args `{ desiredCapacity }`, label "Set desired capacity to N", up or down within the group's own MinSize..MaxSize read from the entity, any Auto Scaling group; the job stays `setCapacity` with `{asg, size}` so the fleet machinery and journals do not change). "Terminate unit" is **Terminate instance in Auto Scaling group** (`terminate-instance`, TerminateInstanceInAutoScalingGroup with ShouldDecrementDesiredCapacity), which is destructive and therefore always a change set (preview, then approval). The capability ids `reinforce`, `scale-in` and `terminate` stay registered with `card: false` and their old labels so journals written before this ruling replay (R-o); nothing new is authored through them. "2 of 3 ready" (R-p) is unchanged. No fictional words (barracks, gate, storehouse, blueprint, unit for an instance, reinforce) in anything a person reads. Delete is always a change set in every mode; in the sandbox a safe operation runs at once, in Planning every mutating operation only proposes, in Live everything is plan then approve (modes: docs/awscraft-architecture.md section 7).

## Conductor decisions

### (i) Single shared tree, git, dependencies

- Build-phase rule (superseded 2026-12-03): one shared working tree, no worktrees. Now a session that edits much or for long works in its own git worktree and branch, and a deploy always comes from a clean scratch worktree. See `agent-workflow.md`, "Several sessions at once".
- One coordinator (workstream C) runs `git init` and makes the first commit.
- Every worker commits only its own package paths (`git add <own paths>`; never `git add -A`, never `git add .`).
- Foundation worker (C) declares ALL dependencies up front (three, @react-three/fiber, drei, fast-check, playwright, vitest, zod, and the rest), commits `pnpm-lock.yaml`, pre-creates all package skeletons, `apps/host/domains.ts` with `registerFilm/registerCrew/registerAws` stubs, and pins `packageManager` and `engines`.
- No worker runs `pnpm add`. Workers run only `pnpm install --frozen-lockfile --offline`. A missing dependency goes to C as a request.

### (ii) Workstream letters (replace all earlier letters)

| Letter | Workstream | Owns |
| --- | --- | --- |
| B | Docs | `north_star.md`, `roadmap.md`, `tasks.md`, `.kiro/steering/*`, traceability |
| C | Core/foundation | `packages/core`, root config (package.json, workspace, tsconfig base, vitest/playwright config, lockfile, `.npmrc`), `apps/host` skeleton, git init, `core/src/schema` |
| D | Surface | `packages/surface`, theme (Skeleton Crew + neutral), host integration, build palette, Playwright smoke |
| E | Film | `packages/domain-film`, `packages/widget-timeline` |
| F | Crew | `packages/domain-crew` |
| G | AWS | `packages/domain-aws`, AWS assets, S3 creation spec |
| H | Integration | `e2e/` integration specs, production build, offline check, independent review hand-off |

Milestones: C ships M1 (schemas incl. job/observation/outcome types, registry, dispatcher, idempotent log, replay, injected clock/ID, stub interfaces) and releases D and E. M2 (jobs, observation ingestion, authz, undo) lands before F and G start. The command envelope is generic (`capability`, `args: unknown`, validated by the capability's registered Zod schema). Events are core events plus `DomainEvent{domain, type, payload}` with a registered schema and a pure reducer. Each domain owner writes its own e2e spec; H integrates only. Merge order: D, E, F, G, then H.

### (iii) Host environment

- Every worker: `export TMPDIR=$PWD/.tmp`; `.npmrc` has `store-dir=$PWD/.pnpm-store`; `export PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`; Vite `cacheDir` = `.tmp/vite`. `.tmp/`, `.pnpm-store/`, `.playwright-browsers/` are gitignored.
- Run `df -h .` before install and before e2e. The volume is near 100% capacity. **ENOSPC is BLOCKED, not failed.** Record it by name.
- Node is 26.x with pnpm 10.x. Native deps (esbuild, rollup, Playwright) may lack prebuilt support. C smokes `pnpm install && vite build` on the skeleton first.
- Headless Chromium for R3F: launch with `--use-angle=swiftshader` / `--enable-unsafe-swiftshader`. If WebGL is still unavailable, record the Film Playwright check as BLOCKED and rely on the state probe (v).
- Dev-server e2e and production-build e2e both run via `BASE_URL`. The full suite runs on the build only.
- Cap each GLB at 3 MB. No Draco/KTX decoder or other loader fetched from a CDN; set local decoder paths (drei defaults to CDN for some).

### (iv) Asset policy

- AWS icons and Quaternius models only after their terms are verified from the official source and written to `LICENSE-NOTE.md`. Never take icons from third-party npm or GitHub mirrors. The 2011 shaded AWS Simple Icons may no longer be downloadable; do not assume they are.
- If bundling is not clearly allowed, or verification is not possible, use labeled original placeholders (own-drawn isometric blocks with text names, procedural capsule mannequins), report **BLOCKED** with the reason, and keep an asset-swap path. Do not copy commercial RTS art; draw originals.

### (v) Test probe seam

The surface exposes a read-only `window.__dc` probe (for example `state()` and `shotPositionAt(performerId, t)`) plus `data-*` attributes on HUD, selection, queue, objective and inspector elements. They are present in every build that e2e runs against, including the production build. The probe is read-only: it cannot dispatch commands. Canvas pixels are never the proof of a position or a count.

### (vi) Live Kiro

Define an `ExecutionBackend` interface and an adapter that returns `unavailable` without calling out. Do not invent the gateway API and do not read or copy from the external upstream PR as if it were the API. The fake backend serves contract tests only. The status line stays **"Live Kiro: not verified"** until the installed gateway returns an identifiable result using the app's intended credential.

## Persistence and renderer contracts (from plan-review F7, F8, X3-X8)

- `EventStore` interface in core with memory and localStorage implementations; reload replays from it with zero new jobs.
- Renderer contract (types in core): `hitTest(point)`, `entitiesInRect(rect)`, `pick(targetType, point)`. The surface owns the pointer state machine; renderers own hit-testing. Minimap is renderer-provided `renderMinimap(canvas)`. Archetype art = `{world, portrait, inspector}`.
- Placement contract: `placement: {previewRenderer(point) -> valid | invalid + reason, onPlace}`. D lands the palette with a stub archetype before G's S3 spec.
- Widget-contributed commands use the same command-card arming API as domain commands ("Place at playhead" then click C).
- `TimedContentProvider` (tracks, clips, keyframes, retime-command builder) lives in core (C); the timeline widget (E) consumes it; domains feed it through the registered widget contract.
- Simulator clock control (auto-advance, single-step) belongs to G's adapter; its UI sits in a D slot. Typed-phrase shortcuts: D owns the input box; domains register patterns.
- Renderers read theme through CSS variables only. Skeleton Crew portraits are original SVGs owned by D.
- Package `exports` maps expose public entry points only; a test fails on deep imports.
- The traceability matrix keys tests by spec group text, since the spec gives INV ranges and not per-id text.
