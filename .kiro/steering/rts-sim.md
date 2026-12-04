---
inclusion: fileMatch
fileMatchPattern: "packages/domain-rts/src/sim/**/*.ts"
---

# RTS simulation rules (loaded when you open `packages/domain-rts/src/sim`)

Spec: `.kiro/specs/rts-vertical/`. Everything in `sim/**` is headless and deterministic.

- No DOM, no React, no timer at import, no `Date`, no `Math.random`, no `Math.sin`, `Math.pow` or `Math.exp`, no float state. `sim/lint.test.ts` fails on any of these in sim source.
- Positions are milli-tiles (1,000 per tile). Time is integer ticks. hp and shield are whole points. Energy is in milli-points. Divide with `idiv` (truncate) or `fdiv` (floor) and never leave a fraction in state. A non-integer in state makes `hash(state)` throw.
- Randomness only through `nextRandom(state)` or `randomInt(state, n)` (mulberry32, state in `state.rng`). No module-level mutable state that survives a call, except a pure memo such as the path cache.
- Ids are positive integers from `state.nextId` and are never reused. Iterate `state.entities` with `for (const k in ...)`, which is the canonical order.
- Systems run in the fixed lanes of `SYSTEM_ORDER`. A ruleset adds its own mechanics through `registerSystem` and `registerCommand`, not by editing the built-in systems.
- The renderer and the AI read the engine through its views. The sim never imports `render`, `render3d` or `ai`.
- A change to movement, combat or economy re-records the golden hashes on purpose, in the same commit, and says so. Never edit a golden to make a test pass without saying why.
- Run: `TMPDIR=$PWD/.tmp npx vitest run packages/domain-rts/src/sim`.
