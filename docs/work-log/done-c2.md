# C2 done report (core owner, RTS vertical)

Scope: `packages/core/**` plus `docs/rts/core-driver.md`, `docs/rts/platform-gaps.md` status cells, `docs/work-log/core-requests.md`, `docs/work-log/surface-requests-c2.md`. No surface, domain or host file was edited. No `pnpm add`, no build, no e2e, no dev server.

## What landed, in priority order

| Item | Commit | Gaps |
| --- | --- | --- |
| 0. Golden journal written first and passing before and after every change | `772bd2c` (fixture later renamed in `93f7418`) | R-o |
| 1. Constant-time ledger updates | `45b1c13` | G-RTS-55 |
| 2. Command-card metadata, builder-aware placement context, enforced archetype prerequisites, `undoable: false`, per-command `tick` | `ca9d8a7` | G-RTS-52, 53 (type part), 54, 63 (core part), INV-003 |
| 3. Engine-driver contract and design doc | `abb2e57` | G-RTS-50, 51 (core part) |
| 4a. Journal v3: no stored `canonical` on new `command.accepted` events | `93f7418` | G-RTS-56 |
| 4b. IndexedDB `EventStore` with async preload, write-behind, quarantine, localStorage migration, in-memory fake | `97d3322` | G-RTS-56 |
| 5. Reducer runs once per effect live | `a096a99` | G-RTS-70 |

### 0. Golden journal (R-o)
`packages/core/src/golden.test.ts` with `testing/journal-pre-c2-rich.fixture.json` (452 events: every event kind, 9 rejections, 3 undos, 3 jobs, applied, stale and duplicate observations, a throwing adapter, 200 system-origin ticks) and `...hash.json` (fullHash `1cedff6331d543`, authoredHash `177e25f31731ed`), recorded with the unmodified core. Tests: replay gives the recorded hashes with zero adapter calls and zero jobs; a live run of the same script reaches the same hashes; a replayed core and the live core stay equal under the same further commands. The old `journal-v1` fixtures and their tests are untouched and pass.

### 1. G-RTS-55
Ledger maps (`commands`, `undos`, `observations`, `lastSeq`) and `jobs` are written in place by the live core, restore and `foldEvents`, through an undo log that rolls a failed atomic batch back exactly. Every change still returns a new `CoreState` and `Ledger` object. The pure `reduce(registry, s, e)` (no `tx`) still copies. `__proto__` ids are written with `defineProperty`. Persisted event format and hashes are unchanged (golden test).

Benchmark: Appendix A variant B (system-origin command per tick, 200 units, memory store), `packages/core/src/ledger-scale.test.ts`:

| Measure | Before | After |
| --- | --- | --- |
| 18,000 commands, live | 61,891 ms | 819 ms (about 1,000 ms when the machine is loaded) |
| 18,000 commands, replay (`createCore` over the stored events) | 51,811 ms | 118 ms (224 ms loaded) |
| `foldEvents` over the 36,000 events | 47,517 ms | 93 ms |
| `core.replay()` | 41,141 ms | 175 ms |
| 9,000 applied plus 9,000 stale observations, live | 40,572 ms | 46 ms |
| same, replay | 37,176 ms | 10 ms |

Test bounds (generous on purpose): replay under 5 s, live under 15 s, test timeout 120 s. Also tested: new state and ledger object per change, pure reduce leaves its input untouched, store failure in the middle of a command with a job restores ledger and jobs exactly, hostile ids.

### 2. Types (all optional)
- `CapabilityRegistration.commandCard?: CommandCardMeta` (`slot {row, col}`, `order`, `page`, `hotkey`, `icon`, `cost[]`, `time`, `tooltip`, `requirements[] {label, met?}`, `disabledReason(ctx)`). The name avoids the existing `card?: false` switch. `disabledReason` is enforced by the dispatcher (`prerequisite_failed`, the hook's sentence), after the capability's own prerequisites.
- `PlacementContract.toCommand(point, params, ctx?)` with `PlacementContext {selection, view}`; `preview(point, view, params, selection?)`. Existing two-argument contracts still type-check (the surface calls them with fewer arguments until D2-5).
- `EntityArchetypeRegistration.prerequisites` is enforced: when a command runs an archetype's `createCapability`, the first unmet prerequisite rejects it (`prerequisite_failed`, the check's sentence, no state change, one rejection row). A check that throws is a rejection. `Registry.unmetPrerequisite(domain, archetype, ctx)` evaluates the same list for a build menu. Limit (documented in the type): entities created by other effects (skirmish setup, projectors) are not checked.
- `CapabilityRegistration.undoable?: false`: `core.undo` refuses with `"<label>" is final: it cannot be undone`; combining it with `undo` is a registration error.
- `CommandInput.tick` and `CommandPayload.tick` (int, non-negative), captured in the payload and `canonical` (INV-003). Same id with another tick is `payload_mismatch`. `shotTime` is untouched.

### 3. Engine driver (design: `docs/rts/core-driver.md`)
`DomainRegistration.engine = { sync, snapshot? }` names two registered capabilities taking `EngineSyncArgsSchema` (`{tick, hash, data?}`). `core.engine(domain)` returns `{commit, verify, recorded, health}`; `core.engineHealth()` lists all. `commit` is a normal dispatch with origin `system`, `tick` stamped, command id `engine:<domain>:<kind>:<tick>` (a repeat is a recorded replay); it refuses (without journaling) a different hash for a tick that is already recorded. Recorded marks are rebuilt from the journal on every load. `verify(tick, hash)` returns `match`, `mismatch` or `unknown`; a mismatch goes into `health()` (bounded list, plain-words message), notifies subscribers once, and never throws or changes state. `command.rejected` events carry `origin: 'system'` when it applies (written only for `system`, so every other journal event is byte-identical). Tests (`engine.test.ts`, 8): validated commit, bad payload and wrong capability rejections, registration errors, idempotency and mismatch refusal, `storage_failed` and retry, reload with zero adapter calls and zero jobs and all hashes matching, mismatch reported through health and `subscribe` without a crash and without state change, ledger rows all `system`.

### 4. Storage
- 4a. `canonical` duplicated `payload` in every `command.accepted` (about 45% of the event). New events are written without it; the reducer recomputes it (`canonicalJson(payload)`, idempotent on the parsed canonical string). Done because both conditions hold: the golden v2 journal (with `canonical`) still loads to the recorded hashes, and a v3 journal reloads to the identical ledger strings (tested for every command row). `JOURNAL_VERSION` is 3, so an older build reading up to v2 stays read-only on an upgraded journal instead of quarantining events. Rejection events keep their canonical (they have no payload to recompute from).
- 4b. `openIndexedDbStore(indexedDB, { name, legacy? })` (`store-idb.ts`) against a minimal `IdbFactoryLike` (a compile-time test assigns the real `IDBFactory` to it). One in-memory copy of the journal, appends queued and written in one transaction per drain (batches never split), `flush()`, `retry()`, `unsaved()`, `migrated`. A failed write sets `health().blocked`; the next `appendBatch` throws, so the next dispatch returns `storage_failed` with the reason (full storage, another tab, ...). Unreadable records move to a quarantine object store, a newer-version journal is left untouched and read-only, a localStorage journal (v1, v2 or v3) is adopted once and never re-adopted after Reset. Fake: `createFakeIdbFactory` (atomic transactions, ConstraintError on duplicate key, injectable quota failures). Tests (`store-idb.test.ts`, 11). Weaker guarantee than localStorage, documented in the file header and in H-1: changes since the last drain are memory-only until written.

### 5. G-RTS-70
`validateEffects` now returns the draft state after each effect and `emit` reuses it for entities, edges and domain state, so the reducer runs once per effect live. Two details that make it safe: the draft event carries the same `cause` as the journaled event (a reducer can read `commandId`), and a `job.updated` draft skips the ledger. Test `reducer-once.test.ts` (3) counts reducer calls and checks live equals replay.

## Checks (final run, shared tree)
- `pnpm test`: check:imports ok, check:no-driving ok, vitest 90 of 91 files passed, 922 of 924 tests passed. The 2 failures are `packages/addon-art/src/postprocess.test.ts` (uncommitted R6 work in the tree, not core).
- `npx vitest run packages/core`: 11 files, 119 tests, all passed (74 before this stream, 45 added).
- `pnpm typecheck`: check:imports ok; e2e, infra, core and every package after it pass; `@directorcraft/addon-art` fails in `src/fal.test.ts` lines 147 to 149 (R6, uncommitted). The recursive script stops at the first failure, so I ran `pnpm -r --workspace-concurrency=1 --no-bail run typecheck`: addon-art is the only package with errors.
- Machine load: with other sessions running, tests with vitest's 5 s default timeout can fail (S8 append cost in core, `domain-rts` perf and determinism tests each failed once in one run and passed alone). Not caused by core; my own regression test has a 120 s timeout.

## Requests filed
- `docs/work-log/surface-requests-c2.md`: D2-1 driver and time controls (G-RTS-50), D2-2 quiet system origin (G-RTS-51), D2-3 engine banner, D2-4 command card and keymap from `commandCard` (G-RTS-52, 53), D2-5 builder-bound placement and prerequisite greying (G-RTS-54), D2-6 undo opt-out (G-RTS-63), D2-7 tick stamp on player commands, H-1 IndexedDB wiring in the host, H-2 journal v3 note. `docs/work-log/surface-requests.md` was dirty from another session, so the file is separate.
- `docs/work-log/core-requests.md`: pointer, journal v3 rollback note, unrelated failures.
- `docs/rts/platform-gaps.md`: status cells for G-RTS-50, 51, 52, 53, 54, 55, 56, 63, 70 updated (core parts fixed, surface and host parts still open with request ids).

## Not done, blocked, or deliberately limited
- G-RTS-62 (mixed selections), G-RTS-65 (`stateAt`), G-RTS-71 (per-command actor), G-RTS-74 (selection order) were not in the brief and are untouched.
- Archetype prerequisites are enforced only for the archetype's `createCapability`, not for any `entity.created` effect (a setup or projector may legitimately place a building without its tech).
- The IndexedDB store is exercised only against the in-memory fake. Not run in a real browser (no e2e allowed), so real IndexedDB timing, transaction auto-commit across the preload's awaits and the real quota error name are unverified.
- No surface or host change, so nothing reads `commandCard`, `core.engine`, the `tick` stamp or the IndexedDB store yet.
- The engine-health channel is separate from `storageHealth()` by choice (closed `status` union); a banner needs D2-3.
