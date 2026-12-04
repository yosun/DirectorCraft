# RTS art generation with fal.ai: verified model brief (RS1)

Research date: 2026-11-29. Author: research stream RS1. Read-only research; no code, installs, builds or servers were run. Brief for the implementer of `packages/addon-art` (R6) and for anyone writing the template manifest.

## 0. How to read this document

Verification tags used throughout:

- **VERIFIED-LIVE**: fetched or probed on 2026-11-29 from fal's own endpoints (OpenAPI schema, model `llms.txt`, docs, or a `curl` CORS probe I ran).
- **VERIFIED-SRC**: read in the official source code or an official vendor page, not exercised live.
- **SECONDARY**: from a third-party page; treat as a lead and re-check.
- **UNVERIFIED**: not confirmed. Includes everything that needs an authenticated call, because I had no fal key. No image was generated for this brief, so every statement about visual quality or consistency is judgement, not a benchmark.

How to re-verify a model in under a minute (read-only, no key needed):

```
https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<endpoint-id>   # exact input/output schema
https://fal.ai/models/<endpoint-id>/llms.txt                              # price text + schema + examples
```

Both worked for the endpoints I fetched on 2026-11-29 (a 404 from the OpenAPI URL means the id does not exist; `fal-ai/gpt-image-1/edit-image` and `fal-ai/bytedance/seedream/v5/edit` returned 404). The model page itself (`fal.ai/models/<id>` and `/api`) is a JavaScript app and returns almost nothing to a plain fetch, so use the two URLs above. Per-endpoint prices can also be read at run time with `GET https://api.fal.ai/v1/models/pricing?endpoint_id=...` (needs the key; [docs](https://fal.ai/docs/documentation/model-apis/pricing.md)).

### 0.1 Decisions in one screen

1. **No new npm dependency is needed.** The queue protocol is four plain `fetch` calls (section 4). fal's own SDK is only a wrapper over them.
2. **Direct browser calls with a user-supplied key work at the CORS level.** I probed preflights on `queue.fal.run`, `rest.fal.ai`, `api.fal.ai` and the media CDN; all answered with permissive CORS (section 4.4). The authenticated round trip itself is UNVERIFIED (no key). fal's official guidance is still "do not put your key in browser code, use a server proxy" (section 4.5). Our add-on is bring-your-own-key and local-first, so we accept that risk knowingly and mitigate it (section 4.6).
3. **Style anchor**: `fal-ai/nano-banana-pro` text-to-image (about $0.15) with 3 to 4 candidates, user picks one. Cheaper fallback `fal-ai/flux-2-pro`.
4. **Everything after the anchor is an edit call that passes the anchor image as a reference**: default `fal-ai/nano-banana-2/edit` for new assets ($0.08), `fal-ai/nano-banana/edit` ($0.0398) for direction and frame variants, `fal-ai/flux-2/klein/9b/edit` (about $0.011 per megapixel, 4 steps) as the budget fallback.
5. **Transparency**: generate on a flat chroma-key colour, key it out locally (free), and fall back to `fal-ai/birefnet/v2` when the key fails the checks. Do not rely on model-native transparency.
6. **Pixel snapping is our job, not the model's.** No model on fal gives a true pixel grid. Generate large, then downscale with an area filter, quantise to one shared palette per faction, add a 1 px outline pass. This is the strongest consistency lever we have.
7. **Team colour**: models paint a 3-tone magenta ramp (#7F007F, #FF00FF, #FF7FFF); the post-process turns it into a mask. Background key colours must therefore never be magenta (use green or blue).
8. **A full 2 rulesets x 2 factions template costs roughly $61 (static facings) to $104 (with animation strips) in generation fees at the recommended mix, estimate** (section 7).
9. Two schema facts that change the design: most edit models have **no `negative_prompt`** field (put "avoid" text in the prompt), and **GPT Image has no `seed`**.

---

## 1. Slot model assumed by this brief

The plan keys art by role slot ([plan.md](./plan.md) section 1). My own enumeration for sizing (not an owner decision; change freely):

| Slot type | Per | Variants per slot |
| --- | --- | --- |
| Style anchor sheet | faction kit | 3 to 4 candidates, 1 chosen |
| Unit sprite | 8 unit roles (worker, melee, ranged, caster, siege, air, naval, transport) | base pose + 4 extra facings (5 stored, 3 mirrored); animation strips for walk, attack, death (+ harvest for worker) |
| Building | 6 building roles + 2 resource nodes | 3 construction stages, complete, 2 damage stages, rubble |
| Icon | 8 unit + 8 building + about 16 command/spell/upgrade | 1 |
| Portrait | 8 | 1 |
| Projectile / effect | about 8 | 1 to 3 frames |
| Terrain | ruleset (shared by its factions) | about 6 base seamless textures + 12 decorations; edges built in code |

"Faction kit" = one faction of one ruleset. The plan ships 2 factions per ruleset, so 4 kits and 2 terrain sets.

Sci-fi ruleset note: if it uses 16 facings, that is 9 drawn + 7 mirrored (S, SSE, SE, ESE, E, ENE, NE, NNE, N). This is arithmetic, not a researched fact about StarCraft.

---

## 2. (a) Image models: verified endpoint table

All schemas below are from the live OpenAPI files (VERIFIED-LIVE), prices from the model `llms.txt` pages (VERIFIED-LIVE) unless tagged. "Refs" = reference-image limit. Every edit endpoint returns `images: [{url, content_type, file_name, file_size, width, height}]`, plus model-specific extras (`seed`, `description`, `timings`, `has_nsfw_concepts`). The result `url` is a public CDN link.

### 2.1 Edit / reference models (use these for everything after the anchor)

| Endpoint id | Input fields that matter (names exact) | Refs | Seed | Size / aspect | Price (2026-11-29) |
| --- | --- | --- | --- | --- | --- |
| `fal-ai/nano-banana/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/nano-banana/edit), [price](https://fal.ai/models/fal-ai/nano-banana/edit/llms.txt)) | `prompt` (3 to 50000 chars, required), `image_urls: string[]` (required, no `maxItems` in schema), `num_images` 1 to 4, `aspect_ratio` (auto, 21:9, 16:9, 3:2, 4:3, 5:4, 1:1, 4:5, 3:4, 2:3, 9:16), `output_format` jpeg/png/webp (default png), `seed`, `safety_tolerance` "1" to "6" (default "4"), `limit_generations` (default true), `sync_mode` | no schema cap; practical limit UNVERIFIED | yes (`seed`); determinism UNVERIFIED | aspect only, about 1 MP; no explicit pixel size | $0.0398 per image |
| `fal-ai/nano-banana-2/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/nano-banana-2/edit), [price](https://fal.ai/models/fal-ai/nano-banana-2/edit/llms.txt)) | as above, plus `resolution` 0.5K/1K/2K/4K (default 1K), `thinking_level` minimal/high, `system_prompt`, `enable_web_search`, `temperature`, `return_history`, `context`, `image_urls` optional if a video/audio/pdf is given. Aspect list adds 4:1, 1:4, 8:1, 1:8 | up to 14 per [fal](https://fal.ai/learn/tools/best-image-to-image-apis-2026) (SECONDARY; schema has no cap) | yes | aspect + resolution tier | $0.08 at 1K; 0.5K x0.75, 2K x1.5, 4K x2; high thinking +$0.002 |
| `fal-ai/nano-banana-pro/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/nano-banana-pro/edit), [price](https://fal.ai/models/fal-ai/nano-banana-pro/edit/llms.txt)) | like NB2 edit; `resolution` 1K/2K/4K; `thinking_level` | 14 per fal's article (SECONDARY) | yes | aspect + resolution | $0.15 per image, 4K x2 |
| `google/nano-banana-2.1/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=google/nano-banana-2.1/edit), [price](https://fal.ai/models/google/nano-banana-2.1/edit/llms.txt)) | NB2-like; `thinking_level` minimal/medium/high (default medium); `video_url`, `pdf_url` context | 14 per fal's model list ([source](https://fal.ai/docs/documentation/model-apis/models.md)) | yes | aspect + 1K/2K/4K | token-priced (image output $35.294 per 1M tokens); a flat per-image figure is UNVERIFIED. Prefer NB2 for budget predictability |
| `fal-ai/flux-pro/kontext` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-pro/kontext), [price](https://fal.ai/models/fal-ai/flux-pro/kontext/llms.txt)) | `prompt`, `image_url` (**single**), `seed`, `guidance_scale` 1 to 20 (default 3.5), `aspect_ratio` (21:9 ... 9:21), `output_format` jpeg/png (**default jpeg, set png**), `num_images` 1 to 4, `safety_tolerance` "1" to "6" (default "2"), `enhance_prompt` | 1 | yes | aspect only | $0.04 per image |
| `fal-ai/flux-pro/kontext/multi` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-pro/kontext/multi)) | same but `image_urls[]`; described by fal as experimental | no schema cap | yes | aspect only | $0.04 |
| `fal-ai/flux-pro/kontext/max` | same family | 1 | yes | aspect only | $0.08 |
| `fal-ai/flux-kontext/dev` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-kontext/dev)) | `image_url`, `prompt`, `resolution_mode` (default `match_input`), `num_inference_steps` 10 to 50 (28), `guidance_scale` (2.5), `seed` | 1 | yes | match input or ratio | $0.025 per MP |
| `fal-ai/flux-2/edit` (FLUX.2 [dev]) ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2/edit), [price](https://fal.ai/models/fal-ai/flux-2/edit/llms.txt)) | `prompt`, `image_urls` (**max 4**, extras ignored), `image_size` enum or `{width,height}` (512 to 2048), `num_inference_steps` 4 to 50 (28), `guidance_scale` 0 to 20 (2.5), `seed`, `output_format` png default, `enable_prompt_expansion`, `acceleration` | 4 | yes | enum or custom w x h | $0.012 per MP of input **and** output; inputs resized to 1 MP, so 2 refs + 1 MP out is about $0.036 |
| `fal-ai/flux-2-pro/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2-pro/edit), [price](https://fal.ai/models/fal-ai/flux-2-pro/edit/llms.txt)) | `prompt`, `image_urls`, `image_size` (default `auto`), `seed`, `output_format` jpeg/png (**default jpeg**), `safety_tolerance` "1" to "5" | up to 9 per fal's article (SECONDARY) | yes | enum incl. auto | $0.03 for first output MP + $0.015 per extra input or output MP (rounded up); 2 refs + 1 MP out is about $0.06 |
| `fal-ai/flux-2-flex/edit` | adds `num_inference_steps` 2 to 50, `guidance_scale` 1.5 to 10 | up to 10 per fal's article (SECONDARY) | yes | enum incl. auto | $0.05 per MP in and out |
| `fal-ai/flux-2/klein/9b/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2/klein/9b/edit), [price](https://fal.ai/models/fal-ai/flux-2/klein/9b/edit/llms.txt)) | `prompt`, `image_urls` (**max 4**), `image_size` (default: input size), `num_inference_steps` 4 to 8 (4), `seed` | 4 | yes | enum or custom | $0.011 per MP in and out. `klein/4b/edit` is $0.01 per MP |
| `fal-ai/flux-2/klein/9b/base/edit/lora` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2/klein/9b/base/edit/lora)) | as klein edit plus **`negative_prompt`**, `guidance_scale` (5), `loras: [{path, scale 0 to 4}]` (max 3; `path` is a URL or Hugging Face repo id) | 4 | yes | enum or custom | $0.02 per MP in and out |
| `fal-ai/flux-2/lora/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2/lora/edit)) | FLUX.2 [dev] + up to 3 LoRAs | 4 | yes | enum or custom | $0.021 per MP in and out (LoRAs over 2 GB cost more) |
| `fal-ai/qwen-image-edit-2511` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/qwen-image-edit-2511)) | `prompt`, `image_urls`, **`negative_prompt`**, `guidance_scale` (4.5), `seed`, `image_size` | no schema cap | yes | enum, default input size | $0.03 per MP |
| `openai/gpt-image-2.5/sunburst/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=openai/gpt-image-2.5/sunburst/edit), [price](https://fal.ai/models/openai/gpt-image-2.5/sunburst/edit/llms.txt)) | `prompt` (1 to 32000), `image_urls` (**max 16**), `mask_url` (white = edit), `quality` auto/low/medium/high/xhigh/max (default high), `background` auto/transparent/opaque, `image_size` enum/`{width,height}`/auto, `output_format`, `num_images` 1 to 10 | 16 | **no** | enum, custom, or auto | token-priced; fal's article quotes about $0.219 for a 1024x1024 high edit and about $0.015 at low for `gpt-image-2` ([source](https://fal.ai/learn/tools/best-image-to-image-apis-2026)); same figures for 2.5 are UNVERIFIED |
| `openai/gpt-image-2/edit` | same minus xhigh/max | 16 | no | same | token-priced (see above). **Transparent background is reported removed for gpt-image-2** (SECONDARY: [apiyi](https://docs.apiyi.com/en/faq/image-transparent-background)); the fal schema still lists it. UNVERIFIED on fal |
| `fal-ai/gpt-image-1.5/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/gpt-image-1.5/edit), [price](https://fal.ai/models/fal-ai/gpt-image-1.5/edit/llms.txt)) | `image_urls`, `mask_image_url`, `input_fidelity` low/high (default high), `background` incl. transparent, `image_size` auto/1024x1024/1536x1024/1024x1536, `quality` | no schema cap | no | 3 fixed sizes | $0.009 (low), $0.034 (medium), $0.133 (high) at 1024x1024 plus input tokens |
| `fal-ai/bytedance/seedream/v4.5/edit` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/bytedance/seedream/v4.5/edit), [price](https://fal.ai/models/fal-ai/bytedance/seedream/v4.5/edit/llms.txt)) | `prompt`, `image_urls` (**max 10**, last 10 used), `image_size` (default 2048x2048; small sizes are rejected or rescaled), `num_images`, `max_images`, `seed` | 10 | yes | min area enforced, large | $0.04 per image. v4 edit is $0.03 |

Prices were also cross-checked against [fal.ai/pricing](https://fal.ai/pricing) (Nano Banana $0.0398, NB2 $0.08, NB Pro $0.15, Seedream 4.5 $0.04, FLUX 2 $0.012/MP).

### 2.2 Text-to-image models (anchor, terrain, icons)

| Endpoint id | Notes | Price |
| --- | --- | --- |
| `fal-ai/nano-banana-pro` | Best-reasoning option for the anchor sheet; same params as its edit sibling without `image_urls`. | $0.15 |
| `fal-ai/nano-banana-2` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/nano-banana-2)) | `aspect_ratio`, `resolution`, `seed`, no `negative_prompt`. | $0.08 |
| `fal-ai/flux-2-pro` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2-pro), [price](https://fal.ai/models/fal-ai/flux-2-pro/llms.txt)) | `image_size` enum, `seed`, no `num_images`, `output_format` jpeg/png (default jpeg). | $0.03 for 1 MP |
| `fal-ai/flux-2` | FLUX.2 [dev], `image_size`, `seed`, `num_images` 1 to 4. | $0.012 per MP |
| `fal-ai/recraft/v3/text-to-image` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/recraft/v3/text-to-image), [price](https://fal.ai/models/fal-ai/recraft/v3/text-to-image/llms.txt)) | `style` includes **`digital_illustration/pixel_art`**; `colors: [{r,g,b}]` palette hint; `style_id` (custom style); `image_size` enum only (square_hd, square, portrait_4_3, portrait_16_9, landscape_4_3, landscape_16_9); `prompt` max 1000 chars; **no seed, no edit, no reference image**. | $0.04 ($0.08 for vector styles) |
| `fal-ai/recraft/v3/create-style` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/recraft/v3/create-style), [price](https://fal.ai/models/fal-ai/recraft/v3/create-style/llms.txt)) | Builds a reusable `style_id` from at most 5 PNGs in a **zip** (`images_data_url`). Needs a zip writer in the browser, so skip in v1. | $0.04 per training |
| `fal-ai/recraft/v4/text-to-image` | No `style` field, has `colors` and `background_color`. Not tested for pixel art. | $0.04 |
| `openai/gpt-image-2` (text-to-image) | `quality`, `background` (auto/transparent/opaque), `image_size`; no seed. 2.5 text-to-image ids exist per [fal's model list](https://fal.ai/docs/documentation/model-apis/models.md) but I did not fetch their schemas. | token-priced |
| `fal-ai/flux-2/klein/4b/base/lora` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2/klein/4b/base/lora), [price](https://fal.ai/models/fal-ai/flux-2/klein/4b/base/lora/llms.txt)) | Takes `loras` (max 3), **`negative_prompt`**, `seed`, `guidance_scale` 5. Pairs with the pixel-art LoRA below. | $0.016 per MP |

### 2.3 Dedicated pixel-art, sprite and isometric options

I found **no first-party "sprite" or "isometric" endpoint** on fal in the live catalogue searches (UNVERIFIED that none exists; fal's catalogue is large and the model search UI is not fetchable). What exists:

1. **Recraft v3 `digital_illustration/pixel_art` style.** VERIFIED-LIVE as an enum value. Quality for RTS sprites UNVERIFIED. Text-to-image only, so it cannot hold a character across facings. Use for terrain, icons and props, not units.
2. **FLUX.2 [klein] pixel-art LoRA** [`adirik/pixel-art-lora-flux.2-klein-4B`](https://huggingface.co/adirik/pixel-art-lora-flux.2-klein-4B) (Apache-2.0 per its model card; trigger word `PXART4`; trained for 512x512 on klein-4B-base). fal LoRA endpoints accept a Hugging Face repo id in `loras[].path`. Whether fal loads this exact repo on `fal-ai/flux-2/klein/4b/base/lora` is **UNVERIFIED**. A LoRA trained for klein-4B-base must not be used on the FLUX.2 [dev] endpoints (`flux-2/lora`) or on the 9B klein endpoints; the base model has to match.
3. A Civitai LoRA for klein 9B ([High Resolution Pixel Art](https://civitai.com/models/2606611/high-resolution-pixel-art)) states a pixel size of 4 and advises nearest-neighbour downscale by 4 then upscale. That advice supports our "generate large, snap later" approach. It is a file on Civitai, not an fal-hosted model; using it requires a public URL to the weights (UNVERIFIED that fal can fetch it).
4. **Camera-angle LoRAs for facing variants**: `fal-ai/flux-2-lora-gallery/multiple-angles` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/flux-2-lora-gallery/multiple-angles), $0.021 per processed MP) and `fal-ai/qwen-image-edit-2511-multiple-angles` ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/qwen-image-edit-2511-multiple-angles), $0.035 per MP). Inputs: `image_urls`, `horizontal_angle` 0 to 360 (0 = front, 90 = right, 180 = back), `vertical_angle` (0 to 60 for FLUX.2 gallery; -30 to 90 for Qwen), `zoom` 0 to 10, `lora_scale`, `seed`; Qwen also has `negative_prompt` and `additional_prompt`. These are the only fal endpoints I found with a numeric rotation control. They are trained on general images, so pixel-art fidelity is **UNVERIFIED**; try them as the first choice for direction variants and compare with prompt-only edits.
5. FLUX.1 [dev] LoRA endpoint `fal-ai/flux-lora` and `fal-ai/flux-kontext-lora` exist, with `loras: [{path, scale}]`. Same caveat on weights availability.

### 2.4 Per-model strengths and weaknesses (judgement; no generation was run)

| Model | Strengths | Weaknesses | Recommended role |
| --- | --- | --- | --- |
| Nano Banana Pro | Strongest reasoning and instruction following of the family; handles multi-reference style transfer well per [fal's guide](https://fal.ai/learn/tools/how-to-use-nano-banana-pro). | 2x to 4x the price of the alternatives. Output carries Google's invisible SynthID watermark ([Google docs](https://ai.google.dev/gemini-api/docs/generate-content/image-generation)). | Style anchor |
| Nano Banana 2 edit | Mask-free edits, many references, cheap. | Not pixel-exact; tends to smooth chunky pixels. Seed behaviour UNVERIFIED. | New units, buildings, portraits |
| Nano Banana (v1) edit | Cheapest flat price ($0.0398); fine for "same thing, new pose". | Weaker with long prompts; reference limit unclear. | Facing and frame variants, effects |
| FLUX.1 Kontext [pro] | Built for "keep the character, change one thing"; single clean input. | One reference only (use `/multi` for two); no negative prompt; default jpeg. | Facing variants when NB drifts |
| FLUX.2 [pro]/[flex] edit | Predictable, up to 9 or 10 refs, `@`-style index references per [fal](https://fal.ai/learn/tools/best-image-to-image-apis-2026). | Price grows with every input megapixel. | Anchor + role + facing multi-ref sets |
| FLUX.2 [klein] 9B/4B edit | Cheapest (about $0.011 per MP), 4 steps, LoRA variants take `negative_prompt`. | Max 4 refs; less instruction-faithful. | Budget fallback, pixel-LoRA route |
| GPT Image 2.5 | 16 refs, mask input, can render clean small text. | No seed; token pricing is high and variable; may re-render rather than preserve. | Last-resort fix-ups, masked repairs |
| Seedream 4.5 edit | 10 refs, $0.04 flat. | Output size floor is large (width/height 1920 to 4096 or a large pixel count), so wasteful for sprites. | Icons/portraits only if preferred |
| Recraft v3 pixel_art | The only first-party pixel style flag; `colors` palette hint. | No refs, no seed, 1000 char prompt cap. | Terrain textures, icons |

Strengths/weaknesses above combine fal's own descriptions with general knowledge. Benchmark the shortlist with 5 prompts each before locking the table in section 7.

---

## 3. (b) Alpha extraction

### 3.1 Recommended order

1. **Local chroma key** (free, deterministic, no network): all sprites are generated on a flat key colour (section 6.2). Use this first.
2. **`fal-ai/birefnet/v2`** when the key check fails (colour spill, key colour in subject, soft glow). VERIFIED-LIVE schema: `image_url` (required), `model` one of General Use (Light), General Use (Light 2K), General Use (Heavy), Matting, Portrait, General Use (Dynamic) (default Light), `operating_resolution` 1024x1024 / 2048x2048 / 2304x2304 (2304 only for Dynamic), `refine_foreground` (default true), `output_mask`, `mask_only`, `output_format` webp/png/gif (default png), `sync_mode`. Output: `image` (transparent file) and `mask_image`. [Schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/birefnet/v2).
   - **Price conflict**: the model's own `llms.txt` shows $0 per compute second, and [fal's roundup](https://fal.ai/learn/tools/best-background-remover-apis-2026) quotes $0.0008 per compute second. Treat as under a cent per call (UNVERIFIED exact); check with the pricing API at run time.
3. **`fal-ai/bria/background/remove`** (Bria RMBG 2.0): `image_url`, optional `prompt` (change what the cutout keeps), `sync_mode`; output `image`. $0.018 per image, $0.03 with a prompt ([price](https://fal.ai/models/fal-ai/bria/background/remove/llms.txt)). Fal's page says it is trained on licensed data and cleared for commercial use. Choose it when licensing provenance matters more than cost.
4. `fal-ai/imageutils/rembg` (`image_url`, `crop_to_bbox`) is the cheap baseline ([schema](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/imageutils/rembg)); `fal-ai/ideogram/remove-background` is $0.01 per image. Neither is needed.

For pixel art, after any matte, **threshold alpha to binary** (at 0.5) after the final downscale. Soft alpha edges ruin the look and the 1 px outline pass.

### 3.2 Chroma-key fallback guidance (our own method, not from a source)

- Key colours: `#00FF00` by default, `#0000FF` for green-skinned or foliage subjects. **Never magenta**, which is reserved for the team-colour mask.
- Estimate the real key from the median of the image border pixels, not from the nominal value; models drift by several RGB units and JPEG adds noise. Always request PNG.
- Alpha = smoothstep of colour distance (Lab) from the key between two thresholds (start near 12 and 40 in Lab units; untuned).
- Despill after keying: for a green key clamp G to at most the average of R and B on edge pixels; mirror that for a blue key.
- Check after keying: fraction of semi-transparent pixels, leftover key-coloured pixels inside the bbox, the alpha bbox touching the border. Failing any check triggers the BiRefNet fallback once, then a regeneration.
- Do the keying at full generated resolution, then downscale premultiplied, then threshold.

---

## 4. (d) The fal REST/queue protocol from a browser with plain `fetch`

(Placed before the craft sections because the add-on depends on it.)

### 4.1 Auth and hosts

- Header on every call: `Authorization: Key <FAL_KEY>`. VERIFIED-SRC in [fal-js request.ts](https://github.com/fal-ai/fal-js/blob/main/libs/client/src/request.ts) and the [docs curl examples](https://fal.ai/docs/documentation/model-apis/inference/queue.md).
- Queue host: `https://queue.fal.run`. Sync host: `https://fal.run` (blocks until done; avoid for batches).
- Storage REST host used by the current SDK: `https://rest.fal.ai` ([config.ts](https://github.com/fal-ai/fal-js/blob/main/libs/client/src/config.ts)). The older `rest.alpha.fal.ai` also answered my probe.
- Pricing/platform API: `https://api.fal.ai/v1/...`.

### 4.2 Submit, status, result (VERIFIED-LIVE docs; [queue docs](https://fal.ai/docs/documentation/model-apis/inference/queue.md))

```
POST https://queue.fal.run/<endpoint-id>          body = model input JSON
  -> { request_id, response_url, status_url, cancel_url, queue_position }
GET  <status_url>                                  -> { status: IN_QUEUE | IN_PROGRESS | COMPLETED, ... , error?, error_type? }
GET  <response_url>                                -> model output JSON (images[] ...)
PUT  <cancel_url>                                  -> 200 {"status":"OK"} | 202 CANCELLATION_REQUESTED | 400 ALREADY_COMPLETED | 404 NOT_FOUND
GET  <status_url>/stream                           -> text/event-stream of the same status objects (optional)
```

Implementation rules:

- **Use the `status_url`, `response_url` and `cancel_url` returned by submit verbatim.** The docs state that these URLs contain only the owner and app (for example `fal-ai/flux`), and a hand-built URL containing the full endpoint path (for example `.../fal-ai/flux/schnell/requests/...`) returns 405. The per-endpoint OpenAPI file shows the full path, so do not construct URLs from it. This matters for multi-segment ids such as `fal-ai/flux-2/klein/9b/edit`.
- Poll `status_url` with backoff (1.5 s start, x1.3, cap 5 s) and a hard deadline (suggest 5 min per request). When `COMPLETED`, check `error`/`error_type` before fetching `response_url`.
- Optional headers: `X-Fal-No-Retry: 1` (disable automatic retries; fal otherwise retries runner failures up to 10 times), `X-Fal-Request-Start-Timeout: <s>` (server-side start deadline), `X-Fal-Queue-Priority: low`, `X-Fal-Object-Lifecycle-Preference: {"expiration_duration_seconds": N, "initial_acl": ...}` ([platform headers](https://fal.ai/docs/documentation/model-apis/common-parameters.md)). My preflight probe accepted all of these custom headers.
- Billing: only successful outputs are billed; server errors (5xx) and queue wait are free; a 422 from invalid input may still be billed if a runner spent GPU time ([FAQ](https://fal.ai/docs/documentation/model-apis/faq.md)). Content-policy rejections are non-retryable 422s.
- Concurrency: a new account is limited to **2 concurrent in-progress requests**, rising to 40 as credits are bought. Queued requests wait and are not rejected; a raw 429 `concurrent_requests_limit` carries `X-Fal-needs-retry: 1` and should be retried with exponential backoff ([concurrency docs](https://fal.ai/docs/documentation/model-apis/concurrency-limits.md)). The batch scheduler should default to concurrency 2 and let the user raise it.
- Output URLs are public CDN links, kept at least 7 days by default ([FAQ](https://fal.ai/docs/documentation/model-apis/faq.md)); the platform headers page says retention is forever and public unless configured. Download every result into our cache straight away.

Minimal client sketch (illustrative, not executed; no dependency):

```ts
const QUEUE = 'https://queue.fal.run';
type Handle = { request_id: string; status_url: string; response_url: string; cancel_url: string };

async function falJson(res: Response) {
  if (!res.ok) throw Object.assign(new Error(`fal ${res.status}`), { status: res.status, body: await res.text() });
  return res.json();
}

export async function falRun(endpoint: string, input: object, key: string, signal?: AbortSignal) {
  const h: Handle = await falJson(await fetch(`${QUEUE}/${endpoint}`, {
    method: 'POST', signal,
    headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
  let wait = 1500;
  for (;;) {
    await new Promise((r) => setTimeout(r, wait)); wait = Math.min(wait * 1.3, 5000);
    const s = await falJson(await fetch(h.status_url, { signal, headers: { Authorization: `Key ${key}` } }));
    if (s.status === 'COMPLETED') {
      if (s.error) throw new Error(`fal ${s.error_type ?? 'error'}: ${s.error}`);
      return falJson(await fetch(h.response_url, { signal, headers: { Authorization: `Key ${key}` } }));
    }
  }
}
// Download the image WITHOUT the Authorization header; the CDN does not need the key.
export const falImageBlob = async (url: string) => (await fetch(url)).blob();
```

### 4.3 Getting reference images to fal

Models take **URLs** as inputs. Three ways:

1. **Data URI** (`data:image/png;base64,...`) inside `image_urls` / `image_url`. [fal's CDN page](https://fal.ai/docs/documentation/model-apis/fal-cdn.md) says "some models" accept data URIs and warns against large payloads. Which of our target endpoints accept them is **UNVERIFIED** (the `nano-banana-2` schema explicitly says data URLs work for its pdf/video fields; the image field is silent). Fine for a 64 to 256 px anchor crop; not for 1 MP PNGs.
2. **fal storage upload** (universal): two steps, VERIFIED-SRC from [fal-js storage.ts](https://github.com/fal-ai/fal-js/blob/main/libs/client/src/storage.ts):
   - `POST https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3` with `Authorization: Key ...`, JSON `{content_type, file_name}` -> `{file_url, upload_url}`.
   - `PUT <upload_url>` with the raw bytes and the same `Content-Type`; then use `file_url` as the input URL. Files over 90 MB use a multipart variant we will not need.
   - Optional header `X-Fal-Object-Lifecycle: <json>` is used by the SDK on initiate (my preflight accepted it).
   - Not exercised live (no key). The PUT target hosts `v3.fal.media` and `v3b.fal.media` answered preflights with `access-control-allow-origin: *`, so the PUT should work from a browser.
3. **Reuse previous output URLs** as the next call's references. Cheapest option: an output `url` from call N is a valid input to call N+1 while it lives on the CDN. For anchors, upload once and reuse the `file_url` for the whole batch, then re-upload if it expires.

### 4.4 CORS: probed 2026-11-29 with `curl` from a shell (VERIFIED-LIVE)

| Target | Probe | Result |
| --- | --- | --- |
| `queue.fal.run/<id>` | `OPTIONS` with `Origin`, `Access-Control-Request-Method: POST`, headers `authorization,content-type` | 200, `access-control-allow-origin` echoes the origin, allows `POST`, echoes requested headers, `allow-credentials: true`. Echoed custom `x-fal-*` headers as well. |
| `queue.fal.run/.../requests/<id>/status` | preflight for `GET` and for `PUT` | both 200 with the origin echoed |
| `queue.fal.run` unauthenticated `POST` | actual request | 401 JSON **with** the CORS header, so the browser can read error bodies |
| `rest.fal.ai/storage/upload/initiate` | preflight `POST` with `authorization,content-type,x-fal-object-lifecycle` | 200, origin echoed, methods include POST and PUT |
| `v3.fal.media`, `v3b.fal.media` | preflight `PUT`; `GET` of an output image | `access-control-allow-origin: *` |
| `api.fal.ai/v1/models/pricing` | preflight `GET` | 204, `*` origin, allows `Authorization` |

Consequences: a static page on any origin can call fal directly, and generated images can be fetched into a canvas without tainting it. **Not verified**: an authenticated call end to end, and whether fal changes this policy. Add a startup self-test (a tiny, free request such as `GET https://api.fal.ai/v1/models/pricing?...` with the key, or a deliberately invalid submit) and fall back to a "use a proxy" message if the browser reports a network error.

### 4.5 fal's key-exposure guidance (quote and link)

fal's client documentation says the key cannot live in browser code because the source is visible to anyone, and that browser clients should go through a lightweight server-side proxy that adds the key before forwarding ([Client Setup](https://fal.ai/docs/documentation/model-apis/inference/client-setup.md), [Proxy Setup](https://fal.ai/docs/documentation/model-apis/inference/proxy-setup.md)). Each model's API page repeats the rule: when running code on the client side, do not expose `FAL_KEY` and use a server-side proxy instead (for example [fast-sdxl API page](https://fal.ai/models/fal-ai/fast-sdxl/api)). The [FAQ](https://fal.ai/docs/documentation/model-apis/faq.md) answers "Can I call fal from the browser?" with: yes, but do not expose the key. The SDK itself prints a warning when credentials are set in a browser and offers `suppressLocalCredentialsWarning` ([config.ts](https://github.com/fal-ai/fal-js/blob/main/libs/client/src/config.ts)).

### 4.6 What this means for a bring-your-own-key local app (recommendations)

The guidance targets sites that ship one shared key to many visitors. Our case is one user pasting their own key into their own copy of the app, which is a different threat model. Still:

- Hold the key in memory only by default; offer "remember on this device" as an explicit opt-in (sessionStorage or localStorage). Never write it into the journal, exports, saved projects, logs, telemetry or error text.
- Send it only to `queue.fal.run`, `rest.fal.ai`, `api.fal.ai` (and `fal.run` if used). **Do not send it to `*.fal.media`** when downloading images.
- Restrict `connect-src` in the page CSP to those hosts plus `*.fal.media`; no network call before the user presses Generate (plan requirement), including pricing lookups and the CORS self-test.
- Tell the user to create a **dedicated key** with the `API` preset, an **expiry** (1 hour to 1 year), and an **allowed models** list ([key docs](https://fal.ai/docs/documentation/model-apis/authentication/key-based.md)). The model limit cannot be changed after creation, so the add-on should print the exact list it needs (section 7). fal's spending controls are described as an enterprise-team feature in the FAQ; for individuals the practical cap is the prepaid credit balance.
- The `API` preset is described as able to "create short-lived auth tokens". A token API could replace a long-lived key in the page, but I did not find its endpoint; UNVERIFIED lead for a later iteration.
- Show a pre-run cost estimate and a hard per-batch cap in the UI; abort remaining calls when the cap is reached.
- Honest labelling: status text says "AI generated (fal.ai)" only (plan requirement).

---

## 5. (c) Upscalers and downscalers

Pixel art does not want an AI upscaler. The recommended pipeline is the opposite direction:

1. Generate at about 1 MP with chunky pixels.
2. Downscale to the target cell with an **area/box filter** (canvas `drawImage` with `imageSmoothingQuality = 'high'` is not area-exact; implement a box filter in a small loop on `ImageData`).
3. Quantise to the faction palette (nearest in Lab), no dithering.
4. Display with **integer nearest-neighbour** scaling (`image-rendering: pixelated`).

fal upscalers exist for cases where you want a bigger illustrated asset (portraits, anchor sheet) rather than pixel sprites; none was tested on pixel art:

| Endpoint | Fields | Price | Note |
| --- | --- | --- | --- |
| `fal-ai/seedvr/upscale/image` | `image_url`, `upscale_mode` factor/target, `upscale_factor` 1 to 10, `noise_scale`, `seed`, `output_format` (default jpg) | $0.001 per MP | Cheapest; diffusion-based, will alter pixel structure |
| `fal-ai/esrgan` | `scale` 1 to 8, `model` (includes `RealESRGAN_x4_anime_v3`) | $0.00111 per compute second | Smooths hard edges |
| `fal-ai/aura-sr` | `upscale_factor`, `checkpoint` v1/v2 | listed as $0 per compute second (UNVERIFIED) | |
| `fal-ai/clarity-upscaler` | `creativity`, `resemblance`, `prompt`, `negative_prompt` | $0.03 per MP | Re-imagines detail; do not use for sprites |
| `fal-ai/recraft/upscale/crisp` | `image_url` (PNG only) | not fetched | |

Schemas: [esrgan](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/esrgan), [aura-sr](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/aura-sr), [clarity](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/clarity-upscaler), [seedvr](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/seedvr/upscale/image). Prices from the matching `llms.txt` pages. The rating "do not use for sprites" is judgement.

---

## 6. (e) Sprite craft for RTS art

### 6.1 Facts about the reference games (and what is not verified)

- Five drawn facings mirrored to eight directions is a standard isometric/3/4 technique; two independent write-ups describe exactly that ([sprite-gen release notes](https://github.com/aldegad/sprite-gen/releases/tag/v2.17.0), [voidless](https://voidless.dev/ai-sprite-sheet-generator)). That it is how **Warcraft II** stores units is the owner's statement in the brief; I did not find an authoritative source, so UNVERIFIED for WC2 specifically.
- StarCraft's 16 or 32 pre-rendered facings: stated in the brief, **UNVERIFIED** by me (searches returned no usable source).
- A fan tutorial for Warcraft II-style sprites says four frames are enough to read as movement for small units and an attack can be as short as two frames ([Steam guide](https://steamcommunity.com/sharedfiles/filedetails/?id=1331589562)). That is the only frame-count source I could cite; the table in 6.4 is our own design.
- The "46x38 command icon" size in the brief: UNVERIFIED. We define our own sizes (6.3), so this does not block anything.

We generate **original art**. The structure (slots, facings, states, stages) is what the template copies; no Blizzard file, name or likeness is an input to any prompt (section 8).

### 6.2 Global conventions (decisions for the template)

| Topic | Decision | Why |
| --- | --- | --- |
| Camera | Oblique 3/4 top-down, about 45 degrees pitch, orthographic, no perspective | Matches the genre; keeps buildings and units on one grid |
| Light | Key light from upper left; cast shadow toward lower right; **same for every asset** | One of the most visible consistency cues |
| Shadow | Generate sprites **without** ground shadows; draw a procedural soft ellipse at runtime | Avoids baked shadows being cropped, lets air units float with an offset shadow |
| Outline | Model asked for a dark outline; post-process **re-draws a 1 px outline** from the alpha mask using the darkest palette colour of the local hue | Models vary in outline weight; the outline pass equalises them |
| Palette | Per faction: median-cut of the chosen anchor to 24 to 32 colours + the 3 magenta ramp colours. **Every asset is quantised to it** | Strongest consistency lever |
| Team colour | Team-coloured parts painted as a 3-tone magenta ramp `#7F007F`, `#FF00FF`, `#FF7FFF`; runtime maps pixels with hue near 300 degrees and saturation above 0.5 to a mask, and the ramp index to the team's 3-tone palette | Keeps shading inside the team-coloured area. Needs a per-asset check that magenta appears nowhere else |
| Background | Flat key colour `#00FF00` (or `#0000FF` for green subjects), no gradient, no ground | Cheap, local alpha |
| Margins | Subject fully inside the frame, about 10% margin, anchored so the **ground contact point is at a fixed fraction** of the canvas (for example centre x, 80% y) | Lets the packer align frames without re-detecting feet |
| Mirroring | E-W symmetry through mirroring; keep asymmetric props (shield side, banner) on the **same side of the screen in every facing** or accept visible flipping | Mirroring flips handedness; avoid text or emblems on units |

### 6.3 Size budget (our own targets; tile = 32 x 32 px is assumed)

| Asset | Final cell | Generated at | Notes |
| --- | --- | --- | --- |
| Small unit (worker, melee, ranged, caster) | 48 x 48 | 1024 x 1024 (1:1) | Silhouette must read at 32 to 48 px: one dominant colour cluster, 3 to 4 colours per material, weapons at least 2 px thick, a distinct head/shoulder/weapon shape per role |
| Large unit (siege, air, naval, transport) | 64 x 64 to 96 x 96 | 1:1 | |
| Building | 3 x 3 tiles about 96 x 96 up to 5 x 5 about 160 x 160 | 1:1 | Entrance faces the camera |
| Resource node | 64 x 64 to 96 x 96 | 1:1 | |
| Command / ability icon | 46 x 38 (configurable) | 5:4 (nano-banana aspect `5:4`), then resample to the icon box | Bevelled frame added in code, not by the model |
| Portrait | 50 x 42 or similar (configurable) | 1:1 or 4:5 | Bust, 3/4 toward viewer |
| Terrain tile | 32 x 32 | 1:1 at 1 MP, then tile-crop | |

### 6.4 States and frame counts (our design guidance)

| Asset | States | Frames |
| --- | --- | --- |
| Unit | idle (frame 0 of walk), walk | 4 (small), 5 to 6 (large) |
| Unit | attack | 3 to 4 (wind-up, strike, recover) |
| Unit | death + corpse | 3 + 1 (facing-independent corpse is acceptable to cut cost) |
| Worker | harvest/build | 3 |
| Caster | cast | 3 |
| Building | construction | 3 stages (foundation, half, scaffold) then complete |
| Building | damage | 2 overlays (about 66% and 33% health) |
| Building | destroyed | 1 rubble |
| Building | active (production, powered) | 0 to 3 optional |

Directions stored per unit: **5 (S, SE, E, NE, N)** for the fantasy ruleset, mirrored to 8; **9 stored** for a 16-facing sci-fi ruleset. Buildings have one facing.

### 6.5 Tileset rules

- Base terrains (grass, dirt, sand/snow, water, rock, forest floor): each a seamless texture. Ask for "tileable in all four directions", then **verify** by checking that the left/right and top/bottom edge columns match within a threshold; if not, apply an offset-and-blend repair (offset by half, cross-fade the seam).
- Do **not** ask a model for autotile edge sets. Generate base textures only and build the 16-variant edge set (4-bit corner mask) or the 47-tile blob set procedurally by blending two base textures with a precomputed mask. This is our recommendation; it keeps transitions consistent and avoids per-transition model calls.
- Water: 2 to 4 frame loop by offsetting the texture; no model call needed.
- Cliffs, trees and doodads: generate as separate keyed sprites like buildings.

### 6.6 Prompt templates

Placeholders: `{ruleset_style_guide}` (a short paragraph per ruleset, user-editable), `{faction}`, `{role}` and `{role_description}`, `{state}`, `{direction}`, `{frame_list}`, `{n_frames}`, `{key_color}`, `{palette_hint}`. Substitute before sending; keep the whole prompt under about 2000 characters for the models with short caps (Recraft 1000).

**STYLE_CORE** (prepend to every slot prompt):

```
Original pixel-art game asset for a 1990s-style real-time strategy game. {ruleset_style_guide}
Oblique three-quarter top-down view, camera pitch about 45 degrees, orthographic. Key light from the upper left.
Chunky visible pixels, crisp 1-pixel dark outline, limited palette of at most 24 colours, 3 to 4 tone shading per material, hard edges, no anti-aliasing, no dithering, no gradients, no photographic texture.
Team-colour parts (cloth, banners, trim, lights) painted with a flat three-tone magenta ramp (#7F007F, #FF00FF, #FF7FFF). Magenta appears nowhere else.
The subject is fully inside the frame with a margin of about 10%, standing on a flat solid {key_color} background, with no ground, no cast shadow, no text, no watermark, no frame.
```

**AVOID** (append as "Avoid: ..." in the prompt for models without `negative_prompt`; pass as the `negative_prompt` field on klein-LoRA and Qwen endpoints):

```
photorealism, 3D render, blur, soft gradients, anti-aliased edges, painterly brush strokes, extra limbs, text, letters, logos, watermark, cast shadow, ground plane, perspective distortion, cropped subject, multiple subjects, magenta anywhere except the team-colour parts, gore
```

**T0. Style anchor sheet** (text-to-image, `fal-ai/nano-banana-pro`, `aspect_ratio: "3:2"`, 4 candidates via `num_images` 4 or 4 separate seeds):

```
{STYLE_CORE}
A style reference sheet for the {faction} faction of {ruleset_name}. In one image, in a clean 3 by 2 grid on the {key_color} background: a worker unit, a melee soldier, a ranged unit, a small building, a command icon, and a 5-colour palette swatch strip along the bottom. All items share one consistent pixel size, outline weight, palette and light direction. Faction identity: {faction_description}. Palette direction: {palette_hint}.
{AVOID}
```

**T1. Unit base pose** (edit; `image_urls: [anchor, ...previous roles]`, max 2 to 4 refs):

```
Use image 1 as the strict style reference: copy its pixel size, outline, palette, shading ramps and light direction exactly. Draw a NEW unit in that style: the {faction} {role}, {role_description}. Pose: standing, relaxed, facing {direction} (screen-space), full body, feet on the ground line. {STYLE_CORE minus the first sentence}
{AVOID}
```

**T2. Direction variant** (edit; `image_urls: [base_pose, anchor]`, plus the nearest already-approved facing when available; same seed family):

```
Image 1 is the approved {faction} {role}. Redraw exactly the same character, same costume, colours, proportions, pixel size and outline, turned to face {direction}. Only the rotation changes. Keep the feet on the same ground line and the figure at the same scale and position in the frame. Image 2 is the style anchor for palette and shading. Background stays flat {key_color}.
{AVOID}
```

Try `fal-ai/flux-2-lora-gallery/multiple-angles` first for this slot with `horizontal_angle` set from the table below, and compare against the prompt-only edit (see 6.7).

| Facing | `horizontal_angle` (fal: 0 = front view, 90 = right side, 180 = back; mapping to screen directions is UNVERIFIED, test it) | Mirror source |
| --- | --- | --- |
| S | 0 | none |
| SE | 45 | SW |
| E | 90 | W |
| NE | 135 | NW |
| N | 180 | none |

**T3. Animation strip** (edit; refs `[approved_facing, anchor]`):

```
Image 1 is the approved {faction} {role} facing {direction}. Draw a horizontal strip of {n_frames} equally spaced frames of the same character performing "{state}", left to right. Frames: {frame_list}. Identical character, scale, palette and outline in every frame. Every frame is the same width, the feet touch the same ground line, and nothing overlaps a neighbouring frame. {STYLE_CORE minus the first sentence}
{AVOID}
```

`{frame_list}` examples (own wording): walk, 4 frames: "contact left foot forward; passing, body 1 pixel higher; contact right foot forward; passing, body 1 pixel higher". Attack, 3 frames: "wind-up, weapon raised; strike at full extension; recover". Death, 3 frames: "staggers; falls to one knee; lies collapsed" (keep it bloodless; see safety note below). Use `aspect_ratio` that matches the strip (for 4 frames, `4:1` on Nano Banana 2 or Pro; for other models, ask for a 2 by 2 grid and slice).

**T4. Building (complete)** (edit; refs `[anchor]`):

```
Use image 1 as the strict style reference. Draw the {faction} {building_role}: {building_description}. The building occupies {w} by {h} map tiles seen from the oblique camera, entrance facing the viewer's lower left, roof and walls readable as one silhouette. {STYLE_CORE minus the first sentence}
{AVOID}
```

**T5. Building construction stage / damage / rubble** (edit; refs `[complete_building, anchor]`):

```
Image 1 is the finished {faction} {building_role}. Redraw the same building at {state}: {state_description}. Same footprint, same camera, same palette and pixel size. Keep the ground contact area identical so the stages can be swapped in place.
```

`{state_description}`: stage 1 "bare foundation with a few stacked materials", stage 2 "half-built walls with scaffolding", stage 3 "nearly finished, roof unfinished, scaffolding"; damage "cracked walls and missing roof pieces, small flames only" (66%) and "heavy damage, collapsing sections, smoke" (33%); rubble "a flat low heap of broken stone and timber".

**T6. Icon** (text-to-image or edit; 5:4):

```
{ruleset_style_guide}. A small command icon for "{icon_subject}", one bold object centred on a plain dark {key_color} background, seen straight on, 3 to 4 colours plus outline, chunky pixels, readable at 46 by 38 pixels, no text. Same palette and outline weight as image 1.
{AVOID}
```

For text-to-image on Recraft v3 use `style: "digital_illustration/pixel_art"`, `colors` set from the faction palette, and the same prompt body.

**T7. Portrait** (edit; refs `[unit_base_pose, anchor]`):

```
Image 1 is the {faction} {role}. Paint a shoulder-up portrait of this character looking toward the viewer, three-quarter turn, expressive face, pixel-art style from image 2, plain {key_color} background, no frame, no text.
```

**T8. Terrain base texture** (text-to-image, `fal-ai/flux-2-pro`, `image_size: "square_hd"`, or Recraft v3 pixel_art):

```
Seamless tileable top-down {terrain} ground texture in the style {ruleset_style_guide}. Chunky pixels, limited palette of 6 to 8 colours, low-contrast noise so it repeats without visible seams, no objects, no horizon, no shadows, no text. Tiles perfectly in all four directions.
```

**Safety wording**: war units can trip content filters (`safety_tolerance` exists on the Nano Banana family, 1 to 6, default 4; FLUX pro 1 to 5, default 2). Use "defeated", "collapses" and "bloodless" instead of gore terms, and treat a 422 `content_policy_violation` as non-retryable per [fal FAQ](https://fal.ai/docs/documentation/model-apis/faq.md): reword once, do not loop.

### 6.7 Consistency strategy

1. **Style anchor first.** Generate 3 to 4 anchor candidates; the user picks one. Store the anchor PNG, its prompt, model id, seed, request id and the derived palette in the manifest. Re-upload the anchor to fal storage once per session and reuse its URL.
2. **Per-role reference.** First asset for a role (T1) gets `[anchor]`. Later assets of the same role (T2, T3, T7) get `[approved_base_pose, anchor]`. Never send more than the endpoint's cap (4 for FLUX.2 [dev] and klein, 16 for GPT Image).
3. **Chain the previous output as reference** for direction variants and frames: S -> SE -> E -> NE -> N, each edit also receiving the previous facing, so the character drifts less than if every facing is rederived from the base alone.
4. **Seed policy**: derive `seed = hash32(project_seed, slot_id, attempt)` for models with a `seed` field (all Nano Banana, FLUX, Kontext, Seedream, Qwen; **not** GPT Image, Recraft v3). Same attempt number reproduces only while the model version is unchanged (fal's schema text says same seed + same prompt + same model version gives the same image); store the model id in the manifest and treat a version change as a cache miss. For Nano Banana, determinism is UNVERIFIED, so always cache the downloaded result and never rely on re-running a seed.
5. **Retry and rejection**: up to 3 attempts per slot on the primary model with new seeds, then 1 attempt on the fallback model, then flag for the user. Automated rejection checks (thresholds are starting values, untuned):
   - Alpha bbox touches the border, or bbox height outside 60% to 95% of the frame.
   - Key-colour pixels remain inside the silhouette, or more than 3% semi-transparent pixels after keying.
   - After quantising to the faction palette, mean Lab error above a limit, or fewer than 6 or more than 40 colours before quantising.
   - Magenta ramp pixels outside the expected area, or none where the role requires team colour.
   - Silhouette area differs by more than about 25% from the approved base pose (same role) or by more than 40% across a strip's frames.
   - Ground contact row differs from the template row by more than 3% of the frame.
   - For mirrored pairs, the E sprite compared with its mirror source should not show handed props flipped.
   - Optional: a vision-model check (no cost estimate; UNVERIFIED) for "is this the same character as image 1".
6. **Human gate**: the user approves the anchor and each role's base pose; everything downstream is automatic with the checks above. Keep a rejected-image gallery so a failure does not silently burn credits again.

---

## 7. (f) Recommended model per slot, cost per batch, fallback chain

Prices from section 2 (2026-11-29). All batch totals are **estimates** built from my slot enumeration in section 1, a 1.5x retry factor on generative slots, and the call counts in the next table. They exclude taxes, failed 422 charges and any user-driven regeneration.

| Slot | Primary | Approx. price / call | Fallback 1 | Fallback 2 |
| --- | --- | --- | --- | --- |
| Style anchor | `fal-ai/nano-banana-pro` | $0.15 | `fal-ai/nano-banana-2` ($0.08) | `fal-ai/flux-2-pro` ($0.03) |
| Unit base pose | `fal-ai/nano-banana-2/edit` | $0.08 | `fal-ai/flux-2-pro/edit` (about $0.06) | `fal-ai/flux-2/klein/9b/edit` (about $0.033) |
| Direction variants | `fal-ai/flux-2-lora-gallery/multiple-angles` if it holds pixel style, else `fal-ai/nano-banana/edit` | $0.021/MP or $0.0398 | `fal-ai/flux-pro/kontext` ($0.04) | `fal-ai/qwen-image-edit-2511-multiple-angles` ($0.035/MP) |
| Animation strips | `fal-ai/nano-banana/edit` | $0.0398 | `fal-ai/nano-banana-2/edit` ($0.08) | `fal-ai/flux-2/klein/9b/edit` |
| Buildings and stages | `fal-ai/nano-banana-2/edit` | $0.08 | `fal-ai/flux-2-pro/edit` | `fal-ai/flux-pro/kontext` |
| Icons | `fal-ai/recraft/v3/text-to-image` (`digital_illustration/pixel_art`) | $0.04 | `fal-ai/nano-banana/edit` with anchor | `fal-ai/flux-2/klein/4b/base/lora` + pixel LoRA ($0.016/MP, UNVERIFIED) |
| Portraits | `fal-ai/nano-banana-2/edit` | $0.08 | `fal-ai/nano-banana-pro/edit` ($0.15) | `fal-ai/flux-2-pro/edit` |
| Projectiles / effects | `fal-ai/nano-banana/edit` | $0.0398 | `fal-ai/flux-2/klein/9b/edit` | |
| Terrain base textures | `fal-ai/flux-2-pro` | $0.03 | `fal-ai/recraft/v3/text-to-image` ($0.04) | `fal-ai/flux-2` ($0.012/MP) |
| Alpha | local chroma key | $0 | `fal-ai/birefnet/v2` (under a cent, UNVERIFIED) | `fal-ai/bria/background/remove` ($0.018) |
| Fixes (masked repair, text) | `openai/gpt-image-2.5/sunburst/edit` with `mask_url` | variable | `fal-ai/gpt-image-1.5/edit` | none |

Allowed-model list to paste into the fal key dialog (section 4.6): `fal-ai/nano-banana-pro`, `fal-ai/nano-banana-pro/edit`, `fal-ai/nano-banana-2`, `fal-ai/nano-banana-2/edit`, `fal-ai/nano-banana/edit`, `fal-ai/flux-2-pro`, `fal-ai/flux-2-pro/edit`, `fal-ai/flux-2/klein/9b/edit`, `fal-ai/flux-pro/kontext`, `fal-ai/flux-2-lora-gallery/multiple-angles`, `fal-ai/recraft/v3/text-to-image`, `fal-ai/birefnet/v2`, `fal-ai/bria/background/remove`, `openai/gpt-image-2.5/sunburst/edit`. Exact wildcard support in the allowed-models field is UNVERIFIED.

### 7.1 Cost estimate for one full template

Call counts per faction kit (with the 1.5x retry factor already applied where noted):

| Item | Calls |
| --- | --- |
| Anchor candidates | 4 (no retry factor) |
| Unit base poses | 8 roles x 1.5 = 12 |
| Extra facings | 8 roles x 4 x 1.5 = 48 (sci-fi 16-facing kit: 8 extra, so 96) |
| Animation strips (Tier B only) | 8 roles x 5 facings x 3 states x 1.5 = 180 (sci-fi: 8 roles x 9 x 3 x 1.5 = 324) |
| Buildings and stages | 8 x 7 x 1.5 = 84 |
| Icons | 40 |
| Portraits | 12 |
| Effects | 12 |
| Terrain (per ruleset, not per kit) | 6 base + 12 decorations, x1.5 = 27 |
| Alpha fallbacks | assume the BiRefNet fallback on every asset (worst case) at $0.003 |

Resulting estimates (recommended mix from the table above):

| Scope | Tier A: static facings, no animation strips | Tier B: plus walk/attack/death strips |
| --- | --- | --- |
| One fantasy kit (5 stored facings) | about $13.70 | about $21.40 |
| One sci-fi kit (9 stored facings) | about $15.75 | about $29.60 |
| Terrain per ruleset | about $1.10 | same |
| **Full template: 2 rulesets x 2 factions + 2 terrain sets** | **about $61** | **about $104** |

Sensitivity (same counts, every generative call priced at one model, Tier A / Tier B per fantasy kit): all Nano Banana v1 about $9 / $17; all Nano Banana 2 about $18 / $33; all Nano Banana Pro about $32 / $60; all GPT Image at about $0.22 per high-quality 1024 edit about $47 / $87 (the GPT per-image figure is from a fal article about `gpt-image-2`, UNVERIFIED for 2.5). Using the cheapest viable fallback (klein 9B, about $0.033 per 2-reference call) lands near $8 / $14 per kit.

Add these to the UI estimate: the per-call figures are `unit_price` values and can change; read live prices with the pricing API at the moment the user presses Generate and show the batch cap before the first call.

---

## 8. (g) Legal and ToS notes

These are research notes, not legal advice.

- **User's own key.** Calls bill the user's fal account (prepaid credits expire 365 days after purchase; FAQ). The user is the party accepting fal's terms and each model's terms. The add-on should say so before the first call.
- **fal's statement on licences.** Each model has its own licence; most fal models carry a `Commercial use` badge and `Research only` models are restricted ([FAQ](https://fal.ai/docs/documentation/model-apis/faq.md)). The live model pages for every endpoint in section 2 carry the commercial licence flag in their page data (`licenseType` equal to `commercial` for NB, NB2, NB Pro, NB 2.1, Kontext pro and dev, FLUX.2 edit and pro edit, GPT Image 2 and 2.5, Seedream 4.5, Recraft v3, BiRefNet v2, Bria RMBG, ESRGAN, SeedVR2). VERIFIED-LIVE as page data; the legal text behind the badge was not read for each.
- **FLUX.** The open weights of FLUX.1 [dev] and FLUX.2 [dev] are under a non-commercial licence ([BFL licence](https://bfl.ai/legal/non-commercial-license-terms), [FLUX.2 dev licence](https://huggingface.co/black-forest-labs/FLUX.2-dev/blob/main/LICENSE.md)). fal marks its hosted dev endpoints as commercial, and BFL says use through its API includes commercial rights ([BFL help](https://help.bfl.ai/articles/9272590838-self-serve-dev-license-overview-pricing)). Whether BFL's statement covers fal-hosted `[dev]` and LoRA endpoints is UNVERIFIED. If that matters to the user, prefer `flux-2-pro` and Kontext `[pro]` or a Nano Banana model.
- **OpenAI (GPT Image).** OpenAI's consumer terms assign Output ownership to the user as far as the law allows, and forbid using Output to build competing models ([terms](https://openai.com/policies/row-terms-of-use/)). API use is governed by OpenAI's business terms, which I did not read; UNVERIFIED for fal-hosted GPT Image.
- **Google (Nano Banana).** All images carry an invisible SynthID watermark ([Gemini API docs](https://ai.google.dev/gemini-api/docs/generate-content/image-generation)). Google states it does not claim ownership of content you create with Gemini, but that is a support-forum statement ([Google thread](https://support.google.com/gemini/thread/374564367)), not a licence text; SECONDARY. Do not strip or hide provenance marks and do not describe the art as hand-made.
- **Recraft.** Its API pricing page says users own API-generated images and may use them commercially, but not to train AI models ([Recraft API pricing](https://www.recraft.ai/docs/api-reference/pricing)). That applies to Recraft's own API; terms for the fal-hosted route UNVERIFIED.
- **Bria RMBG 2.0.** Fal's page says commercial use with licensed training data (VERIFIED-LIVE page text).
- **Seedream.** The fal model page says commercial use via fal's partner agreement (page text). ByteDance's own terms not read.
- **Third-party LoRAs.** The klein pixel-art LoRA above is Apache-2.0 per its model card ([HF](https://huggingface.co/adirik/pixel-art-lora-flux.2-klein-4B)); check each LoRA's licence and training data before shipping its output.
- **Data handling.** Output URLs are public by default and inputs are uploaded to fal's CDN, so do not upload personal or confidential images. Use `X-Fal-Object-Lifecycle-Preference` to set expiry/ACL where needed ([platform headers](https://fal.ai/docs/documentation/model-apis/common-parameters.md), [File Access Controls](https://fal.ai/docs/documentation/model-apis/file-access-controls.md)).
- **Original art only.** Prompts must never name Blizzard titles, characters, factions, or sprite files, and no Blizzard asset (ripped sprite, icon, portrait, palette dump) may be uploaded as a reference image. The template copies the **slot structure** (roster by role, facings, states, stages, icon and portrait sizes, terrain rules) only. Do not use spriter-site rips as style references either. Names, text and likenesses in the output must be original. A "looks like a famous character" check belongs in the human approval gate for the anchor and base poses.
- **Honesty in the product.** Status text uses "AI generated (fal.ai)" and nothing stronger; keep the model id and request id per asset in the manifest for provenance.

---

## 9. Implementation checklist for R6 (derived from the above)

1. `falRun` fetch client as in 4.2, with abort, backoff, deadline, concurrency limit 2, and a per-batch spend cap. No network before the Generate press.
2. Reference upload: data URI for tiny refs, otherwise `rest.fal.ai` initiate + PUT; cache the returned `file_url` per session.
3. Post-process in canvas/OffscreenCanvas: key, despill, trim, area downscale, palette quantise, binary alpha, 1 px outline, team-colour mask extraction, sheet packing with fixed ground line.
4. Manifest per asset: slot id, endpoint id, full input (without key), seed, request id, output URL (may expire), sha256 of final PNG, checks passed, label "AI generated (fal.ai)".
5. Rejection checks from 6.7 as pure functions with unit tests on synthetic images; no network needed.
6. Cost preview: use known prices from section 2 offline, optionally refresh via the pricing API after the user starts a batch.
7. Self-test for CORS on first use; clear error text if a browser blocks the call.

## 10. Open items (all UNVERIFIED unless noted)

- Any authenticated call (submit, upload, status, result, pricing API with an `API`-preset key).
- Whether data URIs work in `image_urls` for each target endpoint.
- Real reference-image caps for Nano Banana v1/2/Pro on fal (the schema has none).
- Seed determinism for Nano Banana.
- Pixel-art fidelity of every model, of the `multiple-angles` LoRAs, and of the klein pixel LoRA on fal.
- BiRefNet v2 and AuraSR actual prices (the sources disagree or show $0).
- Transparent background support in GPT Image 2 versus 2.5 on fal (reported removed for 2 by a third-party source; OpenAI's current guide describes transparent backgrounds without scoping them to a model).
- Warcraft II and StarCraft facing and frame counts, and the 46x38 icon size (taken from the brief).
- Allowed-models wildcard support in fal key creation; the short-lived token endpoint.
- Legal texts behind each model's commercial badge, OpenAI business/API terms for fal-hosted GPT Image.

Content was rephrased for compliance with licensing restrictions; quoted fragments are short and linked to their source.
