# CrewCraft Live: Kiro Crew bridge contract (2026-12-03)

Owner request: CrewCraft must let a person use the main features of their real Kiro Crew: see every session as a unit, start sessions, make folders and file sessions into them, send a message, stop a turn, answer a tool approval, and tap any agent (session or subagent) to watch its live "terminal" (transcript with tool calls and status).

Two pieces, built in parallel against THIS contract. Neither piece may change the contract alone; a needed change goes to the conductor.

```
browser (CrewCraft, packages/domain-crew/src/live/)  --HTTP + pairing token-->  scripts/crew-bridge.mjs (127.0.0.1:8789)  --HTTP + dashboard token-->  Kiro Crew gateway (127.0.0.1:5476 by default)
```

- The browser never holds the Kiro Crew dashboard token. The bridge mints it by running `kirocrew token --ttl 12h` (the owner starts the bridge in their own terminal, where that command works; it is refused inside an agent sandbox) or reads it from stdin with `--token-stdin`. It keeps it in memory only, never logs it, never returns it, and re-mints once on a 401/403 from the gateway.
- The bridge talks to the gateway's real dashboard API (`/api/chat/slots`, `/api/chat/folders`, `/api/chat`, `/api/spawn`, `/api/status`, ...). The installed source is the reference: `/Applications/KiroCrew.app/Contents/Resources/backend-dist/kirocrew-backend-arm64/lib/python3.12/site-packages/kiro_crew/dashboard/` (routes in `routes/chat.py`, `routes/sessions.py`, handlers in `chat_api/*.py`, `chat_handlers.py`, `token_auth.py`). Do not invent fields: every gateway field the bridge reads or sends must be traced to a line in that source (cite file:line in a comment).

## Bridge HTTP API (what the browser sees)

Base `http://127.0.0.1:8789`. Every `/v1/*` request needs `Authorization: Bearer <pairing token>`. The pairing token is random (24 bytes base64url), printed once at start inside a ready-to-click link, e.g. `http://localhost:5173/?domain=crew#kc-bridge=<token>`. The browser reads the fragment, stores the token in `sessionStorage` (`dc:crew-bridge`), and removes the fragment from the address bar.

CORS: exact-origin allowlist, default `http://localhost:5173` and `http://127.0.0.1:5173`, repeatable `--origin`. Preflight answers `Access-Control-Allow-Private-Network: true` when asked. `--serve <dir>` also serves a built app (for example `apps/host/dist`) from the bridge's own origin so no CORS or CSP applies; then the printed link is `http://127.0.0.1:8789/?domain=crew#kc-bridge=<token>`.

Errors: `{ "error": { "code": string, "message": string } }` with a plain-words message. Codes: `unauthorized` (401), `forbidden-origin` (403), `bad-request` (400), `not-found` (404), `gateway-unreachable` (502), `gateway-refused` (502, the gateway answered 401/403 after one re-mint), `gateway-error` (502), `read-only` (403, bridge started with `--read-only`).

All ids are opaque strings, 1 to 200 printable characters. Times are ISO 8601 strings. Text fields are capped (title 200, message 20,000, folder name 120).

| Method and path | Body | Answer |
| --- | --- | --- |
| `GET /v1/status` | | `{ bridge: { version: "1" }, gateway: { url, reachable: boolean, version: string or null }, verified: boolean, readOnly: boolean }`. `verified` is true only when the gateway answered an authenticated read in this bridge process. |
| `GET /v1/snapshot` | | `{ seq: number, at, folders: Folder[], sessions: Session[], subagents: Subagent[], agents: Agent[] }`. `seq` increases by 1 on every snapshot whose content changed. |
| `GET /v1/sessions/:id/transcript?after=<cursor>` | | `{ cursor: string, lines: Line[], pendingApproval: Approval or null }`. Without `after`, the last 200 lines. |
| `GET /v1/subagents/:id/transcript?after=<cursor>` | | same shape, `pendingApproval` always null |
| `POST /v1/sessions` | `{ title?, folderId?, agent?, prompt? }` | `{ id }` (201). With `prompt`, the first message is sent after creation. |
| `POST /v1/sessions/:id/messages` | `{ text }` | `{ accepted: true }` (202). The turn runs in the gateway; progress shows in transcript and snapshot. |
| `POST /v1/sessions/:id/stop` | `{}` | `{ stopped: boolean }` |
| `POST /v1/sessions/:id/folder` | `{ folderId: string or null }` | `{ ok: true }` |
| `POST /v1/sessions/:id/title` | `{ title }` | `{ ok: true }` |
| `POST /v1/sessions/:id/approval` | `{ approvalId, decision: "approve" or "deny" }` | `{ ok: true }` |
| `POST /v1/sessions/:id/archive` | `{ confirm: true }` | `{ ok: true }` (closes the session the way the dashboard's close does; the dashboard can restore it) |
| `POST /v1/folders` | `{ name }` | `{ id }` (201) |

Types:

```ts
Folder   = { id, name, parentId: string | null, sessionCount: number }
Session  = { id, title, folderId: string | null, agent: string | null, model: string | null,
             status: 'idle' | 'running' | 'waiting-approval' | 'error' | 'stopped',
             activity: string | null,          // short "what it is doing now", e.g. "Running execute_bash", else null
             lastActivityAt: string | null, preview: string | null /* last assistant text, <= 280 chars */ }
Subagent = { id, parentSessionId: string | null, label: string, agent: string | null,
             status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled', startedAt: string | null }
Agent    = { name, description: string | null }
Line     = { id, at: string | null, kind: 'user' | 'assistant' | 'tool' | 'tool-result' | 'status' | 'subagent' | 'approval' | 'error',
             text: string /* <= 4,000 chars, truncated with "…" */, tool?: string, state?: 'running' | 'ok' | 'failed' }
Approval = { id, tool: string, summary: string }
```

Secrets: the bridge scrubs anything that looks like a credential from text it forwards (same rules as `aws-bridge.mjs` `redact`), and never forwards the gateway token or any cookie.

## Browser side rules (packages/domain-crew)

- Live mode is a mode of CrewCraft next to the Local simulator mode. Local simulator stays the default and keeps every existing demo, test, golden journal and e2e passing unchanged.
- Status honesty: before `/v1/status` returns `verified: true`, the label stays "Live Kiro: not verified" with the one-line reason. After it, the label is "Live Kiro Crew: connected" plus the gateway version. A fake bridge in tests never counts as verified in the UI copy of the README or reports.
- Live operations are external and irreversible: each is a dispatcher command (INV-002) with its own id, not undoable (R-n wording on screen), and replay or reload makes zero bridge calls (extend the adapter-spy test). Bridge snapshots are observations (source `kiro-crew-bridge`, monotonic `seq`), applied exactly once.
- The deployed site's CSP (`connect-src 'self' blob:`) blocks a loopback bridge. On directorcraft.tech the Connect panel says so in plain words and gives the two working routes (`pnpm dev` then the bridge link, or `node scripts/crew-bridge.mjs --serve apps/host/dist`). Changing the live CSP is an owner decision and is not part of this build.
