---
inclusion: fileMatch
fileMatchPattern: "packages/domain-rts/src/render3d/**/*"
---

# 3D RTS renderer rules (loaded when you open `packages/domain-rts/src/render3d`)

Spec: `.kiro/specs/rts-3d-renderer/`. Read `frame.ts` first: it is the interface every layer is written against.

- Read `EngineView` only. Never touch `src/sim/**`.
- Layers (terrain, entities, fog and light, overlays) agree through `frame.ts` and never import each other.
- No colour literals. Colours come from `RtsTokens` and the helpers in `src/render/color.ts`. `node scripts/check-colors.mjs` must pass. A rename that makes the guard match a setter name is a real failure (see `ec5a015`).
- No `Math.random()` or `Date.now()` for anything that should be stable: use `hash2`. No timer at import.
- Reduced motion (`ctx.reduced()`): stop water shimmer, sway and fog drift, which carry no information.
- Keep the DOM, ARIA and `data-testid` of `RtsView.tsx`. Keyboard and accessibility live in the surface.
- vitest has no WebGL. Put logic in pure functions with unit tests and keep the GL part thin.
- Reuse from `src/render/` (`Interpolator`, `SpriteCache`, `slotOf`, `roleOf`, `terrain`, `fog`, `placement`, `camera`, `minimap`). Do not copy.
- Check before you report: `pnpm typecheck`, `pnpm check:imports`, `node scripts/check-colors.mjs`, vitest for `src/render3d` and `src/render`, and look at a real screenshot of your layer in the running game. A layer that only passes unit tests is not done.
- The Playwright config pins `dc:rts-view` to `2d` for the older specs. The 3D specs clear it.
