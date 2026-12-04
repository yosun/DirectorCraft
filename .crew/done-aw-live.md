# Done: stream LIVE (AWSCraft stage 2)

**Live AWS: not verified.** No AWS credentials existed and none were used or requested. Every test uses a fake `aws` runner or a fake bridge client. Nothing here has run against a real account.

## What changed

A local bridge that shells out to the `aws` CLI, the browser client, the Cloud Control mapping, the live backend with its adapters, and the doc.

- **Bridge** `scripts/aws-bridge.mjs` (plain Node, no dependencies, imports nothing from the TS sources). Flags `--profile --port --allow-write --origin --max-monthly-usd`. Binds `127.0.0.1` only (`exclusive`; a taken port exits 1), one-time random token printed at start, bearer auth with constant-time compare, Origin and Host checks, preflight with Private Network Access, 256 KB body limit, 60 req/s limit, 10 wrong tokens/minute limit. `execFile` with argument arrays; every value is passed as `--option=value`. Endpoints: `GET /v1/identity`, `POST /v1/discover`, `POST /v1/refresh`, `POST /v1/plan`, `POST /v1/apply`, `GET /v1/operations/<token>`. Injectable `runner`, `now`, `sleep`, `log`.
- **Browser side** `packages/domain-aws/src/live/`: `protocol.ts` (zod), `client.ts` (`createBridgeClient`, plain-English `BridgeError`), `mapping.ts` (`cloudControlToRecord`, `planDiscovery`, relations from `derivedFrom`), `translate.ts` (`toBridgeItem`: world plan item to bridge item, refusing by ontology support level), `backend.ts` (`liveBackend`, `liveAdapters`, `LiveJobInputSchema`), `observations.ts`, `session.ts` (`setLiveClient`, `clearLiveClient`, `liveBackendAvailable`, `liveStatus`, `refreshLiveStatus`, `subscribeLiveStatus`, the `verified` flag), `index.ts`, `testkit.ts` (test helper), `fixtures/protocol-cases.json`.
- **Doc** `docs/aws-live-mode.md`: run, flags, safety table with a status per claim, endpoints, lifecycle mapping, what the ontology allows, least-privilege read-only IAM policy (generated from the registry handler lists), controlled-account steps, CSP note, what is and is not verified.

Commits: `78e19ee` (bridge, client side, tests) and a second commit for the translate step, doc, bridge CLI fix and this file (hash in `git log`).

## Files (all mine)
`<repo>/scripts/aws-bridge.mjs`, `.../scripts/aws-bridge.test.mjs`, `.../docs/aws-live-mode.md`, `.../packages/domain-aws/src/live/{index,protocol,client,mapping,translate,backend,observations,session,testkit}.ts`, `.../live/{backend,client,mapping,translate}.test.ts`, `.../live/fixtures/protocol-cases.json`. Appended to `.crew/aws-contract-requests.md` (shared file, not committed by me).

## Checks run (exact commands, repo root, `TMPDIR=$PWD/.tmp`)
- `npx vitest run packages/domain-aws/src/live scripts/aws-bridge.test.mjs`: **5 files, 120 tests passed.** Per file: backend 30, client 12 (includes the zod side of the protocol fixtures), mapping 22 (includes 2 against the real ontology), translate 5, `aws-bridge.test.mjs` 51 (includes the mirror test and one real loopback socket). Run 5 times in a row: 120 passed each time, no flake seen.
- `pnpm -s --filter @directorcraft/domain-aws typecheck`: **no error in `src/live`**. The package currently reports 11 errors, all in `src/observations.ts` (WORLD-A work in progress); earlier runs showed RENDER's `AwsIsoView.tsx` errors. Not touched.
- `pnpm -s check:imports`: `import rules ok`.
- `npx vitest run scripts/check-colors.test.mjs`: passed (4/4) mid-run, then **1 failed**: `packages/domain-aws/src/render/overlays.ts` has hard-coded colours (RENDER's file, not mine; I added no colours).
- CLI smoke (script run, no AWS call): no `--profile` exits 2 with usage; `--profile 'a b'` exits 2 with a one-line message; started on 8799: no token 401, foreign Origin 403, foreign Host 403, a second instance on the same port exits 1 "already in use", SIGINT stops it cleanly, and the log lines held only method, route, status, time.
- Vocabulary grep over my files for the banned words: clean.

## Not run / blocked
- **Anything against real AWS.** CLI output shapes, `--starting-token` with `--no-paginate`, `--option=value` acceptance for every option, IAM action sufficiency, Cloud Control behaviour of Route 53 and others: untested. Fixtures come from AWS CLI reference pages.
- No browser test: the bridge from a real page, CORS in a browser, Private Network Access, `upgrade-insecure-requests` against `http://127.0.0.1`, Safari mixed content. No Playwright run, no server started except the smoke above.
- Whole unit suite, `pnpm build`, e2e, axe, perf: not run (not mine).
- The UI for pasting a token does not exist (UI stream); `liveAdapters` is not registered in `registerAws()` (WORLD-B owns `index.ts`).

## Decisions and assumptions
1. **The bridge returns raw Cloud Control resources, not `ResourceRecord[]`.** The ontology exists only in TypeScript and the bridge imports nothing from it, so the single mapping (`cloudControlToRecord`) lives in the browser. `discover()` in `backend.ts` returns the `ResourceRecord[]`. Deviation from the brief's wording; reason in the doc.
2. `POST /v1/plan` takes the app's items (dependents and cost estimates are computed by `src/world/plan.ts`), returns hashes per item and for the plan, destructive flags, cost total. Apply sends `{planHash, items:[{id, hash, confirmName}]}`; the bridge uses its own stored copy.
3. Beyond the brief: `POST /v1/refresh` (read one resource back after an operation; a created resource only gets its identifier then); update and set-desired-capacity also require "discovered in this session", not only delete; plans are in memory, so a restarted bridge says "plan again".
4. `set-desired-capacity` is the service call `autoscaling set-desired-capacity` (brief wording), so progress can say "N of M in service". The ontology calls it a Cloud Control update: request filed to ONT.
5. Types Cloud Control lists only per parent (`listRequiresOf`): Listener is listed through `elbv2` (bridge fallback table, `BRIDGE_SDK_FALLBACK_TYPES` in step with `FALLBACKS` in the bridge); Route 53 RecordSet is skipped with a stated reason.
6. A resource listed with no status property is `available`; an unrecognised status is `unknown`. Health, exposure, findings stay at schema defaults; cost and utilisation stay undefined.
7. `resource.reconciled` scope is the string `<account>|<region>|<cfnType>`, `seen` are entity ids. A type that errored or hit the page cap is never reconciled.
8. Observation `seq` starts at `Date.now()` (adapter layer, not a reducer) so it grows across sessions; tests pass `seqStart`.
9. `verified` is session runtime state only (identity answered AND a discovery with the matching account). Labels: `Live AWS: not verified` then `Live AWS`.
10. The least-privilege read policy leaves out `kms:Decrypt` and `managed-fleets:Get*`, which appear in some registry handler lists.
11. Hand-kept shortcut: Auto Scaling `MinSize/MaxSize/DesiredCapacity/Cooldown` numbers become strings (`translate.ts`, comment says when to replace it).

## Requests made (`.crew/aws-contract-requests.md`)
- WORLD-B/UI: replace the constant `liveBackendAvailable` in `src/world/mode.ts` with the one in `src/live`; register `liveAdapters`; the token field wiring.
- WORLD-A: reconcile scope format, relation `to` resolution (resourceId then arn), job confirm/fail rule for `linkedJobId`.
- ONT: Cloud Control IAM actions use the prefix `cloudformation:`, not `cloudcontrol:` (the ontology's permission lists are wrong as IAM actions; verified against the AWS service authorization reference); `set-desired-capacity` awsApi and permissions; RecordSet discovery.
- Owner: `infra/hosting.config.json` has `connect-src 'self' blob:`; Live from directorcraft.tech needs `http://127.0.0.1:8788` added. Not changed.

## Unresolved
- Whether a bridge started with `--allow-write` should also ask for a terminal confirmation per apply (the bridge cannot tell a person from an agent holding the token). Not built; written down in the doc as not enforced.
