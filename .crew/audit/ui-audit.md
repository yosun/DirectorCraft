# DirectorCraft UI audit

Build audited: committed HEAD `12b0119`, production build from `git archive` (the working tree had uncommitted changes, which are not covered).
Served with `vite preview` on 127.0.0.1:4978. Real Chromium (Playwright), no source edits.
Scripts: `.tmp/ui-audit/audit.mjs`, `pass2.mjs`, `probe2.mjs`. Evidence: `.crew/audit/ui-evidence/` (PNGs, JSON).

Coverage: 6 domains (FilmCraft, CrewCraft, AWSCraft, RealmCraft, OutpostCraft, IncidentCraft) x 4 viewports
(1440x900, 1024x768, 768x1024, 390x844 touch) + 720x450 (about 200% zoom) + Neutral theme at 1440.
Per run: screenshot, console/page errors, failed requests, overflow, control sizes, accessible names, axe (wcag2a/aa, 2.1, 2.2 AA, best-practice), 30 Tab stops with focus-ring check.

## What is good
- 0 console errors, 0 page errors, 0 failed requests in every run. Every control has an accessible name. Every one of 30 Tab stops per page shows a focus ring.
- No horizontal overflow at any size, including 390 px and 720x450.
- Crew, RTS and Board have no serious/critical axe violations. Colour contrast reports no violations (DOM text).
- Landmarks, one h1, `lang="en"`, first-run dialogs have `role=dialog aria-modal`.

## Findings

| # | Sev | Where | Finding |
|---|-----|-------|---------|
| 1 | Medium | RealmCraft / OutpostCraft, first run, 1024 and 1440 | Two modal dialogs open at once ("How to direct" and "New skirmish"). At 1024x768 the setup dialog's seed row sits on top of the help dialog's "Got it" button, so a mouse click is blocked (Playwright: `<span> ... intercepts pointer events`). Esc closes neither dialog at 1024/1440 (focus is inside the setup). At 720x450 only help shows first, and the setup appears after Esc, so the order depends on size/timing. After Start, the help card stays over the map's top-right and hides the camera buttons. Evidence: `p2/rts-fantasy-laptop-helpblocked.png`, `p2/rts-ingame-1440.png`. |
| 2 | Medium | AWSCraft, Neutral theme | Map labels (`www.example.test`, `storefront-alb`, `storefront-web-1`, `storefront-db` and others) are dark text on a dark map and are nearly unreadable. In Skeleton Crew they are light. Canvas text is invisible to axe, so no test catches it. Evidence: `p2/aws-neutral.png`. |
| 3 | Medium (WCAG 2.2 AA 2.5.8) | Film, AWS (both themes) | axe `target-size` serious: Film view-gizmo dots (`view-back/left/top...`, 20x20) and 4 to 6 AWS layer toggles (`aws-layer-containment`, `-network` ...). The existing `e2e/a11y.spec.ts` only requests 2.0/2.1 tags, so this never fails there. |
| 4 | Medium (WCAG 2.5.3) | Film | axe `label-content-name-mismatch` serious on `director-base` and `director-movie`: visible text ("Base", "MP4") is not contained in the aria-label ("Director camera position...", "Export movie..."). Voice-control users cannot say what they see. |
| 5 | Medium | CrewCraft, AWSCraft, FilmCraft on phone (390) | Single column stack: the Queue (where command results appear) sits 1,400 to 1,900 px below the map (page height 1.9k to 2.5k px). After a command on the map the result is out of view. Not measured: whether anything scrolls or announces it. |
| 6 | Medium | All domains except RTS desktop | Small hit targets. Under 24 px in one dimension: Clear finished 85x19, Collapse 59x19, Entities toggle 71x23, transport buttons 32x22, scrub 86x16, AWS auto-advance checkbox 13x13, Film rig handles 42x20. Counts of controls under 24 px: Film 25, Crew 24, AWS 16, Board 3. On touch (phone) none reach 44 px. |
| 7 | Low | Film, Crew, AWS, Board | Text at 10 to 10.8 px: mode hint ("Select"), help domain name, "Open again with ?", Queue/Command titles (10.5), Film "Mark A" tags, transport time. 12 to 51 elements per page. |
| 8 | Low | AWSCraft minimap | Layer chips truncate ("Cont.", "Traffi", "Invoc"): span 57 px of text in 22 px. Names exist in aria-label/title, but sighted users cannot read them. |
| 9 | Low | AWS (1024 and 390), Film 1024 | Map label collisions: `storefront-web-1` overprints `storefront-asg`; Film "Aim" handle covers the "Cy" tag. |
| 10 | Low | Board, Neutral Film/Crew/AWS | axe `heading-order`: the Queue `h3` appears with no `h2` before it (the RTS overlay title has the same issue). |
| 11 | Low | All | `<title>` is "DirectorCraft" in every domain (no per-domain title). Three unlabeled `header` and two `footer` landmarks. |
| 12 | Low | Film | Three.js warnings in the console: `THREE.Clock` deprecated, `PCFSoftShadowMap` removed (falls back to PCFShadowMap), GL "GPU stall due to ReadPixels". Not errors, but signs of version drift (shadow softness differs from intent). |
| 13 | Low | Film at 1440 | Toolbar wraps: Reset shot sits on the transport row, so it is separated from Undo/Redo and the first-run card covers it. |

## Not covered
Screen reader runs, forced-colors/high-contrast, reduced-motion, Safari/Firefox, real touch gestures, RTS in-game on phone, Build palette, Art Studio, Saved games, Account, Live (real AWS / Kiro) modes, error/offline states, WebGL canvas contrast other than by eye (findings 2 and 9 are from screenshots, not measured).
Tests were not re-run beyond these scripts; I did not run the repo's own e2e/unit suites in this audit.

## Suggested fix order
1 (stack/dismiss order of the RTS first-run dialogs), 2 (Neutral map label colour), 3 and 4 (cheap, mechanical, add `wcag22aa` to `a11y.spec.ts`), 6 and 5 (touch sizing and phone layout), the rest as polish.
