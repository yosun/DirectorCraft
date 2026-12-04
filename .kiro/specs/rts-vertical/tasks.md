# Tasks: the RTS vertical

Each stream was a separate Kiro Crew worker with its own file ownership (see `.kiro/steering/agent-workflow.md`). Commit ids are from `git log`.

- [x] 1. R0 skeletons, ruleset schema, both rulesets, role and art-slot tables, import-rule rows. _R1_ (593869c)
- [x] 2. RS1 research: fal.ai models, prompts, sprite pipeline. RS2 research: RTS UI feature inventory against the platform, gaps G-RTS-01..74, tick model decision. _R4.3, R5_ (ef8d23f)
- [x] 3. R1 sim core: state schemas, engine, map generator, A*, fog, movement, driver, golden hashes, lint test. _R3_ (8ef2f70, 2ede39c, 5a6586c, a0eaa90)
- [x] 4. R2 sim rules: economy, production, construction, combat, projectiles, spells, hooks, victory, scripted full-match tests for both rulesets. _R2.2, R2.3, R2.5_ (6b5703d, ecd1c48, cbacd5f)
- [x] 5. C2 platform core and D2 platform surface (see design). _R4.1, R4.4_ (9ca9e29, 1dad912)
- [x] 6. R3 domain integration: runtime, capabilities, registrations, shortcuts, save, skirmish setup, `mountRts` browser adapter. _R2.4, R2.7_ (084d44b, d37cf5e)
- [x] 7. R4 renderer, minimap, panels (resource bar, selection, production, research, alerts, game controls, game over). _R2.1_ (52a974c, b7a7bef, cfe8cf4)
- [x] 8. R5 skirmish AI with determinism, legality, fairness and difficulty tests. _R2.6, R3.5_ (ef8bb3a, fb3f3bd)
- [x] 9. R6 fal.ai art add-on: bring-your-own key, queue client, prompts, post-processing, cache. _R5_ (c08c51a)
- [x] 10. R7 e2e per ruleset: task, first-run, a11y, viewport, perf (`e2e/task-rts-fantasy.spec.ts`, `task-rts-scifi.spec.ts`, `first-run-rts.spec.ts`, `a11y-rts.spec.ts`, `perf-rts.spec.ts`, `keyboard-walk-rts.spec.ts`). _R6.3_
- [x] 11. Independent review of the RTS vertical (a separate reviewer session that only reported), then fixes from its findings. _R6.3_ (8a6118f, bc579ac and later)
- [x] 12. Old saves re-baselined at the first tick past the old marks, so a reload no longer reports a disagreement. _R4.4_ (37a9b52)
- [ ] 13. Close or re-rank the open platform gaps (about 40 of 99). _R4.3_
- [ ] 14. Manual usability test by a person who did not build it, screen-recorded. Unrun. _R6.3_
- [ ] 15. Frame rates on a real GPU, Firefox, Safari and touch. Unrun. _R6.3_
- [ ] 16. Roadmap: campaign, multiplayer, map editor, third faction.
