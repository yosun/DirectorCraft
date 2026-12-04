# AWS artwork: licence note

Updated 2026-12-02 on the owner's instruction to use the 2014 AWS Simple Icons v2.4 as the visual ground truth. It replaces the 2026-11-29 note (decision then: not bundled, original placeholders). **Status: bundled as derived sprites, owner-directed, licence NOT cleared for this use. The owner must ratify before the build is deployed or published.**

## Sources that were inspected

| Item | Source | What was checked |
| --- | --- | --- |
| 2014 deck "AWS Simple Icons" **v2.4**, last updated 1/28/2014 (printed on slide 1) | AWS's own URL `http://media.amazonwebservices.com/architecturecenter/icons/AWS_Simple_Icons_ppt.pptx`, retrieved from the Internet Archive capture of 2015-08-10 (AWS no longer serves it; the SVG/EPS zip of that generation is archived only as a 403) | Opened the deck, listed its 24 slides, 194 picture placements, 172 unique images (`assets/registry/historical-2014.generated.json`). Viewed the icons used here on contact sheets before choosing them. |
| Current Architecture Icons, package `Icon-package_07312026` (release 24-2026.07.31) | `https://aws.amazon.com/architecture/icons/`, already downloaded by the owner | 4,035 files indexed into 810 canonical entries: 305 services, 466 resources, 26 categories, 13 groups (`assets/registry/modern-2026.generated.json`). Nothing from this package is copied into the repository; the registry stores relative paths only. |

## Terms found

- The v2.4 deck carries "usage guidelines" only: use the icons in architecture diagrams, always label them, "Check to make sure you have the most recent set". It contains no licence text and no grant for other uses.
- The 2026 package (and the page that offers it) allows use "to create architecture diagrams" and in whitepapers, presentations, data sheets and posters; its deck says not to crop, flip, rotate or reshape icons. It has no licence file.
- Neither source grants permission to use the artwork as game sprites inside a distributed app. Using it that way is **not clearly permitted**. This is the open item.

## What is in the repository

- `assets/sprites/h2014-image<N>.png` (12 files): the v2.4 pictures named in `assets/registry/aws-assets.json`, scaled up, with a cleaned alpha edge and a 2 px dark outline. The drawing is not recoloured or reshaped. `*.sil.png` are black silhouettes used for cast shadows.
- `assets/pipeline/build-sprites.mjs` makes them from the deck; the deck itself stays in the gitignored `.tmp/`.
- Nothing from the 2026 package is bundled.

## What the owner can do

1. Ratify the use (or obtain AWS's written permission) and keep this folder, or
2. Remove `assets/sprites/` and set `historical.image` to `null` in the registry: the renderer then falls back to the original placeholder painters in `src/render/art.ts` (the pad stays, the sprite is skipped). No other code changes.

## Trademark note

The sprites are AWS service marks. The app is not affiliated with or endorsed by Amazon Web Services; the text labels use the service names as plain text.
