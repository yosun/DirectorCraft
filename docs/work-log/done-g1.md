# G1 done: AWSCraft domain logic (packages/domain-aws, outside src/render and assets)

Commit: `2eab1c0` (+ `docs/contracts/aws-contract.md` hand-off for G2/D/H). Adapter status: **Local simulator only**. No live AWS adapter (roadmap T-300), no credentials, no network.

## Shipped (`packages/domain-aws/src`)

- `ids.ts`, `layout.ts`: stable ids, sources, fleet max 4, unit weight 1, isometric tile layout (VPC footprint, regional services shore).
- `model.ts`: archetypes with art keys `{world, portrait, inspector}`, seeded two-zone VPC (2 AZs, 4 subnets, Route 53 alias, ALB gate, listener, target group, `ec2-1`, `ec2-2`, RDS storehouse, ASG barracks, launch template) and 11 first-class typed relationship types with validation (`alias-of`, `has-listener`, `forwards-to`, `routes-to`, `member-of`, `queries`, `launched-from`, `placed-in`, `part-of`, `in-zone`, `in`). `props.parentService` identifies the parent service for resources sharing a badge.
- `state.ts`: domain state (observed desired, target health), pure reducer, `selectFleet` (requested vs observed desired, in-service, healthy, ready, objective "N of T ready", converged). Membership lives in `member-of` edges.
- `capabilities.ts`: `reinforce` ("Reinforce to 3", barracks only, grant `aws:capacity:write`, size 1..4 default 3, one `setCapacity` job, prerequisites for below/equal/already-open), `advance-simulator` (clock tick), `create-bucket`.
- `observations.ts`, `sim.ts`, `adapters.ts`: three independent sources (`aws-sim-fleet`, `aws-sim-membership`, `aws-sim-health`) plus `aws-sim-provision`; projectors derive job confirmation (desired = in-service = healthy = T). The simulator derives each next observation from observed state; ids derive from the advancing command id (`<cmd>:unit`).
- `s3.ts`: S3 Bucket archetype (keywords s3, bucket, storage), name rules (R-j), placement preview (valid on the shore, invalid over subnets/VPC with reason), logical edge `bucket -in-> region` with no subnet edge, entity id `<cmd>:bucket`, provisioning job confirmed by simulator observation.
- `panels.tsx` (clock slot: Step + Auto-advance, timer in the React component; side slot: fleet readout), `shortcuts.ts` ("reinforce barracks to 3"), probe `window.__dc.aws()`, `resources.ts` (inlined surface resource builders so registering the domain pulls nothing from the surface shell at runtime), `art.ts` (picks up G2's optional `awsArt`), `index.ts` (`registerAws`, wires `awsRenderer` from `./render`).

## Commands and results (this session, `.`, `df -h .` 50Gi free)

- `npx vitest run --project domain-aws`: 4 files, **58 passed** (fleet.test.ts 19, s3.test.ts 23, model.test.ts 11, host.test.ts 5). Verbose list was captured to `.tmp/aws-tests.txt`.
- `pnpm test` (runs `check:imports` first): `import rules ok`, **14 files, 138 tests passed**.
- `pnpm typecheck`: exit 0 (all packages).
- `pnpm build`: succeeded; one non-fatal `IMPORT_IS_UNDEFINED` warning for `awsArt` in `src/art.ts` until G2 exports `awsArt` from `src/render/index.ts` (documented in `docs/contracts/aws-contract.md`).
- `grep -rnE "Date\.now|Math\.random" packages/domain-aws/src --exclude-dir=render`: no matches.

## Coverage map (tests in `packages/domain-aws/src`)

- T-140/141/192 minimal host, public entry points only (`@directorcraft/core` + `./index`; in-memory store, no timeline, no shell): `host.test.ts`. Note: the package cannot import itself by name (no self link in `node_modules`), so the test imports the package entry file `./index`.
- T-142/143/023 seed + typed edges, relationship validation, parent service, art keys: `model.test.ts`.
- T-147/148/150/151/152 Reinforce, 4-max, requested vs desired, walk to "2 of 3 ready" then "3 of 3 ready", new unit on the in-service observation: `fleet.test.ts` ("Reinforce to 3").
- T-153/196/227 each observation fed alone, any order (property, 30 runs), exactly-once, stale seq journaled and not projected, independent seq per source, job confirmed only when all three counts match: `fleet.test.ts` ("three independent observations").
- T-225/R-k denied actor, no job, no adapter call, state hash unchanged: `fleet.test.ts` ("authorization").
- T-155/154/156 replay and reload: zero adapter calls, zero capacity writes, same full hash, observations re-sent are duplicates, original ids kept next to `t2:unit`; determinism across runs: `fleet.test.ts` ("replay and groups").
- T-170..175/224/034/173 S3 palette search, placement preview, creation, no subnet edge, replay without second bucket, invalid creation with zero side effects, name rules (table + property): `s3.test.ts`.

## BLOCKED / unrun / limits

- Playwright for AWS (T-145, T-146, T-148 UI, T-149, T-160..168, T-170..172 pw, T-194/195): not run here. G2 owns the final `e2e/aws*.spec.ts`; the data-testid hooks and demo script are in `docs/contracts/aws-contract.md`.
- Group 1 save/recall is surface view state; here it is covered only as "original ids still exist unchanged beside the new unit" (the surface/e2e proves the recall).
- `panels.tsx` (React clock and fleet panels) has no unit test; selection logic they call (`selectFleet`, `simulatorPending`) is tested. Auto-advance timer behaviour is untested until e2e.
- Typed shortcut tested through the registered resource only, not through the surface input box.
- Scale-in is not simulated (Reinforce only adds units). Bucket provisioning confirms inside the creating dispatch. Each simulator tick is a journaled `advance-simulator` command with one job (not a capacity write).
- Shortcut: S3 name rules skip reserved prefixes/suffixes (`xn--`, `sthree-`, `-s3alias`).
- Artwork/licensing (T-167, T-237) belongs to G2; G1 uses placeholder art keys only.
- Live Kiro / live AWS: not applicable to this workstream. AWS adapter = Local simulator.
