# AWSCraft: StarCraft's interaction grammar, AWS's ontology

Owner direction, 2026-12-02. AWSCraft is a working infrastructure console in one persistent world. It is not a visualisation, not a gamified dashboard and not a fictional RTS. Success is that a person can operate AWS like StarCraft.

Shared types: `packages/domain-aws/src/world/contract.ts` (coordinator-owned). Streams and file ownership are at the end.

## 1. One continuous world

- The world holds the authorised account's resources: discover, inspect, create, configure, connect, modify, delete, all without leaving the board.
- Search moves the camera to a resource and selects it. It never navigates away.
- Selection decides the command card and the inspector.
- Entities come from observations (discovery), never from a command (R-s still holds). Replaying a journal makes zero backend calls.

## 2. Semantic filtering, not zoom filtering

Spatial scale and relevance are independent. A filter changes how resources are shown. It never changes where they are, what they are, or the state of the world.

- Facets (all read from `WorldProps`): service family, cfnType, account, region, environment, application, tag, lifecycle, health, monthly cost, utilisation, exposure, open findings, active operation, agent, name/id/arn text, relationship ("depends on X", "within 2 hops of X"), and user-defined predicates.
- Filters compose with and / or / not. Saved filters are named and persisted (view state).
- Result per entity: `match`, `context` (a container or neighbour kept so the match stays readable) or `ghost` (drawn faint and non-interactive, same place). Nothing is removed from the map.
- Always shown at full strength, whatever the filter: selected, pinned, critical health, an active operation, agent activity. A `N ghosted by filter` chip with a one-click Show all is always on screen while a filter is active.
- Zoom changes only scale. There are no zoom thresholds that hide resources.

## 3. Real resource semantics

- Vocabulary is AWS's: Auto Scaling group, Application Load Balancer, launch template, DB instance, desired capacity. The fictional names (barracks, gate, storehouse, blueprint, unit) are removed from labels, help, queue text, tests and the spec.
- "Reinforce to N" becomes "Set desired capacity". The capability id `reinforce` stays registered but hidden so old journals replay (R-o).
- Nothing exists only in the visual layer. Every drawn type has an ontology entry, a schema, operations, lifecycle states and a backend implementation or a stated support level.
- Each operation is labelled `implemented`, `simulated`, `read-only` or `unsupported`, on screen, next to the command.

## 4. Resource ontology (extends the 810-entry registry)

`ResourceTypeDef` per CloudFormation type name: visual identity (registry asset), create schema, updatable properties, lifecycle, operations (with support level, IAM actions, destructive and reversible flags), valid relations, containment scope, discovery mechanism and the CloudFormation handlers the type really declares. The Cloud Control API is the default adapter for types whose schema declares the handlers; service SDK adapters cover the rest (for example Auto Scaling desired capacity). CRUD is not assumed uniform: the ontology records what each type supports (`docs/aws-resource-ontology.md`).

## 5. Interaction grammar (priority order)

Box selection, multi-selection across compatible types, persistent control groups, contextual command cards, command queues, concurrent operations, camera and minimap, direct manipulation, persistent selection and inspection, operational feedback, human intervention in agent operations (an agent's change set waits for approval, can be rejected, and shows on the resources it touches).

## 6. Spatial semantics

Regions are islands. A VPC is a plateau inside a region, availability zones divide it, subnets sit inside zones. A region-scoped service (S3, a Lambda function without VPC config) stands on the region's shore, not in a VPC. Global services (Route 53, CloudFront, IAM) stand on a global strip outside every region. An Auto Scaling group is a boundary around its member instances. A target group is a boundary around its targets.

Dragging a body arranges the layout. It is view state (`LayoutOverrides`), clamped to the body's container, and never dispatches a command. Moving a resource to another subnet is a configuration change and goes through a command. Relationship overlays are layers (containment, network, membership, traffic, data, invocation, security) toggled independently; positions never change when a layer changes.

## 7. Operational safety

Modes, always visible: **Sandbox** (simulated infrastructure), **Planning** (every change is a proposed change set with dependency and cost preview; nothing is applied), **Live** (authorised operations against real AWS, plan-then-approve only).

- Destructive operations in every mode: preview (dependents, cost delta, irreversibility) then explicit approval. Typed confirmation of the resource name in Live.
- Create, update and delete are jobs. State changes arrive as observations: pending, creating, available, updating, degraded, failed. Partial failure is a first-class result of a change set.
- Reconciliation: a discovery pass compares observed state with the last known state and projects differences (drift) as observations.
- No undo for what AWS cannot undo. Undo exists only for view state and for sandbox commands the ruleset marks reversible.
- Live is "not verified" until a real account has returned an identifiable result. It reaches AWS only through a local bridge on 127.0.0.1 that uses the user's own AWS profile. The browser never holds credentials.

## 8. Art

Historical identity (2014 Simple Icons v2.4) stays. All AWS artwork is replaceable (`LICENSE-NOTE.md`, `docs/aws-art-licensing.md`) and is not published until its permitted use is settled. Quality work follows the interaction model; hundreds of sprites do not.

## 9. Acceptance gate 2 (sandbox)

One continuous world in which a person, with real pointer and keyboard input and without leaving the board, can:

1. Discover an existing environment (a sandbox account with two regions, several applications and environments).
2. Locate resources by search and by semantic filters.
3. Create an EC2 instance.
4. Set an Auto Scaling group's desired capacity.
5. Create and configure a Lambda function.
6. Inspect relationships across service boundaries.
7. Preview and approve a destructive operation.
8. Watch asynchronous state changes complete.
9. Do all of it on the board.

Then: full unit regression, production-build e2e, axe in both themes, performance budgets. Anything not run is reported as not run.

## Streams and file ownership

| Stream | Owns | Phase |
| --- | --- | --- |
| ONT | `src/ontology/**`, `docs/aws-resource-ontology.md`, `assets/pipeline/index-cfn.mjs`, `assets/registry/aws-assets.json` rows | 1 |
| WORLD | `src/world/**` (except contract.ts), `ids.ts model.ts state.ts capabilities.ts observations.ts sim.ts adapters.ts s3.ts rds.ts edit.ts layout.ts index.ts`, golden journal fixtures, spec and parity text | 1 |
| FILTER | `src/filter/**` | 1 |
| RENDER | `src/render/**` | 1 |
| LIVE | `src/live/**`, `scripts/aws-bridge.mjs`, `docs/aws-live-mode.md` | 1 |
| ART-LICENCE | `docs/aws-art-licensing.md` | 1 |
| UI | `src/ui/**`, `panels.tsx inspector.ts editors.tsx argsUi.tsx labels.ts queueLabels.ts shortcuts.ts resources.ts` | 2 (after WORLD) |
| GATE | `e2e/task-aws-gate.spec.ts`, a11y and perf additions | 3 |
