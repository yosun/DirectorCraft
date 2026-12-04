# G2 done: AWSCraft isometric renderer, artwork decision, AWS/S3 Playwright specs

Adapter status: **Local simulator only** (unchanged, G1). No live AWS. Date of runs: 2026-11-29, `df -h .` 50Gi free.

## Shipped

- `packages/domain-aws/src/render/` (stable export `awsRenderer` from `render/index.ts`, plus `awsArt`):
  - `iso.ts`, `map.ts`: 2:1 isometric projection, VPC plateau, geometry read from G1's `layout.ts` (single source of truth for shore, VPC, subnets).
  - `terrain.ts`: water, grass, raised VPC plateau with cliffs, two AZ borders, four subnets, road, regional services shore, trees. Colours derive from `--dc-world-*` CSS variables.
  - `art.ts`: original Canvas2D isometric bodies: EC2 unit (tracks, hull, turret, health lamp, radar), ALB gate, Route 53 signal tower, listener banner, target-group pad, launch-template drafting table, Auto Scaling barracks (flag, doors), RDS storehouse, S3 bucket, region standard.
  - `AwsIsoView.tsx` (+ `engine.ts`, `scene.ts`, `anim.ts`): canvas renderer implementing `SurfaceRendererProps`. Selection rings, hover ring, unit health bars, typed-edge lines read from `view.edges()` (labels when an endpoint is selected, legend lists the edge types drawn), spawn animation from the barracks door with "+1 EC2 deployed", state-change pulses, right-click / armed-click pings, armed rally line + reticle, placement ghost with valid/invalid tile and reason bubble, shore highlight while placing, in-world objective banner derived from `selectFleet`.
  - Contract (`engine.ts makeContract`, bound through `bindContract`): `hitTest` (nearest body wins), `entitiesInRect` (centre-of-mass rule), `pick`, `toWorld`. `minimap.ts`: `renderMinimap`.
  - `svgArt.ts` + `assets/manifest.json`: `{world, portrait, inspector}` SVG data-URI art for all 13 art keys (placeholder icon names the parent service, e.g. Listener -> Elastic Load Balancing). Asset-swap path via `assets/official/*.svg` (`import.meta.glob`).
- `packages/domain-aws/assets/LICENSE-NOTE.md` (licence finding), `assets/manifest.json`, `assets/official/README.txt`.
- DOM hooks: `data-testid=aws-battlefield` (`data-objective`, `data-selected-ids`, `data-placing`, `data-placement-valid`, `data-cam`), `aws-body-<entityId>` markers (`data-kind`, `data-selected`, `data-health`, `data-anchor-x/y`).
- `e2e/aws.spec.ts` (3 tests), `e2e/aws-s3.spec.ts` (1 test), `e2e/aws-helpers.ts`, `e2e/aws.playwright.config.ts` (private port 5291, or `AWS_PREVIEW=1` for the production build on 5292).
- Unit tests: `packages/domain-aws/src/render/render.test.ts` (9 tests).

## Asset / licence decision (T-167): BLOCKED, not bundled

Evidence in `packages/domain-aws/assets/LICENSE-NOTE.md`. Short form:
- Official page https://aws.amazon.com/architecture/icons/ (release `Icon-package_07312026`) says customers and partners may use the assets "to create architecture diagrams" and in whitepapers, presentations, data sheets, posters. The guideline slides in the official PPTX deck say not to crop, flip, rotate or change icon shapes. The ZIP contains no licence text.
- Using the icons as extruded, rotated game bodies inside a redistributed app is outside that wording, so it is not clearly permitted. The 2011 shaded Simple Icons are no longer offered on the official page and third-party mirrors are forbidden by steering.
- Result: nothing from the AWS package is in the repo. In-world, portrait and inspector art are original placeholders with plain-text service names, labelled "placeholder art"/"placeholder icon". `render.test.ts` fails if any svg/png appears under `assets/official/`.
- To lift the blocker: someone with the right to confirm the terms (AWS or the project owner) approves bundling, then licensed SVGs go in `assets/official/` and the note is updated. No code change needed.

## Commands and results (run in this session)

- `pnpm typecheck`: exit 0 (all packages).
- `pnpm test`: 21 files, 170 tests passed (includes `import rules ok`). `npx vitest run --project domain-aws`: 5 files, 67 passed (58 G1 + 9 render).
- `pnpm build`: succeeded (only the existing chunk-size warning; the `awsArt` IMPORT_IS_UNDEFINED warning G1 reported is gone).
- `cd e2e && npx playwright test -c aws.playwright.config.ts` (dev server, port 5291): **4 passed**.
- `cd e2e && AWS_PREVIEW=1 npx playwright test -c aws.playwright.config.ts` (production build via `vite preview`, port 5292): **4 passed**.
- The first test asserts zero cross-origin requests during the AWS column.

## What the specs prove (assertions via `window.__dc` and data-* only)

- `aws.spec.ts` 1: timeline widget absent; HUD (minimap, portrait, inspector, command card) visible, battlefield > 70% width and > 55% height; box-select = exactly `ec2-1, ec2-2`; Ctrl+1; clear, `1` recalls; click barracks; card **Reinforce to 3**: requested 3, desired 2, in service 2, source "Local simulator", exactly one job; Step: desired 3; Step: in service 3, "2 of 3 ready", third EC2 body appears; Step: warming, still "2 of 3 ready"; Step: "3 of 3 ready", job state empty, Step disabled; group 1 still exactly the two original ids; reload: objective "3 of 3 ready", `stats()` all 0 (zero capacity writes, jobs, adapter calls), 3 EC2 bodies.
- `aws.spec.ts` 2: hover does not select; typed "reinforce barracks to 3" equals the card. 3: theme switch to Neutral keeps selection and group 1, CSS variable `--dc-world-ground` changes, back again.
- `aws-s3.spec.ts`: palette search ("zzzz" empty, "S3" finds Bucket), invalid name shows error, no placement, authored `hash()` unchanged and no job after a map click; valid name starts placement; hovering a subnet: preview invalid with reason, click creates nothing, hash unchanged; shore preview valid; place: one bucket, edges `[in]` only (no `placed-in`), x >= 15; selection + inspector shows the name and Amazon S3; duplicate name preview invalid "already taken", nothing created; reload: one bucket, `stats()` zero.

## Screenshots (`.crew/screenshots/`)

`aws-01-battlefield.png`, `aws-02-group-selected.png`, `aws-03-reinforce-requested.png`, `aws-04-deploying-two-of-three.png`, `aws-05-three-of-three.png`, `aws-06-neutral-theme.png`, `aws-s3-01-invalid-over-subnet.png`, `aws-s3-02-valid-on-shore.png`, `aws-s3-03-selected-inspected.png`. I viewed each of 02, 04, 05, s3-01, s3-02, s3-03 and 06.

## Notes, limits, BLOCKED / unrun

- BLOCKED: official AWS artwork (above). T-166 is met with placeholder equivalents only; T-164 (art forms the bodies) is met with original art, not AWS silhouettes.
- Visual nudge: the target group is drawn 1.3 / 1.0 tiles away from its `props.x/y`, and the launch template 1.2 / -0.3 (`render/scene.ts VISUAL_NUDGE`), so the box that selects the two original EC2 units contains only those two bodies and labels do not collide. Logical positions and edges are untouched. If G1 moves those props in `model.ts`, the nudge can go.
- Reviewer sign-off on RTS look (T-160, T-165) is not done by me; the screenshots are the evidence for a human to judge.
- Not run: Playwright for other domains, `pnpm e2e` root script (the AWS specs use their own config because `pnpm dev` on 5173 is locked by other workers' dev servers; they are also matched by the root config's `**/*.spec.ts`), an a11y audit, the idle CPU cost of the always-on animation loop.
- Pointer feedback (pings, rally line) listens to window pointer events with capture and never stops propagation; the ping for a right-click is drawn even if the surface rejects the command.
- Palette overlay covers the bottom-left of the battlefield while open.
