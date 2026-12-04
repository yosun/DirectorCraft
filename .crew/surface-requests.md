# Requests to the surface (S1) and core (C1)

## S5 (AWS), phase 1

The AWS domain now exports pure helpers the surface can use. None of them needs a core change; items 1 and 2 are cleaner with one.

1. **Per-command label (F1-30).** `capacityLabel(capability, args)` from `@directorcraft/domain-aws` returns "Reinforce to 4", "Scale in to 1", "Terminate unit". Core's `capability.label` is static, so queue rows and the result line still say "Reinforce to 3" for a request of 4. Ask: optional `CapabilityRegistration.describe?(args): string` (core), used by the surface for result and queue rows. Until then AWS phase 2 renders its own label in the Fleet panel.
2. **Irreversible flag (X5).** `IRREVERSIBLE_NOTE[capabilityId]` holds the sentence to show before running (Reinforce, Scale in, Terminate, Create/Edit/Delete resource). Ask: optional `CapabilityRegistration.irreversible?: string` (core), shown on the card and in the arm prompt. New card labels already say "(removes units)" / "(cannot be undone)".
3. **Queue folding (F1-17).** Every `advance-simulator` job now carries `capacityJobId`. `stepsOfJob(view, jobId)` lists its steps as plain sentences. Ask: fold rows whose capability is `advance-simulator` under the preceding capacity row ("4 simulator steps", collapsible).
4. **Inspector fields (F1-28, F1-33).** `inspectorFields(entity, view)` returns readable `{label, value, edit?}` rows with coordinates, weights and generated ids removed, plus the capability that edits each editable property. Ask: let a registration supply these rows to the surface inspector (the C1 hint), or let the AWS inspector panel replace the grid.
5. **Delete confirmation.** `deleteConfirmText(entity)` is the sentence for the confirm step. The surface (or the AWS panel in phase 2) shows it before dispatching `delete-resource`.
6. **Forms.** Args schemas use `.describe()` for labels and human messages for every failure. `scale-in` has an optional `size` (default: one unit fewer, resolved into the payload at issue time); `reinforce` keeps default 3. `terminate` and `delete-resource` take no args.

## S4 (Crew), phase 1

1. **Inspector fields (F1-28).** Crew entities keep `x`, `y`, `decoy`, `order` and `ref` in `props` because the map renderer needs them. Crew registers a resource `{ id: 'inspector:fields', kind: 'surface-inspector-fields', data: { hide: ['x','y','decoy','order','ref'] } }`. Ask: the surface inspector skips props listed in `hide` for that domain (or tell S4 a different mechanism and S4 will follow it). Until then the Crew inspector panel (slot `inspector`) shows only task facts in phase 2.
2. **Document picker (F1-20).** `assign-documents` has an optional `documents` list that pairs with the workers in creation order (W2 before W10). Phase 2 uses a `surfaceArgs` resource for it. It needs `props.selection`, which `SurfaceArgsProps` has. Ask: `onChange` values may be arrays and objects (a `documents` array, one id per selected worker), and the whole value is validated by the capability's Zod schema. If the form only supports flat strings, S4 will keep the picker inside its own Crew panels.
3. **Create params.** The Palette creates `worker` (name optional) and `document` (title, text) directly through `createCapability` with no placement. A 20 KB document does not fit a one-line palette input; phase 2 also adds an "Add document" textarea in the Documents panel. Ask: none, unless the palette can render a `textarea` for a param described as "Text".
4. **Irreversible labels (X5).** Crew `run-queue` and `start-new-round` are not undoable. `remove-worker`, `remove-document`, `add-worker`, `add-document`, `cancel-assignment` and `reassign-assignment` are undoable. A card-level `irreversible` flag (same ask as S5 item 2) would let the surface label Run queue and Start new round.

## S3 (Film), phase 1

1. **Render stall root cause (defence in depth, optional).** The Film stall was React's DOM root suspending forever: `@react-three/fiber`'s `<Canvas>` throws a never-resolving promise (its `Block` component) into the surrounding DOM tree while its children (`useGLTF`) are suspended, and no `<Suspense>` boundary caught it. Film now wraps each `<Canvas>` in its own `<Suspense fallback={null}>` (fixed, in `packages/domain-film`). Ask for S1: also wrap the mounted renderer component in `DirectorSurface` in `<Suspense fallback={null}>`, so a future domain renderer that suspends cannot freeze the whole surface and host. Also keep `Loadable` (host) from being the only boundary.
2. **Placement `toWorld`.** Film's renderer contract now has `toWorld(point)` (viewport point to stage coordinates, unclamped). The performer archetype has a spatial `placement` whose `toCommand` builds `add-performer` with `{name, x, y}`. Ask: when placing, the surface keeps calling `contract().toWorld` before `preview/toCommand` (it does today); "Add performer" must stay in the Build palette (`createCapability: 'add-performer'`).
3. **Command card for per-selection args.** Move duration (`move.args.duration`), `set-shot-length.seconds`, `rename-performer.name`, `delete-cue` and `move-waypoint` need an args form on the command card. Plain Zod fields with `.describe()` are enough for `seconds` and `name`. Move duration stays optional with default 4.
4. **Place at playhead eligibility.** The surface probes eligibility with no `shotTime`, so the card shows "Not available" until it carries the playhead. Ask: pass the current playhead as `shotTime` when probing a capability the widget registered with `needsPlayhead`.

## S4 (Crew), phase 2

1. **Inspector fields (F1-28): resolved locally.** Crew moved map positions, creation number and short name out of entity `props` into domain state, so the generic inspector shows id, name, type only. Request 1 of phase 1 is no longer needed. Open: the `id` row shows a derived id such as `cmd-5:worker` for added workers; a registration-supplied display id (or hiding `id` when the label is set) would fix it.
2. **Command card clutter.** Crew registers 11 capabilities, so the Commands box shows cards such as "Remove document...", "Reassign document...", "Cancel assignment..." that the Crew work and Documents panels already offer with better forms. Ask: an optional `CapabilityRegistration.card?: false` (or a surface-side `hidden` list in a resource) so a domain can keep a capability off the card while keeping it reachable from its own panels. Until then every card works, using the `surface-args` forms Crew registers.
3. **Panel region names.** Crew panels are `<section aria-label>` regions; the surface-owned side column has no landmark. Ask (S2): give `.dc-side` a `role="complementary"` name so keyboard users can jump to it.
4. **`e2e/final-screenshots.spec.ts:72`** (not mine) reads `getByTestId('crew-report')`. The Markdown now lives in the "Open large report" dialog; the entries panel is `crew-report-panel`. Owner of that spec: open the dialog first or read `crew-report-panel`.

## S5 (AWS), phase 2

Done locally with what the surface offers (`surface-args`, `surface-queue-label`, `ParamFields`); remaining asks:

1. **Result line label (F1-30).** Queue rows now read the real N through `surface-queue-label`. The result line and the undo note still use the static `capability.label` ("Reinforce to 3" for a request of 4). Ask: let the result line use the same `surface-queue-label` text, or a `describe` on the capability.
2. **Fold simulator steps under their capacity job.** Every `advance-simulator` job carries `capacityJobId`; the Fleet panel already lists the steps under the job (collapsed). The Queue still lists each "Step simulator clock" row. Ask: fold or hide consecutive `advance-simulator` rows (S1's bounded queue and view-only Clear finished cover the length).
3. **Inspector grid.** The AWS inspector panel hides the generic property grid with CSS (`[data-testid='inspector'] .dc-kv`) and shows readable facts. Ask: a registration hook to hide or replace the generic grid (same ask as S4 item 1), so no domain relies on that selector.
4. **Minimap.** The renderer finds the surface minimap canvas through `[data-testid="surface"] [data-testid="minimap"] canvas`, repaints it when the camera moves (frame of the visible area) and listens for pointer down/move on it to jump the camera. Ask: `SurfaceRendererProps` could carry `minimapCanvas` and the surface could expose a `minimap.onPoint(point)` hook; until then this selector must stay.
5. **Command card for forced forms.** `scale-in`, `terminate`, `edit-*`, `delete-resource` use `surface-args` so their card always opens the form (the form text is the confirmation). At 1024x768 the Commands card is cramped (nine AWS cards): S2 may want a scroll or two-column layout.

## S3 (Film), phase 2

1. **Drag a selected unit to a point (production-bar 4.1.2 "drag").** The pointer machine turns any left-drag into a box select, so a renderer cannot offer "drag the selection to a spot". Ask: when the press starts on an already-selected entity (`hitTest` returns a selected id) and the release lands on the map in select mode, emit a `pick` action for the first stage-pointing capability (same path as right-click) instead of a box select. Film currently offers click, right-click, "Move to…" and draggable waypoint dots instead.
2. **Sub-pixel hover vs click.** None needed; noted that the surface's `toWorld`/`pick` give the same result for the same pixel.
