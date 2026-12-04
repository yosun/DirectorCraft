# CrewCraft Live audit (report only)

Date: 2026-12-03. Scope: helper `scripts/crew-bridge.mjs` (HEAD copy, sha256 58c80b41…6a90b), Connect panel in `packages/domain-crew/src/live`, site delivery (CSP, `/crew-bridge.mjs`). No source edited. Evidence scripts: `.tmp/ca/probe.mjs`, `.tmp/ca/t.mjs`.

## Checks run (this session)
- `npx vitest run scripts/crew-bridge.test.mjs packages/domain-crew/src/live`: 6 files, 153 tests passed.
- Live `https://directorcraft.tech/crew-bridge.mjs` sha256 equals the HEAD file and the published `.sha256`.
- Live CSP `connect-src` adds only `http://127.0.0.1:1337 http://localhost:1337` for the helper (plus fal hosts).
- Adversarial probes against the in-process handler (no server started): origin allow-list, `null` origin, DNS-rebinding Host, missing token, cross-site approval POST, wrong content type, wrong nonce, path traversal under `--serve` (encoded `..`, dotfiles, NUL), pair-start rate limit, auth-failure lockout. All refused as intended.

## Findings
| # | Sev | Finding |
|---|-----|---------|
| 1 | Medium | `https://www.directorcraft.tech` serves the same app as the apex (identical HTML hash) but the helper allows only `https://directorcraft.tech`. From www, `hello` returns 403 `forbidden-origin`, so pairing is impossible. The panel's advice (`--origin …`) cannot be followed by someone who used the background install. Fix: add the www origin to `DEFAULT_ORIGINS` (and its CSP is already the same), or redirect www to the apex. |
| 2 | Medium | The install one-liner runs `mkdir -p ~/.directorcraft` first, creating the folder 0755. The helper only sets 0700 on a folder it created itself. In service mode it prints its master access link (`#kc-bridge=<token>`) to `bridge.log` on every start. That master token is accepted with no Origin header (probe: 502 gateway-down, not 401). Another local user could read the log and drive the owner's Kiro Crew (send messages to agents, approve tools). Fix: always `chmod 0700` the folder and `0600` the logs, and do not print the master token when started as a service. |
| 3 | Low | Dev origins `http://localhost:5173` and `http://127.0.0.1:5173` are allowed in the production service. Any other app on port 5173 on the machine can start a pairing (the person still has to press Allow and match the code). Fix: allow them only when `--origin` is given. |
| 4 | Low | `/v1/pair/start` opens a browser window per request, capped at 10 per minute across all origins. A page on an allowed origin can spam windows and lock the real site out for a minute. |
| 5 | Low | The published `.sha256` is never checked by the install command (`curl … -o … && node …`). Trust rests on TLS to the site alone. |
| 6 | Low | The approval nonce is in the URL passed to `open` / `xdg-open`, visible in the process list to other local users for the 2 minute window (single use, needs the Allow click). |
| 7 | Info | The grant key sits in `localStorage` for `directorcraft.tech`, shared by every vertical on that origin. `script-src 'self'` limits XSS, but any XSS there would be local code execution through an agent. |

## Not run / unverified
- The helper has never run against a real Kiro Crew gateway: `kirocrew token` link exchange, cookie name, endpoints are shaped from source and fakes only.
- Real launchd / systemd / Task Scheduler install, the approval window opening, and uninstall.
- Chrome's Local Network Access prompt in a normal Chrome, Firefox, Safari (Safari may block http loopback from https).
- Live-site browser run of the Connect panel in this audit (the earlier deploy check passed 24/24; not repeated).
- Full e2e suite, axe, viewport matrix for the Live screen.
- Working-tree changes by other agents (Film, host render) are out of scope.
