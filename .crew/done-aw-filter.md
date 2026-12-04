# Stream FILTER: done (AWSCraft stage 2)

Commits: `e4ec072` (engine, query language, search ranking, stores, camera bridge), `1c2b071` (panels), `ee6d929` (popup layout fix, surface integration test), `67fe246` (hand-off note in `.crew/aws-contract-requests.md`). Only `packages/domain-aws/src/filter/**` and that note were touched.

## What changed
- **Engine** (pure, no React/DOM/timers): predicate AST (`and or not`, `facet` with ops eq in contains gt gte lt lte exists, `text`, `related`, `custom` by registered name), 19 facets read only from `WorldProps` and the entity's id/label (family, cfnType, service, account, region, environment, application, tag:<key>, lifecycle, health, monthlyCostUsd, utilization, exposure, findings, operation, agent, scope, name, id, arn) plus `registerFacet`. Entities without WorldProps read as `unknown`, never throw.
- `evaluate(view, filter, {selection, pinned})` returns a `FilterView` (`decide`, `ghosted`, `active`, plus `matched`/`total`). Per entity `match | context | ghost`, with `pinnedBy` in contract order (`selected`, `pinned`, `critical`, `operation`, `agent`). Never-ghosted: any entity with a `pinnedBy` reason. Context: container chain (edge types `in part-of in-zone placed-in member-of contained-in in-vpc in-region in-subnet`, exported as `CONTAINMENT_EDGES`) of every match, of every always-visible entity, and the target of each relation filter.
- **Query language**: `parse`/`print` with the full documented syntax (env, region, health, cost>, util<, type:, tag:K=v, name:, not:, OR, parentheses, quotes, lists `a,b`, `has:`, `is:`, `depends:/uses:/near:` with `hops:` and `via:`). Errors are plain language with the character offset and the known facets. `print` is canonical (`not:stopped` prints `not:lifecycle:stopped`).
- **Search ranking** (`text.ts`): exact > prefix > word start > substring, scaled by field (name > id > ARN > tag value), all tokens must match, stable ties.
- **Stores** (`stores.ts`): `filterStore` (filter, query text, parse error, saved list with `sf-<n>` ids from a counter, notice), `pinStore` (Set-based, safe for ids like `__proto__`/`constructor`, cap 500, `prune`), both persisted to `dc:aws:filter` / `dc:aws:pins`, recover from corrupt, missing, throwing or full storage (defaults or memory, plus a notice in the panel). `currentFilterView(view, selection)` memoised on `view.state` + filter + selection + pins (`core.view()` is a new object per call, so the state is the key). `visibilityOf(view, selection, id)`. `useFilterView` / `useFilterState` / `usePinState` hooks in `hooks.ts`.
- **Presets**: the 8 named ones (as query text). **Saved filters**: save, apply, delete, replace by name.
- **Camera bridge** (`cameraBridge.ts`): `registerFlyTo`, `flyToEntity(view, id)` returns false when no map is registered or the entity has no position, `hasFlyTo`, `positionOf`. No import from `src/render`.
- **UI**: `aws-search` panel (slot `toolbar`): combobox/listbox, Up/Down (wraps), Enter flies + selects, Shift+Enter adds, Esc clears, `/` focuses (document listener that skips typing targets, dialogs and already-handled keys), "Filter to these results", "Map is not showing" message, results popup is absolutely positioned so the toolbar height never changes. `aws-filters` panel (slot `side`): query field + error line, example queries, chips with remove, top-level AND/OR joiner, Add filter form (field, operator, value suggestions from the world, tag key, relation + steps, NOT, AND/OR), saved filters, presets, "N ghosted by filter" chip + Show all, empty states with a next step, pin/unpin selection button, `P` hotkey (registered by the always-mounted search panel), pinned list, notices. Disabled controls use `aria-disabled` + tooltip + screen-reader description with the reason, so they stay focusable. Styling uses `var(--dc-*)` only.
- `src/filter/index.ts` registers both panels in `filterResources` and exports the engine, stores, hooks and bridge API.

## Files (all under <repo>/packages/domain-aws/src/filter/)
`types.ts facets.ts text.ts predicates.ts query.ts engine.ts presets.ts stores.ts hooks.ts cameraBridge.ts ui.tsx SearchPanel.tsx FilterPanel.tsx index.ts testWorld.ts` and tests `query.test.ts engine.test.ts stores.test.ts panels.test.tsx surface.test.tsx sandbox.test.ts`.

## Checks (exact commands, from the repo root, `TMPDIR=$PWD/.tmp`)
- `npx vitest run packages/domain-aws/src/filter` -> **6 files, 91 tests passed** (query 22, engine 22, stores 19, panels 20, surface 3, sandbox 5; 7 of them are fast-check properties).
- `npx vitest run packages/domain-aws` (once, at the end) -> **28 files, 519 tests passed**.
- `pnpm -s --filter @directorcraft/domain-aws typecheck` -> no output (clean) at the final run.
- `pnpm -s check:imports` -> `import rules ok`.
- `npx vitest run scripts/check-colors.test.mjs` -> **1 failed, 3 passed**. The 8 violations are all in `packages/domain-aws/src/render/overlays.ts` (RENDER's new file, needs EXCEPTIONS rows). None in `src/filter`: `check()` lists no `filter` path.
- Property tests (fast-check, 60 to 400 runs each): `parse(print(f))` equals `f` for random trees (found and fixed a real bug: `not:` before `NOT (` group); selected/pinned/critical/operating/agent never ghosted under random filters; ghost count equals the ghosted entities; container chain of every non-ghost entity is non-ghost; filter never changes entities, edges or positions (JSON before/after); determinism; `not` flips a leaf.
- Benchmark-style: 1000 entities, a 5-term filter with a 3-hop relation, 7 runs, bound 100 ms (best run asserted); measured about 15 ms for the whole test including a warm-up and world construction. Bound is generous on purpose.
- Sandbox: `sandbox.test.ts` re-runs the engine on `sandboxInventory()` (110 resources). Preset matches there: Critical or degraded 3, Production 77, Public exposure 13, Idle 16, Over 200 USD 2, Active operations 0, Agent activity 0, us-west-2 18. The last two are honestly empty (the inventory has no operations or agents).
- Browser, real app on a private port: `npx playwright test -c .tmp/filter/playwright.config.ts` (my spec `.tmp/filter/filter.spec.ts`) **passed** (`/` focuses, search lists, Enter selects through `__dc.selection()`, Esc clears, preset shows "11 ghosted by filter", Show all clears, `P` pins). Screenshots in `.tmp/filter/01-toolbar.png 02-results.png 03-filtered.png`; 03 shows the ghosted map.
- Existing e2e on the same server (`.tmp/filter/aws.config.ts`, workers=1): `aws-s3.spec.ts` passed, `aws.spec.ts` hover and theme tests passed, **`AWS demo` failed** at `viewport.height/900 > 0.55` (got 0.513). I measured the viewport with the search panel and then both my panels hidden by CSS: 461.8 px every time, toolbar 37.5 px, so my panels do not change it. The shrink comes from another stream's layout change. With 2 workers `aws.spec` and `aws-s3.spec` also timed out once under load (swiftshader); both pass alone.

## Not run / blocked / unresolved
- **Port**: 5432 (FILTER's port in the brief) is held by a local PostgreSQL (pid 885, and Docker), so I used **5442** for my private server. Server was stopped by Playwright; nothing left listening.
- axe: no axe library is installed (`grep axe package.json` empty) and I added none. Done instead: roles/names asserted in jsdom, all text uses the contrast-checked `--dc-text`/`--dc-text-dim`, focus outlines, no motion. The GATE stream owns axe in both themes.
- The map-side effect (ghosted drawing, fly-to) needs RENDER to call `registerFlyTo` and read `currentFilterView`; see `.crew/aws-contract-requests.md`. In the screenshots the ghosting already shows, so RENDER has started consuming it.
- Full `pnpm e2e`, production build e2e, whole-repo vitest: not run (brief forbids).
- No flake observed in the filter suite across 5 runs. The only flake seen is the e2e timeouts under 2 workers noted above.
- Seen, not mine: React warns "two children with the same key `health`" when a seeded resource is selected (the inspector facts list, `inspectorFields`/`AwsInspectorPanel`).

## Assumptions
- An edge `A -> B` reads as "A depends on B". `depends:X` = what depends on X (direction in, blast radius), `uses:X` = what X depends on, `near:X` = either; `hops:N` (1 to 10, default 1). Target is an id, else an exact name/resource id, else the best text hits.
- Context also includes the target(s) of a relation filter and the containers of always-visible entities.
- `operation` facet and the `operation` pin reason are true for `operationId` set or lifecycle `creating/updating/deleting/stopping` (not from open core jobs: the world contract has no job link on entities).
- Query values compare case-insensitively; `name`, `id`, `arn`, `type` default to "contains", the others to "equals". A bare word equal to a lifecycle/health/exposure value (`stopped`, `critical`, `public`) is shorthand for that facet; quote it to search text. `unknown` stays text.
- Persisted: the filter and saved filters as query text (so a saved filter survives a code change), pins as ids. A pin never seen in this session is kept until its entity appears, then dropped if it disappears.
- Family and scope come from the ontology (`RESOURCE_TYPES`) when it has the type, else a small service-name fallback (marked `shortcut` in `facets.ts`).

## Requests made
- `.crew/aws-contract-requests.md`: FILTER -> RENDER hand-off (register fly-to, read `useFilterView`). No contract change requested.
