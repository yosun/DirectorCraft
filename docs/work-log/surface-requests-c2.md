# Requests from C2 (core owner, RTS vertical) to the surface and host owners

Why a separate file: `docs/work-log/surface-requests.md` had uncommitted edits by another session while C2 worked, so C2 did not touch it. Fold these rows into it when convenient.

Every request names the gap it serves (`docs/rts/platform-gaps.md`) and the core API that is already in place (commit ids in `docs/work-log/done-c2.md`). All core fields are optional; nothing here changes a journal or a hash.

## Surface (D2)

### D2-1 Engine driver and time controls (G-RTS-50)
Core now has `core.engine(domain)` (`commit`, `verify`, `recorded`, `health`) and `core.engineHealth()`. Design and driver loop: `docs/rts/core-driver.md` sections 2 to 5. Ask:
1. A host-owned driver (not a React `setInterval`): fixed-step accumulator fed by `requestAnimationFrame`, `pause`, `speed` multiplier capped per frame, auto-pause on `visibilitychange`, pause when a commit returns `storage_failed`. The driver gets `core.engine(domain)` and `core.dispatch`, not the React panels.
2. Pause, step and speed controls in the surface (clock slot or HUD) driven by that state, readable by e2e.

### D2-2 Quiet system origin (G-RTS-51)
Core marks `ledger.commands[id].origin === 'system'` on accepted and rejected records (rejections carry it since this change; before only accepted ones did). Ask: skip those rows in `queueRows` (`logic.ts`), `planUndo` (`history.ts`), the folded-row rendering, and replace the hard-coded `FOLDED_CAPABILITY` list with this rule. `api.dispatch` with origin `system` should not write `LastResult`, not clear the redo stack and not toast. Engine commits already bypass `api.dispatch`.

### D2-3 Engine and storage banners (G-RTS-50, 56)
Show a plain banner when `core.engineHealth()` reports `status: 'mismatch'` (text is in `message`; re-read on `core.subscribe`). This is a separate channel from `storageHealth()` on purpose (its `status` union is closed).

### D2-4 Command card (G-RTS-52, 53)
Read `CapabilityRegistration.commandCard` (`packages/core/src/registry/types.ts`, type `CommandCardMeta`): `slot {row, col}` or `order`, `page`, `hotkey` (text such as `A` or `Shift+F2`), `icon` (falls back to `CapabilityRegistration.icon`, which nothing reads today), `cost[]`, `time` (ticks), `tooltip`, `requirements[]` (`met(ctx)` colours a line), `disabledReason(ctx)`. A card grid with icons, a real tooltip component (keyboard reachable) and a key legend; the keymap layer owns parsing and conflict checks. `disabledReason` is also enforced by the dispatcher (`prerequisite_failed`), so the button greys with the same sentence the dispatch would give. `CardContext` is `{view, entityIds, actor}`. The existing `card: false` switch is unchanged.

### D2-5 Builder-bound placement (G-RTS-54)
1. Call `placement.toCommand(point, params, { selection, view })` (third argument, type `PlacementContext`) and `placement.preview(point, view, params, selection)` (fourth argument). Both are optional parameters today, so current registrations keep working.
2. Palette and build menu: grey an archetype with `core.registry.unmetPrerequisite(domain, archetypeId, { command, args, view, actor })` (returns the plain-words reason or `null`); the dispatcher runs the same check for the archetype's `createCapability`.
3. Armed capability ghost (`armed.ghost: archetypeId`) and Shift keep-placing, as listed in the gap row.

### D2-6 Undo opt-out (G-RTS-63)
`CapabilityRegistration.undoable === false` means "final by design". Ask: hide Undo, Redo and the "is final" note, and release Ctrl+Z, for a domain whose capabilities all declare it (or add `surfaceHistory({enabled:false})`). `core.undo()` refuses such a command with `"<label>" is final: it cannot be undone`.

### D2-7 Tick stamp on player commands (INV-003, G-RTS-50)
`CommandInput.tick` (non-negative integer) is captured in the payload and the canonical string. Ask: a host-provided `tick?: () => number | undefined` on the surface props, stamped on every `api.dispatch` (and typed, command-card, viewport, widget paths) so replay re-applies orders at the same tick. Absent means no stamp, as today.

## Host (apps/host)

### H-1 IndexedDB journal (G-RTS-56)
`openIndexedDbStore(indexedDB, { name: 'dc:journal:<domain>', legacy: { storage: localStorage, key: 'dc:journal:<domain>' } })` returns a promise of an `EventStore` (plus `flush()`, `retry()`, `unsaved()`, `migrated`). Ask for the RTS domains (other domains can stay on localStorage):
1. Await it in the async loader before `createCore`; if it rejects, fall back to `createStorageStore` and say so.
2. Call `store.flush()` on `pagehide` and `visibilitychange: hidden`.
3. When `store.migrated` is true, remove the old localStorage key after the first successful `flush()`.
4. Reset must call `store.clear()` (the migration flag is kept, so the old localStorage journal is never adopted again).
5. The storage banner already reads `storageHealth()`; it will show `blocked` text after an async write failure. A "Try again" button can call `store.retry()`.
6. Weaker guarantee than localStorage: changes since the last drain (`unsaved()`) are memory-only until the write lands; a failed write blocks the next dispatch (`storage_failed`) instead of failing the one that caused it.

### H-2 Journal v3 (R-o)
`JOURNAL_VERSION` is now 3: `command.accepted` events no longer store `canonical`. A v2 journal loads unchanged; its first write rewrites the envelope as v3, after which an older build treats it as a newer version and stays read-only. Release note for anyone who rolls back a deploy.
