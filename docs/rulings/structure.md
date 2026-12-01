---
inclusion: always
---

# Structure

Proposed pnpm monorepo. Scope is only what the demo exercises.

```
packages/
  core/            @directorcraft/core: SDK registrations, dispatcher, journal, jobs, observations (headless)
    src/schema/    command + event + observation types (ONE owner: coordinator)
  surface/         @directorcraft/surface: React RTS surface, selection, groups, command card, queue, inspector, build palette, widget slot, themes
  domain-film/     shot model, cues, interpolation, Film registrations, R3F stage, scene player
  domain-crew/     workers, objective, fixture docs, queue, Local simulator, gateway adapter, Markdown report
  domain-aws/      VPC fixture, typed edges, Reinforce, observations, S3 creation, isometric renderer, AWS assets
  domain-rts/      RTS vertical: ruleset schema + data (rts-fantasy, rts-scifi), role and art-slot tables, deterministic sim, registrations (stub until R3/R4)
  addon-art/       optional fal.ai art add-on (bring-your-own key, no network until Generate); host composes it
  widget-timeline/ optional timeline widget (tracks, clips, keyframes, playhead)
apps/
  host/            minimal host + domain switcher; the only place packages are composed
e2e/               Playwright specs for all three flows, S3 creation, theme continuity, offline check
```

## Import rules (enforced by a test or lint script, T-110)

- `core` imports nothing domain-specific, nothing from React, DOM, Three.js or any other workspace package.
- `surface` imports `core` only. It knows no domain (no film/crew/aws names).
- `domain-film`, `domain-aws`, `domain-rts` import `core` and `surface` public exports. They never import each other.
- `addon-art` imports `core` public exports only (not `surface`, not any domain). `domain-rts` never imports `addon-art`; the host composes both.
- `domain-crew` imports `core` (and `surface` public exports if it needs renderers). It must NOT import `widget-timeline` or anything from `apps/host`.
- `widget-timeline` imports `core` and the `surface` widget-slot interface. It imports no domain package; domains feed it data through the registered widget contract.
- `apps/host` may import everything; nothing imports `apps/host`.
- `e2e` talks to the built or served app only.
- Cross-package imports use package public entry points, never deep paths. No package defines its own command/event/observation types; they import them from `@directorcraft/core`.

## Conventions

- One workstream owns each package (see `tasks.md` owners). Do not edit another workstream's package without telling its owner; changes to `core/src/schema` go only through the coordinator.
- Tests live beside source as `*.test.ts`; Playwright specs in `e2e/`.
- Bundled third-party art goes under the owning package's `assets/` with a `LICENSE-NOTE.md` stating source, license, date verified.
