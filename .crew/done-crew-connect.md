# done: CrewCraft guided automatic connect to the helper (browser side, contract v2 section 5)

Commit: `feat(crew): guided automatic connect to the helper` (see `git log -1 -- packages/domain-crew/src/live/flow.ts`).
Contract: `.crew/crew-live-contract-v2.md`. **Nothing here ran in a browser other than Playwright Chromium, against a real Kiro Crew gateway, or against an installed helper service.** The e2e uses a FAKE helper; the unit interop test uses the REAL `scripts/crew-bridge.mjs` handler with a FAKE gateway.

## Files (mine only)
- `<repo>/packages/domain-crew/src/live/flow.ts` (new): the connect state machine, install one-liners, OS detection, plain-words copy.
- `.../live/ConnectPanel.tsx` (rewritten), `.../live/LiveBar.tsx` (starts the flow in Live mode; the `#kc-bridge=` fragment still switches to Live and connects), `.../live/store.ts` (key in `localStorage` `dc:crew-bridge`, saved address `dc:crew-bridge-url`, a refused key is forgotten and the client dropped), `.../live/client.ts` (`createHelperClient`: hello, pairStart, pairPoll; `revoke`; port 1337; wording "helper"), `.../live/protocol.ts` (zod: Hello, PairStart, PairPoll), `.../live/testkit.ts` (fake: hello, pair start/poll, approve/deny/expire hooks, revoke, grants, `helperUp`/`hang`/`kirocrewFound`), `<repo>/packages/domain-crew/src/crew.css`.
- Tests: `.../live/connect.test.ts` (new, 20), `.../live/bridge.pairing.interop.test.ts` (new, 2, real helper handler), `dom.test.ts` and `bridge.interop.test.ts` (port 1337, localStorage).
- `<repo>/e2e/task-crew-live.spec.ts` (fake helper gained hello, pairing, an approval page, revoke; 9 tests). Config unchanged.
- Screenshots: `<repo>/.crew/screenshots/crew-connect-01-install.png`, `crew-connect-02-pairing.png` (1280x720; both looked at).

## States implemented
looking (hello, 1.5 s timeout, repeated every 3 s) -> not-found (OS one-liner, "I use macOS / Linux / Windows", Copy, "Waiting for the helper…", flips by itself) | blocked (hello hung or the page's policy refused, or the helper was seen before and now fails: honest copy, Retry, "Chrome, Edge and Firefox are expected to work; Safari is untested", install command under a disclosure) | problem (Kiro Crew not found on the computer, wrong or older helper on the address, page address not allowed, anything else with the helper's own words) -> pairing (automatic `pair/start`, code shown, poll every 1 s, "Open the approval window again") -> connected | denied | expired (helper says so, helper forgot the request, or 2 min + 5 s passed) with Try again -> idle after Disconnect (revokes the grant, forgets the key, stays quiet). Silent reconnect with a kept key; Advanced section: helper address ("Look here") and an access key for a hand-started helper.
Steering note applied: hello carries the stored key; `paired:false` (or a 401) clears the key and goes to pairing; one-liners start with `mkdir`/`New-Item`.
Status honesty: label stays "Live Kiro: not verified" through every step, including after connecting, until `/v1/status` says `verified` (unit tests, and the real-helper test shows `verified:false` until its first authenticated Kiro Crew read).

## Checks (run by me, in the shared tree)
- `pnpm -s typecheck`: exit 0.
- `npx vitest run packages/domain-crew`: 15 files, 140 tests pass (was 13 / 116).
- `e2e/task-crew-live.spec.ts` on private port 4017 (config `e2e/task-crew-live.playwright.config.ts`): 9 tests; 27/27 on `--repeat-each=3`, no flake seen (0/27). Includes axe (serious/critical = 0) for install step with Advanced open, Kiro Crew missing, pairing, denied, connected with a terminal map, and blocked, in both themes.
- `e2e/task-crew.spec.ts` + `e2e/crew.spec.ts` via `CREW_LIVE_SPEC`: 18 passed.
- `node scripts/check-imports.mjs`, `check-colors.mjs`, `check-no-driving.mjs`: ok. No `8789` is left in the package or the spec.

## Not run / risks
- Not run: root `pnpm e2e`, `pnpm build`, bundle check, other browsers, a real helper process, a real Chrome Local Network Access prompt (the "hang" test simulates the unanswered prompt; a real prompt may behave differently), the deployed site's CSP (`infra`, not mine).
- A refused connection and a browser block look the same to a page: a first-ever failure shows the install step with the block note, not "blocked".
- "Open the approval window again" asks for a new request (new code); the contract gives no way to reopen the same one.
- I ran `git stash` and `git stash pop` once in the shared tree (a mistake: I meant only to read HEAD). It popped cleanly within seconds with no conflict, but another worker's write in that window could have been affected. Check `git status` if a worker reports a lost edit.
- Not committed by me (others'): everything outside the paths above.
