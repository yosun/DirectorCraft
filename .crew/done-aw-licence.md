# Done: ART-LICENCE (AWSCraft stage 2)

## What changed
Research and one document. No code changed.

## Files
- `<repo>/docs/aws-art-licensing.md` (new): summary verdict, verdict table for (a) to (h), repo state and replaceability, recommendation, paste-ready question for `trademarks@amazon.com`, sources with retrieval date 2026-12-02, list of unknowns.
- `<repo>/.crew/done-aw-licence.md` (this file).

## Verdicts (full reasoning in the doc)
a permitted; b unclear; c not permitted; d not permitted; e not permitted; f unclear; g permitted; h permitted.
"not permitted" means outside AWS's stated grant, where the Trademark Guidelines (s.3(d)) require prior written permission. It is not a prediction of AWS's reaction.

## Findings worth the owner's attention
- Neither the 2026 package (8,426 zip entries: SVG and PNG only) nor the 2014 deck contains licence text. The only grant is the icons page and deck wording about architecture diagrams and similar materials.
- The 2026 deck forbids cropping, flipping, rotating, reshaping and recolouring icons. Our sprites are outlined and shaded, so they break that regardless of scope.
- Trademark Guidelines s.7 bars an AWS mark inside a product name. "AWSCraft" does that. I did not check whether it is user-visible.
- The 2014-derived sprites are in git history (commit e57341b). The repo has no remote. Removing `assets/sprites/` from the tree will not remove them from history before any public push.

## Checks run
No code checks (no code changed). Commands used for evidence, all read-only:
- `unzip -l` on the icon package and PPTX toolkits zip; slide-text extraction by Python over `ppt/slides/*.xml` for the 2026 decks (light and dark) and `.tmp/aws-simple-icons-2014/`.
- `web_fetch` of: aws.amazon.com/architecture/icons/, /trademark-guidelines/, /terms/, /service-terms/, /agreement/ (via curl, page saved under /tmp/lic), /legal/aws-ip-license-terms, and the AWS News Blog icon announcement.
- `git show --stat e57341b`, `git ls-files packages/domain-aws/assets/sprites` (25 tracked, 24 in that commit), `git remote -v` (none).
- Typecheck, vitest, check:imports and check-colors were not run; nothing to check.

## Not done or blocked
- The icons page text had no FAQ or terms section; its JS-rendered HTML was searched for one (none found). No lawyer-grade review; US and EMEA text only, English only.
- The 2014 SVG/EPS zip is not served by AWS, so I could not read any licence that shipped with it.
- I did not read RENDER's asset-pack code; the `historical` | `original` pack description is from the brief.
- Contact route used: `trademarks@amazon.com`, published in s.16 of the Trademark Guidelines. Nothing was sent.

## Flake rates
Not applicable.

## Assumptions
- Service icons are treated as AWS Marks (Guidelines s.2(iv)). Not stated for icons in the text.
- The Customer Agreement's "AWS Content" may or may not include the icon package; recorded as unknown.

## Requests made
None. `.crew/aws-contract-requests.md` untouched.

## Git
Committed only my own paths: `e520d95` (docs/aws-art-licensing.md) and `20a0f67` (this file, as first written).
