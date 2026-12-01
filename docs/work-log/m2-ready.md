# M2 ready (C, core jobs / observations / authz / undo)

F (crew) and G (AWS) may start. API reference: `docs/contracts/contracts.md` ("Observations, adapters, jobs"). M1 contracts are unchanged.

## What landed (tested in `packages/core/src/observations.test.ts` and `dispatcher.test.ts`)

- **Jobs** (INV-012): `execute()` returns `jobs: [{adapter, operation, input}]`. Each becomes a `Job` record (`${commandId}#job${i}`) separate from the command, state `requested`, source = adapter label. Adapters are called after the command is journaled, on live dispatch only. Repeating a command id submits no second job.
- **Outcome state machine**: `requested | running | confirmed | failed | unresolved`. Job moves: requested -> any; running -> confirmed|failed|unresolved; unresolved -> running|confirmed|failed; confirmed and failed are final. An illegal move from a projector makes the observation `invalid` and applies nothing. Command outcome is derived from its jobs. All five states are reachable in a test. Adapter throw or rejected promise -> `unresolved` with reason. Async adapters resolve through `await core.settled()`.
- **Observation ingestion**: `core.ingest(obs)` -> `applied | duplicate | stale | invalid | unknown_kind | unverified_source`. Exactly-once by `(source, eventId)`: a duplicate changes nothing and is not journaled. Per-source `seq` must exceed the last applied one; otherwise `observation.stale` is journaled and nothing is projected (the key is then a duplicate). `source` must be a registered adapter id. Links to job/command are resolved by the core (unknown ids dropped) and stored in the ledger; `Job.observationKeys` lists applied keys.
- **Authz** (R-k): `capability.requires` is checked against `core.getSession().grants` (`'*'` = all) after idempotency and before eligibility, effects and adapter calls. Denial = `unauthorized` rejection, zero jobs, zero adapter calls. `core.setSession()` changes the actor (view state, not journaled). Use a session without `aws:capacity:write` for the denied-actor test.
- **Undo** (R-h): `core.undo(undoId, targetCommandId)` journals `command.undone` plus the capability's compensating effects. Idempotent by `undoId`; second undo of the same target, undo of a rejected/unknown command, and undo of anything that submitted jobs are `not_undoable`. Group saves are view state and never reach core.
- **Source labels** (INV-013): every command outcome and job carries `source` (`capability.source`, else the first adapter's label, else "Local simulator"). Undo outcomes say "Operator edit". "Live Kiro" is never produced by core: only an adapter whose `label` says so can, and only crew's gateway work (F) may do that after a verified live result.
- **Replay** (INV-014): restore and `core.replay()` fold the journal; `stats()` stays `{0,0,0}`; re-sent observations after restore are duplicates; `fullHash()` live == replayed (property test over random command sequences).

## Notes for domain workers

- Projectors are pure and see only the observation, its parsed payload and a read-only view. Put derived readiness (e.g. "2 of 3 ready") in a selector over `core.getState()`, not in an event.
- R-a: requested size lives in the job `input`; observed desired is a projection of the desired observation; confirm the job from the projector (`job.updated` confirmed) only when desired, in-service and healthy all match.
- A command whose `execute` returns `jobs` is never undoable. Crew's "Reassign before Run" is a plain effect, so it can have `undo`; "Run queue" submits jobs.
- Replay of an AWS capacity write: the write is a job + adapter call. Replay makes none (`stats().adapterCalls === 0`); assert it in your tests.

## Evidence (this session)

Command: `pnpm typecheck && pnpm test && pnpm build` -> exit 0. `pnpm test`: 3 files, 33 tests passed (31 core: 18 dispatcher/replay/undo + 13 jobs/observations/authz, 2 import-rule). Build: `vite build` ok. Playwright dev-server smoke passed earlier (1 test).

## Not done / risks

- Playwright against the production build not run (server guard blocked `vite preview`); H must run it.
- Observation seq is per source only; cross-source ordering is the domain's concern.
- No retention/compaction of the journal; localStorage store rewrites the whole array on append (fine for demo size).
