# S4 phase 1: Crew model and capabilities (done)

Scope: `packages/domain-crew/**` only, headless. No UI wiring (phase 2). A2-1 stale-seq logic untouched.

## Results (run in this session)

- `pnpm typecheck`: exit 0, all 6 packages.
- `npx vitest run --project domain-crew`: 5 files, **71 tests passed** (29 before, 42 new in `src/crew.p1.test.ts`). Existing tests changed in two places only: `crew.test.ts` (reason text for a worker that already has queued work) and `map.test.ts` (empty-group shortcut text).
- `pnpm check:imports`: ok.
- Not run (as instructed): root `pnpm build`, `pnpm e2e`, other packages' unit tests.

## What changed

| Item | Change |
| --- | --- |
| A Document picker | `assign-documents` takes an explicit `documents` list (additive). It pairs with workers in creation order (`assignArgs()` / `orderWorkers()` build matching `entityIds` + `documents`). Omitted list keeps D1..Dn, so old payloads and the typed shortcut replay unchanged. |
| B Cancel | New `cancel-assignment{assignmentId}`, own id, status `cancelled`, source "Operator edit", excluded from effective, report and Run queue (job count 0). Undo emits `assignment-uncancelled`; refused once the round is closed. Reassign and its undo kept; undo now also refuses archived work. |
| C Documents and workers | `add-document` (title up to 80 chars, text up to 20 KB counted in UTF-8 bytes, plain messages), `remove-document` (soft remove, undoable), `add-worker` (name optional, entity id from `derive`, short name W5.. from a monotonic counter, placed on a free map slot, max 16), `remove-worker` (undoable, restore captured in args via `resolveArgs`). Archetypes `worker` and `document` carry `createCapability` and `paramsSchema` for the palette. Workers sort by creation number (W10 after W2). `readDocument(state,id)` returns full text, bytes, usage. Simulator detail = `Key fact:` line, else first non-empty line, verbatim (`extractDetail`). |
| D Rounds and progress | `selectCrew` adds `round`, `current`, `finished`, `progress {total,queued,running,confirmed,failed,unresolved}`, and per-row `state`, `source`, `workerRef`, `docRef`, `docTitle`. New `start-new-round` (authored, source "Operator edit") archives finished and replaced/cancelled work; queued and failed-retry work carries over. Report builder shows the current round only; `buildReport(state,{round})` reads an archived round. Surface "Clear finished" is unrelated (view state). |
| E Export | Pure `exportReport(state,{round})` -> `{filename:'crew-report-round-N.md', mime, text}` for copy and save; `reportPrintHtml(markdown)` -> escaped standalone HTML for print; `reportRounds(state)`. |
| F Live Kiro | Unchanged behaviour, clearer text: attempt becomes jobs `unresolved`, reason "Live Kiro is not verified in this build, so nothing was sent. Use the Local simulator.", source label "Live Kiro: not verified", zero backend calls (tested). Retry on the simulator works without a new round. |
| G Reasons | All strings in `src/reasons.ts`; test scans every string plus real rejections for `no-op`, `no-target`, `ineligible`, `prerequisite_failed`, `invalid_args`. Objective in selection, no documents, busy worker, already queued, nothing queued, nothing finished each have a specific sentence. Inspector: `x/y/decoy/order/ref` listed in a registered resource `inspector:fields` (needs surface support, see request). |
| H Compat | Golden v1 journal `src/fixtures/journal-v1.golden.json` generated from the pre-change code (includes a rejected command, reassign, undo, a Live Kiro attempt, a local run). Replay test: same log, jobs, report, zero jobs and adapter calls. A second test runs new commands on top of it. A reload test with every new command makes zero adapter calls. Rejected new commands leave the hash unchanged. |

New event types (all additive): `document-added`, `document-removed`, `document-restored`, `worker-added`, `assignment-cancelled`, `assignment-uncancelled`, `round-started`. New optional fields: `workerRef`, `cancelledBy`, `archivedRound`, state `round`, `workerSeq`, `docSeq`.
`documentId` is now any string (fixtures still D1..D4; user documents have derived ids and short names U1, U2..).

## Decisions

1. **Worker already queued (CW6):** a worker may hold several documents. The same worker and document twice in a round is refused ("W1 already has queued work (D1). Choose a different document, or cancel the queued one first." or, after a run, "... in this round's report. Press Start new round"). A worker whose job is still running is refused as busy.
2. **Pre-check:** the duplicate check is skipped when the command has no target (the surface card pre-check), so a card for a worker that already has work stays usable; the picker then chooses a document.
3. **Remove worker/document** is refused while the item has queued work or work in the current report (message says cancel it or Start new round). Undoable.
4. **Start new round** is not undoable (archive stays in the log and is exportable per round).
5. User documents are journal state, not map entities (R-r). Their short name is U<n>; fixtures keep D1..D4. Soft removal keeps text so undo restores it.
6. Report empty text is plain ("No work in this report yet.") instead of `_..._`.
7. `Key fact:` must start the line; an indented one falls back to the first non-empty line.

## Phase 2 UI list (needs S1 landed)

- Documents panel: list with refs and sizes, click to read in full (`readDocument`), "Add document" form with textarea and byte counter, Remove with confirm, empty-state next step.
- Assign: `surfaceArgs` document picker (one document per selected worker via `assignArgs`), or own panel if the form cannot do arrays.
- Queue panel: use `current`, per-row `state`/`source`, Cancel button, Replace picker over live documents, progress summary (`progress`), "Start new round" button with reason when disabled, Run queue disabled reason (`reasons.nothingQueued`), "Try Live Kiro" with `reasons.liveUnavailableHelp` beside it and the attempt visible as unresolved rows.
- Report panel: full height, round selector (`reportRounds`), Copy, Save as .md (`exportReport`), Print (`reportPrintHtml`).
- Workers: palette "Worker" with name; remove via entity selection with confirm; inspector content without internal fields.
- `e2e/task-crew.spec.ts` (real input, per `production-bar.md` 4.2).

## Blocked, unrun, risks

- **`e2e/crew.spec.ts:176`** (not my file) asserts `already has queued work`; the new reason still contains that phrase, but the scenario now also depends on the duplicate rule (W1/D1 again). Not run. H or the owner of that spec should rerun it.
- Inspector hiding needs surface support (`docs/work-log/surface-requests.md`, S4 section). `W4` is still labelled "Worker 4 (decoy)" in the entity label (unchanged; the owner has not ruled on Dee-style decoys).
- `CrewMap` does not yet draw added workers' names beyond the entity label; map capacity beyond 16 workers is refused.
- Panels (`panels.tsx`, `CrewMap.tsx`) were not edited; they still compile and show new data only partially (for example new workers show ids until phase 2).
- Journal size: a 20 KB document is copied into the Run queue job input as before; 1,000-command journal time not measured here.
- Palette creates a document from a one-line input; the textarea form is phase 2.
