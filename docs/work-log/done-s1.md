# S1 done: surface usability layer

Scope: `packages/surface/**` and `docs/contracts/surface-contract.md` (public APIs documented there, one section per step). No change to core, domains, host, steering or docs. Two e2e specs outside the package were adjusted because the palette now closes after a place (`e2e/aws-s3.spec.ts` one line, `e2e/surface.spec.ts` reopens the palette) and one regex in `e2e/help.spec.ts` for the new card reason text.

## Commits
- `316ef82` step 1: command-card argument forms, `surfaceArgs`, plain-words validation, palette fixes
- `abf9ee2` step 2: undo/redo
- `88f23ec` step 3: reasons and failures near the action
- `4f55598` steps 4 to 6: queue, reset, selection hooks and pruning
- `8c1cb17`, `e1fd66d`: e2e `e2e/surface-usability.spec.ts` (+ own config on port 4001), spec adjustments

## What changed (user-visible)
1. **Argument forms (F1-34, F1-10).** Any capability whose args schema has string/number/boolean/enum fields gets a form built from the Zod schema: labels (`.describe()` or the field name), min/max, defaults prefilled, optional marked. A card that already runs with defaults keeps its one-click behaviour and gets an **Options** button (Film Move duration); a card with required args (`Scale`, `Link`) opens its form on click. Errors read "Size must be at most 4." and appear only after the user touched a field or pressed the button; stock Zod text never shows (unit test over 10 bad inputs). Author-written Zod messages pass through verbatim. Palette uses the same renderer, starts clean, closes and clears after a successful place or create, and **Build is hidden** when the domain registers no creatable archetype. Values reach the payload through the card, the right-click path and the form.
2. **Undo/redo (R-n, F1-5).** Toolbar Undo and Redo, Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y (not while typing in an input). Undo acts on the last accepted not-yet-undone command; if it is irreversible (no `undo`, or it submitted a job) nothing happens, the button is disabled and the reason is on screen. Redo re-dispatches the stored resolved payload with a fresh id; the redo stack is view state and clears on any new accepted command. Undo, redo, undo restores the same authored hash (unit and e2e).
3. **Reasons (X3, X4, F1-18, F1-23).** Cards that cannot run say why and what to do on the card ("Select a Unit first: click it on the map, or drag a box around it."). Failures appear near the action: toast at the pointer for viewport clicks, note on the Commands card for card commands, hint bar always. Offending entities are exposed as `data-flagged-ids` and the optional renderer prop `flagged`. Right-click with no applicable command explains (nothing selected / first candidate's reason / nothing at that spot). `no-op`, `no-target`, `ineligible`, `invalid`, `unknown` states are gone (now "not sent" / "not placed"); a unit test scans surface sources for the internal words.
4. **Queue (F1-17, R-t, X2).** Bounded, scrolls with the newest row in view, Collapse/Expand, view-only **Clear finished** and **Show all** (journal and `__dc.queue()` untouched; unit and e2e). Rows show the capability label plus entity names, ids only in the tooltip; `surfaceQueueLabel` lets a domain give a row a sentence. Empty states with a next step: Queue, Inspector, result line, palette.
5. **Reset (R-m).** `onReset` and `resetLabel` props: Reset button, confirmation (focus on Cancel, Esc cancels, says how many commands are lost), **Export journal first** downloads `directorcraft-<domain>-journal.json` from `core.probe.journal()` (no core change needed). Confirm calls `onReset()` once.
6. **Selection hooks.** `initialSelection` (restored before first render, only existing ids), `onSelectionChange` (not fired for the initial value, fired on prune). Entities that disappear are dropped from selection and saved groups. Id lookups use own-property checks (A3-3 in the surface: `constructor`, `__proto__` select nothing).
7. Probe still read-only (no new method dispatches); themes are CSS variables only (new classes use existing tokens); no new dependency, no CDN.

## APIs for domain workers (details in `docs/contracts/surface-contract.md`)
- `surfaceArgs({ capabilityId, render({ api, capabilityId, view, selection, value, onChange, errors }) })`: domain-supplied args UI (document picker, terminate targets). Exports `ParamFields`, `paramFields`, `parseParams`, `initialValues`, `humanIssue(s)` for composing.
- `surfaceQueueLabel({ capabilityId, describe({ entityIds, target, args, view }) })`.
- `SurfaceRendererProps.flagged?: readonly string[]` (optional ring on failure entities).
- A capability is irreversible simply by having no `undo`; the form says "This cannot be undone once it runs." and Undo says why. Domain reason strings (`selection.each`, prerequisites, rejections) are shown verbatim, so write them as sentences with what to do.
- Host: `<DirectorSurface onReset resetLabel initialSelection onSelectionChange />`. Reset sequence (S6a/S6b): `await core.settled()`, remove `dc:journal:<domain>` and `dc:groups:<domain>`, drop the cached core and view state, remount. `journalExport(core, domain)` is exported.
- Cards stay clickable when unavailable (no `aria-disabled`: Playwright treats it as non-clickable); the reason is on the card and in `data-reason`.

## Checks (run in this session)
- `pnpm typecheck`: exit 0 (import rules ok, all projects).
- `pnpm test`: 48 files, 456 tests passed; surface project 11 files, 59 tests (new: argform 8, undo 7, reasons 7, queue 4, session 6).
- `e2e/surface-usability.spec.ts` (real pointer/keyboard, visible text/role locators, `__dc` read-only), own build `.tmp/s1-dist` served by `vite preview` on 4001: **7 passed** (command form, Options + Esc, undo/redo incl. irreversible, plain-words failures + flagged, queue clear/collapse, palette, keyboard-only form).
- `e2e/surface.spec.ts` against the same dist: **13 passed**. `e2e/aws-s3.spec.ts`: passed once after the one-line fix (14 s).
- The port-4001 server was stopped afterwards; root `pnpm e2e`/`pnpm build` not run, `apps/host/dist` not written.

## Failing or unrun, by name
- `e2e/help.spec.ts` (run on the working tree incl. other workers' uncommitted/committed domain edits): "? button reopens help" and "Crew and AWS: domain hints" fail on S5's new AWS help text (no longer contains "Reinforce to 3"); "Film: select by click ... Move to…" fails because S3's new arming prompt reads "Click anywhere on the floor, or a mark, to send the group there" (spec expects "Click mark A, B or C"). Not caused by S1; the owners (S3, S5) should update those expectations. The U1 spec file itself is mine only for the surface regex I changed (card reason).
- `e2e/crew.spec.ts` demo timed out waiting for `crew-report` against the working tree with S4's in-progress crew changes; not attributable to the surface, not re-run on a clean HEAD build.
- Film specs (`film.spec`, Film part of `final-screenshots`) not run (known unresolved Film re-render flake assigned to S3).
- Reset and selection persistence are unit-tested only; the host does not pass `onReset`/`onSelectionChange` yet, so no e2e (S6a/S6b).
- No axe run, no viewport matrix (1280x720, 1024x768, 390x844): the command form floats above the HUD (bottom right, 320 px) and is not checked at 390 px. Screen-reader semantics of the palette list (buttons with `role=listitem`) unchanged; S2 should fix.
- No screen recording or manual UX acceptance.

## Residual risks
- Undoing a removal restores the entity but not its group membership (groups are pruned on removal, per R-i and R-q).
- Pre-check reasons (`explainEligibility`) run prerequisites with `args: {}`; a prerequisite that depends on args may show a reason that the dispatcher would not give. The dispatcher stays the authority, so a card is never blocked, only annotated.
- The form renders string/number/boolean/enum only; arrays and nested objects need a `surfaceArgs` UI.
