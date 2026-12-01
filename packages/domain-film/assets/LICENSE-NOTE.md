# domain-film assets

## woman-casual.glb (rigged performer body)

- Asset: "Woman Casual" by Quaternius, rigged humanoid (HumanArmature skin), 11 clips including `Female_Walk` and `Female_Idle`.
- Source page: https://poly.pizza/m/jpKRgGDxhk (page lists "Public Domain (CC0)", "Animated", "FBX/GLTF format", author Quaternius).
- Direct file: https://static.poly.pizza/51d5abdd-bb87-4b8d-9967-21738ffb8437.glb (link found in the source page HTML), 586,108 bytes (under the 3 MB cap).
- License: CC0 1.0 per the poly.pizza source page. Quaternius.com's own pack page ("Ultimate Modular Women Pack") says "free to use in personal and commercial projects"; its CC0 label was not shown in the text we could fetch, so the CC0 claim rests on poly.pizza's listing of the same author's model.
- Date verified: 2026-11-29. Decision: bundle. No Draco/meshopt/KTX: the file uses no glTF extensions, so no decoder is fetched at runtime.
- One character is reused for all performers; the Shirt material is tinted per performer, and a name label identifies each.
- Asset-swap path: replace this file (keep clip names ending `Walk` / `Idle`, material named `Shirt`) or change `PERFORMER_MODEL` in `src/stage/Scene.tsx`.

## Not used

Procedural capsule mannequins were the R-l fallback and were removed once this GLB verified.
