# Core engine-driver contract (C2, G-RTS-50 and G-RTS-51 core part)

Status: implemented in `packages/core/src/engine.ts`, `core.ts` (`Core.engine`, `Core.engineHealth`), `registry/types.ts` (`DomainRegistration.engine`), tests in `packages/core/src/engine.test.ts`. Implements the tick model of `.crew/rts/plan.md` section 3 ("design L"): the engine runs outside the journal; the journal holds the seed, tick-stamped player commands, syncs and snapshots.

## 1. Goal and what core does and does not do

- Core stays timer-free. It never reads time to decide anything, starts no interval and runs no engine. The timer (a fixed-step accumulator fed by `requestAnimationFrame`, with pause, speed and hidden-tab pause) belongs to the host or to a domain driver object (surface request D2-1). It is the only thing that calls `core.engine(domain)`.
- Core gives the driver three things: a validated way to journal a sync or a snapshot, a way to compare the engine against the journal, and a health report when they disagree. Nothing here changes `CoreState`, any hash, or the journal event format.

## 2. Registration

A domain that has an engine declares two capabilities it already registers:

```ts
const rts: DomainRegistration = {
  domain: 'rts-fantasy',
  engine: { sync: 'engine-sync', snapshot: 'engine-snapshot' },   // snapshot is optional
  capabilities: [
    defineCapability({ id: 'engine-sync', label: 'Sync', card: false, argsSchema: EngineSyncArgsSchema.extend({ data: SyncData.optional() }), execute: ... }),
    defineCapability({ id: 'engine-snapshot', label: 'Snapshot', card: false, argsSchema: EngineSyncArgsSchema.extend({ data: EngineState }), execute: ... }),
  ],
};
```

`EngineSyncArgsSchema` is `{ tick: int >= 0, hash: string, data?: unknown }`. The domain decides what `data` is and what the effects do: a sync emits `entity.created` and `entity.removed` effects for spawns and deaths plus a domain event with totals, alerts and the last sync tick; a snapshot stores the full engine state in domain state (so a reload can load it without replaying from tick 0). The registry refuses a registration whose `engine.sync` or `engine.snapshot` does not exist or that names the same capability twice.

## 3. Journal shape

| Record | How it is journaled | Origin | Command id |
| --- | --- | --- | --- |
| Start | the domain's `start-skirmish` capability, dispatched by the player (seed, map, factions, difficulty, ruleset hash in args) | the surface's own | normal |
| Player order | a normal capability, stamped with the engine tick: `dispatch({ ..., tick })`. The tick lands in the payload and in `canonical` (INV-003), so a repeat id with another tick is `payload_mismatch` | player's | normal |
| Sync | `core.engine(d).commit({ tick, hash, data })` every 1 to 2 s of game time | `system` | `engine:<domain>:sync:<tick>` |
| Snapshot | `core.engine(d).commit({ kind: 'snapshot', tick, hash, data })` about every 60 s of game time | `system` | `engine:<domain>:snapshot:<tick>` |

Rules that make this safe:

- A commit is a normal dispatch: envelope, args schema, authorisation, effect validation, one atomic `appendBatch`, then the domain reducer. A bad payload or a store failure returns a rejection (`invalid_args`, `storage_failed`, ...); nothing throws.
- The command id is derived from the tick, so a repeat of the same commit is a recorded replay (nothing journaled, `replayed: true`). If the journal already holds a different hash for that tick the commit is refused with `payload_mismatch` before anything is journaled, and the mismatch is added to health (section 5).
- Rejected system commits carry `origin: 'system'` too (new optional field on the `command.rejected` event, written only for `system`; old journals have none and replay to the same hash).
- Replay of the journal is the existing fold: zero adapter calls, zero jobs (INV-014). Commits never submit jobs.

Size (estimate from the RS2 benchmark): a 30 minute game is about 3,000 player commands, 900 to 1,800 syncs and 30 snapshots, which fits in the IndexedDB store (item 4) and in about 4 MB.

## 4. Driver loop (host side, not core)

```ts
// live
const h = core.engine(domain)!;
while (accumulator >= step) {
  engine.step();                                   // tick++ ; commands queued for this tick are applied first
  if (engine.tick % syncEvery === 0) {
    const r = h.commit({ tick: engine.tick, hash: engine.hash(), data: engine.outcomesSinceLastSync() });
    if (!r.ok && r.rejection.code === 'storage_failed') { pause(); showStorageBanner(); }
  }
  if (engine.tick % snapshotEvery === 0) h.commit({ kind: 'snapshot', tick: engine.tick, hash: engine.hash(), data: engine.snapshot() });
}
// a player order, from the surface's normal dispatch path:
core.dispatch({ commandId, domain, capability, entityIds, target, args, tick: engine.tick, origin: 'viewport' });

// reload (after createCore folded the journal; the engine is not running yet)
const snap = core.getState().domain[domain].snapshot;           // last snapshot, domain-defined
engine.load(snap);                                              // or start from the seed when there is none
for (const rec of ordersAfter(snap.tick)) engine.queue(rec.payload.tick, rec.payload); // scan ledger.commands once; skip origin 'system'
for (const mark of h.recorded()) {                              // oldest first
  if (mark.tick < engine.tick) continue;
  engine.runTo(mark.tick);
  h.verify(mark.tick, engine.hash());                           // 'match' | 'mismatch' | 'unknown'
}
```

On `mismatch` the driver keeps the recorded snapshot as the truth (the plan's rule), continues, and lets the host banner read `core.engineHealth()`. Core never changes state because of a mismatch.

## 5. Health channel

- `core.engine(domain).health()` and `core.engineHealth()` return `{ domain, status: 'ok' | 'mismatch', syncs, snapshots, lastSyncTick, lastSnapshotTick, mismatches[], message? }` (newest last, at most 20, each `{ kind, tick, recorded, actual }`).
- A new mismatch notifies `core.subscribe` listeners once per `verify` or `commit` call, so a banner re-renders without polling. The same (kind, tick, hash) is reported once.
- It is a separate channel from `storageHealth()` on purpose: `StorageHealth.status` is a closed union the host and surface switch on. The host (or the surface, request D2-3) shows a banner from `engineHealth()`.
- `core.replay()` rebuilds the recorded marks from the journal and clears reported mismatches.
- Marks are rebuilt from the journal on every load (scan of `command.accepted` events of the sync and snapshot capabilities). They live next to the state, not in it, so no hash covers them.

## 6. Quiet system origin (what core provides, what the surface must do)

Core provides: `origin: 'system'` on every system `CommandRecord`, accepted or rejected (`ledger.commands[id].origin`), and a driver handle that does not go through `SurfaceApi.dispatch`, so it never writes `LastResult`, never clears the redo stack and never toasts.

The surface still lists every ledger row in the Queue and scans the ledger for undo. It must skip rows with `origin === 'system'` in `queueRows`, `planUndo` and the folded-row rendering. That change is surface-requests D2-2 (G-RTS-51).

## 7. Related core changes in the same stream

- G-RTS-55 constant-time ledger: syncs, orders and observations cost O(1) each (`state.ts`, in-place maps with an undo log). 18,000 commands: replay 51.8 s before, 0.12 s after.
- `tick` stamp on commands, `undoable: false` on capabilities, command-card metadata, enforced archetype prerequisites (items 2 of the C2 brief).
- G-RTS-56: IndexedDB store with write-behind, for games whose journal grows beyond `localStorage`.

## 8. Limits and trade-offs

- Engine state between syncs is not in core state, so `probe.hash()` does not cover it. e2e and the inspector read the engine through a domain probe.
- `verify` can only compare ticks that have a recorded sync or snapshot. The engine's divergence between two syncs is invisible until the next one.
- A commit at a tick that is already recorded with another hash is refused. That keeps the journal append-only; it also means a driver that restarts from an old snapshot with changed rules cannot silently rewrite history.
- shortcut: marks are kept in memory as `Map<tick, hash>` per kind (one entry per sync); upgrade to checkpointed marks if a game ever records more than about 100,000 syncs.
