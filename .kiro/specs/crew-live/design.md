# Design: CrewCraft Live

## Endpoints of the helper

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/hello` | origin allowlist | `{ name, version, port, gatewayReachable, kirocrewFound, paired }`. Lets the site tell "not running" from "running but not paired" from "paired". |
| `POST /v1/pair/start` | origin allowlist | Creates a pending pairing bound to the calling origin and returns `{ pairId, code, expiresInSecs: 120 }`. Opens the approval page in the default browser unless started with `--no-open`. |
| `GET /v1/pair/:pairId` | origin must equal the pairing's | `pending`, `approved`, `denied` or `expired`. The token appears once, then the pairing is consumed. |
| `GET /approve` | none, loopback | Plain HTML, no external assets: names the origin, shows the 4-digit code and what the site will be able to do, with Allow and Deny. |
| `POST /v1/revoke` | Bearer | Revokes the caller's own grant. |
| every other `/v1/*` | Bearer | Sessions, folders, transcripts and actions. |

The one-off `--pairing-token` and URL-fragment flow from the first contract stays for development.

## States of the Connect panel

1. Looking for the helper. 2. Helper not found: install command, Copy button, OS switch, two sentences on what it does, "Waiting for the helper...". 3. Found, not paired: automatic `POST /v1/pair/start`, the code to compare, an "open the approval window again" link, denied and expired states with Try again. 4. Paired: token kept in `localStorage['dc:crew-bridge']`, "Live Kiro Crew: connected", silent reconnect on later visits. 5. Helper up but gateway unreachable, CLI missing or token refused: the helper's own plain-words message with the fix. 6. Browser blocks local access: detected as a failed `/v1/hello` after the helper was seen, or a thrown `TypeError`.

## Why a local helper

A public HTTPS page may not call a person's machine without a deliberate permission. The page therefore talks to a loopback address the person's browser lets it reach once (Local Network Access), and the helper holds the only credentialed path to the gateway, using the person's own Kiro Crew login. Nothing leaves the machine.

## Pieces

`scripts/crew-bridge.mjs` (helper, no dependencies), `scripts/crew-bridge.test.mjs`, `packages/domain-crew/src` (Live backend, connect panel, session and folder entities, terminal merge by id), `infra/hosting.config.json` (`securityHeaders.crewBridge`), the build step that publishes the helper and its checksum.
