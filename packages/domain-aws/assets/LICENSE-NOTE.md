# AWS artwork: licence note (workstream G2)

Date verified: 2026-11-29. Decision: **NOT BUNDLED. Original placeholder art is used. Status: BLOCKED (licence not clear).**

## What was checked

| Item | Source | Finding |
| --- | --- | --- |
| Official page | https://aws.amazon.com/architecture/icons/ (fetched 2026-11-29) | Offers `Icon-package_07312026` (Architecture Service/Resource/Category/Group icons, SVG+PNG, release 24-2026.07.31) and two PPTX toolkits. Page text: "We allow customers and partners to use these toolkits and assets to create architecture diagrams." Icons may go into "whitepapers, presentations, data sheets, and posters". |
| Guidelines inside the official PPTX deck (slides 5, 14, 15) | `AWS-Architecture-Icons-Deck_For-Light-BG_07312026.pptx`, downloaded from the page's link | Scope is "customers and partners can use AWS icons to create architecture diagrams" and "technical material". Do-not list: crop service icons, flip or rotate icons, change icon shapes, resize group icons; icons are used "at their predefined size, color and format in diagrams". |
| Licence file in the icon ZIP | `Icon-package_07312026.zip` | None. The package contains only SVG/PNG files, no terms text. |
| 2011 shaded "AWS Simple Icons" | https://aws.amazon.com/blogs/aws/introducing-aws-simple-icons-for-your-architecture-diagrams/ (2011 post) | The official page no longer offers that set. A third-party summary says the set still circulating is not maintained by AWS. Not obtainable from an official source; third-party mirrors are forbidden by steering (asset policy iv). |

## Decision and reasoning

1. The spec wants icons as in-world isometric unit bodies (extruded, shaded, rotated into an isometric projection) inside a distributed offline game-like app. The published permission is for architecture diagrams and technical material, and the guideline text forbids rotating, flipping and changing icon shapes. Using the icons as game unit bodies, and redistributing them inside a built app, is therefore not clearly permitted.
2. The shaded Simple Icons the spec names are not available from an official source.
3. Quality rule: "If terms forbid bundling or cannot be verified, do not bundle; report the blocker explicitly and use clearly labeled placeholders."

So nothing from the AWS icon package is copied into this repository. The downloaded archives live only in the gitignored `.tmp/` folder.

## What ships instead

- In-world bodies, portraits and inspector art are **original drawings** made by `src/render/art.ts` and `src/render/svgArt.ts` (isometric blocks plus a text service name). They are labelled "placeholder art" in the UI inspector footer.
- Every archetype maps to its art in `assets/manifest.json` (`art` = placeholder generator key, `official` = optional path of an official file, currently `null`).

## Asset-swap path (when AWS confirms the terms or the user supplies licensed files)

1. Put the licensed SVG under `packages/domain-aws/assets/official/` and record source URL, terms quote and date in this file.
2. Set `official.inspector` (Architecture Icon) and/or `official.world` (silhouette) for the archetype in `assets/manifest.json`.
3. `src/render/manifest.ts` already prefers `official.*` when the file exists in the bundle (loaded with Vite `import.meta.glob`, local only, no CDN); otherwise it falls back to the placeholder generator. No renderer code changes.

## Trademark note

Service names appear as plain text labels ("EC2", "ALB", "Route 53", "RDS", "S3"). No AWS logo or icon is reproduced.
