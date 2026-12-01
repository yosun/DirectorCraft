# M1 ready (C, core + scaffold)

Released: surface (D) and film (E) may start. API: `docs/contracts/contracts.md`. Rulings: `docs/rulings/rulings.md`.

## Stable (tested, schemas additive from here)

- Monorepo: pnpm workspace, all package skeletons, all dependencies declared, `pnpm-lock.yaml` committed. Workers: `pnpm install --frozen-lockfile --offline` only.
- `apps/host`: `src/domains.ts` imports `registerFilm/registerCrew/registerAws` (stubs returning `{domain}`), switcher shell, one `createCore` per domain with a memory store. `pnpm dev` and `pnpm build` work. D replaces `App.tsx` body with the surface.
- `@directorcraft/core`: schemas (command envelope, payload, outcome, rejection, job, observation, journal events, effects), the ten registration interfaces (`DomainRegistration`), `Registry` (+ `searchArchetypes`), single dispatcher, canonical-JSON idempotency, `EventStore` (memory, Storage-like), deterministic restore/replay, `core.probe`, fixture domain `createFixtureDomain` for tests.
- Import-rule check `pnpm check:imports` (cross-package edges per structure.md, deep imports, `exports` maps, core free of DOM/React/Three and of `Date.now`/`Math.random`/`new Date`), wired into `typecheck` and `test`.
- Playwright config (BASE_URL, swiftshader flags), chromium installed under `.playwright-browsers`, `e2e/host-smoke.spec.ts` passes against the dev server.

## Implemented in core but only lightly tested until `m2-ready.md`

Jobs (separate records, adapter submission after commit), observation ingestion (exactly-once by `(source,eventId)`, per-source seq, stale journaled), outcome state machine, authz grants (`capability.requires` vs `core.getSession()`), undo (`core.undo`). Usable now; the M2 test suite and any fixes land before F and G start. Treat their behaviour as stable unless `m2-ready.md` says otherwise.

## Behaviours to know

- Missing `args` = `{}`. `entityIds` are sorted and de-duplicated in the captured payload. `origin`, `commandId`, actor and time are not part of the payload, so click/typed/sdk/widget commands compare equal.
- Rejections are journaled (`command.rejected`), change the ledger only, and answer a repeat of the same id. A reused id with a different payload returns `payload_mismatch` and leaves the original record alone.
- `core.probe.hash()` ignores the ledger (rejections, duplicates leave it unchanged); `fullHash()` includes it (live == replayed).
- Executors are pure; they return `effects` and `jobs`. Created ids come from `ctx.derive(suffix)`.
- Undo is a compensating event. A capability opts in with `undo`; commands that submitted jobs are never undoable.

## How to run checks

```
export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers   # df -h . first
pnpm install --frozen-lockfile --offline
pnpm typecheck   # runs check:imports, then tsc per package
pnpm test        # runs check:imports, then vitest (all projects)
pnpm build       # apps/host static build
pnpm e2e         # starts pnpm dev unless BASE_URL is set
```

## Evidence (this session)

- `pnpm typecheck`, `pnpm test` (20 tests: 18 core, 2 import-rule), `pnpm build` green on the tree committed with this file.
- `pnpm e2e` (dev server): 1 passed (`host-smoke.spec.ts`).
- NOT run: Playwright against the production build (`vite preview` was blocked by the tool's server guard); H runs it.
