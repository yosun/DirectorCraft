# Workstream D (surface) done

Commits: `8756ab4` contracts, `e7125c5` surface + host App + e2e, `c2fe50f` host registers film via `withTimelineWidget`, `2f75252` unit tests, reload-safe ids, more e2e.

## Shipped

- `@directorcraft/surface` (`packages/surface/src`): `DirectorSurface`, `createSurfaceViewState`, pointer state machine (`pointer.ts`), contracts and builders (`contract.ts`, documented in `docs/contracts/surface-contract.md`), theme tokens (`surface.css`, `theme.ts`), original skeletal crew portrait SVGs (`art.tsx`), build palette (`Palette.tsx`, `params.ts`), `createSurfaceFixtureDomain` (surface-local test renderer/widget/panel/shortcut/probe on core's fixture domain).
- Surface features: click / Shift-click / drag box-select through renderer `hitTest`/`entitiesInRect`; right-click picks target and runs the armed or first eligible default command; arming API shared by command card and widgets (Esc cancels); Ctrl+1 assign / `1` recall (surface focus only, IDs only, per-domain localStorage, never auto-extended); command card with pre-check (`data-eligible`) and dispatcher rejection reasons; queue (every command and job, source label, Undo for undoable edits); inspector, portrait, minimap slot, clock slot, widget toolbar (default unmounted); "Command shortcuts" input (domain patterns plus built-in `group N`); searchable palette with param form, placement preview valid|invalid+reason, create through the dispatcher, select created entity.
- Themes: Skeleton Crew (beveled panels, skeletal portraits) and neutral, same components via CSS variables. View state lives above the theme (host keeps one per domain).
- Probe `window.__dc` (read-only, all builds): `domain() state() hash() fullHash() stats() selection() groups() queue() theme() armed() placement() widgets() playhead() last()` plus domain probes. DOM hooks as listed in `docs/contracts/surface-contract.md`.
- Host (`apps/host/src`): `App.tsx` mounts the surface with domain switcher (`switch-<id>`), theme switch (`theme-skeleton-crew`, `theme-neutral`), "Live Kiro: not verified" status line; one core per domain with localStorage journal; `?fixture=1` adds the fixture domain. `domains.ts`: film is `withTimelineWidget(registerFilm())`, a fresh registration per core instance. `ids.ts`: `seededIds(store)` seeds the command-id counter above the highest id in the journal (reload-safe; injected, no clock/random in core).

## Commands run and results (this session, final tree before commit `2f75252`)

| Command | Result |
| --- | --- |
| `pnpm typecheck` | `import rules ok`, all packages tsc clean |
| `pnpm test` | 18 files, 156 tests passed (surface: 17 = pointer 6, viewState/groups/params 4, DirectorSurface 7; host: 1 seeded-ids test) |
| `pnpm build` | `vite build` ok (chunk-size warning; `IMPORT_IS_UNDEFINED awsArt` warning from domain-aws `src/art.ts`, G's) |
| Playwright, dev server: `pnpm exec playwright test -c playwright.config.ts e2e/surface.spec.ts e2e/host-smoke.spec.ts` | 14 passed (13 surface + host-smoke) |
| Playwright, **production build** via `vite preview`: `pnpm exec playwright test -c .tmp/pw-preview.config.ts` (Playwright `webServer` runs `pnpm --filter @directorcraft/host exec vite preview --port 4173 --strictPort`; config is untracked in `.tmp/`) | 13 passed (all of `e2e/surface.spec.ts`) against `apps/host/dist` |

`e2e/surface.spec.ts` covers: box-select, Shift toggle, Ctrl+1 / `1` (and no-op unfocused, reload restore), ineligible-group rejection (state hash unchanged, zero jobs, reason, source label), right-click, typed shortcut, undo, arming + Esc, palette search / invalid creation / invalid-then-valid preview / duplicate name / place / select / inspect / reload without second bucket, widget slot (unmounted by default, Place at playhead with shotTime, close), theme continuity (selection, queue, open widget kept; renderer colour changes), HUD hooks and read-only probe, each real domain mounts alone and switches theme (film, crew, aws), reload-safe command ids (act, reload, act: distinct ids, reload makes zero jobs and zero adapter calls).

## Not run / blocked / caveats

- A first dev-server e2e run hit `ERR_CONNECTION_REFUSED` twice while other workstreams' Vite dev servers started and stopped (shared machine); reruns passed. `playwright.config.ts` refuses a second dev server while another is up (`Found another Vite dev process`), so reruns waited for it to exit.
- Not verified: pixel-level RTS visual acceptance screenshot (H). Real-domain surface flows (film/crew/aws demos) are each owner's e2e; D only checks they mount.
- Palette param forms handle string, number, boolean and enum fields only (`params.ts`, commented shortcut).
- Card commands whose args schema rejects `{}` are shown disabled ("needs arguments"); domains supply those through a panel that calls `api.arm({ args })`.
- A rejected command keeps no payload in core's ledger, so the queue label for a rejection after a reload falls back to "unknown command" (the capability id is remembered only in this page session, `logic.ts noteCommand`). A core request would fix it: keep `capability` on the `command.rejected` record. Not filed in `docs/work-log/core-requests.md` (core is closed).
- Live Kiro is not involved in the surface: the status line says "Live Kiro: not verified".

## API notes for H (integration)

- Mount: `<DirectorSurface core theme viewState />`, one registration per core. Keep `createSurfaceViewState(domain, localStorage)` per domain outside React.
- Probe names above; domain probes are plain `window.__dc.<name>(...)`. Queue rows: `data-testid="queue-row"` with `data-command-id data-capability data-state data-source`; jobs `job-row`. Result line: `data-testid="result"` with `data-ok data-outcome data-source data-origin`.
- Test seams: `/?fixture=1` + `switch-fx` for the surface fixture domain. Group storage key `dc:groups:<domain>`, journal key `dc:journal:<domain>`.
- Prod-build run: use a Playwright `webServer` with `vite preview` (works here), not a background shell command (the tool's server guard blocks that).
