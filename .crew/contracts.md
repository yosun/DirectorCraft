# @directorcraft/core API cheat-sheet

Everything below is exported from `@directorcraft/core` (public entry only; deep imports fail `pnpm check:imports`).
Source of truth: `packages/core/src/schema/*` (events, commands, outcomes, observations, jobs), `packages/core/src/registry/types.ts` (registrations). Schemas are additive: ask C for changes.

## Mental model

```
caller (card / viewport / widget / typed / sdk / model)
   -> core.dispatch(CommandInput)           ONE write path
        1 parse envelope  2 resolve capability, target (typed), args (capability Zod schema; missing args = {})
        3 canonical payload (sorted keys, undefined dropped, entityIds sorted+unique; origin/commandId/actor/time excluded)
        4 idempotency by commandId   5 authz (session grants)   6 eligibility (whole group)   7 prerequisites
        8 capability.execute -> { effects, jobs, outcome }   9 validate effects on a draft   10 journal events
        11 (live only) submit jobs to adapters
   -> journal (EventStore) -> pure reducer -> CoreState
adapter observations -> core.ingest(Observation) -> kind.project -> effects -> journal
```

Replay = `initialState(registry)` folded over journal events. Replay and restore never call executors, projectors or adapters.

## Create a core

```ts
import { createCore, createCounterIds, createMemoryStore, createStorageStore } from '@directorcraft/core';
const core = createCore({
  registrations: [registerFilm()],                 // one domain per instance (R-i)
  clock: { now: () => Date.now() },                // host/surface owns real time; core never reads it
  ids: createCounterIds(),                         // only for core.newCommandId()
  store: createStorageStore(window.localStorage, 'dc:film'),   // or createMemoryStore()
  session: { actor: 'operator', grants: ['*'] },   // grants checked against capability.requires
});
core.dispatch({ commandId: core.newCommandId(), domain: 'film', capability: 'move',
  entityIds: ['p1','p2'], target: { type: 'stage-point', mark: 'B' }, args: { duration: 4 }, shotTime: 0, origin: 'command-card' });
```
`dispatch` is synchronous and returns `{ok:true, replayed, outcome} | {ok:false, replayed, rejection:{code,reason,issues?}}`.
React: `core.subscribe(fn)` + `core.getState()` (`useSyncExternalStore`). `core.view()` gives `entity()/entities()/edges()/domainState()/job()`.

## Register a domain (the only thing a domain package exports)

```ts
import { z } from 'zod';
import { defineCapability, type DomainRegistration } from '@directorcraft/core';

export function registerFilm(): DomainRegistration {
  return {
    domain: 'film',
    initialState: () => ({ shot: { cues: {} } }),                       // opaque, owned by this domain
    domainEvents: [{ type: 'cue-set', schema: z.object({ performerId: z.string(), t: z.number(), x: z.number(), y: z.number() }) }],
    reduce: (state, e) => { /* PURE: (state, {type,payload,commandId?}) -> state. Validate nothing here; schemas already did. */ return state; },
    targetTypes: [{ id: 'stage-point', schema: z.object({ type: z.literal('stage-point'), mark: z.string() }) }],  // distinct from 'work-objective'
    archetypes: [{ id: 'performer', name: 'Performer', keywords: ['actor'], art: { world: '...', portrait: '...', inspector: '...' } }],
    entities: [{ id: 'p1', archetype: 'performer', label: 'Performer 1', props: {} }],                          // seeded, stable IDs
    relationships: [{ type: 'member-of', from: ['performer'], to: ['crew'], validate: (edge, view) => true, seed: [] }],
    capabilities: [ /* below */ ],
    adapters: [], observations: [], widgets: [], renderers: [], resources: [],
  };
}
```

## Write a capability

```ts
defineCapability({
  id: 'move', label: 'Move',
  acceptedTargets: ['stage-point'],                  // cross-type target => rejected 'invalid_target'
  selection: { archetypes: ['performer'], min: 1, each: (e, view) => view.entity(e.id) ? true : 'unknown' },  // reject BEFORE effects (INV-004)
  argsSchema: z.object({ duration: z.number().positive().default(4) }),   // validated args are what get captured
  prerequisites: [{ id: 'has-shot', check: ({ view }) => true }],
  requires: [],                                      // grants, e.g. ['aws:capacity:write'] (R-k)
  source: 'Local simulator',                         // result label; jobs use adapter.label
  execute: (ctx) => ({                               // PURE. ctx: command (frozen payload), args, view, derive(suffix), commandId, now
    effects: [{ kind: 'domain', domain: 'film', type: 'cue-set', payload: { /* ... */ } }],
    // jobs: [{ adapter: 'sim', operation: 'setDesired', input: { size: 3 } }],   // external work, live dispatch only
    // outcome: { state: 'confirmed' }                 // default when no jobs; with jobs the outcome starts 'requested'
  }),
  undo: (ctx) => [/* compensating effects */],       // or return a string reason; omit for non-undoable (Reinforce, Run queue, Create bucket)
  arming: { pick: 'stage-point', prompt: 'Click a mark' },   // surface: card arms, then the click supplies the target
});
```
Effect kinds: `entity.created|updated|removed`, `edge.added|removed` (validated against registered relationship: endpoint archetypes + `validate`), `job.updated`, `domain` (registered type + schema + your reducer). Use `ctx.derive('x')` => `${commandId}:x` for ids of created things (replay-safe, R-j). Never call `Date.now`/`Math.random` in a capability.

Creation (INV-016): archetype with `createCapability`, `paramsSchema`, `placement: { kind:'spatial'|'logical'|'external', preview(point, view, params) -> {valid:true}|{valid:false,reason}, toCommand(point, params) -> CommandInput-without-id }`. Palette: `core.registry.searchArchetypes('s3', 'aws')`. Place => `core.dispatch({ commandId, ...placement.toCommand(...) })`.

## Observations, adapters, jobs (M2, implemented)

```ts
adapters: [{ id: 'aws-sim', label: 'Local simulator', submit: (job) => ({ state: 'running', observations: [] }) }],  // may return a Promise
observations: [{ kind: 'fleet.desired', schema: z.object({ desired: z.number() }),
  project: (obs, payload, view) => [{ kind: 'domain', domain: 'aws', type: 'desired-set', payload }] }],           // PURE, may emit job.updated
core.ingest({ source: 'aws-sim', eventId: 'e1', seq: 1, kind: 'fleet.desired', payload: { desired: 2 }, linkedJobId: 'cmd-3#job0' });
// => {status: 'applied'|'duplicate'|'stale'|'invalid'|'unknown_kind'|'unverified_source'}
```
The projector receives the observation with unresolvable `linkedJobId`/`linkedCommandId` removed, so `obs.linkedJobId` is safe to use in `job.updated`. `observation.source` must equal a registered adapter id. Exactly-once by `(source,eventId)`; per-source `seq` must increase, otherwise `stale` (journaled, not projected). Job ids are `${commandId}#job${i}`. Job state machine: requested -> running -> confirmed|failed|unresolved (confirmed/failed terminal; unresolved can resume). Command outcome is derived from its jobs (any failed > any unresolved > all confirmed > some progress > requested). Await `core.settled()` in tests for async adapters.

## Widgets and renderers (types in core, components in surface/widget packages)

```ts
widgets: [{ id: 'timeline', slot: 'timeline', title: 'Timeline', provider: {            // TimedContentProvider (INV-009)
  id: 'film-shot', duration: (view) => 4, tracks: (view) => [{ id, label, entityId, clips: [], keyframes: [{ id, time }] }],
  retime: ({ trackId, keyframeId, time }) => ({ domain: 'film', capability: 'retime-cue', entityIds: [trackId], args: { shotId, cueId: keyframeId, time } }),
  commands: [{ capability: 'place-at-playhead', label: 'Place at playhead', needsPlayhead: true, arming: { pick: 'stage-point' } }] } }],
renderers: [{ id: 'iso', component: IsoView /* opaque to core */, contract: { hitTest(point, view), entitiesInRect(rect, view), pick(targetType, point, view), renderMinimap?(canvas, view), previewPlacement?(...) } }],
```
Surface owns the pointer state machine and calls the renderer contract. Widget-contributed commands arm through the same command-card API as domain commands. Selection, groups, orbit, playhead, theme, session are view state: never journaled.

## Undo, replay, probe

```ts
core.undo('undo-7', 'cmd-3');          // compensating events; idempotent by undo id; rejected for commands that submitted jobs
core.replay();                          // rebuild from store; returns fullHash; zero jobs, zero adapter calls
core.probe.state() / .hash() / .fullHash() / .journal() / .stats() / .outcome(id) / .jobs()    // read-only; surface exposes as window.__dc
```
`hash()` = authored state only (entities, edges, domain state, jobs): unchanged by rejections and duplicate observations. `fullHash()` includes the ledger: live == replayed. `stats()` = `{commandsAccepted, jobsSubmitted, adapterCalls}` for this session; all 0 after restore/replay.

## Testing with the fixture domain

`createFixtureDomain({ onSubmit })` (domain id `fx`: units u1..u3, move/heavy/report/create-bucket/scale/link) is exported for surface/host tests that need a fake domain. It is not a product domain.

## Who may touch what (letters per `.kiro/steering/rulings.md`)

| Path | Owner |
| --- | --- |
| `packages/core/**` (esp. `src/schema`, `src/registry/types.ts`), root config, `pnpm-lock.yaml`, `.npmrc`, `scripts/check-imports.*`, `apps/host/src/domains.ts` shape | C |
| `packages/surface/**`, theme, palette, host body (`App.tsx`) | D |
| `packages/domain-film/**`, `packages/widget-timeline/**` | E |
| `packages/domain-crew/**` | F |
| `packages/domain-aws/**` | G |
| `e2e/**` integration specs, production build/offline check | H (domain specs by their owners) |

Rules: commit only your own paths (`git add <paths>`, never `-A`/`.`). `pnpm install --frozen-lockfile --offline` only; a missing dependency is a request to C. Import only public entries (`@directorcraft/core`, `@directorcraft/surface`). Domains register through `registerFilm/registerCrew/registerAws(): DomainRegistration` (signatures fixed in each package `src/index.ts`; fill the body).

## Checks

`pnpm check:imports` (also runs inside `pnpm typecheck` and `pnpm test`), `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm e2e`. Env: `export TMPDIR=$PWD/.tmp PLAYWRIGHT_BROWSERS_PATH=$PWD/.playwright-browsers`; `df -h .` first (ENOSPC = BLOCKED).

## C1 additions (storage durability; all additive, exported from `@directorcraft/core`)

**`EventStore`** gains `appendBatch(events: readonly JournalEvent[]): void` (all-or-nothing, throws on failure) and an optional `health?(): StoreHealth` (`{ quarantined: number; blocked?: string }`). Custom stores must now implement `appendBatch`. `createMemoryStore` and `createStorageStore` do.

**Atomic commit.** `core.dispatch`, `core.undo` and `core.ingest` write all events of one command (accepted + effects + job.submitted, or observation.applied + effects) with ONE `appendBatch`. If it throws, state and seq roll back and nothing is recorded for that id, in memory or in the store; stats, jobs and adapter calls are untouched. Adapter job updates are batched the same way.

**`storage_failed`.** New `RejectionCode`; new `IngestStatus` `'storage_failed'`. `dispatch`/`undo` return `{ ok: false, replayed: false, rejection: { commandId, code: 'storage_failed', reason: STORAGE_FAILED_REASON, domain?, capability? } }`. `STORAGE_FAILED_REASON` = "Could not save: storage is full or unavailable. Your last change was not applied." The result is not journaled, so the same id can be retried once storage works (it is then a new command, `replayed: false`). `dispatch` never throws on storage failure. Surface/host should show `reason` near the action.

**Rejections with a failing store.** `reject()` (and the stale-observation record) never throws. The event is applied in memory only, does not consume a seq, and is counted in `storageHealth().unsavedRejections`. It is lost on reload.

**`core.storageHealth(): StorageHealth`** (read-only; `subscribe` listeners are notified after a failure):
```ts
{ status: 'ok' | 'quarantined' | 'failed'; quarantined: number; unsavedRejections: number; message?: string }
```
`failed` = the last write failed (clears after the next successful write) or the store is blocked. `quarantined` = records were set aside on load. `message` is the raw cause (for a log line, not for users).

**Journal format.** `createStorageStore` writes `{"version":2,"events":[...]}` (`JOURNAL_VERSION = 2`). A bare array (today's live format) is read as v1; the first write after loading upgrades it. A journal with a higher version is never overwritten: the store is blocked (reads empty, writes throw, so dispatch returns `storage_failed`, `health().blocked` says why).

**Quarantine.** A record that fails `JournalEventSchema` is copied to `<key>:quarantine` (`QUARANTINE_SUFFIX`; JSON array of `{ raw, reason }`, de-duplicated) and the other records still load, in order. Unparseable or wrongly shaped whole-file data is quarantined the same way. If the quarantine copy cannot be saved, the store goes read-only instead of overwriting the bad records. Nothing is deleted; `clear()` removes only the main key.

**Seq.** After restore, the next seq is `max(seq) + 1` (was `events.length`), so gaps from quarantined records cannot create duplicate seqs.

Host (S6a) usage: `core.storageHealth()` after each dispatch result or on `subscribe`; show a banner for `failed` and `quarantined`. Known limit: each write re-serialises the whole journal (no size cap); the quarantine list is unbounded.
