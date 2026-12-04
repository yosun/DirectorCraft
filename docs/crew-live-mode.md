# CrewCraft Live mode: the Kiro Crew bridge

Live mode lets CrewCraft show and drive your real Kiro Crew: every session as a unit, folders, sub-agents, the live transcript of any of them, and the main actions (start a session, send a message, stop a turn, answer a tool approval, file, rename, close). It goes through a small local process, the **bridge**, that signs in to your gateway for you. The browser never holds the Kiro Crew credential.

> **Status: Live Kiro Crew: not verified.** Kiro Crew's `kirocrew token` command is refused inside an agent sandbox, so nothing here has run against a real gateway. Every test uses a fake gateway (an in-process HTTP server whose answers are shaped from the installed Kiro Crew source). "Verified" is a runtime flag: it becomes true only after your real gateway answered an authenticated read to a bridge you started yourself (`GET /v1/status`). Every claim below is marked **tested** (a test against the fake gateway covers it), **documented** (read from the installed gateway source, not run) or **untested**.

Binding contracts between the two halves: `.crew/crew-live-contract.md`, amended by `.crew/crew-live-contract-v2.md` (web-app delivery: port 1337, pairing, background install). Code: `scripts/crew-bridge.mjs`. Tests: `scripts/crew-bridge.test.mjs`.

> **Also untested: the installer.** The launchd agent, the `systemd --user` unit and the Task Scheduler entry were generated and checked only as text, and the install steps ran only against fakes. Nothing has run against a real launchd, systemd or Task Scheduler, and the approval window has not been opened in a real browser by this code.

## Install it (once)

The helper is one dependency-free script. It needs **Node.js 18 or newer**. The site shows these commands with a Copy button. Run them in a normal terminal, not as root.

macOS and Linux:

```
mkdir -p ~/.directorcraft && curl -fsSL https://directorcraft.tech/crew-bridge.mjs -o ~/.directorcraft/crew-bridge.mjs && node ~/.directorcraft/crew-bridge.mjs install
```

Windows (PowerShell):

```
mkdir $HOME\.directorcraft -Force; iwr https://directorcraft.tech/crew-bridge.mjs -OutFile $HOME\.directorcraft\crew-bridge.mjs; node $HOME\.directorcraft\crew-bridge.mjs install
```

The contract's one-liners leave out the `mkdir`. `curl -o` does not create the folder, so it is part of the command here. `install`:

1. checks Node 18+ and refuses to run as root or with sudo;
2. copies the script to `~/.directorcraft/crew-bridge.mjs` (skipped when it is already there);
3. writes a per-user background service that runs `node ~/.directorcraft/crew-bridge.mjs run --port 1337` and restarts it if it stops:

| OS | Service | Where |
| --- | --- | --- |
| macOS | launchd agent `tech.directorcraft.crew-bridge`, `RunAtLoad`, `KeepAlive` | `~/Library/LaunchAgents/tech.directorcraft.crew-bridge.plist`, loaded with `launchctl bootstrap gui/<uid>` (older macOS: `launchctl load -w`) |
| Linux | `systemd --user` unit `directorcraft-crew-bridge.service`, `Restart=always` | `~/.config/systemd/user/` (or `$XDG_CONFIG_HOME/systemd/user/`), then `daemon-reload`, `enable`, `restart` |
| Windows | Task Scheduler entry "DirectorCraft Crew Bridge", at logon, current user, no admin rights | `schtasks /Create ... /SC ONLOGON`. If Task Scheduler refuses, a Startup-folder `.cmd` is written instead and the helper is started once |

4. waits until `GET /v1/hello` answers, prints `Ready. Open https://directorcraft.tech and pick Kiro Crew (live).`, and opens `https://directorcraft.tech/?domain=crew` (not with `--no-open`).

Logs go to `~/.directorcraft/bridge.log` and `bridge.err.log`. Running `install` again is safe: it updates the script and the service file and restarts the service. The service gets the `PATH` of the terminal that ran `install`, so a `kirocrew` on your `PATH` is still found. On Linux the unit runs while you are signed in (`loginctl enable-linger <you>` keeps it running when you are not). `node` is recorded by its full path: if you later move or remove that Node, run `install` again.

Other commands (same script, `node ~/.directorcraft/crew-bridge.mjs <command>`):

| Command | What it does |
| --- | --- |
| `status` | Says whether the service is installed, whether the helper answers on its port (and whether it can reach the gateway and find the `kirocrew` command), and how many sites are approved. |
| `uninstall` | Stops and removes the service and the copied script. Approved sites are kept. `--purge` also deletes `~/.directorcraft/bridge.json`. |
| `forget` | Removes every approved site. A running helper stops accepting the old approvals at once (it re-reads the file on each request that carries an approval). |
| `run` (default) | Runs the helper in the foreground, in this terminal. |

## Connect (pairing)

1. The site calls `GET http://127.0.0.1:1337/v1/hello`. Not answering: it shows the install command. Answering with `paired: false`: it starts pairing.
2. `POST /v1/pair/start` returns a 4-digit `code`. The helper opens a page in your default browser at `http://127.0.0.1:1337/approve?pair=...&n=...` (macOS `open`, Linux `xdg-open`, Windows `cmd /c start`, all through `execFile` with an argument array). If no browser can be opened, or with `--no-open`, the address is printed in the helper's terminal or log instead.
3. The page names the site, says in plain words what it will be able to do (list sessions and folders, read their activity, send messages, move, stop, approve tools and archive on your behalf; a read-only helper says it cannot send, move, stop, approve or archive), shows the code, and has **Allow** and **Deny**. Check that the code matches the one on the site.
4. On Allow the helper creates a token and stores only its SHA-256. The site collects the token with `GET /v1/pair/:id`. The token is given **once**, only to the same `Origin` that started the pairing. The site keeps it in `localStorage` (`dc:crew-bridge`) and sends it as `Authorization: Bearer ...` from then on, including after you restart the computer.

A pairing lasts 120 seconds. At most 3 are pending; a 4th replaces the oldest. More than 10 starts in a minute get 429.

### Developing without the approval window (the v1 flow, unchanged)

`pnpm crew:bridge` (`node scripts/crew-bridge.mjs`) runs in the foreground and prints links like `http://localhost:5173/?domain=crew#kc-bridge=<token>`. That token is new on every start. With `--serve apps/host/dist` the built app is served from the helper's own origin (`http://127.0.0.1:1337/?domain=crew#kc-bridge=<token>`), so no CORS applies.

| Flag | Meaning |
| --- | --- |
| `--port 1337` | Port on `127.0.0.1`. Strict: if it is taken the helper exits with an error and never picks another. For `install`, the service is installed with this port. |
| `--gateway-url http://127.0.0.1:5476` | Your Kiro Crew gateway. Must be on this computer (`127.0.0.1`, `localhost` or `[::1]`, origin only): the helper sends your sign-in there, so anywhere else is refused. |
| `--origin <origin>` | Allowed browser origin, repeatable. **Replaces** the defaults `https://directorcraft.tech`, `http://localhost:5173`, `http://127.0.0.1:5173`. Exact origins only (no path, no wildcard). |
| `--read-only` | Every `POST` to a Kiro Crew operation answers 403 `read-only`. Snapshot, transcripts and status still work. Pairing and `revoke` still work. |
| `--no-open` | Do not open a browser (for the approval page, and after `install`). The approval address is printed instead. |
| `--serve <dir>` | Also serve a built app from `<dir>`. Not for `install`. |
| `--token-stdin` | Do not run `kirocrew token`; read the link it printed from stdin: `kirocrew token --ttl 12h \| node scripts/crew-bridge.mjs --token-stdin`. Single use. Not for `install`. |
| `--kirocrew-bin <path>` | The command to run for the sign-in. Without it the helper looks for one (next section). |

### Finding Kiro Crew

Without `--kirocrew-bin` the helper looks for the `kirocrew` command in this order: on `PATH`; `~/.kiro/crew/kirocrew-bin/kirocrew`; (macOS) `/Applications/KiroCrew.app/Contents/Resources/backend-dist/*/bin/kirocrew`; `~/.local/bin/kirocrew`. `GET /v1/hello` reports `kirocrewFound`. If none is found, any call that needs Kiro Crew answers: "Could not find Kiro Crew on this computer. Install and open the Kiro Crew app once, then restart the helper."

### The deployed site and the Content Security Policy

`https://directorcraft.tech` is allowed by default. Whether the browser lets that page call `http://127.0.0.1:1337` also depends on the site's Content-Security-Policy (`connect-src`) and on the browser's Local Network Access permission. The CSP side is `securityHeaders.crewBridge` in `infra/hosting.config.json`, which is not part of this change and has not been deployed or verified in a real browser. Chrome 142+ is expected to ask for permission; other browsers may block it (Safari is untested).

## How the pieces fit

```
browser (CrewCraft)  --HTTP + approved token-->  scripts/crew-bridge.mjs  --HTTP + session cookie-->  Kiro Crew gateway
 packages/domain-crew/src/live/                   127.0.0.1:1337              (no dependencies)          127.0.0.1:5476
```

### Signing in to the gateway (documented, untested against a real gateway)

1. The bridge runs `kirocrew token --ttl 12h --port <gateway port>` with `execFile` and an argument array, never a shell. It prints `http://localhost:<port>?token=<link>` (`K/cli_server_requests.py:285`, parser `K/cli_parser_gateway.py:426-434`).
2. That link is a one-time sign-in link, valid 5 minutes (`K/dashboard/token_auth_tokens.py:446`). It is not a session. The bridge exchanges it with `GET /api/version?token=<link>`; any authenticated request with a link answers with a `Set-Cookie: mc_token_<port>=<session>` (`K/dashboard/token_auth.py:1075`, `1471`). The bridge keeps that cookie **in memory only** and sends it as the `Cookie` header on every later call.
3. A 401 or 403 from the gateway makes the bridge sign in again **once** (a second `kirocrew token`), then retry. A refusal right after a fresh sign-in (inside 10 seconds) is final: the answer is `gateway-refused`. A failed sign-in is not retried for 5 seconds, so a broken setup does not start the CLI on every poll. Concurrent calls that all hit 401 share one new sign-in.
4. Requests from the bridge carry no `Origin` header. The gateway's CSRF check trusts a loopback caller without one (`K/dashboard/origin.py:530`, `K/dashboard/server_runtime/security_middleware.py:341`).
5. The link, the cookie, the pairing token and anything credential-shaped are removed from every response and log line (`redact`). **tested**.

## Security model

| Rule | Status |
| --- | --- |
| Binds `127.0.0.1` only, explicit address, `exclusive`. A taken port fails. | **tested** (real socket, second bridge gets `EADDRINUSE`) |
| Every `/v1/*` request except hello and pairing needs `Authorization: Bearer <token>`: either the foreground run's dev token (24 random bytes, base64url, new on every start, compared in constant time) or an approved site's token (below). After 10 wrong tokens in a minute the answer is 429. | **tested** |
| `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding). Applies to API and static files. | **tested** |
| `Origin`, when present on `/v1/*`, must be in the allowlist. A wrong one gets 403 `forbidden-origin` and no CORS header. Preflight is answered without a token and includes `Access-Control-Allow-Private-Network: true` when asked. | **tested** |
| Body limit 128 KB (a 20,000-character message is at most about 80 KB). Text fields are capped: title 200, message 20,000, folder name 120, ids 1 to 200 printable characters. Plain-words errors. | **tested** |
| The gateway address must be loopback, so the sign-in cookie cannot be sent elsewhere. Redirects from the gateway are never followed. | **tested** |
| The `kirocrew` command and every gateway path are built from validated values; ids are percent-encoded; no shell. | **tested** |
| A message is sent only to a session the gateway lists, because `POST /api/chat` would **create** a session for an unknown name (`K/dashboard/chat_api/chat_send.py:375`). | **tested** |
| Archive refuses when it would also close other sessions (see `/archive`). | **tested** |
| Credentials are removed from every line forwarded to the browser (keys, tokens, bearer headers, JWTs, private keys, URL tokens, `password=`-style pairs with secret-looking values). The gateway already redacts what it serves; this is a second pass. | **tested** |
| Logs hold only time, method, route (ids replaced by `:id`), status and duration. | **tested** |
| `--serve`: GET and HEAD only; no `..`, no encoded `..`, no backslash, no NUL, no dotfiles, and a symlink that leaves the folder is refused. Single-page-app fallback only for page addresses (`Accept: text/html`, no extension), never for a missing asset. | **tested** |

### Pairing, approved sites and the approval page

| Rule | Status |
| --- | --- |
| `GET /v1/hello`, `POST /v1/pair/start` and `GET /v1/pair/:id` need no token but need an allowed `Origin` (start and poll need one to be present at all). Anything else is 403 `forbidden-origin`. | **tested** |
| `/v1/hello` never starts the `kirocrew` command; `gatewayReachable` comes from the gateway's public health URL. `paired` is true only when the request carries a valid approved token for its own Origin. | **tested** |
| A pairing is bound to the Origin that started it, lasts 120 s, and has a 4-digit code the site shows too. Max 3 pending (a 4th replaces the oldest); more than 10 starts a minute get 429. | **tested** |
| The token is returned once, to the same Origin only. Another allowed site polling the same id gets 404. A second poll answers `expired`. | **tested** |
| `/approve` is plain HTML with no scripts or external assets, `Content-Security-Policy: default-src 'none'`, `X-Frame-Options: DENY`, `no-store`. It is served only on the loopback Host names (DNS-rebinding guard). | **tested** |
| Allow and Deny (`POST /approve`) need all of: an `Origin` equal to the helper's own address, a form content type, `Sec-Fetch-Site: same-origin` when the browser sends it, and the one-time nonce from the address that was opened. Anything else is refused and decides nothing. | **tested** |
| Approved sites are stored as `{ origin, SHA-256 of the token, time }` in `~/.directorcraft/bridge.json` (file 0600, folder 0700, replaced atomically). The raw token is never stored. `DIRECTORCRAFT_HOME` moves the folder. Up to 10 tokens per site and 50 in all; older ones are dropped first. | **tested** (modes checked on macOS/Linux only) |
| An approved token works only with the Origin it was approved for, and keeps working after a restart. `POST /v1/revoke` removes the caller's own approval (also with `--read-only`); `forget` removes all. | **tested** |
| The approval address (with its nonce) goes to the person (browser, or the terminal / log when no browser can be opened), never into the request log. | **tested** |
| The browser is opened with `execFile` and an argument array, never a shell, and only for an address that matches a strict pattern. On Windows the address is quoted for `cmd /c start`. | **tested** with a fake `execFile`; the real commands are **untested** |

### What an approved site can do

An approved site holds a token that works from its own Origin in a browser on this computer. With it the site can do everything the helper offers (the endpoints below): list your sessions, folders and sub-agents; read the transcript of any of them (the helper hides credential-looking text, not every secret); and, unless the helper runs with `--read-only`, start sessions, send messages (so it can make an agent run commands), stop turns, **approve or deny tool approvals**, move, rename and archive sessions, and create folders. It cannot read your Kiro Crew credential, change settings, or reach anything outside the gateway endpoints listed here. It can only do this while you have a browser open on that site: the token is useless from another website, but anything that can run script on an approved site (an injected script, or the site's owner changing the code) can use it. Approve only sites you trust, and prefer `--read-only` when you only want to watch.

How to take it back:

- one site, from the site itself: `POST /v1/revoke` with its token (the site should offer a Disconnect button);
- every site: `node ~/.directorcraft/crew-bridge.mjs forget`; it takes effect on the running helper at once;
- everything: `node ~/.directorcraft/crew-bridge.mjs uninstall --purge`.

What the helper cannot protect: any program running as you on this computer can read the helper's files, start its own helper, or run `kirocrew` itself. The tokens only keep other web pages and other users out.

## Endpoints

Base `http://127.0.0.1:1337`. JSON in and out. Errors are `{ "error": { "code", "message" } }` with these codes: `unauthorized` 401, `forbidden-origin` 403 (also a bad Host), `bad-request` 400 (413 for a too-large body), `not-found` 404, `gateway-unreachable` 502, `gateway-refused` 502, `gateway-error` 502, `read-only` 403, plus `rate-limited` 429 and `internal` 500. Types are those of the contract.

| Method and path | Body | Answer | Gateway calls |
| --- | --- | --- | --- |
| `GET /v1/hello` | | `{ name: "directorcraft-crew-bridge", version, port, gatewayReachable, kirocrewFound, paired }` | `GET /api/health` only. No token. |
| `POST /v1/pair/start` | `{}` | `{ pairId, code, expiresInSecs: 120 }` | none. No token; needs an allowed Origin. |
| `GET /v1/pair/:id` | | `{ status: "pending" \| "approved" \| "denied" \| "expired", token? }` | none. No token; the Origin must be the one that started it. |
| `GET /approve?pair&n` and `POST /approve` | form | HTML page | none. Not a JSON endpoint; for the person, in the browser. |
| `POST /v1/revoke` | `{}` | `{ revoked: boolean }` | none. Needs the caller's approved token. |
| `GET /v1/status` | | `{ bridge: { version: "1" }, gateway: { url, reachable, version }, verified, readOnly }` | `GET /api/health` (no sign-in needed, `routes/realtime.py:74`) for `reachable`; `GET /api/version` (`core.py:427`) for `version`. `verified` turns true on the first authenticated 2xx and stays true for the life of the process. Cached 2 s. |
| `GET /v1/snapshot` | | `{ seq, at, folders, sessions, subagents, agents }` | `GET /api/chat/slots?crew=all`, `GET /api/chat/folders`, `GET /api/spawn?queued=1`, `GET /api/agents` (agents cached 60 s; sub-agents and agents are best effort, the session list and folders are not). Cached 1 s, one gateway read per second however many browsers poll. |
| `GET /v1/sessions/:id/transcript?after=` | | `{ cursor, lines, pendingApproval }` | `GET /api/chat/slots/{id}?limit=200` (500 with `after`), cached 1 s per session; the pending approval comes from the snapshot's row for that session. |
| `GET /v1/subagents/:id/transcript?after=` | | same shape, `pendingApproval` null | `GET /api/spawn/{id}` |
| `POST /v1/sessions` | `{ title?, folderId?, agent?, prompt? }` | `{ id }` (201) | `POST /api/chat/slots` with `{ no_session_folder: true, title?, folder_id?, agent? }`; with `prompt`, then the message call below. If the message is refused the answer is 502 and `error.id` names the session that was created. |
| `POST /v1/sessions/:id/messages` | `{ text }` | `{ accepted: true }` (202) | `POST /api/chat?ws=1` with `{ slot, message, meta: { sendId } }` |
| `POST /v1/sessions/:id/stop` | `{}` | `{ stopped }` | `POST /api/chat/slots/{id}/stop`; `stopped` is false when the gateway answers `no active turn`, or that it is compacting |
| `POST /v1/sessions/:id/folder` | `{ folderId: string \| null }` | `{ ok: true }` | `PATCH /api/chat/slots/{id}/folder` with `{ folder_id }` (`""` for null) |
| `POST /v1/sessions/:id/title` | `{ title }` | `{ ok: true }` | `PATCH /api/chat/slots/{id}/title` |
| `POST /v1/sessions/:id/approval` | `{ approvalId, decision }` | `{ ok: true }` | native: `POST /api/chat/slots/{id}/approve`; coordinator: `POST /api/approvals/{request}/{approve\|reject_once}?origin=coordinator&slot&instance` |
| `POST /v1/sessions/:id/archive` | `{ confirm: true }` | `{ ok: true }` | `GET /api/chat/slots/{id}/close-preview`, then `DELETE /api/chat/slots/{id}` |
| `POST /v1/folders` | `{ name }` | `{ id }` (201) | `POST /api/chat/folders` |

Static files (only with `--serve`): everything that is not `/v1/*`.

### Choices where the gateway differs from what the contract suggests

- **Create answers 200, not 201, at the gateway.** The bridge answers 201 as the contract says.
- **Sending is `POST /api/chat?ws=1`.** Without `ws=1` the gateway streams the answer as Server-Sent Events and holds the connection for the whole turn (`chat_send.py:1453`, `1941`). With it the gateway answers a small JSON receipt at once (`{ ok, slot, mid }`, or `{ ok, queued }` / `{ ok, steered }` when a turn is already running, `chat_send.py:1931`, `1450`) and the turn runs in the gateway.
- **The new session does not get its own project folder.** `no_session_folder: true` (the dashboard sends it too) stops the gateway from creating a fresh directory on disk when `dashboard.session_folder_root` is set (`slot_create.py:1075`).
- **Archive is the dashboard's close.** `DELETE /api/chat/slots/{id}` saves the history and removes the tab; the dashboard can restore it. When the person closes a conductor, the gateway also closes every session it manages (`slot_lifecycle.py:1348`). The bridge asks `close-preview` first (`conductor_close.py:195`) and answers 400 "would also close N other sessions. Close it in Kiro Crew itself" instead.
- **Stop.** The gateway answers `{ ok: true }` for a stop it carried out and `{ ok: true, info: "no active turn" }` or `{ ok: true, info: "compacting", compacting: true }` when it did nothing (`turn_stop.py:825`, `829`, `897`, `988`, `989`).

## Gateway mapping

`K` is `/Applications/KiroCrew.app/Contents/Resources/backend-dist/kirocrew-backend-arm64/lib/python3.12/site-packages/kiro_crew`. Line numbers are of that installed version; each is also cited next to the code in `scripts/crew-bridge.mjs`.

### Session (from a `GET /api/chat/slots` row, `K/dashboard/slot_projection.py`)

| Contract field | Gateway field (line) | Rule |
| --- | --- | --- |
| `id` | `key` (537) | |
| `title` | `title` (538) | redacted, one line, 200 characters; "Untitled session" when empty |
| `folderId` | `folder_id` (695) | `""` becomes null |
| `agent` | `agent` (539) | `""` becomes null |
| `model` | `model` (545), else `served_model` (565) | |
| `status` | `pending_approval` (644), `running` (599), `unread_failed` (654), `interrupted` (659) | `waiting-approval` if `pending_approval`; else `running` if `running`; else `error` if `unread_failed`; else `stopped` if `interrupted`; else `idle` |
| `activity` | `pending_approval_info.tool` (645), `stopping` (643), `compacting` (623), `admission_queued` (600), `needs_input` (656), newest transcript rows | pending approval: "Waiting for approval: <tool>"; running: "Stopping", "Compacting its context", "Waiting in line to start", else "Running <newest tool call with no result>", else "Working"; idle with an open `ask_question` card: "Waiting for your answer in Kiro Crew"; otherwise null. For up to 8 running sessions the bridge reads the newest 30 rows to find the tool call. |
| `lastActivityAt` | `last_activity_ts` (646), else `last_ts` | converted to ISO 8601 |
| `preview` | `last_message` (670) | redacted, whitespace folded, 280 characters; null when blank |

Honest limits of `status`: `error` is the gateway's `unread_failed` flag, which the gateway clears when a window has seen the row, so a failure can read as `idle` after someone opened it in Kiro Crew. `stopped` is "a turn was cut off and nothing replied" (`interrupted`), not "the owner pressed Stop". A session waiting on an `ask_question` card is `idle` with an activity phrase, because the approval endpoint cannot answer it.

### Folder (`GET /api/chat/folders`, `K/dashboard/chat_folders_records.py`)

`id` (684), `name` (685), `parentId` from `parent_id` (689, `""` is null). `sessionCount` is the number of listed sessions whose `folder_id` is this folder (direct children only; the gateway's own `history_count` counts archived sessions and is not used). Other folder fields (project directory, tags, steering) are dropped.

### Sub-agent (`GET /api/spawn?queued=1`, `K/dashboard/messaging_api/run_views.py`)

| Contract field | Gateway field (line) |
| --- | --- |
| `id` | `id` (461) |
| `parentSessionId` | `parent` (464), matched to a session whose `key`, `dashboard:<key>`, `linked_session_key` or `history_key` equals it (`K/dashboard/chat_utils_slots.py:362`); null when none matches |
| `label` | `task` (462), one line, 120 characters |
| `agent` | `agent` (465) |
| `status` | `queued`/`status: "queued"` (`run_control.py:139`) is `queued`; `done` false is `running`; `stopped` or `outcome: "stopped"` is `cancelled`; `outcome: "completed"` is `completed`; anything else done is `failed` |
| `startedAt` | `started` (466, epoch seconds) |

The list is running and queued first, then newest first, capped at 100 (the gateway also lists finished runs from disk).

### Agent (`GET /api/agents`, `K/dashboard/agent_admin/roster.py:216`, `handlers/agents.py:1693`)

`name`, `description` (null when blank).

### Transcript lines (`GET /api/chat/slots/{id}`, `K/dashboard/chat_api/slot_detail.py:1515-1548`; rows prepared at `chat_utils_display.py:1334`)

A row has `role`, `content`, `cls`, `ts` and `meta`.

| Gateway role | Line `kind` | Notes |
| --- | --- | --- |
| `user` | `user` | |
| `assistant` | `assistant` | |
| `tool`, content `Tool: <title>` | `tool` (`tool`: title, `text`: title and `meta.purpose`) | `state` is `ok` once `meta.output` exists (`tool_results.py:897`), `running` while the session runs and it does not, absent otherwise. When there is output, a second line of kind `tool-result` with id `<id>:result` carries it. The call's `meta.input` stays on the gateway. |
| `tool`, `Approved: <title>` | `approval` | |
| `tool`, `Refused: <title>` | `tool` with state `failed` | |
| `permission` | `approval` | "Waiting for approval: <tool>" or "Approval <decision>: <tool>" from `meta.resolved` |
| `subagent` | `subagent` | |
| `error` | `error` | |
| `system`, `inject`, `nudge`, anything else with text | `status` | |
| `chunk`, `streaming`, `done`, `queued` | no line | see limits |

`id` is the row's `meta.mid` when it has one, else `<ts>|<role>|<hash of the text>`. `text` is redacted and cut to 4,000 characters with an ellipsis. `at` is the row's `ts` in ISO 8601.

**Cursor.** `cursor` is opaque (the row total and the last line id). With `after`, the answer holds the lines after that line; a tool call that was still running at the edge, or whose result has arrived since, is sent again so the browser can update it by id. Without `after`, the last 200 lines. A cursor the bridge did not give out is a 400.

**Sub-agent transcript** (`GET /api/spawn/{id}`, `run_views.py:137-330`): task, the last tool while running, thinking text, the streamed result so far (while running) or the full result, and a final status line. Ids are stable (`<id>:task`, `<id>:tool`, `<id>:thinking`, `<id>:result`, `<id>:status`). The gateway offers no increments, so when anything changed the cursor changes and the whole set is sent again; a client that merges by id shows no duplicates, and `after` equal to the current cursor answers no lines.

### Approvals (`K/dashboard/chat_api/slot_approval.py`, `K/dashboard/handlers/sessions_parts/live_turn.py`)

`pendingApproval.id` is not the gateway's request id. It encodes `[origin, request_id, request_mid or request_instance]` (base64url), so the decide call names the exact request the card showed and a stale card cannot decide a newer one (`slot_approval.py:1219`, `live_turn.py:175`).

- **native** (a tool approval in the session): `POST /api/chat/slots/{id}/approve` with `{ action: "approved" | "rejected_once", origin: "native", request_id, request_mid, response_id }`. This is the body the Kiro Crew dashboard sends itself (its bundle, `first-load-shared-*.js`, `decideApproval`). Deny is `rejected_once`: it refuses this one request and grants nothing.
- **coordinator** (a sub-agent spawn gate, or a tool prompt raised inside a sub-agent): `POST /api/approvals/{request_id}/{approve|reject_once}?origin=coordinator&slot=<session>&instance=<instance>` with `{ response_id }`.
- `response_id` is random per call, so a retried click replays its outcome instead of deciding twice (`slot_approval.py:1188`).
- The bridge never sends `trust`, `trust_command`, `trust_base` or `yolo`.

## What is tested and what is not

**Tested** (the v1 mapping and API with a fake gateway, then the v2 pairing and install code with fakes; run `npx vitest run scripts/crew-bridge.test.mjs`):

- every mapping above, from gateway-shaped fixtures, including status precedence, activity phrases, sub-agent parent matching, tool and result lines, cursors and the running-tool resend;
- authentication, origin, Host, CORS and preflight, rate limits, body limit, validation errors;
- sign-in: argument array, link exchange, cookie reuse, one re-mint on 401, refusal without looping, concurrent 401s sharing one re-mint, the `--token-stdin` single use, a missing or refused `kirocrew`, an unreachable gateway;
- the snapshot cache (one gateway read per second, one under concurrency), `seq` rising only on change;
- every command's gateway request body, `--read-only`, send-to-unknown-session refusal, archive refusal, secrets staying out of responses and logs;
- `--serve`: content types, fallback, traversal, dotfiles, symlink escape, methods;
- the real server wrapper: loopback bind, token, `EADDRINUSE`, and one pairing over a real loopback socket (start, form post, token, API call);
- v2: default port 1337 and the three default origins, `hello`, the whole pairing flow (happy path, wrong or missing Origin, replayed token fetch, expiry, Deny, CSRF on `/approve`, 3-pending limit, rate limit), grants stored as hashes and surviving a restart with a temporary `DIRECTORCRAFT_HOME`, revoke, `forget`, the order in which `kirocrew` is looked for, the opener's argument arrays;
- v2 install: the launchd plist, systemd unit and `schtasks` arguments as text; the install, uninstall and status steps for macOS, Linux and Windows against a fake command runner and a fake file system; refusal as root, the Node 18 check, idempotence, `--no-open`, a port held by something else.

**Not tested, and why it matters**

- **No real launchd, systemd or Task Scheduler.** The service files are text that was reviewed, not loaded. The `launchctl bootstrap` / `kickstart` sequence, `systemctl --user` on a machine without a user session bus, `schtasks /SC ONLOGON` without admin, and the Startup-folder fallback have never run. A launchd agent or systemd user service may also not have the display or desktop session variables a browser launch needs, so the approval window may not open from the background service; the address is then in `~/.directorcraft/bridge.log`.
- **No real browser.** The approval page has not been rendered or clicked in a real browser, and a real browser's `Origin` and `Sec-Fetch-Site` on that form post (Safari in particular) have not been observed. Whether Chrome's Local Network Access prompt, the site's CSP and `upgrade-insecure-requests` let `https://directorcraft.tech` reach `http://127.0.0.1:1337` is unverified (not part of this change).
- `kirocrew token` from inside a launchd or systemd service (a different environment from your terminal) has not been tried.
- The Windows commands (`cmd /c start`, `schtasks`) and Windows file permissions have only been checked as argument lists.
- Nothing has run against a real Kiro Crew. The fake gateway encodes what the installed source says; if the source and the running gateway differ, the fake agrees with the source, not with reality.
- The sign-in exchange (step 2 above) is the least certain piece: it relies on a `?token=` link being accepted on `GET /api/version` and a `mc_token_<port>` cookie coming back. The code is read from `token_auth.py`; no one has watched it happen.
- `kirocrew token` output parsing is built from the printing code (`cli_server_requests.py:285`), not from real output.
- A real session list can hold hundreds of rows with large `last_message` strings; the bridge was only tested with a handful.
- The Kiro Crew version behind a future update may rename a field. A field that is missing degrades to null, an empty list or "Working"; none of it throws.
- The browser half (`packages/domain-crew/src/live/`) is built in parallel and was not run against this bridge.

## Known limits

- **No in-progress assistant text.** The gateway keeps the text of a reply that is still being written in a transient `streaming` row. The contract has no way to retire a line when the turn ends, so the bridge leaves it out; an assistant line appears when the gateway commits it. Tool calls, approvals and status appear as they happen.
- **Polling only.** No server-sent events. Fresh data is at most about one second old plus the browser's poll interval.
- **`status: "error"`** is the gateway's unread-failure flag (see above).
- **Folder counts** are direct children only.
- **Reads of large transcripts** are capped at 32 MB per gateway answer and the newest 500 rows.
- **Subagent history** is what the gateway keeps on disk and lists (it bounds the list itself); the bridge shows at most 100.
- **Shortcut:** one gateway session per bridge. Two browser tabs share it; a second owner on another computer is not a use case.
