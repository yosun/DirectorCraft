# CrewCraft Live mode: done

Commits: `d7c00c2` (logic, UI, unit tests, validate-site) plus the follow-up that adds the e2e spec, the terminal fixes and the bridge cross-check (see `git log`).
Nothing here has run against a real Kiro Crew gateway. The e2e uses a fake bridge in the spec; the interop unit test uses the REAL `scripts/crew-bridge.mjs` handler with a FAKE gateway `fetch`. "Live Kiro Crew: connected" appears only when the bridge answers `verified: true`.

## Files
- `packages/domain-crew/src/live/`: `protocol.ts` (zod), `client.ts`, `store.ts` (tab-level state: client, status, snapshot, approvals, terminals), `sync.ts` (snapshot to observation to entities), `poll.ts`, `adapter.ts`, `capabilities.ts`, `layout.ts`, `LiveMap.tsx`, `LiveBar.tsx`, `ConnectPanel.tsx`, `TerminalPanel.tsx`, `LiveInspector.tsx`, `args-ui.tsx`, `testkit.ts` (in-memory fake bridge), tests `live.test.ts`, `dom.test.ts`, `bridge.interop.test.ts`.
- Edited in `packages/domain-crew/src/`: `model.ts` (optional `live` state, two events), `register.ts`, `capabilities.ts`, `CrewMap.tsx` (live branch), `panels.tsx` (local panels step aside in Live), `reasons.ts`, `crew.css`, `surface-hooks.test.ts` (expected off-card list gained `live-sync`, `set-crew-mode`).
- `e2e/task-crew-live.spec.ts`, `e2e/task-crew-live.playwright.config.ts` (port 4017, own outDir `.tmp/playwright-crew-live`; `CREW_LIVE_SPEC` overrides the spec glob).
- `infra/deploy/validate-site.mjs` + `.test.mjs`: `http://127.0.0.1:8789` is a warning like the AWS literal on 8788.
- Screenshots: `.crew/screenshots/crew-live-01.png` (map), `crew-live-02.png` (terminal open).
- `apps/host`: NO change. `?domain=crew#kc-bridge=<token>` already works through the host's `?domain=` handling.

## The five points
1. Connect: fragment `#kc-bridge=` is stored in sessionStorage `dc:crew-bridge`, stripped from the address, and (from a fragment link) switches to Live and connects. Paste flow: Connect panel (address default `http://127.0.0.1:8789`, or the page origin when the bridge serves the page). Label is "Live Kiro: not verified" plus a one-line reason until `/v1/status` says `verified`, then "Live Kiro Crew: connected (gateway X)". On directorcraft.tech or after a `securitypolicyviolation` the panel says the policy blocks a local bridge and gives both routes. Mode switch "Local simulator" / "Kiro Crew (live)" in the toolbar; Local simulator stays the default.
2. Map: a zone per folder plus "No folder"; a Kiro ghost per session; small ghosts for subagents beside the parent. Status: running (bobbing, blue shadow, activity text), waiting-approval (amber "!" badge), error (red "x" badge), stopped (dim, square badge), idle. The entity list shows "title (status)". Polling 1.5 s while visible; each change is journaled as ONE observation (source `kiro-crew-bridge`, seq = max(now, lastSeq+1)) carrying only the difference, through `api.engine.commit` so it stays out of the Queue/redo.
3. Terminal: click a ghost or Enter in the entity list. Docked over the side column (the column is too short at 1280x720). Tabs, monospace, auto-scroll that pauses on scroll-up with a "Jump to latest" button, tool lines with name and [running|ok|failed], distinct kinds, max 2,000 lines, polls 1 s with the `after` cursor. Lines re-sent with the same id REPLACE in place; subagent transcripts replace whole. Header shows status and activity ("the reply appears here when it is complete"). Esc closes the front tab. Send box on session terminals; Approve/Deny strip.
4. Commands (all dispatcher commands, external, no undo, labelled "Cannot be undone"): New session (palette archetype with text params; card form with folder and agent pickers), New folder, Send message (several selected sessions = broadcast), Move to folder (card picker, or right-click a folder zone with sessions selected), Rename, Stop turn, Approve, Deny, Archive (confirm checkbox). Disabled controls explain why; bridge errors show in the job reason, the terminal send box and the Connect panel. Reason strings added to `reasons.ts` and covered by the existing plain-words test.
5. Inspector: title, folder, agent, model, status, activity, last preview, subagent buttons that open their terminals, approval strip, Stop turn.

## Checks (all run by me, in this tree)
- `pnpm typecheck`: exit 0.
- `npx vitest run packages/domain-crew`: 13 files, 116 tests pass (new: protocol, client, status honesty, sync dedupe/stale, commands, zero bridge calls on reload, mode round trip, terminal merge, real-bridge interop, fragment/CSP).
- `npx vitest run infra/deploy/validate-site.test.mjs`: 15 pass.
- `node scripts/check-imports.mjs`, `check-colors.mjs`, `check-no-driving.mjs`: ok.
- `e2e/task-crew-live.spec.ts` on private port 4017: 3 tests; 15/15 on 5 repeats (no flake seen).
- Existing `task-crew.spec.ts` (17) and `crew.spec.ts` (4) pass on the same private server; axe for crew (both themes) passes after renaming my test id away from the `crew-` prefix that `a11y.spec.ts` selects; Keyboard-only CrewCraft: 6 of 7 pass, the 7th (clipboard) failed only because my config lacked the clipboard permission, which is now granted but not re-run.
- Live-mode axe (map with a terminal open): 0 serious or critical.

## Not run / blocked / risks
- Root `pnpm e2e`, `pnpm build`, the bundle check: not run (rules). Live code is in the crew chunk, not split further.
- FilmCraft axe and film keyboard-walk failed on my private server; those are not crew code and I did not investigate.
- Nothing ran against a real gateway.
- Port 8789: the main e2e test skips (BLOCKED) if another bridge holds it; the paste-flow test covers connecting then.
- Messages typed in the send box are command arguments and so are stored in the journal (localStorage). Poll records are small (a few hundred bytes), but a very long session could still grow it; `shortcut:` comments mark the limits.
- Palette cannot offer dropdowns for dynamic choices (core/surface limit), so palette New session takes folder and agent as text (checked with plain-words reasons); the card form has pickers. Request for the surface owner: let `surface-args` forms render in the Build palette.
- The surface help line and hint bar still say "Right-click the Report hall" in Live mode (static text from `surfaceHelp`).
- `engine: { sync: 'live-sync' }` is used to journal quiet sync records; this makes crew a domain with an engine (no host driver is started because only `rts` entries get one).
