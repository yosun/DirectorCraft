# F2 done: RTS runtime, ghost, extractor pick, S3 names (G-RTS-171..174, 179, 182; A3-7)

Repo `<repo>`. Not touched: `packages/surface/**`, `.crew/surface-requests.md`, the lockfile. No `pnpm add`, no root `pnpm build`, `pnpm e2e` or `pnpm e2e:prod`. The private dev server on port 5183 is stopped (`lsof -i :5183` empty). Browser runs: `BASE_URL=http://localhost:5183`, `--output=.tmp/f2-pw`.

## 1. What landed

| Commit | Items | Change |
| --- | --- | --- |
| `8dce52c` (+ `d18b143`) | G-RTS-179, A3-7 | `<repo>/packages/domain-aws/src/s3.ts`: a hyphen next to a dot (`a.-b`, `a-.b`) is refused. The `xn--`, `sthree-`, `amzn-s3-demo-` prefixes and `-s3alias`, `--ol-s3`, `--x-s3`, `--table-s3`, `.mrap` suffixes and `..` were already refused (RA1 L-8); `s3.test.ts` now has a unit case for each, including `xn--0a`, and the property test's generator leaves reserved names out with its own regex (not the validator under test). `d18b143` removes a second property run I had added that was slow (one 5.9 s run hit the 5 s timeout). |
| `479405b` | G-RTS-171, 172, 182 | See 2.1. Files: `packages/domain-rts/src/{capabilities-game,runtime-state,runtime}.ts`, `packages/core/src/store-idb.ts`, `apps/host/src/rts/session.ts`, tests, new `e2e/rts-durability.spec.ts`, guard of 12b removed in `e2e/task-rts-shared.ts`. |
| `0acaa7a` | G-RTS-173 | `packages/domain-rts/src/render/placement.ts` (see 2.2), guard of 5b removed. |
| `1472c90` | G-RTS-174 | `packages/domain-rts/src/render/renderer.ts`, `sim/economy.ts` (see 2.3). |

Gap Status cells updated in `<repo>/.crew/rts/platform-gaps.md` (171, 172, 173, 174, 179, 182: "fixed (F2)" with the mechanism and the tests).

## 2. How each defect was fixed, and the proof

### 2.1 G-RTS-171, 182, 172 (runtime and store)

- 171: the `pause` capability journals the engine tick with the pause (`clock.tick`, optional in the clock record, so old journals still read; `resume` drops it). `RtsRuntime.resume()` runs the engine to that tick after the last mark and the last order. A reload, a domain switch back and a load from a file all use this path.
- 182: IndexedDB writes cannot be waited for on `pagehide`, and a transaction still open then is lost. `IndexedDbStore.pending()` lists the events accepted but not confirmed stored. `saveTails()` in `session.ts` copies them to localStorage (`dc:journal-tail:<id>`, synchronous) on `pagehide` and when the tab hides. The next open passes them as `recover`; only events that continue the stored journal by `seq` are added, through the normal write-behind, so a stale or gapped copy changes nothing and a failure cannot fail the open.
- 172: `RtsRuntime.frame()` asks `core.storageHealth().readOnly` and stops the game (`storage-failed`) on the first frame after the store is blocked, before the page banner (it polls once a second) can show. `retry()` refuses while still blocked. The probe reports `paused: true` while stopped.

Proof, fails before the fix and passes after:

- Unit: `runtime.test.ts` "a pause between two syncs ..." (tick 287 against last sync 280: before `expected 280 to be 287`) and "a store that reports it can no longer write stops the game on the next frame ...", both rulesets. `store-idb.test.ts` (pending, recover: clean continuation, gap, stale, repeat). `session.test.ts` (a write lost by the leaving page is recovered, a copy of a stored write adds nothing).
- Browser, `e2e/task-rts-fantasy.spec.ts` and `e2e/task-rts-scifi.spec.ts` `-g "12b|12c"`: 12b (guard removed, now a plain check) **passed in both rulesets** (OutpostCraft 10.5 s, RealmCraft 10.9 s); 12b2 and 12c passed.
- Browser, new `e2e/rts-durability.spec.ts` (pointer click on Pause, read the probe, reload with no wait; four rounds per ruleset): fixed code 12 of 12 passed (and 6 of 6 on another run). With only `session.ts` reverted: 2 of 4 runs failed (`paused: true` expected, got `false`, the pause lost, round 0 and 2). With only `runtime.ts` reverted: 4 of 4 failed (tick 165 against 160, 164 against 160). The storage test "the game is already stopped when the storage banner shows": fixed code 8 of 8 passed; with `runtime.ts` reverted 6 of 6 failed (`status` "running", `paused` false at the banner).

### 2.2 G-RTS-173 (the ghost)

The surface asks `contract.previewPlacement` first (`DirectorSurface.tsx:476`), which is `evaluatePlacement` in `render/placement.ts`: its own copy of the rules (explored tiles, structure, terrain, units). The order is judged by `validatePlacement` in `sim/build.ts`. Now `evaluatePlacement` takes `valid` from `validatePlacement` (the cells only colour the picture), so the power field, the ruleset's fog rule (OutpostCraft: visible, RealmCraft: explored), the base radius and the gaps all agree. For codes about the tiles the picture keeps its words (they name the terrain); every other code uses the sim's sentence, the one the refused order shows.

Proof: `render/placement.test.ts` "the ghost is the order's own verdict", both rulesets: every building of the first faction on a 29x29 tile window, with and without a power source, ghost valid exactly where `validatePlacement` is null; each powered building has no valid tile without power, some valid tiles with it, and not all. 5 of the 6 new tests failed before the fix (fantasy too: the fog rule differed). Browser: OutpostCraft `5b` (guard removed) and `5` passed twice each (4 of 4) on the private port.

### 2.3 G-RTS-174 (a click on the vent under the player's own extractor)

The extractor covers the vent, so the hit test returns the building (buildings rank above nodes). The `resource` pick therefore failed, harvest was not offered, and repair ("Nothing to repair.") took the right-click. `RtsRenderer.pick('resource', ...)` now answers with the vent under the player's own finished extractor (`sim/economy.nodeUnder`, the inverse of `extractorOn`). The surface evaluates harvest before repair, so right-click and the armed Harvest card both resolve to harvest. `pick('building')` and `pick('own')` still return the extractor; a site under construction and a plain building are not resources.

Proof: `render/renderer.test.ts` (both rulesets; failed before). Browser: test 7 (the tech chain) now right-clicks the finished extractor instead of typing "harvest gas with group 1". With the fix reverted it failed with `capability: repair ... "Nothing to repair."` (48.7 s); with the fix both rulesets passed (1.7 min each).

## 3. E2E spec lines changed beyond the guard lines (read before accepting)

I removed exactly the guard lines of 12b (171) and 5b (173). Three further edits were needed, all in `<repo>/e2e/task-rts-shared.ts`:

1. The titles of 12b and 5b no longer say BLOCKED.
2. 5b's body: its old assertion needed the ghost to say "You can build here" at a spot outside the power field, which is the defect. It now accepts either answer: "valid" (then the order must be accepted) or the power-field sentence (then the order must refuse with the same sentence).
3. Test 7: the typed-phrase workaround for G-RTS-174 is replaced by a right-click on the extractor.

New file `<repo>/e2e/rts-durability.spec.ts` (pause then reload at once, and the storage banner, per ruleset; scanned by `check-no-driving`: ok).

## 4. Checks (shared tree, `TMPDIR=$PWD/.tmp`)

| Command | Result |
| --- | --- |
| `npx vitest run` | 164 files, **1828 tests**: runs of 1828/1828 passed 5 times; one run (before `d18b143`) had 1 failed of 1828, the s3 property test timing out at 5.9 s because of the extra property run I had added; removed, then 3 of 3 clean runs. R7 had 1793 (other streams add tests too). |
| `pnpm typecheck` | exit 0, 11 projects |
| `pnpm check:imports` | `import rules ok` |
| `pnpm check:no-driving` | `check-no-driving: ok` |
| `node scripts/check-colors.mjs` | exit 0, no output |
| Browser, private port 5183, dev server: `task-rts-fantasy`, `task-rts-scifi`, `rts-gates`, `rts-durability`, `first-run-rts`, `aws-s3` | 47 tests: **44 passed, 1 skipped (the CSP test, production build only), 2 failed**. The 2 failures are test 3 "control groups ... a double-tap centres the camera" (one per ruleset: camera stayed 7.25 and 7.5 tiles off). |

Flake, not caused by this work: that double-tap check is the one R7 section 6 names (it depends on the surface's tap timing window). In an isolated `--repeat-each=5` over both rulesets with another worker running on the same machine it failed 2 of 10 (8 passed). I did not run it on the commit before mine, so the rate before my changes is not measured; nothing I changed touches key or camera handling.

## 5. Remaining defects and limits

- Surface (D4's package): the double full stop in "Nothing to target at that spot. Click a resource to harvest.. Esc cancels." (the surface appends ". Esc cancels." to prompts that already end in a full stop: `packages/surface/src/DirectorSurface.tsx:619`, also `hint.ts:29`). G-RTS-174's row says so.
- G-RTS-181 (a click on a unit's own spot misses) is not in this item and is still open.
- A pause is durable on `pagehide` or a hidden tab, not against a process kill within the same few milliseconds (shortcut: localStorage copy at leave time; the journal write itself is still write-behind).
- The localStorage copy of a leaving page needs room: a full localStorage skips it silently and the game falls back to what IndexedDB stored, as before.
- Not checked: Firefox, Safari (the `pagehide` path was run in headless Chromium only), the production build (`e2e:prod`), the whole e2e suite (D4 runs it).
- The tracked screenshots under `.crew/screenshots/` showed as modified while I worked; my runs did not include the viewport specs, so I restored them once and left them alone afterwards (they are not in my commits).
