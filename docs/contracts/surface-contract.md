# @directorcraft/surface: what a domain registers (D)

Types and builders are exported from `@directorcraft/surface` (`packages/surface/src/contract.ts`). A domain still exports only `registerX(): DomainRegistration`; everything surface-specific rides inside that registration, so `apps/host/src/domains.ts` is unchanged and core needs no change.

| Need | Put it in the registration as |
| --- | --- |
| Viewport (R3F stage, isometric map, project map) | `renderers: [surfaceRenderer({ id, component, contract, minimap? })]` |
| Optional widget (timeline) | `widgets: [surfaceWidget({ id, title, slot:'timeline', provider, component })]` |
| Side/toolbar/clock/inspector panel | `resources: [surfacePanel({ id, title, slot, component })]` |
| Typed "command shortcuts" | `resources: [surfaceShortcut({ id, examples, parse })]` |
| Read-only test probe on `window.__dc` | `resources: [surfaceProbe({ name:'shotPositionAt', fn:(view, id, t) => ... })]` |
| Build palette entry | core `archetypes` with `createCapability` + `placement` (no surface code) |

The surface imports only core. It mounts the FIRST registered renderer of the domain.

## Renderer

```tsx
import { surfaceRenderer, type SurfaceRendererProps } from '@directorcraft/surface';
function Stage(p: SurfaceRendererProps) {
  // p.view (read-only StateView), p.selection, p.hover, p.armed, p.placement, p.playhead/setPlayhead, p.themeId, p.size
  // Colours: getComputedStyle(ref.current).getPropertyValue('--dc-select')  (see THEME_TOKENS). Never hard-code theme colours.
  useEffect(() => { p.bindContract(liveContractBoundToCamera); return () => p.bindContract(null); }, []);
  return <div ref={ref} style={{ position: 'absolute', inset: 0 }}>...</div>;
}
export const stageRenderer = surfaceRenderer({
  id: 'stage', component: Stage,
  contract: { hitTest(pt, view) {...}, entitiesInRect(rect, view) {...}, pick(targetType, pt, view) {...}, toWorld?(pt, view) {...} },
  minimap: (canvas, view, { selection, themeId }) => { /* draw into canvas */ },
});
```

- **Pointer ownership.** The surface attaches pointer handlers to the box around the renderer. Points are viewport-local CSS px (origin = top-left of that box). The renderer owns hit-testing; the surface owns click / Shift-click / drag-box / right-click / arming. Renderer elements must not stop pointer propagation.
- `hitTest(pt, view) -> entityId | null`, `entitiesInRect(rect, view) -> ids`, `pick(targetType, pt, view) -> target object | null` (surface adds `type: targetType` if you omit it). For 3D, publish a camera-bound contract through `bindContract` (it replaces the static one while mounted).
- `toWorld` (optional) converts viewport px to world coordinates before `archetype.placement.preview/toCommand` run. Identity if absent.
- `p.placement` = `{ archetypeId, params, point, preview: {valid:true}|{valid:false,reason} }`: draw the ghost and a red/green state. `p.armed` = capability waiting for a target click: draw target feedback.
- The drag box and selection outline fallbacks are drawn by the surface overlay; renderers draw their own selection rings from `p.selection`.
- Minimap: `minimap(canvas, view, {selection, themeId})`; the surface calls it on every state/selection/theme change. Use theme tokens through `getComputedStyle(canvas)`.

## Arming API (command card and widgets share it)

`SurfaceApi.arm({ capability, label, pick?, prompt?, args?, needsPlayhead? })`. The next left/right click in the viewport runs `contract.pick(pick, pt, view)`; on a hit the surface dispatches `{capability, entityIds: selection, target, args, shotTime: needsPlayhead ? playhead : undefined}` with origin `command-card` or `widget`. Esc cancels. A capability with `acceptedTargets` and no `arming` is armed with `pick = acceptedTargets[0]`. Right-click with nothing armed runs the first eligible capability whose pick type resolves at that point and whose args parse from `{}`.

```tsx
// widget "Place at playhead"
api.arm({ capability: 'place-at-playhead', label: 'Place at playhead', pick: 'stage-point', needsPlayhead: true, origin: 'widget' });
```

## Widget slot (INV-009)

```tsx
surfaceWidget({ id:'timeline', title:'Timeline', slot:'timeline', provider: shotProvider, component: Timeline })
// Timeline: ({ api, provider, close }: SurfaceWidgetProps)
//   api.view, api.playhead/setPlayhead (view state; scrubbing never authors), api.dispatch(provider.retime(...)), api.arm(...)
```
The widget toolbar lists every registered widget; default is unmounted (`data-testid="widget-<id>"` exists only while open). Closing keeps the viewport playing (the scene player lives in the renderer). Open widget ids are view state above the theme.

## Panels and the clock slot

`surfacePanel({ id, title, slot, component })`, slot is `toolbar` (top bar), `side` (right column), `clock` (simulator auto-advance toggle + single-step, G), `inspector` (extra details under the generic inspector). Component receives `{ api: SurfaceApi }`. The adapter's step function is the domain's; the panel calls it and nothing in the surface calls adapters.

## Command shortcuts

```ts
surfaceShortcut({ id:'move', examples:['move group 1 to mark B'],
  parse: (text, ctx) => { const m = /^move group (\d) to mark (\w)$/i.exec(text.trim()); if (!m) return null;
    const ids = ctx.group(+m[1]!); if (!ids.length) return { ok:false, error:'group 1 is empty' };
    return { ok:true, command:{ capability:'move', entityIds:[...ids], target:{ type:'stage-point', mark:m[2]! }, args:{...} } }; } })
```
Resolved commands go through the one dispatcher with origin `typed`; payload equals the click path (origin is not part of the payload). The input is labelled "command shortcuts". Built-in: `group N` selects group N.

## Themes

`DirectorSurface` takes `theme: 'skeleton-crew' | 'neutral'`. Same components, different CSS variables (`THEME_TOKENS`). Selection, groups, queue, open widgets, playhead live in a `SurfaceViewState` that the host keeps per domain, above the theme.

## Probe (read-only, all builds)

`window.__dc`: `domain()`, `state()` (core state, JSON copy), `hash()`, `stats()`, `selection()`, `groups()`, `queue()`, `theme()`, `armed()`, `placement()`, `widgets()`, plus every registered `surfaceProbe` by name (e.g. `shotPositionAt(performerId, t)`). No method dispatches. DOM hooks: `data-testid` = `surface`, `viewport`, `hud`, `minimap`, `portrait`, `inspector`, `command-card`, `card-<capability>`, `queue`, `queue-row`, `palette`, `palette-item-<archetype>`, `shortcuts-input`, `result`, `widget-toolbar`, `widget-<id>`, `theme-switch`; `data-selected-ids`, `data-armed`, `data-theme`, `data-eligible`, `data-outcome`, `data-source` on the matching elements.

## Archetype art

`art.world|portrait|inspector` strings: inline `<svg ...>` markup, a `data:` URI, or a URL/path to an image bundled by the domain. Anything else falls back to a themed glyph (Skeleton Crew: skeletal crew portrait; neutral: initials).

## Mounting

```tsx
<DirectorSurface core={core} theme="skeleton-crew" viewState={sharedViewState} />
```
`core` has exactly one domain registration (R-i). `viewState = createSurfaceViewState(domain, storage)` is optional; create one per domain above the theme/domain switch to keep selection and groups.

## Argument forms (S1, step 1)

Every command card whose capability has an args schema with simple fields gets a form, built from the capability's static Zod args schema: `string` (text), `number` (with `min`/`max`/`int` from the schema), `boolean`, `enum`. Defaults are prefilled, `.describe('Label')` sets the field label (else the field name in words), optional fields say "(optional)". Values go into the same command payload as every other path.

- A card whose args schema accepts `{}` behaves as before (click runs, or arms for the target). A small **Options** button next to it opens the form so the user can set values first (Film Move duration). The values are kept for the next click on that card and for the right-click path.
- A card whose required args are missing (e.g. `size`) opens the form on click (`Reinforce…`). The button reads `Run <label>`, or `Choose <target>` for targeted commands (then it arms with the typed args).
- Errors are plain words ("Size must be at most 4.", "Bucket name needs at least 3 characters."), shown only after the user touched a field or pressed the button. An author-written Zod message (`.regex(/…/, 'use only lowercase letters')`) is shown verbatim, so domains should write friendly messages. Stock Zod text never reaches the screen (`humanIssue` in `params.ts`).
- Capabilities without `undo` show "This cannot be undone once it runs." in the form.

### `surfaceArgs`: domain-supplied argument UI

```tsx
import { surfaceArgs } from '@directorcraft/surface';
resources: [
  surfaceArgs({
    capabilityId: 'assign-documents',
    render: ({ api, view, selection, value, onChange, errors }) => (
      <DocumentPicker docs={docsOf(view)} value={value.documents as string[] | undefined} onChange={(documents) => onChange({ ...value, documents })} error={errors.documents} />
    ),
  }),
]
```

`render` receives `{ api, capabilityId, view, selection, value, onChange, errors }`. `value` is the raw form object (schema defaults first, then what the user changed, keys = args field names). `onChange(next)` replaces it. `errors` is `{ field: 'plain words' }` and is empty until the user touched the field or pressed the button; key `''` = whole object. The surface still validates `value` with the capability's Zod schema, builds the payload and runs or arms it. The registered UI replaces the derived fields; the card always opens the form on click. Use this for dynamic option lists (document pickers, terminate targets). Also exported for composing: `ParamFields`, `paramFields`, `parseParams`, `initialValues`, `humanIssue(s)`.

Zod schemas should use `z.object({ ... })` with simple fields. Arrays, nested objects and unions are not rendered: give those a `surfaceArgs` UI (they still validate).

### Build palette

The palette uses the same field renderer and plain-words errors, starts without an error, closes and clears after a successful place or create, and the **Build** button is hidden when the domain registers no archetype with a `createCapability`.

## Undo and redo (S1, step 2; R-n)

Toolbar **Undo** and **Redo** buttons, plus `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z` (or `Ctrl+Y`) while the surface has focus (not while typing in an input). Undo targets the LAST accepted command that is not already undone. If that command has `undo` and submitted no job, the core undoes it with a compensating event. If it is irreversible (no `undo`, or it submitted a job) nothing happens, the buttons stay disabled, and the reason is on screen ("Reinforce to N is final: it cannot be undone." in the toolbar note and in the result line); it never skips past it. A capability is irreversible simply by registering no `undo`: domains need no extra flag. Redo re-dispatches the undone command's stored resolved payload with a fresh id; the redo stack (`ViewStateData.redo`) is view state and clears on any new accepted command. `SurfaceApi.undo(commandId)` (used by queue-row Undo) also feeds the redo stack. Pure logic: `planUndo(core)` in `history.ts`.

## Reasons and failures (S1, step 3; X3, X4)

- A command card that cannot run now stays clickable (the dispatcher is the authority) but says why on the card, in words that say what to do ("Select a Unit first: click it on the map, or drag a box around it."), with `data-eligible="false"` and `data-reason` (not `aria-disabled`: Playwright treats that as non-clickable, and the dispatcher stays the authority). Domain-written reasons (`selection.each`, prerequisites) pass through verbatim, so **domains should write them as a sentence the user can act on** ("W2 already has queued work. Run the queue or cancel it first.").
- Failures show near the action: a viewport click (right-click, or the click that finishes an armed command) shows a toast at the pointer; a card command shows a note at the top of the Commands card; typed phrases show under the shortcuts input. All also appear in the hint bar. The offending entities (`LastResult.entityIds`, from the selection pre-check) are exposed as `data-flagged-ids` on the surface root and as the optional `flagged` prop of `SurfaceRendererProps`: a renderer may draw a warning ring on them. They clear when the selection changes.
- Right-click with no applicable command explains: nothing selected, the first candidate command's reason (and the others), or "There is nothing to command at that spot" plus the capability's arming prompt.
- Pre-dispatch failures use the word "not sent" (never `no-op`, `no-target`, `ineligible`). Dispatcher rejections keep "rejected" with the core reason. A unit test scans the surface sources for the internal words.

## Queue, Reset, selection hooks (S1, steps 4 to 6)

**Queue (F1-17, R-t).** The Queue panel is bounded (scrolls past about a quarter of the column, newest row kept in view), has a **Collapse/Expand** toggle, and a view-only **Clear finished** that hides rows that are done, failed, rejected or undone (rows with running or unresolved work stay) and a **Show all**. Both are view state (`ViewStateData.queueHidden`, `queueCollapsed`); the journal and the `window.__dc.queue()` probe are untouched. Do not reuse the name for an authored command (Crew's "Start new round" is separate). Row text is the capability label plus the entity NAMES (`entity.label`), ids only in the tooltip. A domain can give a row a sentence with a registered resource:

```ts
surfaceQueueLabel({ capabilityId: 'reinforce', describe: ({ entityIds, target, args, view }) => `Reinforce the fleet to ${(args as { size: number }).size} units` })
```

Every surface panel has an empty state with a next step (Queue, Inspector, Commands, result line, Palette). Domain panels do their own.

**Reset (R-m).** `<DirectorSurface onReset={fn} resetLabel="Reset shot" />` shows a Reset button. It opens a confirmation (focus on Cancel, Esc cancels) that says how many commands are lost and offers **Export journal first** (downloads `directorcraft-<domain>-journal.json`: `{format:'directorcraft-journal', domain, events}` from `core.probe.journal()`). Confirm calls `onReset()` once. The surface never truncates the journal itself; the host does the rest: `await core.settled()`, remove `dc:journal:<domain>` and `dc:groups:<domain>`, drop the cached core and view state, remount with a new core. Export helper: `journalExport(core, domain)`.

**Selection persistence (S6b hooks).** `initialSelection?: string[]` is applied before the first render, only when nothing is selected yet, and drops ids that no longer exist. `onSelectionChange?: (ids) => void` fires after every selection change (also when ids are pruned), never for the initial value. When entities disappear (removed performer or worker, scaled-in unit, an undone creation) the surface drops them from the selection and from the saved groups (R-i; groups are never auto-extended, so an undo that restores the entity does not restore its group membership). All id checks use own-property lookup, so ids such as `constructor` or `__proto__` match nothing (A3-3).

**S1d: capability display hooks and surface extras (all optional).** On `CapabilityRegistration` (core): `describe?(args): string` (the command's text with its real arguments: result line, queue rows, undo note), `irreversible?: string` (a "Cannot be undone" tag on the card, the sentence in the title, the arm banner and the form before running, X5) and `card?: false` (keeps it off the Commands card; right-click, panels, typed input and the SDK still dispatch it). Surface: consecutive `advance-simulator` queue rows fold into a collapsed "N simulator steps" group; the mounted renderer sits in `<Suspense fallback={null}>`; capabilities a widget registers with `needsPlayhead` are probed with the playhead as `shotTime` and armed from the card with it; `.dc-side` is a named complementary landmark; a left-drag that starts on a selected entity and ends on the map is a `drop` (same path as right-click, falling back to box select when nothing there can be commanded); `surfaceInspector({ hideGrid?, displayId?(entity, view) })` resource hides the generic grid or relabels the id row; `SurfaceRendererProps.minimapCanvas?()` returns the surface minimap canvas (read it in effects and handlers).

## RTS additions (D2, all opt-in)

A domain that registers no `surfaceOptions(...)` resource and no `commandCard` metadata gets the surface described above, unchanged. The details, with the keys, the slots and the requests to the host and domain owners, are in `docs/work-log/surface-requests-d2.md`; what landed and the checks are in `docs/work-log/done-d2.md`.

- **Quiet system dispatch (G-RTS-51).** A domain with an `engine` (or `quietSystem: true`): `origin: 'system'` rows are left out of the Queue and Undo, and `api.dispatch(cmd, { origin: 'system' })` never writes the result line or clears Redo. `api.engine` is `core.engine(domain)`.
- **Command card (G-RTS-52).** Any capability with `commandCard` metadata switches the Commands box to a grid (`commandCard.columns` / `rows` / `pages`). Disabled means explained: the reason is on screen and in the tooltip.
- **Keys (G-RTS-53, 73).** Card hotkeys, page keys, domain hotkeys and the camera keys form one keymap with conflict detection; the player remaps them in the Keys panel (saved under `dc:settings`). Help lists them from the registrations.
- **Placement (G-RTS-54).** `toCommand` and `preview` get the selection; the renderer contract may add `snap`, `toViewport`, `footprint` and `locate`.
- **Camera (G-RTS-58).** `api.camera` and the renderer's `camera` / `cameraState` props; saved per domain under `dc:camera:<domain>`.
- **HUD (G-RTS-59, 60, 66).** Panel slots `hud-top`, `selection`, `minimap-extra`, `controls`; `surfaceOverlay`; `api.notify`; `api.clock` and `clockOf(viewState.get())` for the host driver.
- **Tokens (G-RTS-68).** `--dc-team-1..8` (with `TEAM_MARKS`), `--dc-hp-*`, `--dc-fog`, `--dc-shroud`, `--dc-explored`, `--dc-res-1..4`, `--dc-sel-ring`, `--dc-minimap-bg` in both presets.
- **Layout (D3, G-RTS-146).** A domain that registers `surfaceOptions` gets the RTS layout (`data-layout="rts"` on the surface; `layout: 'stacked'` opts out): the map takes the window, the top bar is one row (resources from the `hud-top` slot, the `controls` slot, Orders / Queue / Units / Details toggles, Help, Reset), the bottom band (about 17% of the window, never more than 26vh) holds minimap, selection and command card, the hint, last result and alerts sit over the foot of the map, and the typed-order box, Queue, Units list and Inspector open in a drawer beside the map. Overlays are centred in the window and scroll only when the window is smaller. At 760 px and below the stacked layout is kept. Panels you register in the `hud-top`, `controls`, `selection` and `minimap-extra` slots should be small: the band is 120 px high.
- **Focus (D3, H2-D2-1).** When Help, Keys or an overlay closes, focus goes back to the element that had it; if that element is outside the surface or gone, to the surface root, so the keys work at once.
- **`resetRequest` (D3, H2-D2-3).** `DirectorSurface` prop, a counter the host bumps to open the Reset dialog (needs `onReset`).

## Core change requests

See `docs/work-log/core-requests.md` (none yet).
