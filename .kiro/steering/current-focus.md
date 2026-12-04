---
inclusion: always
---

# Current focus (set 2026-12-01 by the owner)

- GitHub is parked. Do not spend credits on the repo, export or README work until the owner raises it again. The public repo `yosun/DirectorCraft` stays as it is.
- Kiroween 2026 closes 2026-12-04 at 2:00 pm PT. The rules need `.kiro/` at the repo root and not in `.gitignore`, an MIT licence, and two separate app folders for Skeleton Crew. `.kiro/` is now complete locally (specs, steering, hooks). The public repo still lacks it. A push remains the owner's call and does not happen without a yes.
- Priority is a production-ready product online at https://directorcraft.tech that a first-time user can use.
- Deploy safely (now enforced by `infra/deploy/guards.mjs`, see `agent-workflow.md`): deploy only a committed HEAD from a clean scratch worktree (never from the shared tree, which other agents edit), through `pnpm run deploy` (it gates on typecheck and unit tests and validates the build), then check the live site in a real browser. Note the previous live commit so a rollback is a redeploy of that commit.
- Accounts are off in the deployed build (`infra/hosting.config.json` `accounts: false`, no `VITE_CLERK_PUBLISHABLE_KEY`). The Account button is hidden in that case.
