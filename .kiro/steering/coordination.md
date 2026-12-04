---
inclusion: always
---

# Coordination: know what the other agents are doing

Many sessions and agents work in this clone at the same time. The rule is simple: look before you start, say what you are doing, look again before you commit.

1. **Look.** First action of every session and every subagent: `node scripts/board.mjs --as <your-stream>` (also `pnpm board`). It lists what other streams announced, the areas edited in the last 20 minutes, a running deploy, recent commits, other worktrees, and the live commit. If an area was touched in the last 20 minutes by someone else, stay out of it or ask in the stream's requests file.
2. **Announce.** `node scripts/claims.mjs announce <stream> "what you are doing" <paths you will edit>`. Re-run it when your task changes; the time of the last announcement is your heartbeat, and an announcement older than 3 hours is shown as stale. A path another stream holds is refused.
3. **Check before every commit.** `node scripts/claims.mjs check <stream>` (it checks the staged files). Commit only your own paths (`git add <paths>`, never `-A`).
4. **Release.** `node scripts/claims.mjs release <stream>` when you finish, so the board does not show you as busy.
5. **Deploys.** Only one session deploys, from a clean scratch worktree, through `pnpm run deploy`. The guards refuse the shared tree, a HEAD behind the live commit, and a second deploy. Everyone else merges and asks.
6. **Work that spans many files or lasts long** goes in your own worktree: `git worktree add .tmp/<stream> -b <stream>/<topic> HEAD`. Your commits are then not mixed with anyone's uncommitted work.

A stream name is a short lowercase word for the job (`aws`, `film`, `host-public`, `crew-live`). Use the same one all session; set `DC_STREAM=<stream>` in your shell to skip `--as`.

The board is advice from git and the file system plus what streams say about themselves. It cannot see a session that has announced nothing and edited nothing yet, so announcing is not optional. Details and the reasons: `agent-workflow.md`, "Several sessions at once".
