# Requirements: AWSCraft, StarCraft's interaction grammar over AWS's ontology

Provenance: adapted on 2026-12-03 from the owner direction of 2026-12-02 and the contract the stage-2 streams were briefed with (local `.crew/aws-contract.md`, `.crew/aws2/brief-*.md`), `docs/awscraft-architecture.md` and `docs/aws-live-mode.md`. Stage 1 put a sprite pack in the world. Its art is being replaced by the project's own generated sprites, because the licence of the earlier icon source was not cleared.

Direction in the owner's words, paraphrased: AWSCraft is a working infrastructure console in one persistent world. It is not a visualisation, not a gamified dashboard and not a fictional RTS. Success is that a person can operate AWS like StarCraft.

## Glossary

- **World**: the authorised account's resources, drawn once and persistent.
- **Change set**: a proposed set of create, update and delete operations with dependents, cost delta and irreversibility previewed before approval.
- **Bridge**: a local, dependency-free Node process (`scripts/aws-bridge.mjs`) that uses the person's own AWS CLI profile. The browser never holds credentials.
- **Support level**: one of `implemented`, `simulated`, `read-only`, `unsupported`.

## Requirements

### R1. One continuous world

1. THE SYSTEM SHALL let a person discover, inspect, create, configure, connect, modify and delete resources without leaving the board.
2. WHEN a person searches, THE SYSTEM SHALL move the camera to the resource and select it, never navigate away.
3. THE SYSTEM SHALL create entities from observations (discovery), never from a command (R-s). Replaying a journal SHALL make zero backend calls.

### R2. Semantic filtering, not zoom filtering

1. WHEN a filter is active, THE SYSTEM SHALL show each entity as `match`, `context` or `ghost` (faint, non-interactive, same place). Nothing is removed from the map.
2. THE SYSTEM SHALL always draw selected, pinned, critical-health, active-operation and agent-activity entities at full strength.
3. THE SYSTEM SHALL show a "N ghosted by filter" chip with a one-click Show all while a filter is active.
4. THE SYSTEM SHALL change only scale on zoom. No zoom threshold hides a resource.

### R3. Real resource semantics

1. THE SYSTEM SHALL use AWS vocabulary: Auto Scaling group, Application Load Balancer, launch template, DB instance, desired capacity. Barracks, gate, storehouse, blueprint, unit (for an instance), warcraft and starcraft SHALL NOT appear in user-visible strings or new identifiers.
2. "Reinforce to N" SHALL become "Set desired capacity". The capability id `reinforce` stays registered and hidden so old journals replay.
3. Every drawn type SHALL have an ontology entry, a schema, operations, lifecycle states and a backend implementation or a stated support level.
4. THE SYSTEM SHALL label each operation with its support level, on screen, next to the command, and the label SHALL be true.
5. Fleet desired size, in-service membership and target health SHALL be independent observations. Readiness SHALL be derived from observed state and SHALL NOT be scripted. "N of T ready" SHALL appear only when T units are in service. Fleet minimum is 1, maximum 4.

### R4. Interaction grammar

1. THE SYSTEM SHALL support box selection, multi-selection across compatible types, persistent control groups, contextual command cards, command queues, concurrent operations, camera and minimap, direct manipulation, persistent selection and inspection, and operational feedback.
2. WHEN an agent proposes a change set, THE SYSTEM SHALL hold it for human approval. There is no auto-apply by agents.
3. Dragging a body SHALL arrange layout as view state and SHALL NOT dispatch a command. Moving a resource to another subnet SHALL be a command.

### R5. Spatial semantics

1. Regions are islands. A VPC is a plateau inside a region. Availability zones divide it. Subnets sit inside zones.
2. A region-scoped service (S3, a Lambda function without VPC config) SHALL stand on the region's shore. Global services (Route 53, CloudFront, IAM) SHALL stand on a global strip. Visual position SHALL be distinct from logical relationships: an S3 bucket is not inside a subnet.
3. Relationships SHALL be first-class typed edges between stable entity ids.

### R6. Operational safety

1. THE SYSTEM SHALL show the mode at all times: **Sandbox** (simulated), **Planning** (every change is a proposed change set, nothing applied) or **Live** (authorised operations, plan-then-approve only).
2. WHEN an operation is destructive, THE SYSTEM SHALL preview dependents, cost delta and irreversibility and require explicit approval. In Live it SHALL require typing the resource name.
3. Create, update and delete SHALL be jobs. State changes SHALL arrive as observations (pending, creating, available, updating, degraded, failed). A partial failure SHALL be a first-class result of a change set.
4. THE SYSTEM SHALL offer no undo for what AWS cannot undo.
5. The bridge SHALL refuse writes unless started with `--allow-write`, SHALL require `mode: "live"` and a matching plan hash on apply, and SHALL bind to 127.0.0.1 with an exact-origin allowlist. It SHALL run the AWS CLI with an argument array, never a shell.

### R7. Honest status

1. THE SYSTEM SHALL show "Live AWS: not verified" until a real account has returned an identifiable result. No AWS credentials existed while this was built. Every Live test uses a fake `aws` runner.
2. THE SYSTEM SHALL NOT claim anything works against real AWS on the strength of a simulator or a fake runner.

### R8. Acceptance gate 2 (Sandbox)

WHEN a person uses real pointer and keyboard input and never leaves the board, THE SYSTEM SHALL let them: (1) discover an existing environment, (2) locate resources by search and filters, (3) create an EC2 instance, (4) set an Auto Scaling group's desired capacity, (5) create and configure a Lambda function, (6) inspect relationships across service boundaries, (7) preview and approve a destructive operation, (8) watch asynchronous state changes complete, (9) do all of it on the board.
