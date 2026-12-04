# AWSCraft

AWS architecture as an isometric RTS base. Select resources, set an Auto Scaling group's desired capacity, and build resources from a palette. A Local simulator answers with observations; no AWS account is used.

This is one of the two Skeleton Crew applications built on the DirectorCraft skeleton. The other is [FilmCraft](../filmcraft/README.md). The full site with every domain is [`apps/host`](../host).

## Run

```sh
pnpm install --frozen-lockfile
pnpm dev:awscraft      # http://localhost:5182
pnpm build:awscraft    # static build in apps/awscraft/dist, works offline
```

## What it is made of

`src/main.tsx` is the whole app. It uses only public package entries:

| Piece | Package | Role |
| --- | --- | --- |
| Skeleton | `@directorcraft/core` | One dispatcher for every edit, journal, replay, jobs, observations applied once each, authorization |
| Skeleton | `@directorcraft/surface` | Selection, box-select, control groups, command card, queue, inspector, build palette, help |
| Domain | `@directorcraft/domain-aws` | Two-zone VPC fixture, typed relationships, capacity and resource capabilities, the isometric renderer, the Local simulator |

No other domain, no timeline and no add-on is composed.

## Try it

1. Drag a box around the two EC2 instances. Press `Ctrl+1` to save group 1.
2. Select the Auto Scaling group and choose **Set desired capacity to 3**.
3. Step the simulator clock. The objective reads **2 of 3 ready** once three instances are in service and two are healthy, then **3 of 3 ready**.
4. Press `1`: group 1 still holds the two original instances.
5. Open **Build**, search "S3", choose Bucket, enter a valid name and place it on the regional services shore.
6. Reload: the journal replays and makes zero capacity writes and no second bucket.

Readiness comes only from observations (desired capacity, in-service membership and target health arrive separately), never from a scripted screen change.

## Artwork

The sprites are the project's own industrial set in `packages/domain-aws/assets/industrial`. The 2014 AWS Simple Icons study set is not bundled.
