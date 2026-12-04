# DirectorCraft

An embeddable RTS-style control surface for things that are not only games. One shared surface gives a domain selection, control groups, a command card with hotkeys, a command queue, an inspector, a build palette, undo and redo, and a journal that replays to the same state. A domain plugs in through registrations (entity archetypes, capabilities, renderers, panels, an optional real-time engine) and the surface knows nothing about the domain.

Six domains ship with it, so you can see the same surface carry very different work:

| Domain | What you do | Package |
| --- | --- | --- |
| FilmCraft | Block performers in a 3D stage, send them to points, retime cues on an optional timeline widget | `packages/domain-film`, `packages/widget-timeline` |
| CrewCraft | Assign documents to agent workers, run a queue, read a Markdown report | `packages/domain-crew` |
| AWSCraft | Set an Auto Scaling group's desired capacity, create S3 buckets and RDS instances on an isometric VPC map, in Sandbox, Planning or Live mode (the Local simulator needs no AWS account) | `packages/domain-aws` |
| RealmCraft, OutpostCraft | Two full real-time strategy games (fantasy and sci-fi rulesets) with economy, production, combat, fog of war, a skirmish AI, save and load | `packages/domain-rts` |
| IncidentCraft | The worked example in `docs/build-an-app.md`: an app written only against the skeleton's public entries | `packages/domain-board` |

## Two Skeleton Crew apps

The same skeleton (`core` plus `surface`) is composed into two separate applications, each in its own folder with its own build. Each is one `src/main.tsx` that imports only public package entries:

| App | Folder | Run |
| --- | --- | --- |
| FilmCraft: block a shot, preview it in a director camera, retime cues on a timeline | [`apps/filmcraft`](apps/filmcraft/README.md) | `pnpm dev:filmcraft` |
| AWSCraft: AWS architecture as an RTS base, with a Local simulator | [`apps/awscraft`](apps/awscraft/README.md) | `pnpm dev:awscraft` |

`apps/host` is the full site ([directorcraft.tech](https://directorcraft.tech)) with every domain behind a switcher.

### AWSCraft art

Original sprites made for this project, one machine per AWS resource, drawn by the AWSCraft renderer in this repository.

![AWSCraft map: a storefront with its DNS mast, load balancer, compute blades, scaling gantry and database](docs/art/awscraft-industrial-map.png)

![AWSCraft industrial sprite field guide: sixteen AWS resources and four terrain props](docs/art/awscraft-industrial-field-guide.png)

![S3 storage classes, RDS and EC2 variants](docs/art/awscraft-s3-storage-evolution.png)

The sprites are in `packages/domain-aws/assets/industrial` (or [download the PNGs](docs/art/awscraft-industrial-sprites.zip)). AWS names are plain text labels; this project is not affiliated with Amazon Web Services.

An optional art add-on (`packages/addon-art`) generates sprite art for the RTS games with your own [fal.ai](https://fal.ai) key. It makes no network call until you press Generate, and it keeps the key in memory unless you tick "Remember on this device".

## Run it

Requires Node 22 or newer and pnpm 10.

```sh
pnpm install --frozen-lockfile
pnpm dev            # http://localhost:5173, pick a domain in the top bar
pnpm dev:filmcraft  # FilmCraft on its own, http://localhost:5181
pnpm dev:awscraft   # AWSCraft on its own, http://localhost:5182
pnpm test           # unit and property tests, import-rule and no-driving checks
pnpm typecheck
pnpm build          # static build in apps/host/dist, works offline (build:filmcraft, build:awscraft for the two apps)
pnpm exec playwright install chromium
pnpm e2e            # end-to-end specs against the dev server
pnpm e2e:prod       # the same against the production build
```

Everything runs locally. No credentials are needed except for the optional fal.ai art generation.

## How it is built

```
packages/core             command dispatcher, journal, jobs, observations, engine driver contract (headless, no DOM)
packages/surface          the React control surface (knows no domain)
packages/domain-*         one package per domain; they import core and surface, never each other
packages/shared           dependency-free helpers (MP4 writer, picture and 3D object service contracts)
packages/addon-art        optional bring-your-own-key fal.ai art add-on, composed by the host
packages/widget-timeline  optional timeline widget
apps/host                 the full site: every domain composed behind a switcher
apps/filmcraft            FilmCraft as its own app
apps/awscraft             AWSCraft as its own app
e2e                       Playwright specs that use real pointer and keyboard input
infra                     the response headers the site is served with (the hosting stack itself is not published)
docs                      design notes, contracts, rulings, reviews, and the work log
.kiro                     specs, steering and hooks the agents worked from
.crew                     the agents' briefs, done reports and audits
```

The import rules (`core` imports nothing domain-specific, `surface` imports only `core`, domains never import each other) are enforced by `pnpm check:imports`. Every edit goes through one dispatcher, state is rebuilt from a journal, and replay submits no new jobs. Start with `docs/contracts/surface-contract.md`, `docs/rulings/contract.md` and `docs/rts/plan.md`.

Hosted accounts (sign-in, credit and hosted drawing) are a separate, private add-on. Without it the host builds and runs with accounts off, which is how the public site is deployed; the Art Studio and the 3D tools still work with your own key.

## What is and is not verified

Read `docs/reviews/final-review-rts.md` and `tasks.md` for the full account. The short version:

- Unit, property, end-to-end, axe and viewport checks pass on a software-rendered Chromium. Numbers are in `docs/evidence`.
- The RTS games were reviewed once by an independent reviewer. Their findings were fixed afterwards.
- Not done: manual usability testing by someone who did not build it, real-GPU frame rates, Firefox, Safari and touch, live fal.ai generation.
- Known limits are listed in `docs/rts/platform-gaps.md`. One game fits in one journal, and hotkeys must be unique per card page. There is no multiplayer and no sound.
- The "Live Kiro" execution backend is a stub that reports itself unavailable. Every result is labelled "Local simulator".
- `e2e/keyboard-walk.spec.ts` has one known flaky test (AWSCraft keyboard demo, about 2 runs in 10 with two workers).

## Licence and assets

Code: MIT, see `LICENSE`.

Bundled third-party material is recorded next to each asset. The rigged performer model in `packages/domain-film/assets` is "Woman Casual" by Quaternius, CC0 per its poly.pizza listing (`LICENSE-NOTE.md` has the source and date). All RTS art is original and drawn in code. The AWSCraft sprites in `packages/domain-aws/assets/industrial` are original art made for this project (`LICENSE-NOTE.md` there). No Blizzard or other commercial game art, names or text is used, and no AWS icon artwork is bundled.
