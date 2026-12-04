# CrewCraft Live v2: web-app delivery (2026-12-03). Amends `.crew/crew-live-contract.md`; everything not changed here still holds.

Owner decision: CrewCraft stays a WEB APP (https://directorcraft.tech). The end-user installs one small helper (the bridge) once, and after that opening the site just works. No cloning, no pnpm, no copying tokens. "Very user friendly and ideally automated."

```
https://directorcraft.tech (CrewCraft)  --fetch http://127.0.0.1:1337 (LNA permission, once)-->  helper (crew-bridge.mjs, background service)  --> Kiro Crew gateway
```

## 1. Port
Default port is **1337** on 127.0.0.1 (was 8789). `--port` still overrides; the bridge still refuses to start if the port is taken (never picks another). Browser default `http://127.0.0.1:1337`. The Connect panel has an "Advanced: address" field for a different port. The shipped literal in the bundle becomes `http://127.0.0.1:1337`.

## 2. Origins
Default allowlist: `https://directorcraft.tech`, `http://localhost:5173`, `http://127.0.0.1:5173`. Repeatable `--origin`. `Access-Control-Allow-Private-Network: true` and the Local Network Access preflight must be answered. Never `*`.

## 3. New unauthenticated endpoints (Origin must be on the allowlist; otherwise 403 `forbidden-origin`)
- `GET /v1/hello` -> `{ name: "directorcraft-crew-bridge", version: string, port: number, gatewayReachable: boolean, kirocrewFound: boolean, paired: boolean }`. `paired` = the calling Origin already holds a valid grant. Lets the site tell "helper not running" from "running but not paired" from "paired".
- `POST /v1/pair/start` body `{}` -> `{ pairId: string, code: string /* 4 digits */, expiresInSecs: 120 }`. The bridge creates a pending pairing bound to the calling Origin and, unless started with `--no-open`, opens the default browser on `http://127.0.0.1:1337/approve?pair=<pairId>&n=<nonce>` (macOS `open`, Linux `xdg-open`, Windows `cmd /c start`, via execFile with an argument array). Max 3 pending pairs; a 4th start replaces the oldest.
- `GET /v1/pair/:pairId` -> `{ status: "pending" | "approved" | "denied" | "expired", token?: string }`. `token` appears exactly once, only to a caller whose Origin equals the pending pair's Origin, then the pair is consumed.
- The approve page (`GET /approve`, served by the bridge, no external assets, plain HTML) says in plain words: "<origin> wants to connect to your Kiro Crew on this computer. It will be able to list your sessions and folders, read their activity, and send messages, move, stop, approve tools and archive on your behalf." It shows the 4-digit code (the site shows the same code, so the person can tell it is the request they just made) with Allow and Deny buttons. Allow/Deny is `POST /approve` (same-origin only, nonce required, `Origin` header must equal the bridge's own origin, `SameSite`/CSRF safe). With `--read-only` the page says the helper is read-only.
- Grants persist: the bridge stores, per approved Origin, the SHA-256 of the token in `~/.directorcraft/bridge.json` (mode 0600, directory 0700; XDG/Windows equivalents). The raw token is never stored by the bridge. A stored token keeps working across restarts. `POST /v1/revoke` (Bearer) revokes the caller's own grant. `node crew-bridge.mjs forget` removes all grants.
- Existing `Authorization: Bearer <token>` authentication is unchanged for every `/v1/*` endpoint except those above. The one-off `--pairing-token`/fragment flow from v1 stays for dev use.

## 4. Install and run (what the site tells the person)
The bridge file is one dependency-free script, published by the site itself at `https://directorcraft.tech/crew-bridge.mjs` (plus `/crew-bridge.mjs.sha256`). The Connect panel shows an OS-specific one-liner with a Copy button:
- macOS / Linux: `curl -fsSL https://directorcraft.tech/crew-bridge.mjs -o ~/.directorcraft/crew-bridge.mjs && node ~/.directorcraft/crew-bridge.mjs install`
- Windows (PowerShell): `iwr https://directorcraft.tech/crew-bridge.mjs -OutFile $HOME\.directorcraft\crew-bridge.mjs; node $HOME\.directorcraft\crew-bridge.mjs install`
(The `~/.directorcraft` directory is created by the command: `mkdir -p` first.)

Subcommands of the script (no flags needed for the normal case):
- `install`: copies itself to the stable location, writes a per-user background service (macOS launchd agent `tech.directorcraft.crew-bridge` in `~/Library/LaunchAgents`, Linux `systemd --user` unit; on Windows prints the one extra command to add a Startup entry, or creates a Task Scheduler entry for the user if `schtasks` works without admin), starts it, waits until `GET /v1/hello` answers, then prints "Ready. Open https://directorcraft.tech and pick Kiro Crew (live)." and opens that page (`?domain=crew`) unless `--no-open`. Refuses to run as root. Idempotent (re-running updates the file and restarts the service).
- `uninstall`: stops and removes the service and the copied script; `--purge` also removes `~/.directorcraft/bridge.json`.
- `status`: prints whether the service runs, the port, the gateway reachability and the number of grants.
- `run` (default when no subcommand): foreground, as today.
- Finds the Kiro Crew CLI: `kirocrew` on PATH, else `~/.kiro/crew/kirocrew-bin/kirocrew`, else inside `/Applications/KiroCrew.app/Contents/Resources/backend-dist/*/bin/kirocrew` (macOS), `~/.local/bin/kirocrew`. Plain-words error if none is found (`kirocrewFound: false` in hello). The bridge needs Node 18+; `install` checks `process.versions.node` and says so plainly.

## 5. Browser side (the Connect panel is a guided, automatic flow)
States, each with one obvious primary action and plain words (X3/X4), no jargon (no "bridge", "CORS", "token" in the person-facing text; say "helper"):
1. **Looking for the helper**: on entering Live mode (and on page load when a grant exists) probe `GET /v1/hello` (timeout 1.5 s). Poll every 3 s while the Connect panel is open and not connected.
2. **Helper not found**: show "Install the CrewCraft helper (one command, about 10 seconds)" with the OS-detected one-liner, a Copy button, an "I use macOS / Linux / Windows" switch, what it does in two sentences (runs on this computer, reads your Kiro Crew through your own login, nothing leaves your machine), and "Waiting for the helper…" that flips automatically when `/v1/hello` answers. Also say what to do if the browser blocks the request (see 6).
3. **Helper found, not paired**: automatic `POST /v1/pair/start`, then "A window opened on this computer asking you to allow directorcraft.tech. Check that the code matches: 4821." with Allow happening there. Poll `GET /v1/pair/:id` every 1 s; a "Open the approval window again" link; denied/expired states with a Try again button.
4. **Paired**: store the token in `localStorage` key `dc:crew-bridge` (was sessionStorage; the dev-fragment flow still works and now also writes here), connect, show "Live Kiro Crew: connected (gateway X)". On every later visit, auto-connect silently in Live mode.
5. **Helper up but Kiro Crew not reachable / CLI not found / token refused**: show the bridge's own plain-words message with the fix.
6. **Browser blocks local access** (Chrome 142+ shows a "look for and connect to any device on your local network" style permission prompt for a public site calling 127.0.0.1; Safari and some browsers may block it outright). Detect a failed `/v1/hello` while the helper was previously seen or the fetch throws a TypeError, and show: "Your browser may be asking, or may have blocked, this site from talking to the helper on your computer. Allow it in the prompt or in site settings (Local network access), then press Retry." plus a note that Chrome, Edge and Firefox are expected to work and Safari is untested. Do not claim any browser works unless it was run.
Existing Live-mode behaviour, labels (status honesty), commands, map and terminals are unchanged.

## 6. Site delivery (infra)
- CSP: a new `securityHeaders.crewBridge` boolean in `infra/hosting.config.json`, same pattern as `accounts` and `falImages` (default false in the file until the owner deploys; the deploy that ships this build sets it true). When true, `connect-src` additionally lists exactly `http://127.0.0.1:1337` and `http://localhost:1337`. Nothing else changes. `upgrade-insecure-requests` is in the current policy: it MUST be verified in a real browser over HTTPS that it does not rewrite the loopback request to https (if it does, the policy needs another approach and the owner is told).
- `https://directorcraft.tech/crew-bridge.mjs` and `crew-bridge.mjs.sha256` are produced at build time from `scripts/crew-bridge.mjs` (a copy step, never a committed duplicate), served with `Content-Type: text/javascript; charset=utf-8` and `Cache-Control: no-cache`, and are covered by the deploy's content validation (the bundle scanner must accept the loopback literal and the file's own URLs).
