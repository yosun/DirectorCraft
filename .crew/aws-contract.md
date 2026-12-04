# AWSCraft domain contract (G1 -> G2, D, H)

Domain id `aws`. Entry: `registerAws()` in `packages/domain-aws/src/index.ts`. It already registers `awsRenderer` from `./render`, 4 resources (clock panel, fleet panel, shortcut, probe), adapters, observation kinds, capabilities and archetypes. G1 owns everything outside `src/render/**` and `assets/**`.

## Entities (stable ids, `props` for the inspector)

World coordinates are isometric tile units (`WORLD` 22 x 12). Layout constants are exported from the package entry: `WORLD, INTERNET_EDGE, VPC_FOOTPRINT, SHORE, SUBNET_RECTS, inRect, subnetAt`. Every entity with a body has `props.x, props.y` (tile centre). Terrain entities (region, vpc, zones, subnets) carry `props.rect {x,y,w,h}`.

| id | archetype | notes |
| --- | --- | --- |
| `region-us-east-1` | `region` | rect = the regional services shore |
| `vpc-main` | `vpc` | rect = VPC footprint |
| `az-a`, `az-b` | `availability-zone` | rect |
| `subnet-a-public`, `subnet-a-private`, `subnet-b-public`, `subnet-b-private` | `subnet` | `props.tier` public/private, rect |
| `route53-alias` | `route53-alias` | west internet edge |
| `alb-gate` | `alb` | the gate |
| `alb-listener` | `listener` | |
| `target-group` | `target-group` | |
| `ec2-1`, `ec2-2` | `ec2-unit` | the two original units (group 1), `props.weight` 1 |
| `rds-storehouse` | `rds-instance` | |
| `asg-barracks` | `asg` | the barracks; Reinforce card lives here |
| `launch-template` | `launch-template` | unit blueprint |
| `<commandId>:unit` | `ec2-unit` | born on the in-service observation (id derived from the advancing command id) |
| `<commandId>:bucket` | `s3-bucket` | created bucket; `props.name/x/y/status/region/...` |

`props.service` = badge service, `props.parentService` = parent service for resources that share a badge (ALB, listener, target group -> Elastic Load Balancing; launch template, ASG, instance -> Amazon EC2). `props.resourceType` is the resource name.

## Edges (typed, first class)

`alias-of` alias->alb, `has-listener` alb->listener, `forwards-to` listener->target-group, `routes-to` target-group->unit, `queries` unit->rds, `member-of` unit->asg (fleet membership; max 4), `launched-from` asg->launch-template, `placed-in` unit|rds|alb->subnet, `part-of` subnet|zone->vpc, `in-zone` subnet->zone, `in` vpc|s3-bucket->region. Buckets have no `placed-in` edge. Edge ids are `<type>:<from>><to>`.

## Archetype art

Each archetype's `art` is `{world, portrait, inspector}`. Until G2 exports `awsArt` from `src/render/index.ts` as `Record<artKey, ArtRef>` (inline `<svg>` markup, `data:` URI or bundled URL), the registration uses placeholder strings `aws:<key>:<slot>` and the surface falls back to its glyph. Art keys: `region, vpc, availability-zone, subnet, route53, alb, listener, target-group, ec2, rds, asg, launch-template, s3-bucket`. `src/art.ts` picks `awsArt` up automatically (no G1 edit needed). G2: please export `awsArt` (even `{}`) from `src/render/index.ts`; until then `vite build` prints one harmless IMPORT_IS_UNDEFINED warning for `awsArt`.

## Capabilities (all through the one dispatcher)

- `reinforce` label "Reinforce to 3": select `asg-barracks` (exactly one). args `{size?: 1..4}` (default 3). Requires grant `aws:capacity:write`. One job `setCapacity` on adapter `aws-sim`.
- `advance-simulator` label "Step simulator clock": no selection, args `{}`. Origin `system`. Computes the next observation from observed state (desired -> in-service -> warming -> healthy) and carries it in a job to the simulator. Rejected with "nothing to advance" when idle.
- `create-bucket` label "Create S3 bucket": args `{name, x, y}` (tile coords). Created through the palette archetype `s3-bucket` (`placement.preview` / `placement.toCommand`; kind `external`).

## UI hooks G1 provides (panels in surface slots)

- Slot `clock`: `data-testid="aws-clock"` (`data-auto`, `data-pending`), button `aws-clock-step`, checkbox `aws-clock-auto` (1.2 s interval, lives in the React component, never at import).
- Slot `side`: `data-testid="aws-fleet"` with `data-requested, data-desired, data-in-service, data-healthy, data-objective, data-job-state`, and text `aws-objective` ("2 of 3 ready").
- Shortcut: "reinforce barracks to 3". Probe: `window.__dc.aws()` returns the fleet status (`selectFleet`).

## Read helpers (package entry)

`selectFleet(view)` -> `{requested, jobId, jobState, observedDesired, inService[], healthy[], ready[], target, objective, converged, weight}`; `simulatorPending(view)`; constants `ID, ARCH, SRC, KIND, FLEET_MAX, UNIT_WEIGHT, ORIGINAL_UNITS, GRANT_CAPACITY_WRITE`; `bucketNameProblem(name)`, `previewBucket(point, view, params)`.

## Observation sources (independent)

`aws-sim-fleet` (`fleet.desired {desired}`), `aws-sim-membership` (`fleet.membership {asg, members[], placements}`), `aws-sim-health` (`target.health {targets: {id: initial|healthy|unhealthy}}`), `aws-sim-provision` (`bucket.provisioned {bucketId, name}`). Each has its own eventId and monotonic seq. Capacity writes go to adapter `aws-sim`, label "Local simulator". Tests can feed observations directly with `core.ingest`.

## Demo script for e2e (all through the UI)

1. Box-select `ec2-1`, `ec2-2`; Ctrl+1. 2. Select `asg-barracks`; card "Reinforce to 3": `aws-fleet` shows requested 3, desired 2, in service 2, healthy 2. 3. Step: desired 3. Step: in service 3 and objective "2 of 3 ready". Step: warming (still 2 of 3). Step: "3 of 3 ready", job confirmed. 4. `1` recalls `ec2-1`, `ec2-2` only. 5. Reload: zero new jobs (`__dc.stats()` all 0).

## Known limits

Scale-in is not simulated (Reinforce only adds units). Bucket provisioning confirms inside the creating dispatch (the Local simulator answers at once). AWS status: Local simulator only; live AWS adapter is roadmap (T-300).
