# Tasks: AWSCraft

- [x] 1. Stage 1: sprite pack in the world (its art is being replaced by the project's own generated sprites); industrial island; machines identified by readable service marks; S3 storage, RDS and EC2 variants. _R3.3_ (ceb904e, 66817f3, 7bea6b8, b2ff4cf, e57341b)
- [x] 2. ART-LICENCE: record the licence position of every bundled asset, keep all AWS art replaceable. _R7.2_ (`docs/aws-art-licensing.md`)
- [x] 3. ONT and WORLD: ontology, registry rows, persistent world, observations, golden journal. _R1, R3, R5_
- [x] 4. FILTER: facets, saved filters, match, context and ghost. _R2_
- [x] 5. RENDER: world drawn from containers, ontology bodies, filter ghosts, relationship overlays; layer chips carry their full name in the DOM. _R5_ (f8232b1, dc0b07b)
- [x] 6. LIVE: bridge, Zod protocol, Cloud Control discovery of Route 53 records and listeners, tests against a fake runner. _R6.5, R7_ (09eb8ea)
- [x] 7. UI: mode bar, account discovery, change sets, operations feed, generic inspector, fleet panel; keyboard and axe specs. _R4, R6_ (e3a186c, 9b02a14)
- [x] 8. FIXES: capability notes as data, Cloud Control permissions use the cloudformation IAM prefix, security family in the registry. _R3.3_ (2bf8003, f029ba9, d7e5a08)
- [x] 9. Command cards say how far each command really goes (implemented or simulated). _R3.4_ (3d9966e)
- [x] 10. GATE: `e2e/task-aws-gate.spec.ts` with 19 tests (one per step, one continuous session, three window sizes), real pointer and keyboard only, no-driving check passes; all nine steps pass in Sandbox on the dev server and on a production build; keyboard-only walk; no horizontal overflow at 1440x900, 1280x720, 1024x768. _R8_ (95415ca, 26b1839, 19a43cb)
- [x] 11. Gate defects fixed: colliding labels, a lost "cannot be undone" tick (confirmations now keyed by change set), Lambda environment variables shown as raw JSON, "Broken relationship" on dependents after a delete. _R6.2_ (fe4278d, ff38af7)
- [x] 12. AWS route bundle under budget with a `?domain=aws` deep link (549,539 B to 273,752 B gzip). _R8_
- [ ] 13. Run Live against a real AWS account and return an identifiable result. Not done: no credentials existed in this build. Status stays "Live AWS: not verified". _R7_
- [ ] 14. Real-GPU frame rates. Measured so far on a loaded machine and software GL: first interaction 279 ms, discovery to drawn map 556 ms, a 1,000-command journal loads in 236 ms, 60 fps at 110 entities, 46 fps at 423 bodies, 3 to 9 fps on software GL. _R8_
- [ ] 15. Roadmap: scale-in beyond the sandbox, subnet creation, a full AWS console.
