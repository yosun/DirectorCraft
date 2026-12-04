# Tasks: the 3D RTS view

- [x] 1. Dependency, layer interfaces, stub layers and the shared plan. _R1, R2_ (1c4b0e5)
- [x] 2. W1 skeleton: `Rts3dRenderer`, 3D camera, `RtsView3d`, 2D/3D toggle, WebGL fallback. _R1_ (e65bb4a, 8fb829b)
- [x] 3. W2 terrain: height field, chunked mesh, water, trees and props, ground sampler, apron. _R3.2_ (280f8bc, e2d5aff, 22ede28)
- [x] 4. W3 entities: lit sprites, atlas pages, shadows, foundations, pickables. _R3.4_ (58b7a41, 6bde750)
- [x] 5. W4 fog and light: fog sheets, light rig, haze, shadows. _R3.3, R3.5_ (ee82b41, 098734a)
- [x] 6. W5 overlays: rings, bars, orders, rally flags, placement ghost, pings, shots, effects. _R3.6_ (d13ab0e, ca72e2e)
- [x] 7. Lead integration: pings on `Frame3d`, overlay source wired to entity pickables. _R3.6_ (28a9d16)
- [x] 8. Polish pass 1: entities, overlays, camera framing, ground, fog. _R3_ (84d06d9, d8543a5, f5a6030, 548344d, 5078f95)
- [x] 9. Polish pass 2: natural grass, rolling hills, neutral steel floor, smoother vision edge; 3D e2e, a11y and perf gates; docs. _R3, R5_ (0a5de8c)
- [x] 10. Colour guard fix: the overlay colour setter renamed `rgb` to `tint`. _R4.1_ (ec5a015)
- [x] 11. Movement check on the deployed site: a four-worker group ordered across the map walked to the destination markers along per-unit dashed paths in both games (checked in a real browser on 2026-12-03). _R1_
- [ ] 12. Re-run the full production e2e and confirm that the two RTS first-run-hold specs, which failed in an earlier production run, were traced to a regression already present at ec5a015 and not to the AWS work. Whether 37a9b52 (old saves re-baselined) fixed them has not been re-checked. _R4.3_
- [ ] 13. Frame rates on a real GPU. Unrun. _R5.2, R6.1_
- [ ] 14. Check art packs from the fal add-on in 3D. Unrun. _R6.3_
