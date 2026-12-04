---
inclusion: fileMatch
fileMatchPattern: "packages/domain-aws/**/*"
---

# AWSCraft rules (loaded when you open `packages/domain-aws`)

Spec: `.kiro/specs/awscraft/`. Architecture: `docs/awscraft-architecture.md`. Live mode: `docs/aws-live-mode.md`.

1. **Vocabulary.** Real AWS terms only. Never write barracks, gate, storehouse, blueprint, unit (for an instance), warcraft or starcraft in a user-visible string or a new identifier. The capability id `reinforce` is legacy and hidden so old journals replay.
2. **Honesty.** Every operation carries a support level, `implemented`, `simulated`, `read-only` or `unsupported`, and the label is true. Nothing is claimed to work against real AWS unless a real account returned an identifiable result. Live stays "not verified".
3. **Entities come from observations**, never from commands. A capability computes jobs, an adapter returns observations, an observation kind projects effects. Replay and reload make zero backend calls.
4. **Determinism.** No `Date.now()` or `Math.random()` in reducers, projections or executors. New args and event fields are additive with defaults. The golden fixture `src/fixtures/journal-v1.golden.json` must still replay to the same state.
5. **Readiness is derived.** Desired size, in-service membership and target health are independent observations. "N of T ready" appears only when T are in service. Fleet minimum is 1, maximum 4.
6. **Position is not relation.** An S3 bucket stands on the region shore and has no subnet edge. Dragging a body is view state and dispatches nothing.
7. **Destructive operations** preview dependents, cost delta and irreversibility, and need explicit approval. In Live they need the resource name typed. There is no undo for what AWS cannot undo.
8. **The browser holds no credentials.** Live goes through `scripts/aws-bridge.mjs` on 127.0.0.1 with the person's own profile. The bridge calls the AWS CLI with an argument array, never a shell, and refuses writes without `--allow-write`.
9. **Colours** come from theme CSS variables. A literal colour needs a documented row in `scripts/check-colors.mjs` EXCEPTIONS.
10. **Assets.** Bundle AWS artwork only with a licence note (`docs/aws-art-licensing.md`). Everything stays replaceable.
11. Run: `npx vitest run packages/domain-aws/<path>`, `pnpm -s --filter @directorcraft/domain-aws typecheck`, `pnpm -s check:imports`.
