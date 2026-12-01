# C1 done: core store durability (A2-2, A2-3)

Date: 2026-11-29. Scope: `packages/core` only (plus `docs/contracts/contracts.md` section "C1 additions").

## What changed
- A2-2: `EventStore.appendBatch` (atomic). `core.ts` stages every event of one unit of work and commits it with one append (`atomically`). Store failure rolls back state and seq, records nothing for the id, and `dispatch`/`undo` return rejection code `storage_failed` (reason "Could not save: storage is full or unavailable. Your last change was not applied."). `ingest` returns status `storage_failed`. `reject()` and stale-observation records no longer throw on a failing store: in memory only, flagged.
- A2-3: `createStorageStore` writes `{version:2, events}`; reads the old bare array as v1; per-record quarantine to `<key>:quarantine` (de-duplicated, never deleted); newer-version or unsaveable-quarantine makes the store read-only instead of overwriting. Restore uses `max(seq)+1`.
- New read-only `core.storageHealth()`.

## Files
- `packages/core/src/store.ts` (rewritten), `core.ts`, `index.ts`, `schema/outcome.ts` (+`storage_failed`), `schema/observation.ts` (+`storage_failed` ingest status)
- `packages/core/src/store.test.ts` (new, 17 tests), `registration.test.ts` (method list now includes `storageHealth`)
- `packages/core/src/testing/journal-v1.fixture.json` + `.hash.txt` (journal in today's bare-array format, 13 events: move, bucket, scale+job, rejections, undo)
- `docs/contracts/contracts.md` (appended "C1 additions"), this file
- Not touched: `registry/types.ts` (U1's uncommitted edit), other packages, A2-1.

## Exact new API (all exported from `@directorcraft/core`)
```ts
EventStore.appendBatch(events): void;  EventStore.health?(): StoreHealth   // StoreHealth = { quarantined: number; blocked?: string }
core.storageHealth(): StorageHealth    // { status: 'ok'|'quarantined'|'failed'; quarantined; unsavedRejections; message? }
STORAGE_FAILED_REASON; JOURNAL_VERSION (=2); QUARANTINE_SUFFIX (=':quarantine')
RejectionCode += 'storage_failed';  IngestStatus += 'storage_failed'
```
Breaking for custom `EventStore` implementers only: they must add `appendBatch`. Repo grep: only core's two stores implement it; typecheck of all 7 packages passes.

## Results (this session, TMPDIR=$PWD/.tmp)
- `pnpm typecheck`: exit 0 (all packages, including U1's current working tree).
- `pnpm test`: 36 files, 293 tests passed. Core project alone: 4 files, 56 tests passed (17 new in `store.test.ts`, incl. 2 property tests).
- `pnpm check:imports`: ok.
- New tests cover: single appendBatch per command; failing store -> nothing recorded, hash unchanged, zero jobs/adapter calls, `storage_failed`, same id retryable; `reject()` with failing store (no throw, flagged, seq unique); undo and ingest failures; property test with randomly failing store; quota-full localStorage (bytes unchanged, recovers); v1 fixture replay (hash match, zero jobs/adapter calls, first write upgrades to v2 keeping all events); newer-version journal untouched; mid-file corruption in v1 and v2 (others survive, bad one quarantined, no loss after next write); repeated load dedupes; whole-file garbage; quarantine-save failure blocks writes; property over any corrupted subset.

## Not run / limits
- Not run: `pnpm build`, Playwright (another worker owns servers).
- The v1 fixture was generated with this branch's code, but the event format is unchanged by C1, so it equals what HEAD writes; I did not check out HEAD to regenerate it.
- Host/surface do not yet show `storageHealth` or the `storage_failed` reason (S6a / S1b). `App.tsx` unchanged and still compiles.
- Each write re-serialises the whole journal (O(n) per command, no size cap); quarantine list unbounded. Marked with a `shortcut:` comment in `store.ts`.
- Not committed by me beyond my own paths; `registry/types.ts` remains U1's.
