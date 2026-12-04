# R6 done: fal.ai art add-on (`@directorcraft/addon-art`)

Stream R6. Scope: `.crew/rts/plan.md` section 4 row R6, brief `.crew/rts/art-models.md`. No fal call was made, ever: no key was used, `fetch` is injected everywhere, and tests run against recorded-shape fixtures. Host guide, unverified list and the owner's live checklist: `<repo>/.crew/rts/art-addon.md`.

## Changes

1. **credentials**: BYOK key in memory, saved to `localStorage` (`directorcraft.addon-art.fal-key`) only when the person ticks Remember; Forget key; optional proxy URL; redaction on every error path; the key is allowed only to `queue.fal.run`, `rest.fal.ai`, `api.fal.ai`, `fal.run`, never to `*.fal.media`; response URLs are checked against the list before the key is attached.
2. **fal client**: queue protocol over plain `fetch` using the URLs submit returns; backoff 1.5 s x1.3 to 5 s; 5 minute deadline with cancel; cancel mapping; retry by error class; concurrency limiter (default 2); reference upload (initiate then PUT, no key on the PUT) or data URI per model (configurable, UNVERIFIED); image download from `fal.media` only; plain-words errors. 14 typed models with strict Zod inputs and a loose output schema, prices from the brief, default plan with fallbacks.
3. **prompts**: 11 slot templates from brief 6.6 filled from `StyleGuide` and `SlotSpec`; key colour (green or blue, away from the palette and the team-magenta ramp); exclusions folded into the prompt for models without `negative_prompt` (Qwen keeps a real field); 1000 character Recraft fit; refuses names from other games.
4. **pipeline**: anchor candidates (human gate) -> base pose -> facings with the previous output as reference -> strips -> stages -> icon, portrait, terrain; seed policy, 3 attempts + fallbacks, quality rejection, background-removal fallback, cost estimate before any call (cached work free), spend cap with explicit confirmation and a hard stop, progress events plus `reduceStatus`, cancel, resume from cache, template and freeform modes, `packFromResult`.
5. **postprocess and quality**: chroma key with border-median key, Lab smoothstep, despill, feather; trim; shared-window fit to a cell with foot anchor; area and nearest resize; median-cut palette (shared from the anchor); 1 px outline; team-colour mask and recolour; mirror; strip and atlas packing; quality checks with plain reasons (keyed frame, cell, palette size, team colour, readability at 32 and 64 px, group consistency, tileable terrain).
6. **cache**: content-addressed key (SHA-256 of model, prompt, negative prompt, reference hashes, seed, aspect, attempt), memory store and IndexedDB store over a minimal interface, `ArtPack` export/import (label "AI generated (fal.ai)", style guide, models, cost, PNG data URLs only), `ArtLookup` asset-swap contract with `mirrored` for sw, w, nw.
7. **canvasAdapter**: `ImageCodec`, browser codec (injectable `createImageBitmap` and `OffscreenCanvas`), raw codec.
8. **ArtStudioPanel**: props-only React panel; no network on mount; key entry with Show/Hide and Forget; template and freeform; model selects; estimate button, confirmation over the cap, stale-estimate guard; per-slot progress with plain reasons; preview grid with Placeholder or "AI generated (fal.ai)" badges; Cancel; export/import; empty states; theme variables only.
9. Not touched: any other package, `package.json`, the lockfile, root config. No new dependency (`fast-check` and `@testing-library/react` were already root dev dependencies).

## Files (absolute paths)

Source, all under `<repo>/packages/addon-art/src/`: `types.ts`, `hash.ts`, `credentials.ts`, `models.ts`, `fal.ts`, `prompts.ts`, `postprocess.ts`, `quality.ts`, `canvasAdapter.ts`, `cache.ts`, `pipeline.ts`, `ArtStudioPanel.tsx`, `artStudio.css`, `css.d.ts`, `index.ts` (modified from the R0 skeleton), `testkit.ts` (test fakes, not exported).

Tests, same folder: `hash.test.ts`, `credentials.test.ts`, `models.test.ts`, `fal.test.ts`, `prompts.test.ts`, `postprocess.test.ts`, `quality.test.ts`, `canvasAdapter.test.ts`, `cache.test.ts`, `pipeline.test.ts`, `ArtStudioPanel.test.tsx`, `idle.test.ts`, `index.test.ts` (R0), `__snapshots__/prompts.test.ts.snap`.

Docs: `<repo>/.crew/rts/art-addon.md`, this file, and rows G-RTS-90 to G-RTS-95 in `<repo>/.crew/rts/platform-gaps.md`.

## Checks (run from the repo root, 2026-11-29)

| Command | Result |
| --- | --- |
| `npx vitest run packages/addon-art` | 13 files, **236 tests passed, 0 failed** (hash 5, credentials 14, models 13, fal 32, prompts 25, postprocess 33, quality 21, canvasAdapter 6, cache 16, pipeline 35, panel 28, idle 7, index 1). 12 repeated runs, all green (fast-check seeds vary per run). |
| `pnpm typecheck` | exit 0 (all packages, including `addon-art`). |
| `pnpm check:imports` | `import rules ok`. |

What the tests cover, by request item: (1) key store, storage name, forget, redaction property, host allow list, lookalike hosts; (2) protocol against recorded-shape fixtures, owner/app URLs (hand-built URL gets 405 in the fake), backoff numbers, deadline and cancel, retry by class, limiter, upload and download, key never on a media host or in a URL or body, proxy path; (3) 12 prompt snapshots plus rules (key colour, folding, 1000 chars, borrowed names); (4) order, references, seeds, estimate, confirmation, cap stop, retry, fallback, rejection, cancel, resume with zero calls, anchors, freeform, terrain, secret scan over events, plan, results, cache keys and meta, export and requests; (5) fast-check properties for key, trim, mirror, resize, fit, quantise, outline, team mask, atlas; (6) memory and fake-IndexedDB stores, pack round trip, rejection of bad files, mirrored lookup, missing slot gives `undefined`; (7) panel under jsdom with testing-library; (8) idle: import starts no timer and sends nothing, building and planning sends nothing, the panel makes no fetch, XHR or WebSocket call on mount.

## Blocked or not done

- **Live verification: BLOCKED (no key, by instruction).** Nothing has talked to fal. Every item in `art-addon.md` section 4 is UNVERIFIED and section 5 is the owner's checklist (minimum about $0.30).
- **Not mounted anywhere.** No host wiring, no visual review, no axe, no viewport matrix (G-RTS-93). Only jsdom ran.
- **The live site cannot call fal** until the CSP `connect-src` is widened (G-RTS-90, owner decision).
- Human base-pose approval gate is not a separate step (anchor gate is); mirrored-handedness and vision-model checks, Recraft custom style, klein pixel LoRA, seam repair are not built (art-addon.md section 6).
- `scripts/check-colors.mjs` does not scan `addon-art` (G-RTS-91); the panel is covered by its own test.

## Gaps filed

G-RTS-90 CSP blocks fal (host, infra). G-RTS-91 check-colors lacks `addon-art` (tooling). G-RTS-92 no host state or renderer input for art packs (host, domain-rts). G-RTS-93 no mount point and no visual check for the panel (surface, host). G-RTS-94 ruleset has no art direction text (domain-rts). G-RTS-95 no live verification (e2e, owner). Also note G-RTS-80 (R1's row) cited my `fal.test.ts` as red mid-work; it typechecks now.

## Decisions to know

- Key is opt-in to localStorage (brief 4.6) although the request said localStorage: both hold, the default is memory only.
- `quality.ts` is a separate file from `postprocess.ts` (it uses it; re-exporting would make an import cycle). `index.ts` exports both.
- Unconfirmed runs stop at the cap; confirmed runs stop at the estimate's worst case. The estimate only counts a cached first attempt as free.
- Quality thresholds and the 4 to 80 colour window after fitting are untuned starting values.
