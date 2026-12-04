# Design: how the skeleton stays reusable

## Layers and import rules

```
packages/core      headless: dispatcher, journal, jobs, observations, engine driver contract. Imports nothing.
packages/surface   React surface. Imports core only. Two entries: "." (shell + builders) and "./registrations" (builders only).
packages/domain-*  one app each. Imports core and surface public entries only. Never another domain.
apps/host          composes domains (apps/host/src/domains.ts). Only place that may import everything.
```

`scripts/check-imports.mjs` enforces this on every `pnpm typecheck` and `pnpm test`. It discovers `packages/*` on disk. Fixed rules cover core, surface, add-ons and platform packages. `domain-*` gets the domain rule. Any other new package name fails closed.

## The command path

Every authored edit, from a button, a hotkey, a typed shortcut, a widget or an SDK call, goes through `core.dispatch`. A capability declares accepted target types, a selection rule (its failure string is the user-facing reason), an args schema, `execute` (effects and jobs) and optionally `undo`. State is rebuilt by folding the journal, so reload and replay need no extra code and submit no jobs.

## What an app supplies

State and a pure reducer, entities and archetypes, target types, capabilities, optionally an adapter and observations for anything outside the app, and one renderer with three functions: `hitTest`, `entitiesInRect`, `pick`. The surface owns pointer handling, selection, groups, the queue, the inspector and the themes.

## Headless entry

`packages/surface/src/registrations.ts` re-exports the builders from `contract.ts` and `options.ts`. Those two files import React and other surface files as types only, so the entry loads no React. `domain-aws` and `domain-rts` used to inline copies of the builders to stay headless (gap G-RTS-01); they now import from this entry.

## Discovery by guards

| Guard | Discovers `domain-*` by |
| --- | --- |
| `check-imports.mjs` | listing `packages/` |
| `check-colors.mjs` | listing `packages/` |
| `apps/host/src/spec-text.test.tsx` | listing `packages/` (`domain-rts` is skipped there because it has its own reason-string test) |
| `vitest.config.ts` | listing `packages/` (Node by default; a test sets jsdom with a docblock) |

The e2e specs `a11y`, `viewport` and `journal-recovery` read the domain list from `apps/host/src/domains.ts` (`e2e/host-domains.ts`), and `journal-recovery` fails until a new domain has a golden journal. Still manual: the entry in `apps/host/src/domains.ts`, the `apps/host/package.json` dependency, and a per-domain axe readiness check when the domain's first paint is not just its surface.

## Known limits

The surface's real-time mode (layout `'realtime'`, `data-layout="realtime"`, `realtime.css`) was named `rts` until 2026-12-01. Film, Crew and AWS were built alongside the surface, so only the RTS engine and `domain-board` show reuse on a surface they did not shape. The RTS work logged 99 gaps in `.crew/rts/platform-gaps.md`; about 40 are open.

## Skeleton, apps and add-ons

Skeleton: `core`, `surface`. Apps: `domain-*`. Optional add-ons: `addon-art`, `addon-account`, `platform-contract`, `platform-server`, `infra/`. No domain imports an add-on (import rules), `apps/host` is the only composer, and the account code is a lazy chunk. See `docs/build-an-app.md`.
