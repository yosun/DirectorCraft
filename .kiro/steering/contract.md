---
inclusion: always
---

# Shared contract (INV-001..016)

Source: the "shared contract" and "AWSCraft architecture fixture" sections of `/Users/mbp16_2022_m1max/MyTests/DirectorCraft/DIRECTORCRAFT_SPEC.md`. The spec groups invariants by number range; the per-id split below is derived from those groups. If a split is ambiguous, the spec's group text decides.

## Ownership

ONE coordinator (workstream C, core/foundation) owns the command and event types in `packages/core/src/schema`. Every other workstream imports them from `@directorcraft/core` and may not fork, copy, widen or redefine them. A needed change goes to the coordinator as a request; the coordinator lands it and all packages rebuild against it. Observation, job and outcome types live in the same folder under the same rule.

## Invariants

Spec group "Domain registration" (INV-001, 005, 006, 008)
- **INV-001** The core knows only SDK registrations. Public registration interfaces exist for entity archetypes, entity instances, capabilities, target types, relationships, resources, adapters, observations, widgets and renderers. Domains define actors, facilities, resources and interactions in extensions.

Spec group "Commands and state" (INV-002, 003, 004, 007)
- **INV-002** One dispatcher handles every authored edit. Command card, viewport, widgets, typed input and SDK calls all go through it. No alternate write path.
- **INV-003** At issue time, capture command ID, domain, capability, selected entity IDs, typed target and arguments. Film commands that edit a timed action also capture the shot time.
- **INV-004** An ineligible group is rejected before any effect is applied, with an explanation to the user.

(Domain registration continues)
- **INV-005** Relationships are first-class typed edges between stable entity IDs, with domain-defined semantics and validation. AWSCraft routing and fleet membership use these edges, not decorative lines.
- **INV-006** A capability declares accepted targets, parameter schema, prerequisites, effects and an executor.
- **INV-007** Selection, viewport orbit and playhead are view state. Authored state changes only through validated commands. Renderers read state and submit edits through validation. Scrubbing previews; it does not author. Dragging a keyframe changes the cue time in the shot model.
- **INV-008** Performers and workers have stable IDs. A stage point and a work objective are distinct target types.
- **INV-009** The surface exposes a public SDK slot for optional widgets. Any domain with editable timed content can feed the timeline. A retime command identifies the shot, the cue and the new time. The scene player works with the widget unmounted. Viewport and widget read the same shot.
- **INV-010** The same exported React surface mounts in a minimal host with any one of the three domain registrations. Domain verbs, renderers and panels stay in extensions.
- **INV-011** The resolved command payload is captured immutably. Repeating an ID with the same payload returns the recorded outcome with no new effects. Reusing an ID with a different payload is rejected. Reassigning queued work is a new edit with its own ID.
- **INV-012** Jobs resulting from commands are tracked separately from commands. Each verified adapter observation is applied exactly once, keyed by (source, eventId), and linked to a command or job when known. Outcome states are distinct: requested, running, confirmed, failed, unresolved.
- **INV-013** Authorization is checked before any external work. Every result carries a source label (for example Local simulator, Live Kiro).
- **INV-014** State restores deterministically from recorded events. Reload, replay and scrub submit zero new jobs. A local blocking edit supports undo.
- **INV-015** Themes: the working controls get the Skeleton Crew treatment (beveled panels, skeletal crew portraits). A neutral token preset styles the same components. Switching themes preserves selection and active work.
- **INV-016** Domains register searchable entity archetypes and creation capabilities (artwork, parameter schemas, placement constraints, prerequisites, executors). The surface exposes a searchable build palette; choosing an archetype enters a domain-defined placement or configuration interaction. Creation uses the same validated dispatcher. The domain decides whether placement is spatial position, logical organization or external provisioning. Created entities get stable IDs and are selectable, inspectable and capability-eligible. Replaying creation must not create a duplicate.

## AWSCraft fixture rules that bind the contract

- Fleet desired size, in-service membership and target health are independent observations. Readiness is derived from observed state, never from scripted screen transitions.
- Unit weight is 1; fleet maximum is 4.
- Requested size (from the command) is shown separately from observed desired, in-service and healthy counts.
- Replaying observations issues zero capacity writes.
- Visual position is distinct from logical relationships (an S3 bucket is not inside a VPC subnet).

## Dispatcher outcome table

| Case | Result |
| --- | --- |
| New ID, valid, eligible | Record payload, apply effects, outcome per executor |
| Same ID, same payload | Return recorded outcome, no effects, no new job |
| Same ID, different payload | Reject, no effects |
| Ineligible target or group | Reject before effects, with reason |
| Unauthorized | Reject before any adapter call |
| Replay / reload / scrub | Rebuild from journal, zero jobs submitted, zero adapter calls |
| Duplicate observation (source, eventId) | Ignored, state unchanged |
