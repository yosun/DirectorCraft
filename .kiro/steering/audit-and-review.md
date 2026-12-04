---
inclusion: manual
---

# Audit and independent review (run with `/audit-and-review`)

Auditors and reviewers REPORT ONLY. They did not build the thing they judge.

## Scope

- Edit no source, test, doc or steering file. Commit and push nothing.
- Write only to your own report file and evidence folder, for example `.crew/audit/<id>-<name>.md` and `.crew/audit/<id>-evidence/`, or `.crew/final-review.md` and `.crew/review-evidence/`. Adversarial scripts go in the evidence folder, never in `e2e/`.
- In a round with several auditors, one owns dev servers, `vite preview` and Playwright. The others start none and use static reads, `pnpm typecheck`, `pnpm test`, `pnpm check:imports` and read-only git, with `TMPDIR=$PWD/.tmp`.

## Audit committed HEAD, not the working tree

Another agent may be editing the tree. Run `git archive HEAD` into a project-local folder (for example `.tmp/f1-src`), `pnpm install --frozen-lockfile --offline --store-dir <repo>/.pnpm-store`, build, and serve with `vite preview` on a distinct port with `--strictPort`. Never write to `/tmp`. Drive the UI with real `page.mouse` and `page.keyboard` input only, and read results through `window.__dc`.

## Cloud access is read-only

Only describe, get and list calls. Never create, update, delete, upload, invalidate or deploy. Never print a secret or credential. Redact account ids to the last four digits. When credentials are unavailable, mark the live check BLOCKED with the exact reason.

## Report shape

1. A verdict first, with what was re-run and what was only read.
2. Findings in a table: severity (Critical, High, Medium, Low, Info), id, finding, location with file and line, suggested fix. Merge duplicates across auditors and say so.
3. Every unrun or blocked check by name with the exact reason.
4. Then the owner or conductor decides what to fix.

## A verification pass that worked

The first audit round (A1 verification, A2 code and architecture, A3 security and hosting) found no Critical or High issues and 9 Medium ones, among them a journal store that stopped at the first corrupt record, a probe that was not strictly read-only, and a minimum TLS version of 1.0 on the default CloudFront certificate. The fixes were journal quarantine and versioning, frozen probe copies and a custom domain with TLS 1.2 as the minimum.
