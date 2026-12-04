---
inclusion: always
---

# Current focus (set 2026-12-01 by the owner)

- GitHub is open again (owner, 2026-12-03) for the Kiroween submission. The public repo `yosun/DirectorCraft` gets `.kiro/` and a filtered `.crew/` first. Code is synced later, in a separate step, and only after the proprietary and licence review below.
- Kiroween 2026 closes 2026-12-04 at 2:00 pm PT. The rules need `.kiro/` at the repo root and not in `.gitignore`, an MIT licence, and two separate app folders for Skeleton Crew.
- Never publish: `.env*` (only `.env.example`, names only), API keys, the AWS account id or profile, the platform backend design (`packages/platform-*`, `.crew/platform/`, `.kiro/specs/platform-accounts/`: pricing, markup, Stripe and Clerk setup), security audit reports of the hosting (`.crew/audit/a3-*`), `infra/out`, deployment manifests, logs and evidence folders. Publish from a scratch clone of the public repo, scan that exact tree, then push. Never `git add -A` in the shared tree.
- AWS art: the 2014 Simple Icons sprites are not cleared for publication (see `packages/domain-aws/assets/LICENSE-NOTE.md`). Do not publish them. The owner is replacing them with the project's own generated sprites. Publish the AWS domain only once those are committed and the old ones are removed.
- Priority is a production-ready product online at https://directorcraft.tech that a first-time user can use.
- Deploy safely (now enforced by `infra/deploy/guards.mjs`, see `agent-workflow.md`): deploy only a committed HEAD from a clean scratch worktree (never from the shared tree, which other agents edit), through `pnpm run deploy` (it gates on typecheck and unit tests and validates the build), then check the live site in a real browser. Note the previous live commit so a rollback is a redeploy of that commit.
- Accounts are off in the deployed build (`infra/hosting.config.json` `accounts: false`, no `VITE_CLERK_PUBLISHABLE_KEY`). The Account button is hidden in that case.
