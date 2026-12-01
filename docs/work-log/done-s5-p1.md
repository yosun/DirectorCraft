# S5 phase 1: AWS model and capabilities (done)

Scope: `packages/domain-aws/**` only (plus `docs/work-log/surface-requests.md`, this file). No core, surface, host, steering or e2e edits.

## What changed
- **Reinforce to N (1..4).** `size` arg, default 3. The job input stays `{asg, size}`, so old journals and the demo replay byte for byte (golden fixture). Reason strings read the real N.
- **Scale in** (`scale-in`, `size` optional, default one unit fewer, resolved into the payload) and **Terminate** (`terminate`, one in-service unit). Jobs plus observations only; `aws:capacity:write`; prerequisite "no other open capacity job"; fleet minimum 1; not undoable. Both reuse the `setCapacity` operation with `change: 'scale-in' | 'terminate'` in the job input.
- **Simulator** (`sim.ts`) generalised from observed state: desired first, then one membership step per unit that leaves (terminate target first, else the busiest zone's newest unit), then health. A leaving unit's entity, edges and health entry go away in the membership observation (new additive domain event `target-health-dropped`). A job confirms only when observed desired = in-service = healthy = N.
- **Objective label.** "N of T ready" only when T units are in service; otherwise "2 healthy of 3 requested, 2 in service" ("desired" when no job is open). `objectiveLabel` is exported and property-tested.
- **RDS instance** archetype (private subnet only, preview with reasons, name rules, engine and size params, duplicate check against live entities and open jobs). Subnet creation, standalone EC2 and move-unit are not built.
- **Create, edit, delete are job plus observation (R-s).** The command now only submits a job; the bucket or database and its edge appear when the provisioning observation is projected. Kinds: `bucket.provisioned` (extended, additive), `rds.provisioned`, `resource.configured`, `resource.deleted`. Edit: bucket versioning and encryption, database Multi-AZ and backup retention; never names. Delete: created resources only, frees the name, a repeated or late delete observation is a no-op.
- **Plain words.** Human messages in every args schema (missing name, ranges, enums); `.describe()` labels for the forms. No `no-op`, `no-target`, `ineligible` or raw schema text (scanned in `reasons.test.ts`).
- **Pure UI helpers** for phase 2: `capacityLabel`, `stepsOfJob`/`stepText` (steps grouped under their capacity job), `inspectorFields` (hides x, y, weights, generated ids; lists editable properties with their edit capability), `IRREVERSIBLE_NOTE`, `deleteConfirmText`.
- **Small fixes found on the way.** New unit labels use max+1 (no duplicate "EC2 unit 3" after a termination); a new unit takes the first free slot in its subnet.
- Typed shortcut `scale in barracks to N`; help text mentions Scale in and RDS.

## Files
New: `src/{edit,rds,labels,inspector}.ts`, `src/{capacity,resources,reasons}.test.ts`, `src/fixtures/journal-v1.golden.{json,hash.txt}`.
Changed: `src/{capabilities,observations,sim,state,ids,adapters,s3,model,shortcuts,index,testkit}.ts`, `src/{fleet,host}.test.ts` (new objective text, second shortcut resource).
Requests: `docs/work-log/surface-requests.md` (per-command label, irreversible flag, queue folding, inspector rows, delete confirm).

## Checks run in this session
- `pnpm typecheck` (all packages): exit 0.
- `npx vitest run packages/domain-aws`: 9 files, 127 tests pass (76 before).
- `npx vitest run` (whole repo): 366 pass, 1 fail. The failure is `scripts/check-colors.test.mjs`: a hex colour in `packages/domain-crew/src/report.ts:102` (S4's file). Not touched.
- `pnpm run check:imports`: ok.
- Golden journal: `src/fixtures/journal-v1.golden.json` was recorded from HEAD before any change (Reinforce without args, 4 steps, one bucket); replay gives hash `0177e76ac47f2a` with zero submissions and zero adapter calls.

## Decisions
- One `setCapacity` operation for all three capacity commands, so the single "open capacity job" rule and the R-a confirm rule apply unchanged.
- Card label for Reinforce stays "Reinforce to 3" (spec text); the real N is exposed through `capacityLabel`. Core cannot yet carry a per-command label or an irreversible flag (requests filed).
- `edit`/`delete` apply only to entities with `createdBy` (palette-made); the starter Storehouse is read-only. Bucket versioning: Enabled or Suspended (suspend only after enable); encryption SSE-S3 or SSE-KMS. RDS "equivalents": Multi-AZ and backup retention 0..35 days.
- A2-1 untouched.

## Phase-2 UI list (needs S1 landed)
1. Fleet card: size control 1..4 for Reinforce; Scale in size control with "removes units" confirm; Terminate on a selected unit; irreversible note before running; labels from `capacityLabel`.
2. Fleet panel text from the new objective label; show the step list under the job (`stepsOfJob`), collapsed.
3. Build palette forms: bucket and RDS (name, engine, size) with human validation; RDS preview over subnets; close after place.
4. Inspector: `inspectorFields`, edit controls for editable rows (dispatch `edit-bucket` / `edit-rds`), Delete with `deleteConfirmText`.
5. Pan, zoom, minimap click-to-jump, reset view in `render/`; label collision check at 1024x768.
6. `e2e/task-aws.spec.ts` (real input, text locators); update `e2e/aws.spec.ts`, `e2e/offline-and-theme.spec.ts` for the new pre-step label (they only assert "2 of 3 ready" after the third unit is in service, so check the first assertion after Reinforce); `e2e/help.spec.ts` lists the AWS help line.

## Blocked / unrun
- Not run: root `pnpm build`, any Playwright (instructed). Existing AWS e2e not re-run against the new objective label and observation-driven creation.
- Untested: a `reinforce` card with an empty-args form in the surface (UI is phase 2).
- Risk: palette creation now shows the new entity only after the observation; with the synchronous simulator this is the same dispatch, but a future async backend would show nothing until it reports.
