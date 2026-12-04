# AWSCraft stage 2: common brief (every stream reads this first)

Repo: `<repo>` (one shared working tree, other streams edit it at the same time).
Read first, in this order: `docs/awscraft-architecture.md`, `packages/domain-aws/src/world/contract.ts`, then the code you own.

## What this is
AWSCraft = StarCraft's interaction grammar over real AWS semantics. Not a visualisation, not a gamified dashboard. The owner's acceptance test is whether someone can actually operate AWS like StarCraft. Stage 1 (committed, accepted) put the 2014 Simple Icons v2.4 sprites in the world; do not undo it.

## Rules that bind every stream
1. **File ownership.** Write only the paths listed for your stream. Anything else is a request: append to `.crew/aws-contract-requests.md` (what, why, who needs it) and carry on with a stub or an assumption you state in your done file. Never edit `src/world/contract.ts`.
2. **Git.** Commit only your own paths: `git add <your paths>` then `git commit`. Never `git add -A` or `git add .`. Never stash, reset, checkout other people's files, or force anything. Commit early at working milestones (the other streams read your exports from the tree).
3. **No new dependencies.** Do not run `pnpm add`. `pnpm install --frozen-lockfile --offline` only. A missing dependency is a request.
4. **Environment.** `export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`. Run `df -h .` before heavy runs; ENOSPC is BLOCKED, not failed. Heredocs containing the word "port" trip the shell tool's guard: write such files with the file-write tool.
5. **Checks you run.** From the repo root: `npx vitest run packages/domain-aws/<your path>` (never the whole suite more than once at the end), `pnpm -s --filter @directorcraft/domain-aws typecheck`, `pnpm -s check:imports`, `npx vitest run scripts/check-colors.test.mjs`. If another stream's unfinished code breaks the typecheck, note it and do not fix it. Never run root `pnpm build` or root `pnpm e2e`. A Playwright run uses its own config in `.tmp/<stream>/`, a private port with `--strictPort`, and `vite --bypass-lock` (ports: ONT none, WORLD 5431, FILTER 5432, RENDER 5433, LIVE 5434, UI 5435, GATE 5436). Do not start a server you do not stop.
6. **Colours.** Renderer and panel code uses theme CSS variables. A literal colour needs a documented row in `scripts/check-colors.mjs` EXCEPTIONS (reason required).
7. **Determinism and journals.** No `Date.now()` or `Math.random()` in reducers, projections, executors. New args and event fields are additive with defaults; old journals must replay to the same state (golden fixture `packages/domain-aws/src/fixtures/journal-v1.golden.json`). Replay and reload make zero backend calls.
8. **Vocabulary.** Real AWS terms only. Never write barracks, gate, storehouse, blueprint, unit (for an instance), reinforce (except the legacy capability id `reinforce`, hidden), warcraft or starcraft in user-visible strings or identifiers you add.
9. **Honesty.** Every operation is labelled `implemented`, `simulated`, `read-only` or `unsupported` and the label is true. Nothing is claimed to work against real AWS unless a real account returned an identifiable result. This build has no AWS credentials: Live is "not verified".
10. **Scope.** No workflows, no subagents, no unrequested refactors. Time-box any investigation to about 10 minutes, then record it as unresolved in your done file and move on.
11. **Done file.** Finish with `.crew/done-aw-<stream>.md`: what changed, files, checks run with counts and the exact commands, what you did not run or what is blocked, flake rates, assumptions, requests made. Quote real command output; do not claim a pass you did not run. Then send a one-paragraph final message.

## Shared facts
- Domain package: `packages/domain-aws` (`@directorcraft/domain-aws`). Entry `src/index.ts` (`registerAws()`), already wired to `filterResources` (`src/filter`), `renderResources` (`src/render/resources.ts`), `uiResources` (`src/ui`).
- Core pattern: a capability computes jobs; an adapter returns observations; an observation kind projects effects (entity.created, edge.added, job.updated...). Entities appear from observations, never from commands (R-s).
- Existing demo flows and e2e specs (`e2e/aws*.spec.ts`, `first-run.spec.ts`, `s1d.spec.ts`) must keep working, with strings updated where the vocabulary changes.
- Stage-1 registry: `src/assets/registry.ts` (+ `assets/registry/aws-assets.json`), sprites in `assets/sprites`, renderer `src/render/*`.
- The seeded sandbox base (ids in `src/ids.ts`: `ec2-1`, `ec2-2`, `asg`, `alb-gate`, `rds-storehouse`, ...) is kept as the first resources of the sandbox account in us-east-1 so existing flows keep their ids.
