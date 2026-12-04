# done: crew-bridge (scripts/crew-bridge.mjs)

Commit: `feat(crew): local bridge to the Kiro Crew gateway` (see `git log -1 -- scripts/crew-bridge.mjs`).

**Nothing ran against a real Kiro Crew gateway.** `kirocrew token` is refused inside the agent sandbox and I did not read `~/.kiro/crew/.local_secret` or any credential file. Every test talks to an in-process fake gateway (`node:http` on 127.0.0.1) whose answers are shaped from the installed gateway source. The label "Live Kiro Crew: connected" must not be claimed from this build.

## Files

- `<repo>/scripts/crew-bridge.mjs` (the bridge, plain Node, no dependencies, about 950 lines)
- `<repo>/scripts/crew-bridge.test.mjs` (66 tests)
- `<repo>/docs/crew-live-mode.md` (run, flags, security model, endpoints, gateway mapping with `file:line`, tested vs untested, CSP note)
- `<repo>/package.json`: one added line, `"crew:bridge": "node scripts/crew-bridge.mjs"`
- `<repo>/.crew/done-crew-bridge.md` (this file)

## The command the owner runs

In their own terminal (where `kirocrew token` works):

```
pnpm crew:bridge                                   # then open the printed http://localhost:5173/?domain=crew#kc-bridge=<token> with `pnpm dev` running
node scripts/crew-bridge.mjs --serve apps/host/dist   # built app on the bridge's own origin; prints http://127.0.0.1:8789/?domain=crew#kc-bridge=<token>
```

Flags: `--port 8789` (strict), `--gateway-url` (loopback only), `--origin` (repeatable), `--read-only`, `--serve <dir>`, `--token-stdin`, `--kirocrew-bin`.

## Endpoints

All of the contract's table: `GET /v1/status`, `GET /v1/snapshot`, `GET /v1/sessions/:id/transcript`, `GET /v1/subagents/:id/transcript`, `POST /v1/sessions`, `/messages`, `/stop`, `/folder`, `/title`, `/approval`, `/archive`, `POST /v1/folders`. Static files for everything else when `--serve` is set.

## Gateway mapping (short; full tables with line numbers in the docs)

| Contract | Gateway |
| --- | --- |
| auth | `kirocrew token --ttl 12h` prints a **5-minute link** (`?token=<jwt>`); the bridge exchanges it with `GET /api/version?token=` for a `mc_token_<port>` cookie (kept in memory) and sends that cookie. Re-mints once on 401/403. |
| snapshot | `GET /api/chat/slots?crew=all`, `/api/chat/folders`, `/api/spawn?queued=1`, `/api/agents`; cached 1 s |
| Session.status | `pending_approval` > `running` > `unread_failed` (error) > `interrupted` (stopped) > idle |
| Session.activity | pending approval tool, `stopping`, `compacting`, `admission_queued`, else "Running <newest tool call without result>" read from the newest 30 rows (max 8 sessions), else "Working" |
| transcript | `GET /api/chat/slots/{id}?limit=` rows: user, assistant, `Tool:` (tool + `tool-result`), `permission` (approval), subagent, error, system/inject (status) |
| sub-agent | `GET /api/spawn` entries (`parent` matched to a session by key rules) and `GET /api/spawn/{id}` |
| create | `POST /api/chat/slots` `{no_session_folder:true,title,folder_id,agent}` |
| message | `POST /api/chat?ws=1` `{slot,message,meta:{sendId}}` (JSON receipt, not SSE) |
| stop | `POST /api/chat/slots/{id}/stop` |
| folder / title | `PATCH /api/chat/slots/{id}/folder` `{folder_id}` / `/title` |
| approval | native: `POST /api/chat/slots/{id}/approve` `{action,origin:"native",request_id,request_mid,response_id}`; coordinator: `POST /api/approvals/{id}/{approve\|reject_once}?origin=coordinator&slot&instance` |
| archive | `GET .../close-preview` then `DELETE /api/chat/slots/{id}` |
| folder create | `POST /api/chat/folders` |

## Checks (run by me)

- `npx vitest run --project scripts scripts/crew-bridge.test.mjs`: **66 passed, 0 failed**, about 0.5 s.
- `npx vitest run --project scripts` (whole scripts project): 148 passed, 1 failed. The failure is `check-colors.test.mjs` on `packages/domain-film/src/cast.ts` and others (another worker's uncommitted domain-film edits), not this change.
- `node scripts/check-imports.mjs`: passed when I first ran it; a minute later it fails on a new untracked `packages/shared` ("no import rule"), created by another agent. Not mine.
- `pnpm -r run typecheck`: stops at `packages/shared` (`Cannot find module './mp4/encode'`), another agent's untracked package. My files are `.mjs` and docs and are in no tsconfig, so they cannot change the typecheck result. I did not get a clean `pnpm typecheck` exit 0 because of that package.
- Exit codes of the startup errors checked by hand (`--token-stdin` with garbage, `--serve` on a missing folder, a non-loopback `--gateway-url`, an unknown flag): all exit 2 with a plain message. The tool guard blocked me from starting the server in a shell; the server wrapper is covered by a real-socket test instead.

## Contract conflicts and additions (the conductor decides)

1. **The printed token is not a session token.** The contract says to "parse the token from the printed URL" as if it were the credential. The gateway issues a one-time 5-minute link (`token_auth_tokens.py:446`, `core_local_token.py` without `kind=session`), valid as a session only after an exchange that returns a cookie. `--bearer` gives a session token but only for `/v1/*` Crew API paths, not `/api/*`. So the bridge exchanges the link for a cookie. Consequence: `--token-stdin` is single use; when the 12 h session ends the bridge cannot sign in again and answers `gateway-refused` (restart it). This exchange is the least certain piece (see untested).
2. **No in-progress assistant text.** The gateway holds a reply that is still being written in a transient `streaming` row. The contract has no way to retire a line, so the bridge omits it. The assistant line appears when the gateway commits it. To show it live the browser would need "a line with id `streaming` is replaced on each poll and dropped when absent"; say so and I will add it.
3. **Merge lines by id.** A tool line is sent again (same id, new `state`) when its result arrives, and a sub-agent transcript sends its whole line set again (stable ids) whenever it changed. A browser that only appends will show duplicates for these.
4. **Approval ids are opaque and longer.** `pendingApproval.id` is base64url of `[origin, request_id, request_mid or instance]` so the decide call names the exact request. Treat as opaque. Coordinator approvals (sub-agent spawn gates) are supported on their own gateway route.
5. **Extra error codes**: `rate-limited` (429) and `internal` (500); a too-large body is 413 with code `bad-request`; a bad `Host` header is `forbidden-origin`. `POST /v1/sessions` with a prompt that the gateway refuses answers 502 with `error.id` naming the session that was created.
6. **`--serve` adds the bridge's own origin** (`http://127.0.0.1:<port>`, `http://localhost:<port>`) to the allowed origins, because a same-origin POST carries `Origin`.
7. **`GET /v1/status`**: `reachable` comes from the gateway's public `/api/health`, so `reachable: true, verified: false` means "the gateway answers but the bridge could not sign in". The reason goes to the bridge's terminal, not the body (I added no field to the contract's shape).
8. **Archive refuses** (400, plain words) when closing would also close sessions a conductor manages; the gateway's `DELETE` would otherwise close them with it.
9. **Folder `sessionCount`** counts listed sessions filed directly in the folder; the gateway's `history_count` is archived sessions and is not used.
10. **`/api/spawn/{id}` only**, not `/api/sessions/{id}/agents`: that route lists result files, not live runs.
11. **Session `error`** is the gateway's `unread_failed` flag, so it can clear once someone opens the session in Kiro Crew. `stopped` means "a turn was cut off with no reply" (`interrupted`).

## Not tested / not checked

- Anything against a real gateway: the link-for-cookie exchange on `GET /api/version`, the exact output of `kirocrew token`, real row shapes at scale, real approval decisions, the `?ws=1` receipt, `close-preview` and the gateway's version drift. All are read from `/Applications/KiroCrew.app` source only.
- The browser half in `packages/domain-crew/src/live/` against this bridge.
- Performance with hundreds of sessions or very large transcripts (only a handful in tests; gateway answers are capped at 32 MB).
- A clean `pnpm typecheck` and `check-imports` exit 0, blocked by the untracked `packages/shared`.
