---
inclusion: fileMatch
fileMatchPattern: "scripts/crew-bridge*.mjs"
---

# Crew helper rules (loaded when you open `scripts/crew-bridge.mjs`)

Spec: `.kiro/specs/crew-live/`. Design: `docs/crew-live-mode.md`. The helper runs on a person's own machine and holds the only credentialed path to their Kiro Crew gateway, so it is a security boundary.

- One dependency-free file. It imports nothing from the TypeScript sources and needs Node 18 or newer.
- Listen on `127.0.0.1` only, default port 1337. Refuse to start if the port is taken. Never pick another port.
- Allow exact origins only. Never answer `*`. Answer the Local Network Access preflight with `Access-Control-Allow-Private-Network: true`.
- Store only the SHA-256 of a grant token, in `~/.directorcraft/bridge.json` with file mode 0600 and directory mode 0700. The raw token is shown once to the calling origin.
- Start child processes and open the browser with `execFile` and an argument array, never through a shell.
- Refuse to install as root. Check the Node version and say so plainly.
- Person-facing text is plain words: "helper", never "bridge", "CORS" or "token".
- Never say "Live Kiro" for a result that did not come from a real gateway. The installer and the approval window have only been tested against fakes, so say that in docs and the final report.
- Run: `node --test scripts/crew-bridge.test.mjs` (or `npx vitest run scripts/crew-bridge.test.mjs` if the root config picks it up).
