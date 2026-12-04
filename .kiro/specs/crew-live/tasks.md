# Tasks: CrewCraft Live

Design notes live in `docs/crew-live-mode.md`. The helper is `scripts/crew-bridge.mjs`, its tests are `scripts/crew-bridge.test.mjs`, the browser side is in `packages/domain-crew/src`, the end-to-end spec is `e2e/task-crew-live.spec.ts` (config `e2e/task-crew-live.playwright.config.ts`).

- [x] 1. CrewCraft base: domain model, capabilities, execution backends, project map, panels, documents, assign picker, cancel, report export, new round. _R1.3_ (4fc39dd, eaf25b9, 9cf9646, a5fec43)
- [x] 2. Kiro Crew look for CrewCraft: ghost agents, purple tile map, white report card, scoped Kiro themes, matching host top bar, taken from the installed app's icon and palette. (88613eb)
- [x] 3. Local bridge to the Kiro Crew gateway. _R1, R3_ (eb6e6a0)
- [x] 4. Live mode for the owner's Kiro Crew: sessions, folders, terminals. _R1.1, R1.2_ (d7c00c2)
- [x] 5. Live mode e2e, terminal merge by id, header status, cross-check with the real bridge process. _R1_ (0dbf00c)
- [x] 6. Footer, hints and simulator cards agree with Live mode. _R6_ (101ca89)
- [x] 7. Helper pairing, background install, port 1337. _R2, R3_ (c2a6fce)
- [x] 8. Allow the local helper in the CSP behind `securityHeaders.crewBridge` and publish the helper file. _R5_ (345d605)
- [x] 9. Guided automatic connect in the browser. _R4_ (12b0119)
- [ ] 10. Run against a real Kiro Crew gateway and return an identifiable result. Not done. _R6.1_
- [ ] 11. Run `install` on a real launchd, systemd and Task Scheduler and complete a real approval window. Not done. _R6.3_
- [ ] 12. Test the Local Network Access prompt in Chrome 142 and later, and in Safari. Not done. _R4.4_
