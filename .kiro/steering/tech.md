---
inclusion: always
---

# Tech

Greenfield repo, so the spec's new-repo stack applies. If a repo stack already exists when work starts, follow it and reuse working components.

- Language: TypeScript, strict mode.
- UI: React with Vite. Static production build (`vite build`) must work offline: assets bundled locally, no runtime CDN.
- Package manager: pnpm workspace.
- Schemas and validation: Zod. All commands, events, observations and capability parameters have Zod schemas in `packages/core/src/schema`.
- Unit and property tests: Vitest (property tests via `fast-check` if no other lib is already installed).
- End-to-end: Playwright, run against the dev server and against the production build.
- Film stage: Three.js or React Three Fiber. Rigged performers, preferably Quaternius CC0 assets.
- AWSCraft battlefield: isometric renderer (canvas/WebGL, implementer's choice) with locally bundled AWS artwork, subject to license verification.
- The core must be importable in a headless Vitest node test: no DOM, no React, no Three.js, no timers started at import.
- Determinism: core takes injected clock and ID generator; no `Date.now()` or `Math.random()` in reducers, replay or executors.
- Commands: `pnpm install`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm e2e`, `pnpm dev` (root scripts; coordinator defines them in R1).

## TMPDIR note

Playwright, Vite and pnpm write temp files and browser caches. If the default `TMPDIR` is unwritable, sandboxed or on a different volume, set it to a project-local directory before running tools: `mkdir -p .tmp && TMPDIR="$PWD/.tmp" pnpm e2e`. Keep `.tmp/` in `.gitignore`. If a tool still fails because of sandbox or temp restrictions, record the check as BLOCKED with the exact error; do not report it as passed.
