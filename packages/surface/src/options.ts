/**
 * Opt-in surface options for real-time domains (RTS vertical, D2). A domain that registers none of this gets exactly the surface it
 * always had; every field below is read only when the domain says so (or, for quiet dispatch and undo opt-out, when core already
 * says so through `DomainRegistration.engine` and `CapabilityRegistration.undoable`).
 */
import type { Core, Entity, Point, ResourceRegistration, StateView } from '@directorcraft/core';
import { RESOURCE_KIND } from './contract';
import type { SurfaceApi } from './contract';

/** A sub-menu of the command card ("Build"). The root page has no id. Capabilities join a page with `commandCard.page`. */
export interface CardPageSpec {
  readonly id: string;
  readonly label: string;
  /** Icon reference, same rules as `commandCard.icon`. */
  readonly icon?: string;
  /** Key that opens the page from the page named in `parent`. */
  readonly hotkey?: string;
  /** Cell of the opening button on the parent page (0-based). Placed by registration order when absent. */
  readonly slot?: { readonly row: number; readonly col: number };
  /** Page that holds the opening button. Default: the root page. */
  readonly parent?: string;
  readonly tooltip?: string;
}

/** A key the domain adds to the keymap (idle worker, army select, cycle bases...). `run` gets the surface API. */
export interface DomainHotkey {
  readonly id: string;
  readonly label: string;
  /** Default key chord, e.g. "Ctrl+Shift+A" or "F5". The player can remap it. */
  readonly chord: string;
  readonly run: (api: SurfaceApi) => void;
}

export interface CameraOptions {
  readonly zoom?: { readonly min: number; readonly max: number; readonly initial?: number; readonly step?: number };
  /** Opt-in edge scroll: pans while the pointer is over the viewport and within `margin` px of an edge. Off by default. */
  readonly edgeScroll?: boolean | { readonly margin?: number; readonly speed?: number };
  /** Number of save/recall locations (default 3: F2..F4, Shift+F2..F4 to save). */
  readonly locations?: number;
  readonly start?: Point;
}

export interface HudOptions {
  /** Minimap width in px (default 160); the height follows `aspect` (width / height, default 4 / 3). */
  readonly minimap?: { readonly width?: number; readonly aspect?: number };
  /** Selection wireframe grid. Shows up to `max` icons (default 24), then "+N more". */
  readonly selectionGrid?: boolean | { readonly max?: number; readonly columns?: number };
}

export interface AlertOptions {
  /** Window in ms inside which a repeat of the same alert key only bumps a count (default 8000). */
  readonly dedupeMs?: number;
  /** Called for an alert that carries a `sound` when sound is allowed (user has interacted, not muted). The surface never plays audio itself. */
  readonly sound?: (name: string) => void;
}

export interface SurfaceOptions {
  /**
   * `true`: a system-origin command or engine sync never writes the result line, never clears the redo stack and never adds a Queue row.
   * Default: on when the domain registers an `engine`, off otherwise (so a domain that sends `origin: 'system'` today, such as AWS, keeps its folded rows).
   */
  readonly quietSystem?: boolean;
  /** `{enabled: false}` hides Undo, Redo and the "final" note and releases Ctrl+Z. Default: hidden when every command card capability says `undoable: false`. */
  readonly history?: { readonly enabled?: boolean };
  readonly commandCard?: {
    /** Grid width (default 3; SC1 style 3x3, WC2 style 3x4 uses 4). */
    readonly columns?: number;
    readonly rows?: number;
    readonly pages?: readonly CardPageSpec[];
    /** Turns `commandCard.time` (ticks) into seconds for the tooltip. Without it the tooltip says "ticks". */
    readonly ticksPerSecond?: number;
  };
  readonly hotkeys?: readonly DomainHotkey[];
  readonly camera?: CameraOptions;
  readonly hud?: HudOptions;
  /**
   * `'realtime'` (default for every domain that registers options): the map fills the window, a compact top bar holds the resources, the clock and
   * the panel toggles, a bottom band holds the minimap, the selection and the command card, and the Orders, Queue, Units and Details
   * panels open in a drawer beside the map. `'stacked'` keeps the older stacked layout (strips, side column, four-panel HUD).
   */
  readonly layout?: 'realtime' | 'stacked';
  readonly alerts?: AlertOptions;
  /** Show Pause, Resume and speed buttons in the toolbar. They write `api.clock`; the host driver reads it. */
  readonly clock?: boolean | { readonly speeds?: readonly number[] };
  /** Id of a registered overlay (the game menu) that Esc opens when nothing else is open, armed or selected. */
  readonly escOverlay?: string;
  /** Fog: only entities for which this returns true are listed, restored from groups and reachable by typed shortcuts. Default: all. */
  readonly visibleTo?: (entity: Entity, view: StateView) => boolean;
  /** World position of an entity, for centre-on-selection and alert jumps. Falls back to the renderer contract's `locate`. */
  readonly locate?: (entityId: string, view: StateView) => Point | null;
}

/** The one options resource of a domain. Registering it (even empty) marks the domain as a real-time surface. */
export function surfaceOptions(spec: SurfaceOptions = {}): ResourceRegistration {
  return { id: 'options:main', kind: RESOURCE_KIND.options, data: spec };
}

/** The domain's options, or undefined when it registered none. */
export function optionsOf(core: Core, domain: string): SurfaceOptions | undefined {
  const r = (core.registry.byDomain.get(domain)?.resources ?? []).find((x) => x.kind === RESOURCE_KIND.options);
  return r ? (r.data as SurfaceOptions) : undefined;
}

/** True when system-origin commands stay out of the player's result line, redo stack and Queue. */
export function isQuietSystem(core: Core, domain: string): boolean {
  const o = optionsOf(core, domain);
  return o?.quietSystem ?? !!core.registry.byDomain.get(domain)?.engine;
}

/** True when every capability with command-card metadata (or, without any, every capability that shows on the card) is final by design. */
export function historyEnabled(core: Core, domain: string): boolean {
  const o = optionsOf(core, domain);
  if (o?.history?.enabled !== undefined) return o.history.enabled;
  const caps = (core.registry.byDomain.get(domain)?.capabilities ?? []).filter((c) => c.card !== false);
  return !(caps.length > 0 && caps.every((c) => c.undoable === false));
}
