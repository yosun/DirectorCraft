# done: crew-bridge v2 (helper pairing, background install, port 1337)

Commit: `feat(crew): helper pairing, background install and port 1337` (see `git log -1 -- scripts/crew-bridge.mjs`).
Contract: `.crew/crew-live-contract-v2.md` (amends `.crew/crew-live-contract.md`).

**Nothing ran against a real Kiro Crew gateway, a real launchd / systemd / Task Scheduler, or a real browser.** Nothing was installed on this machine: no file under `~/Library/LaunchAgents`, no `~/.directorcraft`, no listener outside the tests (they use ephemeral ports or call `handle()` directly; tests that write grants use a temp `DIRECTORCRAFT_HOME` under `.tmp/`).

## Files (mine only)

- `<repo>/scripts/crew-bridge.mjs`
- `<repo>/scripts/crew-bridge.test.mjs`
- `<repo>/docs/crew-live-mode.md`
- `<repo>/.crew/done-crew-bridge-v2.md` (this file)
- `package.json` is unchanged: `crew:bridge` is `node scripts/crew-bridge.mjs`, and `run` is the default subcommand.

## What was built

- Port default **1337** (`--port` still strict, no fallback). The old port literal appears nowhere in the script or its test (a test greps the script).
- Origin defaults: `https://directorcraft.tech`, `http://localhost:5173`, `http://127.0.0.1:5173`. `--origin` replaces them. PNA preflight answered. Never `*`.
- Endpoints (all new ones need an allowed `Origin`, no token):
  - `GET /v1/hello` -> `{ name: "directorcraft-crew-bridge", version: "2.0.0", port, gatewayReachable, kirocrewFound, paired }`. Never starts `kirocrew token`.
  - `POST /v1/pair/start` -> `{ pairId, code (4 digits), expiresInSecs: 120 }`; opens `http://127.0.0.1:<port>/approve?pair=&n=` through the injectable opener (`execFile`, argument array; `--no-open` prints the address instead). Max 3 pending (4th replaces oldest), 10 starts per minute.
  - `GET /v1/pair/:id` -> `{ status, token? }`; token once, same Origin only (other Origin: 404; replay: `expired`).
  - `GET /approve`, `POST /approve`: plain HTML, CSP `default-src 'none'`, `X-Frame-Options: DENY`; POST needs own-address Origin, form content type, `Sec-Fetch-Site: same-origin` when sent, and the nonce.
  - `POST /v1/revoke` (Bearer) -> `{ revoked }`; works with `--read-only`.
  - Bearer auth now accepts the dev token or an approved token bound to its Origin.
- Grants: SHA-256 of the token in `~/.directorcraft/bridge.json` (0600 file, 0700 dir, atomic replace, `DIRECTORCRAFT_HOME` honoured). The file is re-read on each approved-token request, so `forget` takes effect on a running helper at once.
- Subcommands: `install`, `uninstall [--purge]`, `status`, `forget`, `run` (default). Install: Node >= 18 check, refuses root, copies itself, writes launchd plist / systemd --user unit / schtasks entry (Startup-folder fallback), starts, waits for hello, prints `Ready. Open https://directorcraft.tech and pick Kiro Crew (live).`, opens `https://directorcraft.tech/?domain=crew` unless `--no-open`. Idempotent. All commands and files go through an injectable deps object (`realDeps()`).
- `kirocrew` discovery (`discoverKirocrew`): PATH, `~/.kiro/crew/kirocrew-bin/kirocrew`, macOS app `backend-dist/*/bin/kirocrew`, `~/.local/bin/kirocrew`. Plain-words message when none is found.
- Docs: `docs/crew-live-mode.md` has the new default port, per-OS install one-liners, pairing flow, security model, "what an approved site can do", how to revoke, and the not-tested list. The "nothing ran against a real gateway / launchd / systemd" status is kept.

## Checks (run by me, this session)

```
cd <repo>
export TMPDIR=$PWD/.tmp
node --check scripts/crew-bridge.mjs                      # ok
npx vitest run scripts/crew-bridge.test.mjs               # 104 passed, 0 failed (was 66; 38 new, 2 of the old ones edited for the new defaults)
pnpm -s typecheck                                         # exit 0, "import rules ok"
```

The two edited old tests: the default-origins test and the "deployed origin only with --origin" test (the site is now allowed by default). Not run: the rest of the `scripts` vitest project, `pnpm test`, e2e.

## Contract conflicts and choices (the conductor decides)

1. **`hello.paired` needs a token.** The contract says "the calling Origin already holds a valid grant" but a hello without credentials cannot prove that. The bridge answers `paired: true` only when the request carries `Authorization: Bearer <token>` that is valid for its Origin (a fresh browser profile on the same site would otherwise look paired). The browser should send its stored token on hello.
2. **Versions.** `hello.version` is `2.0.0`; `/v1/status` still says `bridge.version: "1"` (contract v1).
3. **One-liners need `mkdir`.** `curl -o ~/.directorcraft/...` does not create the folder. The docs' one-liners start with `mkdir -p` (contract section 4 mentions this in a parenthesis; the site's copy button text must include it). PowerShell: `mkdir ... -Force;`.
4. **Pair endpoint answers.** A foreign Origin or unknown id is 404 `not-found`; a missing `Origin` is 403 `forbidden-origin`; a consumed token or replacement answers `{status:"expired"}`.
5. **Several approvals per site.** Up to 10 tokens per Origin (two browsers on the same site must not revoke each other), 50 in all. `POST /v1/revoke` removes only the caller's own token. Response shape `{ revoked: boolean }` is mine; the contract gave none.
6. **Storage path.** Contract says "XDG/Windows equivalents"; I used `~/.directorcraft` (via `os.homedir()`) on every OS, plus `DIRECTORCRAFT_HOME`. Windows file modes are not enforced.
7. **Approval address with `--no-open` or a failed opener** is printed to stdout (terminal, or the service log in `~/.directorcraft/`). It contains the one-time nonce (valid 120 s). It is never in the request log.
8. **Windows open command.** `cmd /d /s /c start "" "<url>"` with `windowsVerbatimArguments`, so the `&` in the URL is quoted; the URL is checked against a strict character pattern first. The contract's `cmd /c start` was otherwise followed.
9. **Foreground `run` links.** `readyLinks()` now include `https://directorcraft.tech/?domain=crew#kc-bridge=<dev token>` (the origin list changed); the v1 fragment flow still works for dev.
10. **`install` rejects `--serve` and `--token-stdin`** (they only make sense in the foreground).
11. **Not mine, needs the owner's infra worker:** `infra/deploy/validate-site.mjs` and `validate-site.test.mjs` still contain the old port literal in the loopback-literal check (`crewBridge` regex). They must accept `http://127.0.0.1:1337` (and `http://localhost:1337`) for the site build, and the build must copy `scripts/crew-bridge.mjs` to `crew-bridge.mjs` and `.sha256`. Also `.crew/crew-live-contract.md`, `.crew/done-crew-bridge.md` and `.crew/done-crew-live.md` still say the old port (historical; the v2 contract supersedes).

## Not tested / not checked

- Real launchd (`bootstrap`, `kickstart`, `load -w` fallback), real `systemctl --user` (no session bus, linger), real `schtasks /SC ONLOGON` without admin and the Startup-folder fallback, real `open` / `xdg-open` / `cmd start`. Service files were checked as text only. A background service may lack the desktop variables a browser launch needs (Linux especially); the address is then in the log.
- `kirocrew token` from inside a launchd or systemd service environment.
- The approval page in a real browser: layout, and the `Origin` / `Sec-Fetch-Site` a real browser sends with the form (Safari untested).
- Chrome's Local Network Access prompt, the site's CSP (`securityHeaders.crewBridge`) and `upgrade-insecure-requests` against `http://127.0.0.1:1337`.
- Browser side of v2 (Connect panel states, `localStorage` token, hello polling) is not part of this item.
- Unix file modes were asserted on macOS only; Windows modes are not enforced.
- Everything the v1 done file lists as untested still holds (real gateway sign-in exchange, real row shapes).

## Risk

The security-relevant new code is the approval page's CSRF checks and the Origin-bound tokens; they are covered by tests, not by an independent review. An approved site can approve tool prompts in Kiro Crew and send messages that make agents run commands; the docs say so in plain words.
