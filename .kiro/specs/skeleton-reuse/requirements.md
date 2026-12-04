# Requirements: the skeleton carries many apps (Skeleton Crew)

Status: written on 2026-12-01 from the built system, as the spec for the reuse claim. The product spec the build followed is `DIRECTORCRAFT_SPEC.md` at the repo root; this file narrows it to the one property the Kiroween "Skeleton Crew" category asks for: one lean foundation, several distinct applications.

## Glossary

- **Skeleton**: `@directorcraft/core` (headless command dispatcher, journal, jobs, observations) and `@directorcraft/surface` (React control surface).
- **App** or **domain**: one package named `packages/domain-<name>` that registers entities, capabilities and a renderer with the skeleton.
- **Host**: `apps/host`, the only place apps are composed.

## Requirements

### R1. An app is one package and needs no skeleton edits

**User story:** As someone building a new app, I want to add one package and nothing else in the skeleton, so that the skeleton stays small and the apps stay independent.

Acceptance criteria:
1. WHEN a package `packages/domain-<name>` registers a domain using only the public entries of `@directorcraft/core` and `@directorcraft/surface`, THE SYSTEM SHALL mount it in `DirectorSurface` with selection, command card, queue, inspector, undo and both themes, with no change under `packages/core` or `packages/surface`. (Proof: `packages/domain-board/src/board.test.tsx`.)
2. WHEN a package imports another domain, a deep path of a package, or a package it has no rule for, THE SYSTEM SHALL fail `pnpm check:imports` naming the file. A package named `domain-*` gets the domain rule without editing the script. (Proof: `scripts/check-imports.test.mjs`.)
3. WHEN a new `domain-*` package is added, THE SYSTEM SHALL run its tests, scan it for hard-coded colours and scan it for internal reason codes in user-visible text, with no edit to the vitest, colour or text guards. (Proof: `scripts/check-colors.test.mjs`, `vitest.config.ts`.)

### R2. Registration works without the React shell

**User story:** As an app author, I want to register my app in a plain Node test, so that registration tests stay fast and headless.

Acceptance criteria:
1. THE SYSTEM SHALL export every registration builder and resource kind from `@directorcraft/surface/registrations` with no runtime import of React, the DOM or CSS. (Proof: `packages/surface/src/registrations.test.ts`, which fails if React is loaded.)
2. THE SYSTEM SHALL allow that one sub-entry and reject every other deep import or `exports` key. (Proof: `scripts/check-imports.test.mjs`.)

### R3. Every app obeys the same command contract

Acceptance criteria:
1. WHEN a command is ineligible, THE SYSTEM SHALL reject it with the domain's own reason and leave domain state unchanged.
2. WHEN a capability needs a grant the actor lacks, THE SYSTEM SHALL reject it before any adapter call.
3. WHEN a journal is replayed or a core is rebuilt on the same store, THE SYSTEM SHALL submit no job and make no adapter call.
4. WHEN an observation with a known (source, eventId) arrives again, THE SYSTEM SHALL ignore it.

### R4. Distinct apps, honestly labelled

Acceptance criteria:
1. THE SYSTEM SHALL ship at least three apps that differ in what the user does: FilmCraft (3D stage and timeline), CrewCraft (work assignment and report), AWSCraft (isometric infrastructure map), plus the RTS engine with two rulesets.
2. WHEN a result comes from a local simulator, THE SYSTEM SHALL label it "Local simulator". "Live Kiro" SHALL NOT appear until a gateway has returned an identifiable result.

## Out of scope

Multiplayer, sound, a live AWS adapter, a real Kiro gateway, tables and document editors as renderers.
