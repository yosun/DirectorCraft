---
inclusion: always
---

# How the build is run: many agents, one tree, disjoint files

DirectorCraft was built by one conductor and many parallel workers (Kiro Crew sessions) in a single git working tree. These rules are what kept that safe. They apply to any agent that edits this repo. The working notes the workers wrote live in `.crew/` locally and are published as `docs/work-log/`.

## Ownership

- Every stream owns named paths. Write only inside them. Anything else is a request: append what, why and who needs it to the stream's requests file (`.crew/core-requests.md`, `.crew/surface-requests.md`, `.crew/aws-contract-requests.md`, `.crew/rts3d/requests.md`) and carry on with a stub or a stated assumption.
- Shared contracts have one owner. `packages/core/src/schema`, `packages/domain-aws/src/world/contract.ts` and `DIRECTORCRAFT_SPEC.md` are never edited by a stream.
- No new dependency by a worker. The foundation stream declares dependencies up front. A worker runs `pnpm install --frozen-lockfile --offline` only and files a request for a missing one.

## Several sessions at once

The owner runs many sessions, and each may spawn agents. Three mechanisms keep them from breaking each other. They are enforced in code where it matters, not left to habit.

- **Own your paths: claims.** Before editing, a session or stream claims its paths: `node scripts/claims.mjs claim <stream> <path>... --note "what for"`. A path held by another stream is refused. Before every commit run `node scripts/claims.mjs check <stream>` (it checks the staged files). `release <stream>` when done, and `list` shows who holds what. Claims live in the git common directory, shared by all worktrees and never committed.
- **Own your tree: a worktree per session that edits much or for long.** `git worktree add .tmp/<stream> -b <stream>/<topic> HEAD`, work and commit there, and merge to `main` by fast-forward or a rebase onto the latest `main` (`git merge --ff-only`). Short single-file fixes may stay in the shared tree under a claim. Never `git stash`, `reset` or force-push (see below).
- **One deploy at a time, from a clean worktree, never backwards.** `pnpm run deploy` (`infra/deploy/guards.mjs`) refuses the shared working tree, a worktree with uncommitted tracked changes, a HEAD that does not contain the live commit, and a second deploy while one runs. It prints the previous live commit as the rollback target and records the new one after a verified deploy. `node infra/deploy/deploy.mjs status` shows the live commit and HEAD. Only the integrator session deploys: other sessions merge and ask. The overrides `--allow-shared-tree`, `--force-ancestry`, `--allow-dirty` and `--skip-checks` are for the owner's explicit order only.

## Git in a shared tree

- Commit only your own paths: `git add <paths>` then `git commit`. Never `git add -A` or `git add .`.
- Never `git stash`, `git reset`, `git checkout -- <file you do not own>` or force anything. Commit early at working milestones, because other streams read your exports from the tree.
- If another stream's unfinished code breaks the typecheck, note it and do not fix it.
- Deploy only a committed HEAD from a clean scratch worktree, never from the shared tree (see `current-focus.md`).

## Environment

- `export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`. Run `df -h .` before installs and e2e. Running out of space is BLOCKED, not failed.
- A worker runs Playwright only with its own config, a private port and `--strictPort`, and its own build outDir under `.tmp`. It never runs the root `pnpm build` or `pnpm e2e` and never writes `apps/host/dist`. One stream at a time runs a production build.
- On macOS, `sed -i` with multi-line patterns fails. Use a short python3 replacement script.

## Reporting

- Each stream ends with a done file: what changed, files, checks with counts and the exact commands, what was not run or is blocked, flake rates, assumptions, requests made. Quote real command output. Never claim a pass that was not run in this session.
- A conductor that accepts a done item says whether the checks were re-run or are the worker's own report, lists what failed or was not run, and names the streams still running.
- Time-box any diagnosis to about 10 minutes. Then record it as unresolved with its repro rate, commit the other fixes and finish.
- No workflows, no sub-agents and no long review loops inside a worker for a well-scoped task. Make the change, test once, look once, report.

## Order of work

1. The foundation stream lands the skeleton (schemas, registry, dispatcher, journal, package skeletons, lockfile) and releases the others.
2. Streams with no UI dependency start with model, capabilities, reducers and unit and property tests. UI wiring follows once the surface lands.
3. Visual polish runs as waves: parallel workers on disjoint render files, then the lead builds the integrated result, opens it in a real browser, compares screenshots, removes workers' debug hooks and scratch specs, and commits only source changes. A second pass follows only after that look.
4. Gates (axe, viewport matrix, performance budget, journal compatibility, spec-text parity) run last, then an independent review that only reports (`audit-and-review.md`).
