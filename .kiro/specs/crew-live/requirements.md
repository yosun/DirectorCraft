# Requirements: CrewCraft Live, a web app that drives the owner's Kiro Crew

Provenance: adapted on 2026-12-03 from the two binding contracts the Crew Live streams were briefed with (local `.crew/crew-live-contract.md`, amended by `.crew/crew-live-contract-v2.md`) and `docs/crew-live-mode.md`. Owner decision, 2026-12-03: CrewCraft stays a web app at `https://directorcraft.tech`. The person installs one small helper once, and after that opening the site just works. No cloning, no pnpm, no copying tokens. "Very user friendly and ideally automated."

Shape:

```
https://directorcraft.tech (CrewCraft) --fetch http://127.0.0.1:1337 (Local Network Access permission, once)--> helper (scripts/crew-bridge.mjs, background service) --> Kiro Crew gateway
```

## Glossary

- **Helper** (the person-facing word) or **bridge** (the code word): one dependency-free Node script. Person-facing text never says "bridge", "CORS" or "token".
- **Grant**: permission for one browser origin, stored on the machine as a SHA-256 of its token.
- **Pairing**: the one-off approval of an origin, confirmed on the machine with a 4-digit code.

## Requirements

### R1. Show and drive the real Kiro Crew

1. THE SYSTEM SHALL show every Kiro Crew session as a unit, with folders, sub-agents and the live transcript of any session.
2. THE SYSTEM SHALL support the main actions: start a session, send a message, stop a turn, answer a tool approval, file, rename, close.
3. Every action SHALL go through the one core dispatcher and carry a source label.

### R2. Install once, then it just works

1. THE SYSTEM SHALL publish the helper at `https://directorcraft.tech/crew-bridge.mjs` with a `.sha256` file, built from `scripts/crew-bridge.mjs` at build time (a copy step, never a committed duplicate).
2. THE SYSTEM SHALL show an OS-specific one-line install command with a Copy button.
3. WHEN `install` runs, THE HELPER SHALL check for Node 18 or newer, refuse to run as root, copy itself to a stable place, write a per-user background service (macOS launchd agent, Linux `systemd --user` unit, Windows Task Scheduler entry or a Startup-folder entry), start it and wait until it answers.
4. THE HELPER SHALL also offer `uninstall` (with `--purge` for grants), `status`, `run` and `forget`.
5. THE HELPER SHALL find the Kiro Crew CLI on `PATH`, in `~/.kiro/crew/kirocrew-bin/`, in the macOS app bundle or in `~/.local/bin`, and say plainly when none is found.

### R3. Local, narrow, authenticated

1. THE HELPER SHALL listen on `127.0.0.1:1337` only, refuse to start if the port is taken and never pick another.
2. THE HELPER SHALL allow only an exact origin list (`https://directorcraft.tech`, `http://localhost:5173`, `http://127.0.0.1:5173`, repeatable `--origin`) and never `*`. It SHALL answer the Local Network Access preflight with `Access-Control-Allow-Private-Network: true`.
3. WHEN an origin is not on the list, THE HELPER SHALL answer 403 `forbidden-origin` on the unauthenticated endpoints.
4. THE HELPER SHALL pair an origin through an approval page it serves itself, with no external assets. The page SHALL say in plain words what the site will be able to do. The site and the page SHALL show the same 4-digit code. A pairing SHALL expire after 120 s.
5. THE HELPER SHALL store only the SHA-256 of each grant token, in `~/.directorcraft/bridge.json` (file mode 0600, directory 0700). The raw token SHALL appear exactly once, to the calling origin, and then the pairing is consumed.
6. THE HELPER SHALL open the default browser through `execFile` with an argument array, never a shell.
7. THE HELPER SHALL let a person revoke their own grant (`POST /v1/revoke`) and remove all grants (`forget`).

### R4. A guided, automatic connect panel

1. WHEN the person enters Live mode, THE SYSTEM SHALL probe `GET /v1/hello` (1.5 s timeout) and keep polling every 3 s while the panel is open and not connected.
2. THE SYSTEM SHALL tell apart: helper not found, found but not paired, paired, helper up but Kiro Crew unreachable or CLI not found, and a browser that blocked local access. Each state SHALL have one obvious primary action in plain words.
3. WHEN a grant exists, THE SYSTEM SHALL reconnect silently on later visits.
4. WHEN the browser blocks local network access, THE SYSTEM SHALL say so and say how to allow it.

### R5. Hosting

1. THE SYSTEM SHALL add `http://127.0.0.1:1337` and `http://localhost:1337` to `connect-src` only when `securityHeaders.crewBridge` is true in `infra/hosting.config.json`. Nothing else in the CSP changes.
2. THE SYSTEM SHALL serve the helper as `text/javascript; charset=utf-8` with `Cache-Control: no-cache`, and the deploy validation SHALL accept the loopback literal.

### R6. Honest status

1. THE SYSTEM SHALL show "Live Kiro Crew: not verified" until a real gateway has returned an identifiable result. `kirocrew token` is refused inside an agent sandbox, so this build tested only against a fake gateway shaped from the installed Kiro Crew source.
2. The label "Live Kiro" SHALL NOT be shown for a result from a fake backend.
3. The installer (launchd, systemd, Task Scheduler) and the approval window have been checked as text and against fakes only.
