# done-i1: AWSCraft visual polish

Scope: `packages/domain-aws` (render, panels, layout, state), `e2e/aws.spec.ts`, AWS screenshots. No edits to core, surface, film, crew or apps/host.
Screenshots viewed by the worker. "Before" = `.crew/screenshots/before-i1-aws-{2,3,4}-*.png` (copies of the earlier final-aws shots). "After" = `.crew/screenshots/final-aws-*.png` (Skeleton Crew) and `aws-06-neutral-theme.png`.

## Defects: before / after

1. Edge labels overlapped unit labels (barracks selected: `member-of`, `routes-to`, `queries` printed as bare text on top of "EC2 unit 1", "Barracks").
   - Fix: `AwsIsoView.tsx` collects one label per relationship type, only for edges of a selected entity (hover lights the edge but adds no label). Labels are drawn after the name plates as small bordered plates, slid along the curve to the spot that overlaps name plates, earlier labels and bodies least. Edges stay the first-class typed edges only; the legend is unchanged. `groundLabel` in `art.ts` now returns its rect for this.
   - After (`final-aws-2`, `final-aws-3`, `final-aws-4`): `routes-to`, `queries`, `member-of`, `launched-from` sit on their curves as readable plates, no name plate is covered.
2. "2 of 2 ready" banner before any Reinforce.
   - Fix: `selectFleet` gets `objectiveActive` (any capacity job exists, open or settled). The in-world banner, the HUD objective and the `data-objective` attributes on `aws-fleet` and `aws-battlefield` are empty/idle until then. Idle HUD text: "Idle: no Reinforce in progress". Strings "2 of 3 ready" and "3 of 3 ready" are unchanged.
   - After (`final-aws-1`): no banner in the world. `final-aws-3`: "2 of 3 ready". `final-aws-4`: "3 of 3 ready".
3. Fleet counters were unboxed plain text.
   - Fix: `FleetReadoutPanel` is now a `dc-panel` with a "Fleet" title, four boxed cells (Requested, Desired, In service, Healthy; requested is warn-coloured, healthy ok-coloured), unit pips (ready / in service) and a bordered objective strip. Theme variables only. All data-testids and data-* attributes kept (`aws-fleet`, `aws-objective`, `data-requested/desired/in-service/healthy/job-state`).
   - After: visible in every `final-aws-*` shot; neutral theme in `aws-06-neutral-theme.png` (cell captions shortened to fit: 8px caps).
4. Inspector clipped long property lists.
   - Fix: new inspector-slot panel `aws-inspector` (`AwsInspectorPanel`) shows the AWS service chip and "part of <parent service>" first. A domain-scoped `<style>` makes the property grid three key/value column pairs, keeps the title sticky, forces a visible scrollbar and adds a bottom fade as a "more below" cue. Architecture-icon placeholder art is kept (portrait, `data-art-status="placeholder"`). The grid itself is still the surface's.
   - After (`final-aws-2`, `final-aws-4`, `final-aws-8`): barracks and S3 bucket properties fit in three columns; multi-selection of two EC2 units still scrolls its last row (fade visible). Headless Chromium hides scrollbars, so the scrollbar itself cannot be seen in screenshots.
5. RTS feel, concrete problems only.
   - Unit 3 spawned at slot 2 of subnet A, (10.5, 3.5), standing next to the barracks (12, 3.5) with its name plate overlapping "Barracks". Fix: `layout.ts` `unitSlot` now fans extra slots away from the barracks (slot 0 unchanged at (9, 3.5)). After (`final-aws-4`): "EC2 unit 3" stands clear of unit 1 and the barracks.
   - Checked and left unchanged: terrain depth and shading, unit shadows, selection rings, minimap legibility, command grid text (all legible in the screenshots).

## Commands and results (this session)

- `pnpm typecheck`: exit 0 (all 6 packages and host).
- `pnpm test`: exit 0, 22 test files, 178 tests passed (domain-aws: 5 files, 67 tests). Log: `.tmp/i1-test.log`.
- Dev server on port 5410, `BASE_URL=http://localhost:5410 npx playwright test -c playwright.config.ts e2e/aws.spec.ts e2e/aws-s3.spec.ts e2e/offline-and-theme.spec.ts`: 15 passed, 0 failed (aws 3, aws-s3 1, offline-and-theme 11; the offline-and-theme file also covers Film and Crew tests, run unmodified). Log: `.tmp/i1-dev-e2e.log`.
- Production build (`pnpm --filter @directorcraft/host run build`, then `vite preview` on port 5411), same three specs: 15 passed, 0 failed. Log: `.tmp/i1-prod-e2e.log`.
- `e2e/final-screenshots.spec.ts -g "AWS battlefield"` on port 5410: passed, refreshed `final-aws-1..8`.
- Servers on 5410 and 5411 were stopped afterwards.

## Test changes

- `e2e/aws.spec.ts`: asserts the idle state (no "ready" text in `aws-objective`, empty `data-objective` on `aws-fleet` and `aws-battlefield`) before Reinforce, and "2 of 3 ready" in `aws-objective` right after it.
- `packages/domain-aws/src/fleet.test.ts`: `objectiveActive` false when idle, true with the open job. `host.test.ts`: registration now has three panels.

## Not fixed / not checked

- Official AWS artwork is not bundled (licence-blocked); art stays the labelled original placeholders.
- Surface-owned inspector rows still show raw `x`/`y` (the S3 bucket shows long decimals such as 18.603339502256212); fixing it needs a surface or placement change.
- In the neutral theme the Queue panel is shorter than in Skeleton Crew (`aws-06-neutral-theme.png`); that layout is the surface's and was not touched.
- Edge-label placement is greedy over 7 curve positions; with many selected entities and crowded bodies a label can still overlap a body (not a name plate).
- The `<style>` injection in `panels.tsx` is a shortcut (no CSS pipeline in domain packages); move into `surface.css` if a second domain needs it.
- Not run: real GPU rendering, Safari/Firefox, root `pnpm e2e` (ports 5300/5301 belong to I2), the Film and Crew screenshot specs.
