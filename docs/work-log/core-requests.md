# Requests to the coordinator (core / root config)

## S6a: root script for the bundle budget (X11)
Root `package.json` (coordinator-owned) needs one line, so `pnpm check:bundle` works from the repo root and CI can call it:

    "check:bundle": "pnpm --filter @directorcraft/host run check:bundle"

The script builds into `.tmp/bundle-check-dist` (never `apps/host/dist`, so it is safe next to another worker's build) and fails above 500 kB gzip per route.

## S3 (Film): optional `label` on `entity.updated`
Rename performer works today by `entity.removed` then `entity.created` with the same id in one atomic effect list. The entity then moves to the end of the entity list. An additive optional `label?: string` on the `entity.updated` effect (and in `state.ts` / `validateEffects`) would make rename a plain update and keep entity order. Not blocking.

## S2 (surface a11y): axe for Playwright (quality check 12)
`@axe-core/playwright` (and `axe-core`) are not installed in the workspace and no worker may `pnpm add`. Ask (coordinator): declare `@axe-core/playwright` as a devDependency of `e2e/` (root workspace) and refresh `pnpm-lock.yaml`. Until then `e2e/a11y.spec.ts` imports it dynamically and falls back to the axe-core script named by `AXE_CORE_PATH` (a scratch copy under `.tmp/`, not committed); with neither it skips and the run reports BLOCKED by name.

## C2 (RTS core): notes for the coordinator and other owners
- Surface and host asks for the RTS platform work are in `docs/work-log/surface-requests-c2.md` (D2-1 to D2-7, H-1, H-2). `docs/work-log/surface-requests.md` had another session's uncommitted edits, so C2 did not write there; please merge the file when that session commits.
- `JOURNAL_VERSION` is 3 (journal stops storing `canonical` on `command.accepted`; recomputed on load, hashes unchanged). A rollback of the app after a v3 write leaves the older build read-only on that journal (it reads up to v2). Worth a line in the release notes.
- `Core` gained `engine(domain)` and `engineHealth()`; `registration.test.ts` lists the public functions of `Core` and was updated for them.
- Unrelated failures seen in the shared tree while C2 ran, not caused by core: `packages/addon-art` typecheck (`src/fal.test.ts` lines 147 to 149) and two `postprocess.test.ts` tests (uncommitted R6 work); `domain-rts` perf and determinism tests and the S8 append-cost test in core exceed vitest's 5 s default under machine load (they pass alone).

## R1 (RTS sim): root typecheck should not stop at the first failing package (G-RTS-80)
Root `package.json` (coordinator-owned): change `typecheck` to `pnpm check:imports && pnpm -r --workspace-concurrency=1 --no-bail run typecheck` so one stream's red package does not hide the others. Nothing else from R1 needs a core change: the sim uses `core.engine(domain).commit / verify / recorded` as designed in `docs/rts/core-driver.md`. Snapshot size (G-RTS-81) is a decision for C2 and R3, noted in `docs/rts/sim-contract.md` section 6.

## D2 (RTS surface): what the surface still needs from core
The surface side of G-RTS-51 to 54, 57 to 63, 66 to 68 is in `packages/surface` (see `docs/work-log/done-d2.md`). Host and domain asks are in `docs/work-log/surface-requests-d2.md`. These are the core-side leftovers:

1. **G-RTS-74, selection order in the payload.** The surface keeps the selection in the order the player built it (click, Shift-click, box). `CommandPayload.entityIds` is sorted, so a formation or "first selected leads" rule cannot see the order. Ask: an optional `entityOrder?: readonly string[]` on `CommandInput` and `CommandPayload` (same ids as `entityIds`, kept in the canonical string like `tick`), absent for every existing command. The surface will fill it from the selection when the domain's capability asks for it.
2. **G-RTS-62, mixed selections in the dispatcher.** The card, hotkeys and right-click now send an order only to the selected units that can take it (the surface filters with the capability's `selection.archetypes`). Typed shortcuts, `api.dispatch` and widgets still send the whole selection, and a unit that dies between the click and the dispatch still fails the group with "unknown entity". Ask: `selection.mode: 'filter'` on a capability: the dispatcher drops ineligible and missing ids, records the dropped ids in the payload, and rejects only when none are left.
3. **Per-change cost of the Queue and Undo scans.** With `skipSystem` the surface still walks every ledger row on each core change: `queueRows` 5.4 ms and `planUndo` 4.1 ms at 18,000 system rows (measured, jsdom node run, `packages/surface/src/zz_bench` scratch test, not kept). Ask: a non-hashed, insertion-ordered list of non-system command ids on the ledger (or `core.commands({ origin })`), plus the id of the newest accepted undoable command. Then both calls are O(player commands).
4. **`core.view()` returns a new object per call.** The surface calls it once per change for its own state, but `select()` (fog check) calls it per selection. Ask: return one cached view per `CoreState` object.
5. **Engine health notifications.** A mismatch notifies `subscribe` listeners without a new `CoreState`, so a `useSyncExternalStore(core.getState)` consumer cannot see it; the surface reads a signature from `engine(domain).health()` instead. Ask (small): `engineHealth()` entries carry a monotonic `version` number so a consumer can compare without building a string.
