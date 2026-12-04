# Design: AWSCraft

## Package layout (`packages/domain-aws`)

```
src/world/contract.ts   shared types, coordinator-owned, never edited by a stream (WorldProps, LayoutOverrides, ...)
src/ontology/           ResourceTypeDef per CloudFormation type: identity, create schema, updatable properties, lifecycle,
                        operations (support level, IAM actions, destructive and reversible flags), relations, containment,
                        discovery mechanism, real CloudFormation handlers
src/world/              persistent world, change sets, layout
src/filter/             semantic filter: facets, and/or/not, saved filters, match / context / ghost
src/render/             isometric world drawn from containers, ontology bodies, filter ghosts, relationship overlays
src/live/               browser side of Live mode: protocol (Zod), client, mapping, translate, backend, session
src/ui/                 mode bar, account discovery, change sets, operations feed, generic inspector, fleet panel
src/assets/             registry of icon assets (810 entries), sprites; licence notes
scripts/aws-bridge.mjs  local bridge, plain Node, imports nothing from the TypeScript sources
```

## Core pattern

A capability computes jobs. An adapter returns observations. An observation kind projects effects (`entity.created`, `edge.added`, `job.updated`). Entities appear from observations, never from commands. Each observation source has its own eventId and a monotonic seq. Observation sources in the sandbox: `aws-sim-fleet`, `aws-sim-membership`, `aws-sim-health`, `aws-sim-provision`.

## Sandbox and ids

The seeded sandbox base keeps its ids (`ec2-1`, `ec2-2`, `asg`, `alb-gate`, `rds-storehouse`, in `src/ids.ts`) as the first resources of the sandbox account in us-east-1, so existing flows and old journals keep working. A golden old-journal fixture (`src/fixtures/journal-v1.golden.json`) replays to the same state.

## Edges (typed, first class)

`alias-of`, `has-listener`, `forwards-to`, `routes-to`, `queries`, `member-of` (fleet membership, max 4), `launched-from`, `placed-in`, `part-of`, `in-zone`, `in`. Buckets have no `placed-in` edge, so visual position and logical relation stay separate.

## Capabilities that carry the first demo

- Set desired capacity (legacy id `reinforce`, hidden): needs grant `aws:capacity:write`, one job `setCapacity` on adapter `aws-sim`, size 1 to 4.
- Step simulator clock: computes the next observation from observed state (desired, in service, warming, healthy). Rejected when idle.
- Create S3 bucket: S3 only on the regional services shore. Names follow S3 rules and a duplicate is rejected. The id derives from the command id, so replay creates no second bucket.
- Create RDS instance: in a private subnet.
- Edit and delete follow R-s: jobs plus observations, delete needs a confirm, none are undoable and each is labelled irreversible.

## Live mode

```
browser (src/live/client.ts, no credentials) --HTTP + token, 127.0.0.1:8788--> scripts/aws-bridge.mjs --execFile (argument array)--> aws CLI (own profile) --> Cloud Control, STS, ELBv2, Auto Scaling
```

Sandbox never uses the bridge. Planning uses it read-only. Live applies only an approved change set whose plan hash matches, and only when the bridge runs with `--allow-write`. The live backend refuses to run in Sandbox. All of this is tested against a fake runner only.

## Stream ownership during the build

ONT, WORLD, FILTER, RENDER, LIVE and ART-LICENCE ran in parallel in phase 1, UI in phase 2 after WORLD, GATE in phase 3. A stream wrote only its own paths and filed requests for anything else in a shared requests file. See `.kiro/steering/agent-workflow.md` and `.kiro/steering/awscraft.md`.
