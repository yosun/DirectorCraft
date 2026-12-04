# Build an app on the DirectorCraft skeleton

The skeleton is two packages: `@directorcraft/core` (dispatcher, journal, jobs, observations, no DOM) and `@directorcraft/surface` (the React control surface: selection, groups, command card, queue, inspector, palette, undo and redo, themes). An app is one package, `packages/domain-<name>`, that registers what it has. The worked example is `packages/domain-board` (IncidentCraft, one source file of about 150 lines plus a test).

## What is the skeleton and what is optional

| Part | Packages | Needed to build an app? |
| --- | --- | --- |
| Skeleton | `core`, `surface` | Yes. Nothing else. |
| Apps | `domain-film` (+ `widget-timeline`), `domain-crew`, `domain-aws`, `domain-board`, `domain-rts` | These are the examples. Each imports `core` and `surface` only. |
| Optional add-ons | `addon-art` (bring-your-own-key sprite art for the RTS games), `addon-account`, `platform-contract`, `platform-server` and `infra/` (sign-in, hosted drawing, a payment-backed backend for the live site) | No. No domain may import them (`pnpm check:imports` enforces it); only `apps/host` composes them, the account code loads lazily, and the backend is off by default in `infra/`. |

You can delete every add-on and `infra/` and the skeleton, all five apps and their tests still build. (Not done here: removing them from the repo; the statement rests on the import rules and the lazy chunk.)

## 1. Make the package

Copy `packages/domain-board`: `package.json`, `tsconfig.json`, `src/index.ts`. The package name is `@directorcraft/domain-<name>`. Its only workspace dependencies are `core` and `surface`.

Run `pnpm install --offline` once so pnpm links it. Nothing else needs editing to get these checks, because they discover every `packages/domain-*`:

| Check | What it does for a new domain |
| --- | --- |
| `pnpm check:imports` | Applies the domain rule (core and surface public entries only, no deep imports, no other domain). A package with any other name and no rule fails with "no import rule". |
| `pnpm test` | Runs `src/**/*.test.{ts,tsx}` in a vitest project named after the package (Node by default; put `// @vitest-environment jsdom` on the first line of a test that renders). |
| `check-colors` | Fails on hex, `rgb()` and named colours in renderer code. Use `var(--dc-...)` tokens. |
| X4 text test (`apps/host/src/spec-text.test.tsx`) | Fails if a user-visible string says `no-op`, `no-target` or `ineligible`. |

## 2. Register the domain

`registerX(): DomainRegistration`. The parts, in the order you need them:

1. **State and events.** `initialState`, `domainEvents` (each with a Zod schema) and a pure `reduce`. No clock, no random, no I/O in a reducer.
2. **Entities and target types.** `archetypes`, `entities`, `targetTypes` (what a command can point at: a point, a column, an objective).
3. **Capabilities** with `defineCapability`: `acceptedTargets`, `selection` rules (the reason string you return is the text the user sees), `argsSchema`, `execute` returning effects, and `undo` for anything undoable. Capture anything undo needs in `resolveArgs` at issue time, not later.
4. **Jobs, adapter, observations** for anything that leaves the app. A capability returns `jobs`; the `adapter` submits them; an `observation` kind projects what the outside world reports. A job becomes `confirmed` only from an observation. Add `requires: ['your:grant']` to gate it.
5. **A renderer** with `surfaceRenderer({ id, component, contract })` (the builders, here and below, come from `@directorcraft/surface` or its headless twin `@directorcraft/surface/registrations`). The contract is three functions: `hitTest(point)`, `entitiesInRect(rect)`, `pick(targetType, point)`. The surface owns the pointer; you only answer where things are. Draw with CSS variables so both themes work.

Optional slots (panels, widgets, overlays, hotkeys, command-card pages, a real-time engine) are in `packages/surface/src/options.ts` and `contract.ts`. Read the RTS domain for those.

## 3. Show it in the host

Add one entry to `apps/host/src/domains.ts`:

```ts
{ id: 'board', label: 'IncidentCraft', load: async () => { const { registerBoard } = await import('@directorcraft/domain-board'); return () => registerBoard(); } },
```

`domain-board` is in the switcher as IncidentCraft. The e2e specs `a11y`, `viewport` and `journal-recovery` read the list from `apps/host/src/domains.ts` (through `e2e/host-domains.ts`), so a new entry is covered by axe and the window-size checks with no edit. `journal-recovery.spec.ts` also has a test that fails until the new domain has a golden journal: record one the way `packages/domain-board/src/board.test.tsx` does (`WRITE_GOLDEN=1`) and add one case there.

## 4. Things that cost time the first time

- **The default session can do everything.** A core made without `setSession` grants every capability, so a `requires` check only bites after `core.setSession({ actor, grants })`. Test the denied case with an actor that has `grants: []`.
- **`dispatch` returns `{ ok: true, outcome }` or `{ ok: false, rejection }`**, not a status string. Reasons are in `rejection`.
- **`core.replay()` hashes the whole journal, rejections included.** To prove a rejected command changed nothing, compare your domain state (`core.view().domainState('x')`) before and after, as `board.test.tsx` does.
- **Wrap dispatches in `act()`** in a React test, or the rendered DOM still shows the old state.
- **Replay and reload must not submit jobs.** Create a second core on the same store and count adapter calls, as the last test in `board.test.tsx` does.
- **Headless registration:** import the builders from `@directorcraft/surface/registrations` (no React, no DOM, no CSS) when a registration test or minimal host should stay in plain Node. `@directorcraft/surface` exports the same builders plus the React shell. `domain-aws` and `domain-rts` use the headless entry.

- **Pictures are optional and opt-in.** If your app draws pictures, take an `ImageService` in `register*()` and read [image-service.md](image-service.md); the host passes the fal.ai one. An app that does not need pictures does nothing.

## 5. Definition of done for an app

`pnpm typecheck`, `pnpm test`, a test like `board.test.tsx` (mounts in the real surface, one accepted command, one rejected command with its reason and no state change, undo, one job confirmed by an observation, replay submits nothing), and no new edits to `core` or `surface`. If you needed an edit there, record it in `.crew/rts/platform-gaps.md` as a gap.
