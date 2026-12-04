/**
 * React-side contracts of @directorcraft/surface. Domains code against these.
 * The surface knows no domain: everything domain-specific arrives through a DomainRegistration
 * (renderers, widgets, resources) using the helper builders at the bottom of this file.
 */
import type { ComponentType, ReactNode } from 'react';
import type {
  CommandInput,
  DispatchResult,
  EngineHandle,
  EngineHealth,
  Entity,
  PlacementPreview,
  Point,
  Rect,
  RendererContract,
  RendererRegistration,
  ResourceRegistration,
  StateView,
  TimedContentProvider,
  WidgetRegistration,
} from '@directorcraft/core';

import type { CameraState, SurfaceCamera } from './camera';
import type { Alert, AlertFeed, AlertInput } from './alerts';
import type { SurfaceOverlaySpec } from './Overlay';

// ------------------------------------------------------------------ themes
export type ThemeId = 'skeleton-crew' | 'neutral';
export const THEME_IDS: readonly ThemeId[] = ['skeleton-crew', 'neutral'];

/**
 * CSS variables a renderer may read (INV-015, plan X8). Renderers MUST NOT hard-code theme colours.
 * Read with `readThemeToken(element, '--dc-select')` or `useThemeTokens()`.
 */
export const THEME_TOKENS = [
  '--dc-bg', // app background
  '--dc-world-bg', // viewport/world background
  '--dc-world-grid', // grid / ground lines
  '--dc-world-ground', // ground / zone fill
  '--dc-panel', // panel fill
  '--dc-panel-edge', // panel border
  '--dc-text',
  '--dc-text-dim',
  '--dc-accent', // primary highlight (buttons, hover)
  '--dc-select', // selection outline
  '--dc-target', // target feedback / armed pick
  '--dc-ok', // valid placement, confirmed
  '--dc-bad', // invalid placement, failed
  '--dc-warn', // unresolved, pending
  '--dc-unit', // default unit body colour
  '--dc-unit-edge',
  // ---- RTS tokens (G-RTS-68). Text-capable ones read at 4.5:1 or better on every surface colour, in both themes.
  '--dc-team-1', // player or team colours, up to 8; pair each with its TEAM_MARKS shape so colour is never the only cue
  '--dc-team-2',
  '--dc-team-3',
  '--dc-team-4',
  '--dc-team-5',
  '--dc-team-6',
  '--dc-team-7',
  '--dc-team-8',
  '--dc-hp-ok', // health bar: healthy, hurt, nearly dead
  '--dc-hp-warn',
  '--dc-hp-bad',
  '--dc-fog', // seen before, not seen now
  '--dc-shroud', // never seen
  '--dc-explored', // explored ground tint
  '--dc-res-1', // resource bar colours (gold, wood, oil or gas, supply)
  '--dc-res-2',
  '--dc-res-3',
  '--dc-res-4',
  '--dc-sel-ring', // ring under a selected unit
  '--dc-minimap-bg', // minimap background
] as const;
export type ThemeToken = (typeof THEME_TOKENS)[number];

/** Shape to draw with each team colour (index = team number - 1), so teams stay apart without colour (colour-blind players, print, low contrast). */
export const TEAM_MARKS = ['circle', 'square', 'triangle', 'diamond', 'cross', 'star', 'hexagon', 'bar'] as const;
export type TeamMark = (typeof TEAM_MARKS)[number];

// ------------------------------------------------------------------ renderer
/** Core's RendererContract plus an optional viewport-to-world conversion used for placement. */
export interface SurfaceRendererContract extends RendererContract {
  /**
   * Convert a viewport-local point (CSS px, origin = top-left of the renderer box) to the domain's world point.
   * Used before calling `archetype.placement.preview/toCommand`. Identity if omitted.
   */
  toWorld?(point: Point, view: StateView): Point;
  /**
   * Snap a world point to the placement grid (G-RTS-54). Applied before `placement.preview` and `placement.toCommand`, so the ghost,
   * the validity colour and the dispatched point agree. Identity if omitted.
   */
  snap?(world: Point, ctx: { readonly archetypeId: string; readonly params: unknown; readonly view: StateView }): Point;
  /** Inverse of `toWorld`: a world point to viewport-local px. With `footprint`, the surface draws the placement ghost itself. */
  toViewport?(world: Point, view: StateView): Point;
  /** World position of an entity (for centre-on-selection, group double-tap and alert jumps). Optional; `surfaceOptions({locate})` overrides it. */
  locate?(entityId: string, view: StateView): Point | null;
  /** Size in viewport px of what is being placed, for the ghost the surface draws (top-left at `toViewport(snapped)`). */
  footprint?(archetypeId: string, params: unknown, view: StateView): { readonly w: number; readonly h: number };
}

export interface PlacementFeedback {
  readonly archetypeId: string;
  readonly params: unknown;
  /** Last pointer position in viewport-local px, or null before the pointer enters. */
  readonly point: Point | null;
  /** The world point after `toWorld` and `snap` (what the preview judged and what Place would dispatch), or null before the pointer enters. */
  readonly world: Point | null;
  readonly preview: PlacementPreview | null;
  /** Keep placing after a successful placement (Shift held when the command was chosen or placed). */
  readonly keep: boolean;
}

export interface ArmedCommand {
  readonly capability: string;
  readonly label: string;
  /** Target type the next click must resolve through `contract.pick`. Undefined = no target needed. */
  readonly pick?: string;
  readonly prompt?: string;
  readonly args?: unknown;
  /** Capture `playhead` as shotTime (widget commands with needsPlayhead). */
  readonly needsPlayhead?: boolean;
  readonly origin: 'command-card' | 'widget' | 'viewport' | 'typed' | 'sdk';
  /** Entities the command goes to. Default: the whole selection. The command card sets it (active subgroup, accepted archetypes). */
  readonly entityIds?: readonly string[];
}

/** Props of the React component a domain registers as its viewport renderer. */
export interface SurfaceRendererProps {
  /** Read-only state. Re-renders on every journal change. */
  readonly view: StateView;
  readonly domain: string;
  /** Selected entity ids (view state). */
  readonly selection: readonly string[];
  /** Entities that caused the last failure (e.g. a worker that is busy): draw a warning ring. Empty when none. Optional to use. */
  readonly flagged?: readonly string[];
  /** Entity id under the pointer, if any. */
  readonly hover: string | null;
  /** Current drag-box in viewport-local px, drawn by the surface overlay; renderers need not draw it. */
  readonly dragRect: Rect | null;
  /** Command waiting for a target click: draw target feedback. */
  readonly armed: ArmedCommand | null;
  /** Placement interaction in progress, with the live valid|invalid preview. */
  readonly placement: PlacementFeedback | null;
  readonly playhead: number;
  readonly setPlayhead: (t: number) => void;
  readonly themeId: ThemeId;
  /** Size of the renderer box in CSS px. */
  readonly size: { readonly w: number; readonly h: number };
  /** The keyboard crosshair (renderer-box px) while the map has keyboard focus, else null: a renderer previews its target there as it does under the mouse. */
  readonly pointer?: Point | null;
  /**
   * Optional: publish a live contract bound to this component (e.g. a 3D camera). The surface uses it instead of the
   * static `contract` on the RendererRegistration. Pass null on unmount.
   */
  readonly bindContract: (contract: SurfaceRendererContract | null) => void;
  /** Dispatch through the single dispatcher (origin 'viewport'). domain is filled in. */
  readonly dispatch: SurfaceDispatch;
  /** The camera of this domain (view state, saved per domain). Read `cameraState` to draw; call the methods to move it. */
  readonly camera: SurfaceCamera;
  /** The camera now. Changes re-render the renderer only. */
  readonly cameraState: CameraState;
  /** The alert feed. `onPing(fn)` hands over each alert that has a world point (draw a minimap ping); `list()` has the recent ones, newest last. */
  readonly alerts: AlertFeed;
  /** The surface's minimap canvas once mounted (read it in effects and handlers, not during render), else null. */
  readonly minimapCanvas?: () => HTMLCanvasElement | null;
}
export type SurfaceRendererComponent = ComponentType<SurfaceRendererProps>;

export type SurfaceCommand = Omit<CommandInput, 'commandId' | 'domain'> & { domain?: string };
/** Second argument of a dispatch: an origin, or options. `quiet` keeps the call out of the result line, redo stack and Queue (G-RTS-51). */
export interface SurfaceDispatchOptions {
  readonly origin?: CommandInput['origin'];
  /** Default: true for origin 'system' in a domain that runs an engine (or sets `quietSystem`), else false. */
  readonly quiet?: boolean;
}
export type SurfaceDispatch = (cmd: SurfaceCommand, origin?: CommandInput['origin'] | SurfaceDispatchOptions) => DispatchResult;

/** Minimap: renderer-provided, drawn into a 2D canvas the surface mounts in the HUD (plan X6). */
export type MinimapRenderer = (canvas: HTMLCanvasElement, view: StateView, ctx: { selection: readonly string[]; themeId: ThemeId }) => void;

// ------------------------------------------------------------------ panels
/** Surface slots a domain panel can occupy. */
export type PanelSlot =
  | 'toolbar'
  | 'side'
  | 'clock'
  | 'inspector'
  /** A bar above the hint bar: resource counts, supply (RTS). */
  | 'hud-top'
  /** Inside the selection area of the HUD, below the wireframe grid: a domain's unit status panel. */
  | 'selection'
  /** Under the minimap: ping legend, layer switches. */
  | 'minimap-extra'
  /** Next to the built-in pause and speed buttons. */
  | 'controls';

/** The surface API handed to panels, widgets and renderers that need more than props. */
export interface SurfaceApi {
  readonly domain: string;
  readonly view: StateView;
  readonly selection: readonly string[];
  readonly playhead: number;
  readonly setPlayhead: (t: number) => void;
  readonly themeId: ThemeId;
  readonly dispatch: SurfaceDispatch;
  /** Arm a capability: the next viewport click supplies the target and the command is dispatched (command card API). */
  readonly arm: (armed: Omit<ArmedCommand, 'origin'> & { origin?: ArmedCommand['origin'] }) => void;
  readonly disarm: () => void;
  readonly armed: ArmedCommand | null;
  readonly select: (ids: readonly string[]) => void;
  /** Core undo of a local blocking edit (R-h). */
  readonly undo: (commandId: string) => DispatchResult;
  /**
   * Driver handle of a domain that registered an `engine` (`core.engine(domain)`): commit syncs and snapshots, verify, read health.
   * Undefined for every other domain. Commits never go through `dispatch`, so they never touch the result line, redo stack or Queue.
   */
  readonly engine: EngineHandle | undefined;
  /** The camera: pan, zoom, centre, saved locations, go to the selection, jump to the last alert. */
  readonly camera: SurfaceCamera;
  /** Report something to the player ("Your base is under attack"). Lands in the alerts feed, is announced to screen readers and can ping the minimap. */
  readonly notify: (a: AlertInput) => Alert;
  readonly alerts: AlertFeed;
  /** Health of this domain's engine (`core.engineHealth()`), or undefined without an engine. */
  readonly engineHealth: () => EngineHealth | undefined;
  /** Pause and speed. State only: the host's driver reads it (the surface never runs a timer). */
  readonly clock: ClockApi;
  /** Open or close a registered overlay (result screen, game menu). */
  readonly overlay: OverlayApi;
}

export interface ClockApi {
  /** Paused by the player, or held by an open overlay that pauses the clock. */
  readonly paused: boolean;
  readonly speed: number;
  setPaused(paused: boolean): void;
  setSpeed(speed: number): void;
}
export interface OverlayApi {
  /** Id of the open overlay, or null. */
  readonly current: string | null;
  open(id: string): void;
  close(): void;
}

export interface SurfacePanelProps {
  readonly api: SurfaceApi;
}
export interface SurfacePanelSpec {
  readonly id: string;
  readonly title: string;
  readonly slot: PanelSlot;
  readonly component: ComponentType<SurfacePanelProps>;
}

// ------------------------------------------------------------------ widgets
export interface SurfaceWidgetProps {
  readonly api: SurfaceApi;
  /** The domain's timed content, same one the viewport reads (INV-009). */
  readonly provider: TimedContentProvider | undefined;
  readonly close: () => void;
}
export type SurfaceWidgetComponent = ComponentType<SurfaceWidgetProps>;

// ------------------------------------------------------------------ command shortcuts (typed input)
export interface ShortcutContext {
  readonly view: StateView;
  readonly selection: readonly string[];
  /** Entity ids saved in control group n (IDs only), or [] if empty. */
  readonly group: (n: number) => readonly string[];
  readonly playhead: number;
}
export type ShortcutResult = { readonly ok: true; readonly command: SurfaceCommand } | { readonly ok: false; readonly error: string };
export interface CommandShortcut {
  readonly id: string;
  /** Shown as help under the input. */
  readonly examples: readonly string[];
  /** Return null if the text is not this shortcut's phrase. The result goes through the same dispatcher (origin 'typed'). */
  readonly parse: (text: string, ctx: ShortcutContext) => ShortcutResult | null;
}

// ------------------------------------------------------------------ help text (view only, never a command)
/** What a domain tells a first-time user. The surface supplies the generic gestures; the domain supplies words. */
export interface DomainHelp {
  /** One extra line in the help panel (marks, shortcuts, panels...). */
  readonly line: string;
  /** Hint bar text with nothing selected. Defaults to the generic select hint. */
  readonly idle?: string;
  /** Hint bar text with a selection and no armed command. Defaults to the generic "right-click the map" hint. */
  readonly selected?: string;
}

// ------------------------------------------------------------------ argument UI for a capability
/**
 * Props of a domain-supplied argument UI ('surface-args' resource). The surface renders it inside the command form
 * of `capabilityId` INSTEAD of the fields it would derive from the capability's args schema. The surface still
 * validates `value` with the capability's Zod schema, shows the plain-words result, and builds the payload.
 */
export interface SurfaceArgsProps {
  readonly api: SurfaceApi;
  readonly capabilityId: string;
  readonly view: StateView;
  /** Current selection (view state). Use it to offer dynamic options, e.g. the units that can be terminated. */
  readonly selection: readonly string[];
  /** Raw form values: schema defaults first, then what the user changed. Keys are the args field names. */
  readonly value: Readonly<Record<string, unknown>>;
  /** Replace the raw form values. Empty strings and undefined are dropped before validation. */
  readonly onChange: (next: Record<string, unknown>) => void;
  /** Plain-words problem per args field (key '' = whole object). Empty until the user touched the field or pressed the button. */
  readonly errors: Readonly<Record<string, string>>;
}
export interface SurfaceArgsSpec {
  readonly capabilityId: string;
  readonly render: (props: SurfaceArgsProps) => ReactNode;
}

// ------------------------------------------------------------------ queue row text
/** What a domain tells the Queue about one command: a human sentence instead of "<label> <entity ids>". */
export interface SurfaceQueueLabelSpec {
  readonly capabilityId: string;
  /** Return the row text (e.g. "Reinforce the fleet to 3 units"), or undefined to use the default. Pure, read-only. */
  readonly describe: (ctx: { readonly entityIds: readonly string[]; readonly target?: { readonly type: string; readonly [k: string]: unknown }; readonly args: unknown; readonly view: StateView }) => string | undefined;
}

// ------------------------------------------------------------------ inspector
/** How a domain shapes the generic Inspector ('surface-inspector' resource). Both parts are optional. */
export interface SurfaceInspectorSpec {
  /** Hide the generic property grid (id, name, type, props, edges) because a domain panel in the `inspector` slot shows the facts. */
  readonly hideGrid?: boolean;
  /** The id shown in the grid's `id` row, for ids that read badly (a derived id such as "cmd-5:worker"). Return undefined to show the real id. */
  readonly displayId?: (entity: Entity, view: StateView) => string | undefined;
  /** Leave the `id` row out: the id is an internal key the person never uses (RA1 L-4). */
  readonly hideId?: boolean;
  /** Property names to leave out of the grid (internal values such as a colour code). */
  readonly hideProps?: readonly string[];
}

// ------------------------------------------------------------------ probes (read-only)
/** Domain probe exposed as `window.__dc.<name>(...args)`. Read-only: receives a view, never a dispatcher. */
export interface SurfaceProbeSpec {
  readonly name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly fn: (view: StateView, ...args: any[]) => unknown;
}

// ------------------------------------------------------------------ builders (what a domain calls inside register*())
export const RESOURCE_KIND = {
  panel: 'surface-panel',
  shortcut: 'surface-shortcut',
  probe: 'surface-probe',
  minimap: 'surface-minimap',
  help: 'surface-help',
  args: 'surface-args',
  queueLabel: 'surface-queue-label',
  inspector: 'surface-inspector',
  options: 'surface-options',
  overlay: 'surface-overlay',
} as const;

/** Builds a RendererRegistration for the viewport. `component` receives SurfaceRendererProps. */
export function surfaceRenderer(spec: {
  id: string;
  /** Name of the place in which the operator acts, shown above the viewport. */
  title?: string;
  component: SurfaceRendererComponent;
  contract: SurfaceRendererContract;
  minimap?: MinimapRenderer;
}): RendererRegistration {
  // The surface reads `component` as a RendererComponentSlot (render + optional minimap).
  const slot: RendererComponentSlot = { render: spec.component, minimap: spec.minimap, title: spec.title };
  return { id: spec.id, component: slot, contract: spec.contract };
}

/** Builds a WidgetRegistration (slot 'timeline' etc.). Default unmounted; the widget toolbar opens/closes it. */
export function surfaceWidget(spec: {
  id: string;
  title: string;
  slot: string;
  provider?: TimedContentProvider;
  component: SurfaceWidgetComponent;
}): WidgetRegistration {
  return { id: spec.id, title: spec.title, slot: spec.slot, provider: spec.provider, component: spec.component };
}

export function surfacePanel(spec: SurfacePanelSpec): ResourceRegistration {
  return { id: `panel:${spec.id}`, kind: RESOURCE_KIND.panel, label: spec.title, data: spec };
}
export function surfaceShortcut(spec: CommandShortcut): ResourceRegistration {
  return { id: `shortcut:${spec.id}`, kind: RESOURCE_KIND.shortcut, data: spec };
}
export function surfaceHelp(spec: DomainHelp): ResourceRegistration {
  return { id: 'help:main', kind: RESOURCE_KIND.help, data: spec };
}
/** Domain-supplied argument UI for one capability, e.g. a document picker or a list of terminate targets. */
export function surfaceArgs(spec: SurfaceArgsSpec): ResourceRegistration {
  return { id: `args:${spec.capabilityId}`, kind: RESOURCE_KIND.args, data: spec };
}
/** Human text for the Queue rows of one capability. Without it the row reads "<capability label> <entity names>". */
export function surfaceQueueLabel(spec: SurfaceQueueLabelSpec): ResourceRegistration {
  return { id: `queue-label:${spec.capabilityId}`, kind: RESOURCE_KIND.queueLabel, data: spec };
}
/** Hide or relabel parts of the generic Inspector for this domain. */
export function surfaceInspector(spec: SurfaceInspectorSpec): ResourceRegistration {
  return { id: 'inspector:main', kind: RESOURCE_KIND.inspector, data: spec };
}
/** A modal over the viewport: result screen, game menu, setup. Opened with `api.overlay.open(id)`. */
export function surfaceOverlay(spec: SurfaceOverlaySpec): ResourceRegistration {
  return { id: `overlay:${spec.id}`, kind: RESOURCE_KIND.overlay, label: spec.title, data: spec };
}
export function surfaceProbe(spec: SurfaceProbeSpec): ResourceRegistration {
  return { id: `probe:${spec.name}`, kind: RESOURCE_KIND.probe, data: spec };
}

/** Internal shape of RendererRegistration.component created by surfaceRenderer(). */
export interface RendererComponentSlot {
  readonly title?: string;
  readonly render: SurfaceRendererComponent;
  readonly minimap?: MinimapRenderer;
}

export type { Entity };
