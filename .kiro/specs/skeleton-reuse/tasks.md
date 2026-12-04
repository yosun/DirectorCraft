# Tasks: skeleton reuse

- [x] 1. Worked example: `packages/domain-board` (IncidentCraft) with four tests. _R1.1, R3.1-R3.3_ (commit 3d3d916)
- [x] 2. Guide: `docs/build-an-app.md`. _R1_ (commit 3d3d916)
- [x] 3. Import guard discovers `domain-*`, fails closed on unknown packages. _R1.2_ (commit 3d3d916)
- [x] 4. Colour guard, X4 text test and vitest projects discover `domain-*`. _R1.3_ (commit 3d3d916)
- [x] 5. Headless entry `@directorcraft/surface/registrations`; `domain-aws` and `domain-rts` drop their inlined builders. _R2_ (this change)
- [x] 6. Host switcher entry for `domain-board` (IncidentCraft), golden journal, typed shortcut, probe; axe fixed (ticket contrast). _R1.3_
- [x] 7. `a11y`, `viewport` and `journal-recovery` specs read the host's domain list; journal-recovery fails for a domain with no golden journal.
- [x] 8. Surface `rts` mode renamed to `realtime` (option value, `data-layout`/`data-hud`, `realtime.css`, Esc state). _Design: known limits_
- [ ] 9. Manual UX acceptance by someone who did not build it (needs a person).
- [x] 10. Earlier RTS review findings F-01 (game-over card) and F-02 (edge pan) re-verified on HEAD: `rts-gameover` and `rts-edge-scroll` specs, 16 passed.
- [ ] 11. Rebuild and redeploy the live site from HEAD; compare the live bundle hash to the build. Blocked: the deploy build validator rejects unlisted hosts in the Account and Art Studio chunks (clerk.com, fal.ai, fal.media); needs the owner's decision.
