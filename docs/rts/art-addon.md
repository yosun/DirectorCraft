# Art add-on (`@directorcraft/addon-art`): host guide, unverified list, live checklist

Stream R6. Source of truth for the model facts is `docs/rts/art-models.md` (RS1). No fal call was ever made while building this: every statement about fal's behaviour is the brief's, and everything the brief marks UNVERIFIED is still UNVERIFIED (section 4).

## 1. What it is

A headless-first package with one React panel on top. It imports nothing from the workspace (not even `core`: it needs nothing from it), so `check:imports` passes with `addon-art -> core` allowed and unused. It has no dependency beyond `zod` and `react`, which were already installed. It touches no journal and no core state: it reports through an `onEvent` callback and the host decides what to keep.

| Module | What it does |
| --- | --- |
| `types.ts` | `SlotSpec`, `StyleGuide` (Zod), `slotSpecFromArtSlot(slot, labels)` maps R0's `ArtSlot` structurally (no domain import), `LABEL_AI`, `HONEST_LINE`. |
| `credentials.ts` | BYOK key store, redaction, key-host allow list, optional proxy URL. |
| `models.ts` | Typed, strict Zod input builders for 14 endpoints, output schema, price functions, default model plan with fallbacks (brief section 7), allowed-model list for the key dialog. |
| `fal.ts` | Queue client over plain `fetch`: submit, poll with backoff, result, cancel, deadline, retry by error class, concurrency limiter, reference upload, image download, error classes with plain-words text. |
| `prompts.ts` | Slot-type templates (anchor, base pose, facing, strip, building, stage, icon, portrait, terrain, node, freeform), key-colour choice, exclusions folded into the prompt for models without `negative_prompt`. |
| `postprocess.ts` | Pure RGBA functions: chroma key, despill, feather, trim, fit to cell, area and nearest resize, median-cut palette, outline, team-colour mask and recolour, mirror, strips and atlas. |
| `quality.ts` | Pass/fail checks with plain reasons (see 3.4). Not re-exported from `postprocess.ts` (it uses it); `index.ts` exports both. |
| `canvasAdapter.ts` | `ImageCodec` interface, browser codec (`createImageBitmap` and `OffscreenCanvas`, injectable), raw codec for tests. |
| `cache.ts` | Content-addressed key, `ArtStore` (memory, IndexedDB over a minimal interface), `ArtPack` format, export, import, `ArtLookup`. |
| `pipeline.ts` | Plan and estimate, anchors, run, cancel, resume, events, `reduceStatus` for the panel, `packFromResult`. |
| `ArtStudioPanel.tsx`, `artStudio.css` | The panel. Props only. No network. Theme variables only. |
| `hash.ts` | SHA-256 (sync), canonical JSON, base64. |
| `testkit.ts` | Test fakes (clock, storage, IndexedDB, canvas, fal HTTP server, sprites). Not exported. |

## 2. How the host mounts it

The host composes the services once, keeps them outside React state, and renders the panel. Nothing runs until a button is pressed.

```tsx
import {
  ALLOWED_MODEL_IDS, ArtStudioPanel, DEFAULT_MODEL_PLAN, MODELS, createBrowserCodec, createCredentialStore, createFalClient, createIndexedDbStore, createPipeline,
  initialStatus, parseArtPack, reduceStatus, serializeArtPack, slotSpecFromArtSlot, type ArtLookup, type GenerateRequest,
} from '@directorcraft/addon-art';

// once, in the host (browser)
const credentials = createCredentialStore(window.localStorage);              // key lives in memory; saved only if the person ticks "Remember"
const fal = createFalClient({ fetch: (u, i) => window.fetch(u, i), credentials }); // do not pass bare `fetch` (illegal invocation)
const store = createIndexedDbStore({ factory: window.indexedDB });           // opens on first use, not before
let n = 0;
const pipeline = createPipeline({
  fal, codec: createBrowserCodec(), store, clock: { now: () => Date.now() }, ids: { next: () => `run-${++n}` },
  onEvent: (e) => setStatus((s) => reduceStatus(s, e)),                      // status prop for the panel
});

// from domain-rts (host only; the add-on never imports it)
const slots = enumerateArtSlots(ruleset).slots.map((s) => slotSpecFromArtSlot(s, { role: unitName(s), factionText: look(s.key.faction) }));
```

Handlers the panel needs, and what each should do:

| Prop | Host action |
| --- | --- |
| `onSaveKey(key, remember)` | `credentials.setKey(key, { remember })`; return `e.message` of a thrown `CredentialError`, else nothing. Never log, store or echo the key. |
| `onForgetKey` | `credentials.forgetKey()`. |
| `onProxyChange(url)` | `credentials.setProxyUrl(url)`; return the error text on `CredentialError`. |
| `onEstimate(req)` | Map `req.slotKeys` to `SlotSpec[]`, build a `GenerateRequest` (seed, `spendCapUsd`, `models` from `modelChoices`, `anchor` bytes), `setPlan(await pipeline.plan(r))`. Local only: it reads the cache, never the network. |
| `onGenerate(req, { confirmed })` | `pipeline.run(r, { confirmed })`. It throws `PipelineError` (`needs_confirmation`, `blocked`, `busy`) with plain text; show it as `error`. |
| `onEstimateAnchors` / `onGenerateAnchors({ confirmed })` | `pipeline.planAnchors(...)` and `pipeline.generateAnchors(...)`; turn each candidate's `bytes` into a data URL for the `anchors` prop; keep the chosen candidate's bytes as `anchor`. |
| `onCancel` | `pipeline.cancel()`. |
| `onExportPack` | `const m = await pipeline.packFromResult(result, { style, anchor }); download serializeArtPack(m, [credentials.getKey()])`. |
| `onImportPack(file)` | `parseArtPack(await file.text())`; show `ArtPackError.message` on failure; on success keep `pack.lookup` as the active art. |
| `artLookup` | `pack.lookup`. Missing slot gives `undefined`, so the renderer draws its placeholder. |
| `modelChoices`, `onModelChange` | One select per role you want to expose; options from `MODELS`, defaults from `DEFAULT_MODEL_PLAN`. Show `ALLOWED_MODEL_IDS` through `allowedModels`. |

Asset swap in the renderer: `const ref = pack.lookup(slot.id)`. When defined it has `src` (PNG data URL of a strip of `frames` frames of `cell` size, left to right), `team` (it carries the magenta ramp: call `extractTeamMask` and `recolourTeam` per player), and `mirrored` (flip horizontally; sw, w and nw are served from se, e and ne). When undefined, draw the placeholder. Nothing authored goes to the journal unless the host chooses to record "art pack changed".

Before it can work on the live site: G-RTS-90 (CSP `connect-src` blocks fal), G-RTS-92 (host storage and renderer input), G-RTS-93 (mount point).

## 3. Behaviour contracts (all covered by tests; counts in `docs/work-log/done-r6.md`)

### 3.1 Key handling
- In memory by default. Saved to `localStorage` under `directorcraft.addon-art.fal-key` only when "Remember on this device" is ticked (the brief's recommendation; the request said localStorage, so it is there, opt-in). Proxy URL under `directorcraft.addon-art.fal-proxy-url`. "Forget key" removes both memory and storage.
- Never in a URL, journal, cache key, export, log, prop, or error text. Every `FalError` redacts server text with `redact` (the key, both halves of `id:secret`, URL-encoded form, anything shaped like an auth header). `serializeArtPack(m, [key])` refuses text that contains the key. `JSON.stringify(credentialStore)` gives only `{hasKey, remembered}`. The panel clears the input after saving. No module uses `console`.
- Sent only to `queue.fal.run`, `rest.fal.ai`, `api.fal.ai` over https with no user info. The status, response and cancel URLs that submit returns are checked against that list before use; an off-list URL stops the run. Downloads (`*.fal.media` only) and the upload PUT go without any credential. With a proxy set, requests go to the proxy with `x-fal-target-url` and no key (the header name is from memory, UNVERIFIED).

### 3.2 Queue protocol
Exactly the brief: POST `queue.fal.run/<endpoint>`, use the three returned URLs as given (the test server answers 405 to a hand-built full-path URL), poll 1.5 s x1.3 capped at 5 s with a 5 minute deadline (cancels on fal when it hits), PUT cancel (200, 202 cancelled, 400 already completed, 404 unknown). Retry (3 attempts, 2 s doubling to 30 s, `Retry-After` honoured, no jitter) for 429 and `X-Fal-needs-retry`, 5xx and network failures. No retry for auth, quota, invalid input, content policy (reword once, do not loop), not found, a finished job that reports an error (it may be billed). Concurrency 2 by default (fal's new-account limit). Endpoint ids are validated before any request.

### 3.3 Pipeline
- Order per character or building: base pose (reference: anchor) -> other facings S, SE, E, NE, N (references: previous facing, base pose, anchor; at most 3, dropped by priority anchor, previous, base) -> animation strips (reference: same-direction idle, anchor) -> icon -> portrait. Buildings: finished building -> construction stages and rubble (reference: finished building). Terrain: one text-to-image call per tile variant. Mirrored facings (sw, w, nw) are never drawn or priced.
- A strip is one call; it is a `N:1` row where the model lists that aspect (Nano Banana 2 and Pro), otherwise a near-square grid that is sliced.
- Seed = `hash32(project seed | slot key | tile | attempt)`; models without `seed` get the attempt number in the cache key instead. Cache key = SHA-256 of model, prompt, negative prompt, reference content hashes, seed, aspect, attempt.
- Per slot: 3 attempts on the primary model, then one on each fallback, then the best candidate is kept as `rejected` with plain reasons; slots that depend on a rejected or failed slot are skipped with a plain message. Background removal on fal (`birefnet/v2`) is tried once per attempt when the local key leaves background colour or soft edges.
- Cost: `plan()` prices before any call from the brief's prices, times 1.5 for retries, labelled "estimate". Cached first attempts count as free. Over `spendCapUsd` the run needs `confirmed: true` (the panel makes the person tick a box). Unconfirmed runs stop at the cap (`stopped`); confirmed runs stop at the worst case in the estimate. Held per call, so two parallel groups cannot overshoot.
- Resume: every download is stored on arrival. A second run with the same store makes zero fal calls and zero uploads and returns identical pictures (tested). A cancel keeps everything finished.
- Gate: the style anchor is a human gate (generate candidates, the person picks). There is no separate base-pose approval step: to gate, run the idle-south slots first, look, then run the rest.

### 3.4 Quality checks (starting thresholds from brief 6.7, untuned)
Keyed frame: empty, subject touches the border, height outside 60 to 95% of the frame, over 3% semi-transparent pixels, key-hued pixels left inside the subject (over 0.5%). Cell frame: empty, touching the cell edge. Colour count 4 to 80 after fitting (the brief's 6 to 40 applies before downscaling; with an area filter the count rises, so the add-on's limit is wider; `checkPaletteSize` itself uses the brief's 6 and 40). Team colour present where the role needs it, not over 50% of the sprite. Silhouette readable at 32 and 64 px (coverage, one main blob, not hair-thin). Across a strip: area within 40% of the median, feet row within 3% of the frame, mean colour drift. Against the base pose: area within 25% (facings and walk strips only). Terrain: opposite edges match.

## 4. What is UNVERIFIED (no live key)

Everything below is as the brief left it, plus what R6 added.

1. Any authenticated call end to end: submit, status, result, cancel, upload initiate and PUT, the pricing API shape used by `checkConnection`.
2. CORS from the deployed origin with an `Authorization` header (the brief probed preflights only), and the live CSP (G-RTS-90).
3. The proxy header `x-fal-target-url` (`PROXY_TARGET_HEADER`) and that fal's proxy accepts the queue paths.
4. Data URIs in `image_urls`. Default is upload for every model; `GenerateOptions.referenceModes` switches a model to `data-uri` per model id.
5. Reference caps: Nano Banana v1, 2 and Pro (schema has none; the add-on sends at most 3, `maxRefs`). Kontext takes one. Qwen, klein and FLUX.2 [dev] caps are the brief's.
6. Seed determinism (Nano Banana), and whether `seed` and `aspect_ratio` behave as the schema says for our prompts.
7. Whether each model returns the layout asked for in strip prompts, whether Nano Banana 2 and Pro honour `4:1`, and how a 2 by 2 grid slices.
8. Pixel-art fidelity and consistency of every model; the `multiple-angles` model and `FACING_ANGLE` mapping (the model is in the table but not in the default plan); Recraft `colors` hint; the klein pixel LoRA (not included).
9. Chroma-key quality on real output: thresholds (Lab 12 and 40), despill, the leak test (hue within 25 degrees of the key), the 30 Lab distance rule for trusting the border-median key. Untuned.
10. Prices: all from the brief. BiRefNet is a guess of $0.003 (sources disagree). Resolution multipliers for Nano Banana 2 and Pro follow the brief. Per-megapixel models assume 1 MP out and 1 MP per reference.
11. Content-filter behaviour for war units; the add-on only uses the brief's wording ("collapses", "bloodless").
12. The quality thresholds in 3.4 against real art; the 4 to 80 colour limit after fitting is R6's choice.
13. Hard facts not checked in a browser: the browser codec (`createImageBitmap` with `premultiplyAlpha: 'none'`, `OffscreenCanvas`) ran only against fakes. Canvas `getImageData` returns un-premultiplied values derived from a premultiplied store, so very low alpha pixels lose colour (they are keyed out anyway).
14. The panel was rendered only under jsdom: no visual review, no axe run, no viewport matrix (G-RTS-93).

## 5. Manual live-verification checklist for the owner

Minimum spend about $0.30. Use a dedicated key: API preset, expiry 1 hour to 1 day, allowed models limited to `ALLOWED_MODEL_IDS` (paste the list; whether wildcards work is itself UNVERIFIED). Do this once G-RTS-90 is resolved, or from a local dev server that has no CSP. Keep browser dev tools open on the Network tab.

1. **Idle.** Load the page, open the panel. Network tab shows no request to fal. Reload with a remembered key: still none.
2. **Key hygiene.** Save a key with Remember ticked. In Application > Local Storage the only add-on entry is `directorcraft.addon-art.fal-key`. Press Forget key: the entry disappears. Search the page source and the exported pack for the key text: not found.
3. **Connection.** Call `fal.checkConnection()` from a host debug button. Expect `{ ok: true }`. If the browser blocks it, the message should say to check the connection or use a proxy. Note the response shape of `api.fal.ai/v1/models/pricing` for later price refresh.
4. **Anchor.** Set the anchor count to 1, press Generate style anchor options (about $0.15). Check in Network: the POST goes to `queue.fal.run/fal-ai/nano-banana-pro` with `Authorization: Key ...`; the submit response has `status_url`, `response_url`, `cancel_url` on `queue.fal.run/fal-ai/nano-banana-pro/requests/...` or on owner and app only (record which); the image download from `*.fal.media` has no `Authorization` header. Confirm 3:2 was accepted and the sheet decodes.
5. **Multi-segment endpoint.** Run one base pose with the budget model (`fal-ai/flux-2/klein/9b/edit`) and confirm the status and result URLs the response gave work as returned (this is the 405 trap).
6. **Reference hand-off.** One facing variant with the default upload path (check the `rest.fal.ai` initiate, then the PUT with no key). Then set `referenceModes` to `data-uri` for `fal-ai/nano-banana-2/edit` and `fal-ai/nano-banana/edit` and see whether fal accepts it; record each model.
7. **Reference count.** Send 3, then 4 and 5 references to Nano Banana 2 and v1 (raise `maxRefs`); record where fal complains or ignores.
8. **Seeds.** Run the same slot twice with the cache cleared and the same seed; compare the two downloads byte for byte. Record per model.
9. **Strips.** One 4-frame move strip on Nano Banana 2 (expects `4:1`) and on Nano Banana v1 (2 by 2 grid). Check the slicing lines up and the character is the same in every frame.
10. **Keying.** On real output, check how many frames pass the key checks. Tune `low` and `high` in `chromaKey` and the leak tolerance if good pictures are rejected. Try a green-heavy faction palette and confirm the blue key is chosen.
11. **Fallback.** Force a background-removal fallback (lower the leak limit) and confirm `fal-ai/birefnet/v2` returns `image.url` as the schema in `FalImagesOutputSchema` expects, and note its real price on the fal dashboard.
12. **Icons and terrain.** One icon through Recraft (`colors` accepted? prompt under 1000 characters?) and one terrain tile pair through `fal-ai/flux-2-pro`; check tiling.
13. **Cost.** Compare the add-on's "spent (estimate)" with the fal dashboard after the run. Record the ratio per model so the price table can be corrected.
14. **Cancel.** Start a strip, press Cancel while it is `IN_PROGRESS`. Expect a cancel PUT in Network and a "Cancelled" slot; check on the dashboard whether the request was billed.
15. **Concurrency.** On a new account raise concurrency to 3 once and look for a 429 with `X-Fal-needs-retry`; the add-on should wait and retry.
16. **Proxy** (only if you run one). Set the proxy URL; confirm the page sends no `Authorization` header and your proxy receives `x-fal-target-url`.
17. **Content filter.** Run a `die` strip; if it is refused, the slot should fail with the plain "refused this prompt" text and not be retried.
18. **Provenance.** Open the exported pack: `label` is "AI generated (fal.ai)", model ids and request ids are present, no key.

Write the results into this file (a dated section at the end) and update `docs/rts/art-models.md` section 10.

## 6. Known limits (not bugs)

- Estimates count cached first attempts as free and assume one attempt of cost times 1.5; a bad run costs more, bounded by the worst case shown and by the cap logic in 3.3.
- Mirrored-pair handedness checks (brief 6.7) and the vision-model "same character" check are not implemented.
- The Recraft custom style (zip upload) and the klein pixel LoRA are not wired.
- Seamless terrain is checked, not repaired (the brief's offset-and-blend repair is a follow-up).
- `shortcut` notes in code: per-request timeout uses `AbortSignal.timeout` (real timer) while polling uses the injected clock; the IndexedDB store has no size cap or eviction.
