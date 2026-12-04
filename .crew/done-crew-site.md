# done: crew-site (CSP switch, helper download, HTTPS proof), 2026-12-03

Nothing was deployed. No AWS call was made. Commit: `feat(site): allow the local helper in the CSP and publish the helper file`.

## Files
- `infra/lib/csp.ts`: `CREW_BRIDGE_ORIGINS`, `CspSettings.crewBridge`; when true `connect-src` gains exactly `http://127.0.0.1:1337` and `http://localhost:1337`.
- `apps/host/src/csp.ts`: same `CREW_BRIDGE_ORIGINS` list (the drift test compares them).
- `infra/lib/hosting-config.ts`, `infra/hosting.config.json`: `securityHeaders.crewBridge: true`; new `cacheControl.helperFile: "no-cache"`.
- `apps/host/scripts/helper-file.ts` (new), `apps/host/vite.config.ts` (3 lines: import, plugin, comment): build-only Vite plugin emitting `crew-bridge.mjs` and `crew-bridge.mjs.sha256` (sha256sum format) from `scripts/crew-bridge.mjs`, one read, so the sum names the shipped bytes. `vite dev` untouched. No `package.json` change was needed.
- `infra/deploy/site-files.mjs`: `.mjs` and `.sha256` content types, `helperFile` cache class for the two keys only. `publish.mjs` needed no change (it already uploads every file with the spec's content type and cache control and invalidates changed non-hashed paths).
- `infra/deploy/validate-site.mjs`: accepts exactly those two files (any other `.mjs`/`.sha256` is "unexpected file type"); both are required; fails when the checksum is not a 64-hex digest or does not match; the helper is scanned for credentials and the account id and may name only loopback, this site, `bridge.invalid`, `www.apple.com` (plist DOCTYPE) and `nodejs.org` (error text) plus the documentation hosts; the credential-NAME rule (`aws_secret_access_key`) is skipped for the helper only, because the helper's redaction regex names them. `http://127.0.0.1:1337` is a documented warning like 8788/8789 (both older literals still accepted); `directorcraft.tech` and `www.directorcraft.tech` are allowed in the app bundle (the install command shows the site URL).
- `infra/deploy/verify-live.mjs`: new live check that both helper files are byte-identical, `no-cache`, right content type (runs only when the build has them).
- `infra/deploy/config.mjs`: `scripts/crew-bridge.mjs` added to `BUILD_INPUTS`, so an uncommitted edit to the helper stops a working-tree deploy.
- Tests: `infra/test/csp.test.ts`, `infra/test/site-stack.test.ts`, `infra/test/helper-file.test.ts` (new), `infra/deploy/{validate-site,manifest,publish,verify-live}.test.mjs`. Docs: `infra/README.md` (section "CrewCraft helper", caching table, deploy steps).

## HTTPS proof (observed, real browser)
Harness (throwaway, not committed): `.tmp/https-proof/proof.mjs`, results `.tmp/https-proof/run-*.json`, cert from `openssl req -x509` in the same folder.
- Browser: Playwright Chromium **159.0.8154.6** (headless), `PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`, own script and port 4951, `ignoreHTTPSErrors: true`.
- Page: `https://proof.directorcraft.test:4951` (self-signed), one external script (the policy forbids inline script), served with the EXACT string from `effectiveContentSecurityPolicy(hostingConfig.securityHeaders)`: `connect-src 'self' blob: https://queue.fal.run https://rest.fal.ai https://*.fal.media http://127.0.0.1:1337 http://localhost:1337`, ending in `upgrade-insecure-requests`. Variant B is the same string with `; upgrade-insecure-requests` removed.
- A page served from loopback is never a Local Network Access request, so I made Chromium treat the page as a public site: `--host-resolver-rules=MAP proof.directorcraft.test 127.0.0.1` and `--ip-address-space-overrides=127.0.0.1:4951=public`. The real directorcraft.tech is public by its IP, so this stands in for it; it is not the real site.
- Server on `127.0.0.1:1337` (plain http): answers `GET /v1/hello`, and `OPTIONS` with `Access-Control-Allow-Origin: <page origin>`, `Access-Control-Allow-Private-Network: true`, `Access-Control-Allow-Headers: authorization, content-type`.
- The page runs four fetches: `GET http://127.0.0.1:1337/v1/hello`; the same with `Authorization` (forces a preflight); `GET http://localhost:1337/v1/hello`; `GET http://127.0.0.1:1338/v1/hello` (port not in the policy).

Results, identical with and without `upgrade-insecure-requests`:
1. **Default headless launch (no permission):** all three 1337 calls fail with `TypeError: Failed to fetch`; console: "blocked by CORS policy: Permission was denied for this request to access the `loopback` address space." The server received nothing (no preflight). The request URL seen by Playwright stayed `http://127.0.0.1:1337/v1/hello` and `http://localhost:1337/v1/hello`. No CSP violation event for 1337.
2. **`context.grantPermissions(['local-network-access'], { origin })`** (accepted by Playwright 1.65; `local-network` and `loopback-network` are rejected as unknown): all three calls succeed, status 200, body `{"name":"directorcraft-crew-bridge",...}`. The server logged host `127.0.0.1:1337` / `localhost:1337`, origin = the page, the first bytes of each connection were `GET` (not a TLS ClientHello), the preflight arrived as `OPTIONS` and then the `Authorization` GET. Request URLs were never rewritten to https.
3. **`--disable-features=LocalNetworkAccessChecks`**: same as 2.
4. Port 1338: blocked by the CSP in every run (`connect-src` violation event for `http://127.0.0.1:1338/v1/hello`), as intended.

Conclusion: `upgrade-insecure-requests` does NOT rewrite the loopback calls in Chromium 159, so the policy needs no change beyond the two origins. The gate that matters is Chrome's Local Network Access permission, which headless cannot prompt for and denies. Note for the helper: the preflight carried no `Access-Control-Request-Private-Network` header in this Chromium (the permission replaced it); answering it is harmless.

## Checks
- `npx vitest run infra apps/host`: 31 files, 316 tests passed (`infra` alone: 10 files, 135 tests passed). One run of `infra/test/csp.test.ts` timed out once at 5 s during a parallel run (CDK synth of three stacks) and passed on rerun (18/18); not changed.
- `pnpm -s typecheck`: exit 0. `node scripts/check-imports.mjs`: ok. `node scripts/check-colors.mjs`: no output.
- Build into `.tmp/site-out` (`vite build --outDir ../../.tmp/site-out`): `crew-bridge.mjs` and `.sha256` emitted, sum equals `shasum -a 256 scripts/crew-bridge.mjs`; `validateSite` on it reported one problem, not mine (below).

## Not verified / open
- No real deploy, no S3 or CloudFront response was observed: content types and `no-cache` are what the upload step sets (`put-object --content-type --cache-control`), covered by unit tests only. Whether CloudFront honours `no-cache` at the edge under the default behaviour's cache policy is not observed; the changed files are invalidated on every upload.
- A headed Chrome with the real permission prompt, Firefox and Safari were not run. Chrome 142+ behaviour was inferred from Chromium 159 only.
- `validateSite` on a fresh build of the shared tree fails with `assets/render-*.js contains a URL for an unlisted host: api.<profile>.dev`. That comes from another agent's uncommitted AI Render work (`apps/host/src/render.ts`, `vite.config.ts` <profile> proxy); it is not in HEAD and I did not touch it. If it is committed before the deploy, the validator will stop the deploy until `api.<profile>.dev` is decided (the page also could not reach it under the deployed CSP).
- `scripts/crew-bridge.mjs` changes while I worked (it gained `www.apple.com` and `nodejs.org` literals); any new host it names will fail the validator until listed in `ALLOWED_HELPER_HOSTS`. `node scripts/check-no-driving.mjs` reports 1 violation in `e2e/task-crew-live.spec.ts:197`, not mine.
- The deploy script's own gate (`pnpm test`, full e2e) was not run.
