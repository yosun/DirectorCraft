# RTS sim contract (R1, for R2, R3, R4, R5 and R7)

Owner: R1. Code: `<repo>/packages/domain-rts/src/sim/`. Tick model: design "L" in `<repo>/.crew/rts/plan.md` section 3. Core side: `<repo>/.crew/rts/core-driver.md` (`core.engine(domain).commit / verify / recorded / health`).

Everything in `sim/**` is headless: no DOM, no React, no timers at import, no `Date`, no `Math.random`, no `Math.sin/pow/exp`, no float state. A lint test (`sim/lint.test.ts`) fails on any of these in sim source. Verified on Node 26 only (see "Known limits").

## 1. Files and what they own

| File | Contents |
| --- | --- |
| `state.ts` | Zod schemas and types: `EngineState`, `Entity`, `Order`, `Nav`, `Player`, `EngineEvent`, `EngineCommand`, `EngineSetup`, `Snapshot`, `SyncSummary`; constants; `cloneState`, `blankEntity`, `entityKey`, `entityList` |
| `engine.ts` | `createEngine`, `step`, `stepInPlace`, `runUntil`, `registerSystem`, `hash`, `snapshot`, `restore`, `fastForward`, `sync`, `syncInPlace`, `rulesetOf` |
| `entities.ts` | `spawnUnit`, `spawnBuilding`, `spawnNode`, `removeEntity`, `emit`, `nextRandom`, `randomInt`, `freeTilesNear`, `recomputeSupply` |
| `commands.ts` | the built-in command system, `registerCommand` (custom slot) |
| `move.ts` | `requestMove`, `formationTargets`, the `orders` and `movement` systems |
| `path.ts` | A*, nav grids, path cache. `map.ts`: generator and tile queries. `fog.ts`: vision and visibility queries |
| `driver.ts` | pure fixed-step accumulator |
| `context.ts` | `SystemContext`, `SYSTEM_ORDER` lanes |
| `index.ts` | barrel for all of the above. The package root (`<repo>/packages/domain-rts/src/index.ts`, R3's file) does not re-export it yet. Recommended: `export * as sim from './sim';` (a bare `export *` would put `hash`, `step`, `sync`, `snapshot` into the package namespace). |

## 2. Conventions

- **Positions are milli-tiles** (1000 per tile): tile (3, 5) has its centre at (3500, 5500). `x, y` of a building or node is the footprint centre; `footprintOrigin(e)` gives the top-left tile.
- **Time is integer ticks.** `ruleset.ticksPerSecond` ticks per second (10 in both shipped rulesets). Speeds are milli-tiles per second; `stepLength` turns them into an exact per-tick step with a carried remainder (`nav.rem`), so 2200 at 7 ticks per second still averages 2200.
- **hp, shield: whole points. energy: milli-points** (1000 = 1 energy) so regeneration per tick stays an integer.
- **Ids** are positive integers from `state.nextId`, never reused. `state.entities` is a `Record` keyed by the id as string; integer keys iterate in ascending order, so `for (const k in state.entities)` is the canonical, deterministic iteration order. Core entity ids are `entityKey(e)`: `u12` unit, `b3` building, `r7` resource node, `p9` projectile, `c4` corpse.
- **Players** are `0..3`, `-1` is neutral. Teams are `player.team`; allies share vision.
- **Integers only.** Any non-integer in state makes `hash(state)` throw. Divide with `idiv` (truncate) or `fdiv` (floor), never leave a fraction in state.
- **No randomness except `nextRandom(state)` / `randomInt(state, n)`** (mulberry32, state in `state.rng`). No clock. No module-level mutable state that survives a call (caches that are pure memos are fine; `path.ts` has one).
- **Layers**: `ground`, `air`, `naval`; one per entity (`entity.layer`). Terrain passability per layer comes from the ruleset `TerrainDef.passable`. Shallow water is ground and naval passable.

## 3. State shape (all of it is hashed and snapshotted unless noted)

```
EngineState
  schemaVersion, rulesetId, rulesetHash, ticksPerSecond
  tick, nextId, rng, seed
  map        { w, h, seed, generator, starts[{x, y, corner}] }
  players[]  { id, name, faction, team, controller, aiLevel, resources{id: n}, supply{used, cap}, upgrades[], alive, startTile }
  entities   { [id]: Entity }
  match      { status: running | ended, winnerTeam, endedTick }
  events[]   outbox of discrete outcomes (NOT hashed), eventsDropped, lastSyncTick (NOT hashed)
  ext        { [key]: JSON }  free slot for systems (AI memory, timers)
  tiles      { w, h, terrain u8[], structure u8[], flags u8[][per player], vision u16[][per player] }
             terrain: index into ruleset.terrain. structure: 1 under building and node footprints.
             flags: bit 0 explored, bit 1 visible. vision: derived counters (not hashed, rebuilt on restore).
Entity
  id, kind (unit | building | resource | projectile | corpse), defId, role, faction, owner, layer
  x, y, facing 0..7 (n ne e se s sw w nw), radius, fw, fh, speed
  hp, maxHp, shield, maxShield, energy, maxEnergy, sight, vis{x,y,r}
  orders[]   active order first
  nav        navigation request, or null
  queue[]    train / research items (buildings)
  rally      {x, y, target} or null
  construction {progress, total, builders[]} or null    non-null = under construction
  cooldowns  {key: readyAtTick}
  status[]   {id, expires, source, stacks, data}
  carry      {resource, amount} or null
  node       {resource, amount, max} or null          resource nodes
  projectile {source, target, tx, ty, speed, damage, damageType, splash, sourceOwner} or null
  corpse     {ticksLeft} or null
  bornTick, data {key: JSON}  free slot
```

R2 and R5 fill logic by reading and writing these fields. If something does not fit, use `entity.data` or `state.ext` (JSON only) and tell R1; do not change a schema silently, because snapshots and golden hashes depend on it.

Order kinds already in the schema: `move`, `attack-move`, `patrol`, `hold`, `follow` (R1 executes these), and `attack`, `gather`, `return`, `build`, `repair`, `cast`, `load`, `unload`, `custom` (R2 executes; R1 never touches `nav` when one of these is active).

## 4. Running a tick

```ts
const state = createEngine(ruleset, setup);        // initial state (hall, workers, nodes, stock, supply, vision)
stepInPlace(state, commandsForThisTick);           // the driver loop: mutates and returns `state`
const next = step(state, commandsForThisTick);     // pure: copies first, input untouched (tests, tools)
```

- `commandsForThisTick` holds commands whose `cmd.tick === state.tick` (the tick before the step). A command stamped for another tick is rejected (`wrong-tick`). `runUntil(state, commandsByTick, toTick)` feeds a recorded log.
- Order inside a step: every registered system in ascending `order`, then `state.tick++`. During the systems `state.tick` is the tick being simulated, events are stamped with it.
- `step` and `stepInPlace` give the same result (tested). A pure `step` costs one `cloneState` per tick; the live loop should use `stepInPlace`.

### Registering a system

```ts
registerSystem('economy', SYSTEM_ORDER.economy, (ctx) => {
  const { state, rx, ruleset, tick } = ctx;       // state is the draft: mutate it
  for (const k in state.entities) { /* ascending id order */ }
});
```

- `registerSystem(name, order, fn)`; equal orders run by name; registering a name again replaces it; `unregisterSystem(name)` removes it (tests). Do it at module import of your own file; the registry is a plain map, no timers.
- Lanes (`SYSTEM_ORDER`): commands 0, ai 50, orders 100, economy 300, production 400, combat 500, tech 600, movement 700, projectiles 750, deaths 800, fog 900, cleanup 1000. R1 registers `commands`, `orders`, `movement`, `fog`. R2's systems go between `orders` and `movement` so they can call `requestMove` and have it executed the same tick; deaths go before `fog`.
- A system must be a pure function of `ctx.state` (+ ruleset). Iterate in id order. If a system spawns while iterating, iterate over `Object.keys(state.entities)` taken before. Deleting the current key in a `for...in` is safe.
- Entity lifecycle: `spawnUnit / spawnBuilding / spawnNode` create and emit `spawn`; `removeEntity` drops vision and the structure footprint and deletes (the caller emits `death` or `complete`). After supply-changing events call `recomputeSupply(state, rx)`.
- Discrete outcomes for the journal go through `emit(state, event)` (kinds: `spawn`, `death`, `complete`, `research`, `alert`, `rejected`, `match`, `custom`). The outbox holds `MAX_EVENTS` (4096); beyond that new events are dropped and counted in `eventsDropped`.
- Per-step memo for systems: `ctx.scratch` (a `Map`, cleared every step). The unit grid and nav grids live there.

### Navigation (how R2 moves units)

`requestMove(entity, gx, gy, range, speedCap)` sets `entity.nav`. The `movement` system (700) finds a path (budget `PATH_BUDGET_PER_TICK` = 32 A* queries per tick, extra units wait), follows it, avoids units on the same layer, and writes `nav.state`: `pending` (waiting for a path), `moving`, `arrived` or `failed`. `range` stops the unit when within that many milli-tiles of the goal (attack range, drop-off reach); 0 means the exact point. Re-requesting the same goal keeps the path. Clear `nav` (`e.nav = null`) to stop. The R1 `orders` system clears a finished `nav` only for its own order kinds or when the entity has no orders at all; with an R2 order active, `nav` is yours.

Path rules: octile cost 10 and 14 times the terrain percent, no corner cutting, least-cost (tested against Dijkstra), blocked or unreachable goal retargeted to the nearest reachable tile of the start's region (`partial`). Buildings and nodes block ground and naval movement through `tiles.structure`; air ignores it. A building raised on a route is noticed when the next corner is blocked (or the unit is stopped by it) and the unit plans again. Jams escalate: sidestep, ask an idle friend to step aside, pass through higher-id units after 4 blocked ticks, replan after 20, give up the order after 12 replans or when crowded out within 2.5 tiles of the goal. Idle units that overlap drift apart.

Attack-move and patrol are plain travel in R1. R2's combat system implements the stop-and-fight part: when the active order is `attack-move`, `patrol`, `hold` or the unit has no order, and an enemy is in acquisition range, `unshift` an `attack` order; when it ends, pop it and R1 resumes the travel (the `orders` system re-requests the old goal when `nav` no longer matches).

## 5. Engine commands (player and AI input)

All carry `{ tick, player }`. `ids` are entity ids (numbers). Coordinates are milli-tiles. `queue: true` appends to the order queue (Shift), at most `MAX_ORDER_QUEUE` = 16; otherwise the queue is replaced. A queued order after `hold` replaces the hold.

| `type` | Fields | Effect |
| --- | --- | --- |
| `move` | `ids, x, y, queue, formation` | `move` order; with `formation` (default true) a grid of one-tile slots around the point, nearest units to nearest slots, and all units capped to the slowest member's speed |
| `attack-move` | same | `attack-move` order |
| `patrol` | `ids, x, y, queue` | patrol between the unit's position now and the point |
| `stop` | `ids` | clears orders and nav |
| `hold` | `ids` | `hold` order |
| `follow` | `ids, target, queue` | follow an entity (within 2 tiles) until it is gone |
| `custom` | `name, ids, queue, data` | R2 and R5 slot: `registerCommand(name, (ctx, cmd, units) => reason?)`. `units` are the ids the player owns (existing, units, not under construction). Return a string to reject. |

Rejections never change state except for a `rejected` event with the reason: `wrong-tick`, `unknown-or-defeated-player`, `match-ended`, `no-controllable-units`, `unknown-custom-command`, `target-missing`, `queue-full`, or your own custom reason. Commands for units the player does not own are dropped silently per id; if none remain the command is rejected.

Journal side (R3): a player command is journaled by the core dispatcher with `tick: state.tick` of the engine at dispatch time; the same object (without the journal envelope) is the `EngineCommand` fed back on replay. `EngineCommandSchema` validates it. Order of application inside a tick is the order in the array; keep it as journaled.

**AI (R5).** Preferred: an `ai` lane system (order 50) that reads state and writes orders directly, with its memory in `state.ext` and its randomness from `nextRandom`. It is then part of the deterministic sim and needs no journaling: replay and fast-forward reproduce it. If an AI is instead run outside the engine, every command it issues must be journaled like a player command.

## 6. What the journal carries (plan section 3)

Cadence constants (`state.ts`): `SYNC_EVERY_SECONDS = 2`, `SNAPSHOT_EVERY_SECONDS = 60`; `syncIntervalTicks(tps)` = 20 and `snapshotIntervalTicks(tps)` = 600 at 10 ticks per second. Commit a sync when `state.tick % syncIntervalTicks === 0`, a snapshot when `state.tick % snapshotIntervalTicks === 0`.

| Record | Producer | Payload (Zod schema) | `hash` argument |
| --- | --- | --- | --- |
| start | the domain's `start-skirmish` capability | `EngineSetup` (`EngineSetupSchema`): `seed` uint32, `mapSize` 64..128 (square), `players[2..4] {name, faction, team, controller, aiLevel}`, `startingWorkers`, optional `rulesetHash`. Record the ruleset hash (`rulesetHash(ruleset)`) with it. `createEngine(ruleset, setup)` throws on a mismatch | none |
| player command | normal dispatch with `tick` | `EngineCommand` | none |
| sync | `const s = syncInPlace(state)` then `core.engine(d).commit({ tick: s.tick, hash: s.hash, data: s })` | `SyncSummary` (`SyncSummarySchema`) | `hash(state)` at that tick |
| snapshot | `core.engine(d).commit({ kind: 'snapshot', tick: state.tick, hash: hash(state), data: snapshot(state) })` | `Snapshot` (`SnapshotSchema`) | `hash(state)` |

`SyncSummary` (v1): `{ v, tick, fromTick, hash, match{status, winnerTeam}, players[{id, alive, resources{}, supplyUsed, supplyCap, units, buildings}], events[], eventsDropped }`. `events` are the outbox since the previous sync, in order (`spawn`, `death`, `complete`, `research`, `alert`, `rejected`, `match`, `custom`). A spawn event carries `{id, kind, defId, owner, x, y}`: the sync effect creates a core entity `entityKey` for each and removes one per `death`. Syncs carry no positions, hit points or orders. `syncInPlace` clears the outbox and sets `lastSyncTick`; commit the summary before the next step. A failed commit (storage) means pause the driver; the summary is already drained, so keep it and retry the same commit (same tick, same id, so a repeat is a recorded replay).

`hash(state)` covers everything that decides future behaviour (all fields above except `events`, `eventsDropped`, `lastSyncTick` and the vision counters). It is 16 hex characters. Draining the outbox does not change it. Golden values are pinned in `engine.test.ts`.

### Reload and replay

```ts
const snap = lastSnapshotRecord?.data;                                   // domain state written by the snapshot capability
let state = snap ? restore(snap, ruleset) : createEngine(ruleset, setupFromJournal);
// commandsByTick: every journaled player command with tick >= state.tick, grouped by tick, journal order
for (const mark of core.engine(d).recorded()) {                           // oldest first
  if (mark.tick < state.tick) continue;
  runUntil(state, commandsByTick, mark.tick);
  core.engine(d).verify(mark.tick, hash(state));                         // 'match' | 'mismatch' | 'unknown'
}
```

`fastForward(snapshot, commandsByTick, toTick, ruleset?)` does the restore and the run in one call and returns the state at `toTick`. It never mutates the snapshot. On a `mismatch` keep the recorded snapshot as truth (restore it again) and flag it through `core.engineHealth()`; do not throw. `restore` throws `SnapshotError` with `code`: `version` (unknown `schemaVersion`), `schema`, `ruleset` (hash differs or ruleset not found), `tiles`. Catch it and show a recoverable error. Replay makes zero adapter calls and submits zero jobs.

Versions and compatibility (R-o): `STATE_SCHEMA_VERSION` (1) is on every snapshot; `SYNC_SUMMARY_VERSION` (1) on every sync; `MAP_GENERATOR_VERSION` (1) in `state.map.generator`. A change that alters the same-seed map, the hash, or any system's behaviour for an old game bumps the relevant version and keeps a golden fixture of the old record; `restore` has no migrations yet, only the version gate. Additive entity fields must come with a Zod `.default` so old snapshots still parse.

Sizes (measured, `engine.test.ts` and `perf.test.ts`): a snapshot is about 73 to 81 KB for 64x64 with 80 units and about 183 to 191 KB for 128x128 with 400 units and 4 players (JSON; terrain and fog are run-length coded, entity fields equal to their defaults are left out). A sync with no spawns or deaths is about 0.6 KB for four players; the first sync of a game carries one `spawn` per starting entity (about 48 KB for 400 units plus 130 nodes and halls). At one snapshot per minute a 30 minute 400-unit game is about 5.5 MB of snapshots: it needs the IndexedDB store (G-RTS-56), not `localStorage`. See gap G-RTS-81.

## 7. Driver (R3 owns the host loop)

`driver.ts` is pure: `createDriverState(ticksPerSecond, { maxTicksPerAdvance = 8, maxFrameMs = 250 })`, `advance(state, realMs) -> { state, ticks }`, `setSpeed(state, permille)` (500..4000), `setPaused`, `setHidden`; `createDriver(...)` wraps them in a small object. The host measures `realMs` (time since the previous call) with its own clock, calls `advance`, then runs that many `stepInPlace` calls. `setHidden(true)` on `visibilitychange`: while hidden no time accumulates, and the first call after becoming visible discards its elapsed time. A gap above `maxFrameMs` is clamped; ticks above `maxTicksPerAdvance` are dropped, not carried (`state.dropped` counts them). The accumulator is exact integer arithmetic (no drift: 3,600 frames of 16.67 ms at 10 tps give exactly 600 ticks).

## 8. Map, tiles and fog (R2, R4)

- `generateMap(rx, seed, size)` is used by `createEngine`; square maps 64..128; four congruent corner bases (4-fold rotation symmetric terrain), so resource totals per start are equal for any player count (tested). Player slots map to corners 0, 2, 1, 3 (`CORNER_FOR_PLAYER`). Per base: one main mine, vent, ten trees (when the ruleset has those resource roles), and an expansion pad with a mine and six trees. Unused corners keep neutral nodes.
- Terrain classification comes from `indexRuleset(ruleset).classes` (open, rough, high, forest, blocked, deep, shallow). A ruleset without water (`rts-scifi`) generates none.
- Queries: `walkable(rx, tiles, layer, tx, ty)`, `walkableAt` (milli-tiles), `isShore`, `canPlaceFootprint(rx, tiles, tx, ty, w, h, { shore })` (buildable terrain, free structure; units standing there are the caller's check), `footprintOrigin`, `footprintCentre`, `setStructure`, `terrainAt`.
- Fog: `isTileVisible / isTileExplored(state, player, tx, ty)`, `isEntityVisibleTo(state, player, entity)` (own and allied always; others by tile or any footprint tile), `isEntityExploredBy` (remembered buildings and nodes), `tileFlags`. Renderers can read `state.tiles.flags[player]` directly (bit 0 explored, bit 1 visible, one byte per tile; teammates are not merged there, use `tileFlags` for the merged view).
- To change what an entity sees, set `entity.sight`; the fog system applies it next tick. `applyCircle(state, player, cx, cy, r, +1 | -1)` adds or removes a viewer (reveal spells: add, store the expiry in `ext`, remove). Remove an entity with `removeEntity` so its vision is subtracted.

## 9. R2 checklist (what is intentionally not in R1)

Economy (gather, carry, drop-off, depletion, refunds), production and construction progress, rally behaviour, research and upgrades (set `entity.speed`, `sight`, `maxHp` when a stat changes), combat (acquisition, damage matrix, projectiles, splash, death, corpses), spells and energy regeneration, status effects, supply bookkeeping, victory and defeat (`state.match`), larva and creep, power fields and shields, liftoff. Fields for all of these exist; none of them has logic.

## 10. Known limits (shortcuts)

- Square maps only; four bases; 2 to 4 players.
- A* is flat (no hierarchy). Measured cost is in `done-r1.md`; with 400 units and about 2 new orders per tick the average is 1 to 3 ms per tick on a loaded laptop. Long paths expand about 2,000 nodes each.
- Paths are tile-centre corners (collinear runs merged); no string pulling, so diagonal staircases look angular and the renderer should interpolate.
- Vision ignores sight-blocking terrain and elevation. Teammates share vision. No remembered-building ghosts beyond `isEntityExploredBy`.
- Units collide softly (radius 350 ground, 450 naval, 300 air, same layer only). Large idle blobs separate slowly (100 milli-tiles per tick).
- Only Node (V8) was run. Math is `Math.imul`, integer division through IEEE `/` plus `Math.trunc`, `Math.sqrt` for the seed of an exact integer square root. These are exact in the ranges used, but SpiderMonkey and JavaScriptCore were not run (gap G-RTS-83).
- The hash has 64 bits; it detects divergence, it is not a security primitive.

---

# R2 additions (rules: economy, production, combat, spells, hooks, victory)

Owner: R2. Code: `<repo>/packages/domain-rts/src/sim/`. Everything in section "Conventions" above still holds (integers only, id-ordered iteration, no banned APIs; `lint.test.ts` covers the new files). `sim/index.ts` now also exports the public helpers listed in R2.9.

## R2.1 Files

| File | Contents |
| --- | --- |
| `reasons.ts` | `REASONS` (machine code to plain words, 67 codes), `ReasonCode`, `REASON_CODES`, `reasonText(code)`, `isReasonCode`. The UI maps every `rejected` event and every placement result through it |
| `params.ts` | `ruleParams(ruleset)`: rule constants the ruleset schema has no field for (gap G-RTS-100), keyed by ruleset id |
| `production-util.ts` | footprint geometry (`edgeDist`, `tileGap`), teams, typed `data` access, `giveOrder`, prerequisites (`requirementsMet`, `isUnlocked`, `techTier`), spell and upgrade lookups |
| `economy.ts` | `canAfford / pay / refund`, supply room, node and drop-off search, the `economy` system (harvest loop) |
| `build.ts` | `validatePlacement`, `findPlacement`, the `construction` and `repair` systems |
| `production.ts` | `enqueueTrain / enqueueResearch / cancelQueued`, rally, the `production` system |
| `production-commands.ts` | handlers of the rules commands (R2.3) |
| `tech.ts` | `statBonus`, `recomputeStats`, `applyStatus`, `expireStatus`, `completeUpgrade` |
| `combat-damage.ts` | `landedDamage`, `dealDamage`, `canTarget`, target priority, the spatial `TargetGrid` |
| `combat.ts` | stances, target acquisition, attack orders, tower fire (the `combat` system) |
| `projectiles.ts` | projectile entities and the `projectiles` system, `impact` (direct and splash) |
| `combat-deaths.ts` | the `deaths` system: removal, kill credit, corpses, summon expiry |
| `spells.ts` | energy regeneration, `cast` orders, effects, auto-cast, reveals (the `spells` system) |
| `hooks.ts` | larva, creep, power field, shields (the `hooks` system) |
| `hooks-liftoff.ts` | lift, fly, land (the `liftoff` system) |
| `victory.ts` | elimination, teams, `state.gameOver` (the `victory` system) |

## R2.2 Systems and lanes

`hooks` 250, `economy` 300, `construction` 380, `repair` 390, `production` 400, `combat` 500, `spells` 620, `liftoff` 650, `projectiles` 750, `deaths` 800, `victory` 850 (R1: `commands` 0, `orders` 100, `movement` 700, `fog` 900). All are registered in `engine.ts`; none imports `engine.ts`.

**After the game is over** (`state.match.status === 'ended'`) `stepInPlace` runs only the `commands` system (it answers every command with `match-ended`) and still advances `tick`. Movement, fog, economy and the rest stop; the state is frozen apart from the tick.

## R2.3 Commands (added to `EngineCommandSchema`, additive)

All carry `{ tick, player }`. A command that fails `EngineCommandSchema.safeParse` is refused as `invalid-command` and never throws. Every refusal is a `rejected` event whose `reason` is a `ReasonCode` (a custom command may return its own string). Handlers validate everything before they change anything.

| `type` | Fields | Effect |
| --- | --- | --- |
| `build` | `ids, def, tx, ty, queue` | The nearest of `ids` that can build `def` gets a `build` order. The **cost is paid now** and the construction site (10 % hit points) appears now, its footprint blocked. Placement is checked with `validatePlacement` (builder given, so reachability is checked too) |
| `train` | `building, def` | Queues a unit; pays now; reserves supply (used + queued + new must fit the cap) and, at the larva spawner, one larva |
| `cancel-train` | `building, index` | Removes queue item `index` (-1 = last) and refunds exactly what it paid (and the larva). An empty queue refuses with `queue-empty` |
| `cancel-build` | `site` | Cancels an unfinished building: full refund of what it paid (`site.data.paid`), the site is removed |
| `research` | `building, upgrade` | Queues research; pays now |
| `rally` | `building, x, y, target` | `target` 0 = ground point; a resource node (workers harvest it); a unit or building of the team (new units follow) |
| `repair` | `ids, target, queue` | Workers repair a damaged own building, or resume an unfinished site nobody works on |
| `harvest` | `ids, node, queue` | `gather` order. A worker carrying another resource loses that cargo; a vent needs the player's extractor on it |
| `return-cargo` | `ids` | Drop the load at the nearest drop-off, then go back to the node (auto-resume). `no-cargo` when nobody carries |
| `attack` | `ids, target, queue` | Attack a visible enemy unit or building (not in the R2 brief, added because combat needs it) |
| `cast` | `ids, spell, target, x, y, queue, auto` | Cast a spell (walks into range, windup, then effect). `auto: true/false` switches auto-cast on or off instead of casting |
| `liftoff` / `land` | `building` / `building, tx, ty` | Liftoff hook (R2.6) |
| `set-stance` | `ids, stance` | `aggressive`, `defensive`, `hold`, `passive` (`data.st`) |
| `self-destruct` | `ids` | Own units or buildings die this tick (no refund, a building's queue is refunded) |

`train` and `build` leave `supply.used` alone until the unit exists. Orders added to the schema earlier (`attack`, `gather`, `return`, `build`, `repair`, `cast`) are now executed by the systems above.

## R2.4 State additions (all hashed and snapshotted)

- `state.gameOver`: `null` while the game runs, else `{ winners: number[], winnerTeam, reason: 'elimination' | 'draw', tick }`. It is **left out of the hash while null**, so a running game hashes as before. `state.match` is set too (`status: 'ended'`, `winnerTeam`, `endedTick`) and a `match` event is emitted. Old snapshots parse (`default(null)`).
- `state.ext.vic = { armed: number[] }`: players that have owned an elimination-set building (only those can be eliminated).
- `state.ext.creep`: `CreepPatch[]` `{ o owner, x, y centre tile, r radius now, t target radius, s source building id, n tick counter }` (R2.6).
- `state.ext.reveals`: `Reveal[]` `{ p, x, y, r, until }` for reveal spells. `fog.ts` `rebuildVision` now also applies them, so `restore` rebuilds the same vision (fix of an R1 contract gap: R1 section 8 said to store the expiry in `ext`; restore would not have rebuilt the counters).
- Entity `data` keys (JSON): `st` stance, `au` auto-acquired attack, `hx hy` leash anchor, `tt` tower target, `ru` revealed-until tick, `kb ku` killer owner and unit, `kills`, `gr gx gy resume rt` harvest memory, `lv lt` larvae and larva timer, `lift` (`LiftData`), `creep` 1 on creep, `lh` last hit tick, `cs` cast windup start, `auto` auto-cast list, `summoned life`, `stall` (production stall reason), `paid` (what a site cost), `bt auto` construction, `rem` projectile speed remainder.
- `recomputeSupply` no longer counts units with `data.summoned === 1`.

## R2.5 Rules per ruleset (`ruleParams`)

| | `rts-fantasy` | `rts-scifi` |
| --- | --- | --- |
| Workers per node | 1 | 2 |
| Placement fog rule | the footprint centre must be **explored** | must be **in sight** |
| Town hall gap / drop-off to node gap | 3 / 3 tiles | 4 / 2 tiles |
| Splash and area spells hurt the caster's side | yes | no |
| Builder | survives | Hollow Brood builder becomes the building |
| Elimination | no set building and no unit | no set building |
| Hooks | none | larva-creep (Hollow Brood), power-shields and liftoff (Halcyon) |

Shared: queue 5, auto-acquire radius `min(6, sight)` tiles (never below attack range), leash 8 tiles, corpse 80 ticks (buildings 60), reveal on attack 20 ticks, repair costs 50 % of the building over the whole repair, workers are passive by default.

## R2.6 Mechanics

- **Harvest**: go, wait (node full), mine (`gatherTicks`), back (nearest drop-off that takes the resource), deposit, repeat. Trip load = `min(harvest.carry, resource.gatherAmount)`. A used-up node is removed (`death` event, `killer: -1`); workers look for another of the same resource within 10 tiles, else stop with alert `resource-exhausted`. A worker gives up an order after 6 approaches that did not get it adjacent.
- **Supply**: `cap` counts finished buildings only. `train` checks `used + queued + new <= cap`. If the cap drops while a unit is finished, the building keeps it and reports `data.stall = 'supply-capped'` plus an alert of that name (once); `unpowered` is the other stall code.
- **Damage**: `max(1, damage * matrix% / 100 - armour)` when the matrix gives more than 0 %, else 0. Upgrades and effects add to damage, armour, range, hit points, speed and sight (`statBonus`, `recomputeStats`). Shields absorb first.
- **Targets**: enemies only (different teams), the layer must be in the attack's `targets`, the owner must see it (or it fired within the reveal window), invisible units need a reveal over them. Priority: units that are attacking, other armed units and towers, workers and unarmed, buildings, sites; then distance, then id. `minRangeTiles` is honoured.
- **Projectiles** are entities of kind `projectile` (no core entity, no `spawn` event); corpses emit `spawn` and, when they expire, `death`.
- **Spells**: energy is regenerated exactly (no remainder stored). Buff effects with `add < 0` hit enemies, positive ones help the team; the same spell refreshes its duration, different spells add; speed never falls below a quarter of the base. `reveal` also detects invisible units (`status` id `invisible`; no ruleset spell creates it yet, G-RTS-101).
- **larva-creep**: the spawner holds up to `larvaCap` larvae (a counter, not entities), +1 per `larvaTicks`; the first is there at once; training at the spawner uses one. Creep grows one tile per 10 ticks from each finished source to `creepRadiusTiles` and retreats one tile per 20 ticks when the source is gone. Buildings of the hook factions except the town hall need creep under every footprint tile (`needs-creep`). Ground units of those factions on their own creep are 30 % faster.
- **power-shields**: `needsPower` buildings can only be placed inside `radiusTiles` of a finished power source of the owner (`no-power-field`); without power they cannot be queued at, stall, and towers do not fire. Units and finished buildings of the hook factions get `maxShield = hp * shieldPct / 100`, full on first sight, recharged `shieldRegenPerSecond` per second after 100 ticks without a hit.
- **liftoff**: only listed buildings with an empty queue. `lifting` (still on the ground) for `liftTicks`, then layer `air` with its tiles freed, flies at `flySpeed` to the spot of `land` (validated with `validatePlacement`, including the power field), `landing` for `landTicks` with the tiles reserved, then ground again.
- **Victory**: see R2.2 and `victory.ts`. Elimination set: town hall, supply, production, tech, air field, shipyard (sites count; towers and extractors do not). A player is judged only after it has owned such a building. Needs at least two teams at the start; all alive on one team = that team wins; nobody alive = draw.

## R2.7 Events

Existing kinds only. `rejected.reason` is a `ReasonCode` for built-in commands. Alerts emitted: `supply-capped`, `unpowered` (production stalls), `resource-exhausted`, `needs-extractor`, `cannot-afford-repair`, `cannot-land-here`, `defeated`. `death` carries the owner of the killer in `killer` (-1 none).

## R2.8 Placement results for the UI

`validatePlacement(state, rx, owner, def, tx, ty, { builder?, ignore?, skipFog? })` returns `null` or a `ReasonCode` (pure, no mutation); the order checked is: bounds, fog, vent rules or terrain, footprint occupied, units in the way, shore, reachability (when `builder` is given), town hall gap, drop-off gap, build radius, power field, creep. `findPlacement(state, rx, owner, defId, nearTx, nearTy, maxRing, opts)` scans outward for the first valid origin.

## R2.9 Public helpers exported from `sim/index.ts`

`REASONS, REASON_CODES, reasonText, isReasonCode, ruleParams, validatePlacement, findPlacement, canAfford, hasSupplyRoom, queuedSupply, nearestDropOff, enqueueTrain, enqueueResearch, cancelQueued, requirementsMet, techTier, isUnlocked, larvaeOf, onCreep, creepPatches, inPowerField, checkCast, stanceOf, landedDamage, canTarget, ELIMINATION_ROLES`.

## R2.10 Known limits (shortcuts)

- Rule parameters live in `params.ts`, not in the ruleset (G-RTS-100). A ruleset id that is not listed gets the defaults.
- Building tiers (`BuildingDef.upgradesTo`, fc-a): the `upgrade` command queues an in-place upgrade as a queue item of kind `upgrade` (cost, time and `requires` of the target; one at a time; it waits behind what was queued before it and holds what is queued after it; a cancel on its queue index refunds exactly). The entity keeps its id, place, rally point and queue; on completion `defId` becomes the target, the added hit points come with it, a `complete` event and a `custom` `morph` event follow. A tier counts for the building it grew from (`requires: [hall]` is met by a Keep: `chainFrom`) and shares its roster slot and art role. Hollow Brood has no chain (the larva hook names its spawner by id).
- Transports (fc-a, `sim/transport.ts`): `load` and `unload` commands and orders. Passengers leave the entity table and live in the transport's `data.cargo` (JSON entities, boarding order), so they are not on the map, not targetable and take no orders; they still count for supply. Capacity is `carryCapacity`, one slot per ground unit. `load` stops with `cannot-reach-transport` when the unit cannot walk within reach; `unload` needs ground the passengers can walk on within 3 tiles of the spot ("here" = the transport's own place), else `cannot-unload-there`. A dead transport kills everyone inside, with no corpse. Events: `custom` `cargo-in` on boarding, `spawn` on unloading (the host removes and recreates the thin core entity).
- Spell effects `invisibility` (status `invisible` on the target or caster) and `detection` (a circle in `ext.detects` that exposes invisible enemies and shows no map). `SpellDef.autoCast` sets the auto-cast default of new casters (`data.auto`); the `cast` command with `auto` switches it.
- Larvae are a counter on the spawner; creep is a list of circles. A renderer reads `larvaeOf` and `creepPatches`.
- A builder can wall itself in with buildings. `validatePlacement` checks the builder's region at the time of the order only (G-RTS-102).
- Armour is flat per point; healing and repair have fixed step sizes (20 steps).
- Auto-cast supports `heal` and `damage` spells with a unit target.
- A unit inside a spell's windup is not interruptible by damage.
