# R0 done: RTS skeletons, ruleset schema, registrations

Stream R0 (coordinator role C for new packages). Scope: `.crew/rts/plan.md` section 4, row R0.

## Changes

1. Package skeletons `@directorcraft/domain-rts` and `@directorcraft/addon-art`: `package.json` (exports map `"."` only), `tsconfig.json`, vitest projects (node). Lockfile importers added with `pnpm install --offline`; no new external dependency (react, react-dom, zod already in the lockfile).
2. `packages/domain-rts/src/ruleset/`: Zod schemas and `z.infer` types, role table, art-slot enumeration, two ruleset data files, cross-reference validator (ids, role maps, costs, prerequisites, producers, hooks, damage matrix, `requires` cycles).
3. Registrations `registerRtsFantasy` and `registerRtsScifi` (domain ids `rts-fantasy`, `rts-scifi`; labels RealmCraft and OutpostCraft). Empty capability sets, no renderer, one help resource. Lazy dynamic imports in the host `DOMAINS` list (code split; film, crew, aws untouched).
4. check-imports: `domain-rts` may import core and surface; `addon-art` may import core only; host may import both. Rows added to `structure.md`.
5. Tests for rulesets, roles, art slots, rejection of bad data, registrations, host domain list, import rules.
6. Platform gaps G-RTS-01 to G-RTS-04 in `.crew/rts/platform-gaps.md`.

## Design points a later stream needs

- **Role table** (`roles.ts`): 8 unit roles (worker, melee, ranged, caster, siege, air, naval, transport), 8 building roles (town-hall, supply, production, tech, air-field, shipyard, defence-tower, extractor), 3 node roles (node-mined, node-timber, node-vent). One definition per role per faction. A second melee unit needs a new role row (documented as a shortcut in `roles.ts`).
- **Units** are integers only: time in ticks (`ticksPerSecond` = 10 in both rulesets), speed in milli-tiles per second, range in tiles, damage matrix in percent. This does not decide the sim tick model (G-RTS-04, R1).
- **Mapping**: each faction's `roles` record is exhaustive over the 16 unit and building roles: `{def}` or `{unused: reason}`. Node roles are neutral: used by a `ResourceDef.nodeRole` or listed in `unusedNodeRoles`. The validator rejects both gaps and overlap.
- **Hooks** are ruleset-level opt-ins with a `factions` list: `larva-creep`, `power-shields`, `liftoff`. `rts-fantasy` lists none; `rts-scifi` lists all three (Halcyon: power-shields and liftoff; Hollow: larva-creep).
- **Art slots** (`art.ts`): key `ruleset/faction/subject/state/direction`. Subject is a role id or `terrain:<id>`; neutral nodes and terrain use faction `neutral`. Five stored facings (n, ne, e, se, s), `resolveFacing` maps the 8 shown facings (sw, w, nw are mirrors). Facings apply to unit states only. Slots exist only for mapped roles; unit `attack` and `harvest` slots exist only when the definition has an attack or harvest; liftoff buildings add a `move` slot.
- **Rulesets**: `rts-fantasy` ("Realm of Banners": gold, lumber, oil, Food cap 100, naval; factions Highmark Crown and Thornveil Clans, 16 units, 16 buildings, 6 upgrades, 4 spells, 8 terrain). `rts-scifi` ("Frontier Wars": minerals, gas, Supply cap 200, naval and shipyard marked unused in both factions, timber node marked unused; factions Halcyon Ascendancy and Hollow Brood, 14 units, 14 buildings, 6 upgrades, 4 spells, 7 terrain). All names are original; a test scans every string against a list of borrowed terms.

## Files (absolute paths)

Created:
- `<repo>/packages/domain-rts/package.json`, `tsconfig.json`
- `<repo>/packages/domain-rts/src/index.ts`, `register.ts`, `register.test.ts`
- `<repo>/packages/domain-rts/src/ruleset/{index,roles,schema,validate,art,rulesets}.ts`
- `<repo>/packages/domain-rts/src/ruleset/data/{helpers,rts-fantasy,rts-scifi}.ts`
- `<repo>/packages/domain-rts/src/ruleset/{ruleset,art}.test.ts`
- `<repo>/packages/addon-art/{package.json,tsconfig.json,src/index.ts,src/index.test.ts}`
- `<repo>/apps/host/src/domains.test.ts`
- `<repo>/.crew/done-r0.md`

Modified:
- `<repo>/apps/host/src/domains.ts`, `apps/host/package.json` (adds `@directorcraft/domain-rts`; `addon-art` is not imported yet, so no host dependency on it)
- `<repo>/scripts/check-imports.mjs`, `scripts/check-imports.test.mjs`
- `<repo>/vitest.config.ts`, `pnpm-lock.yaml`
- `<repo>/.kiro/steering/structure.md`
- `<repo>/.crew/rts/platform-gaps.md` (rows G-RTS-01..04; the `.crew/rts/` directory is untracked, so this file is left for the conductor to commit)

## Check results (run in this shared tree, 2026-11-29)

- `pnpm check:imports`: `import rules ok`.
- `pnpm typecheck`: exit 0; 11 packages ran `tsc --noEmit` including `domain-rts` and `addon-art`; no errors.
- `pnpm test` (check:imports, check:no-driving, then vitest): exit 0; **69 test files, 609 tests passed**. The total includes edits other sessions have in the tree (film, surface, crew redo tests). My share: domain-rts 41 tests (ruleset 27, art 8, register 6), addon-art 1, host `domains.test.ts` 3, check-imports 3 (one new).
- `df -h .` before install: 21Gi free, 100% capacity; no ENOSPC.
- Not run, by instruction: `pnpm build`, e2e.

## Not done, risks, blocked

- Nothing blocked.
- The two RTS entries are in the host switcher but not in any e2e list; the five-button switcher at 1024x768 and 390 px and the empty-capability mount in a real browser are unchecked (G-RTS-03).
- `check-colors` and the X4 forbidden-words test do not cover `domain-rts` yet (G-RTS-02); R3 and R4 must add it.
- Art cell sizes and frame counts in `art.ts` (`TILE_PX` 32, unit 64x64, 4 frames for move, attack, harvest, die) are template defaults for R6 to confirm.
- The stats in both ruleset files are a first-pass balance, not tuned.
