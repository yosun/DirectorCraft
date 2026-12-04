# RS1 done: fal.ai RTS art research

Output: <repo>/.crew/rts/art-models.md (sections a to g plus an implementer checklist). Nothing else was written; no commits, installs, builds or servers.
Verified live on 2026-11-29: endpoint ids and input/output schemas (fal OpenAPI), prices (model llms.txt pages and fal.ai/pricing), queue protocol docs, and CORS preflights with curl. Queue, storage and CDN all allow browser calls from any origin, so no npm dependency is needed. fal's official advice is still to use a server proxy, quoted with links.
Recommended: nano-banana-pro for the style anchor, nano-banana-2/edit and nano-banana/edit for everything after, local chroma key then birefnet/v2 for alpha. Estimated full template (2 rulesets x 2 factions) is about $61 (static facings) to $104 (with animation strips).
UNVERIFIED (listed in section 10): any authenticated call (no key), data-URI support per model, pixel-art quality of every model and the pixel/angle LoRAs, Warcraft II and StarCraft facing and icon numbers, birefnet price (sources conflict), gpt-image-2 transparency.
Findings that change the design: most edit models have no negative_prompt, GPT Image has no seed, status/result URLs must be taken from the submit response, and the key must never go to the media CDN.
