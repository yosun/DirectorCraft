# Stream ART-LICENCE: what the AWS artwork terms actually allow

Owns only `docs/aws-art-licensing.md`. Research and report. Change no code.

## Goal
The owner asks: investigate the actual licensing terms for the historical (2014 AWS Simple Icons v2.4) and current (Architecture Icons, release 24-2026.07.31) AWS artwork, and keep potentially restricted assets replaceable. Do not publish them until permitted use is established. Establish what is known, what is not, and what the owner must decide.

## Do
1. Read the primary sources: the official architecture icons page and its FAQ/terms text, the downloaded package (`~/Downloads/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92 (1)`: look for any terms text, deck, readme) and the two decks (`.tmp/aws-simple-icons-2014/AWS_Simple_Icons_ppt_v2.4.pptx` slide text; the 2026 PPTX toolkits if in Downloads). Then AWS Trademark Guidelines, AWS Site Terms (content/trademark sections), the AWS Customer Agreement/Service Terms where they speak about marks, and the "Using the AWS logo/marks" guidance for partners and for games or software. Use `web_fetch` / web search; cite each with a link. Never quote more than 30 consecutive words from one source; paraphrase and mark "rephrased for compliance".
2. Answer, each with a verdict `permitted | not permitted | unclear` and the source: (a) use of the icons in architecture diagrams; (b) use inside a software product's UI as an icon of the service it represents (a console-like tool); (c) use as the body of an in-world sprite in a game-like interface, scaled, outlined, shaded; (d) modification (recolour, crop, rotate, extrude); (e) redistribution inside a public repository and a hosted site; (f) the 2014 set specifically, given AWS stopped serving it; (g) the AWS name and service names as text labels; (h) a statement that the app is not affiliated.
3. Say plainly what a careful owner would do: ask AWS (name the contact route in the sources: the trademark/`aws-trademarks` address or form if published), ship `original` artwork until answered, or use only icons in the permitted manner (for example unaltered Architecture Icons as UI glyphs in the inspector and command card, never as world sprites). Include a short "Question to send AWS" the owner can paste.
4. Describe the replaceability the code already has (assets/LICENSE-NOTE.md; stage-1 sprite removal path) and what RENDER is adding (asset packs `historical` | `original`, default `original` in production builds). Do not edit those files.

## Output
`docs/aws-art-licensing.md`: summary verdict first (3 to 6 lines), the question table, sources with dates retrieved, the recommendation, the paste-ready question, and the list of things you could not determine. End with `.crew/done-aw-licence.md`.
