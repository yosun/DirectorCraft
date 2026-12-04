/**
 * What the minimap, the minimap input and the map controls need from a renderer, so the 2D `RtsRenderer` and the 3D
 * `Rts3dRenderer` can stand in for each other. Also the view-mode choice (3D by default, 2D fallback) and a few helpers both
 * map views share.
 */
import type { PlacementPreview, Point, Rect } from '@directorcraft/core';
import type { CameraState, CameraStore, Size } from '../render/camera';
import type { EngineView } from '../render/engineView';
import type { PlacementEval } from '../render/placement';
import type { RtsTokens } from '../render/tokens';

export type PingKind = 'move' | 'target' | 'bad' | 'alert';
export interface RtsPing {
  readonly x: number;
  readonly y: number;
  readonly kind: PingKind;
  readonly born: number;
}

/** The part of a renderer the minimap reads and the minimap input drives. */
export interface RtsMinimapHost {
  readonly engine: EngineView;
  readonly camera: CameraStore;
  readonly viewport: Size;
  readonly tokens: RtsTokens | null;
  setCamera(cam: CameraState): void;
  activePings(now: number): readonly RtsPing[];
  /**
   * Optional: the ground the view shows as a polygon in tiles (a tilted camera sees a trapezoid, not a rectangle). Absent: the
   * minimap draws the rectangle the 2D view shows.
   */
  visibleQuad?(): ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

/** The public surface both renderers offer (see `RtsRenderer`). */
export interface RtsRendererApi extends RtsMinimapHost {
  bindCamera(store: CameraStore | null): void;
  subscribeCamera(listener: () => void): () => void;
  setViewport(size: Size, dpr?: number): void;
  setTokens(t: RtsTokens): void;
  addPing(x: number, y: number, kind: PingKind, now?: number): void;
  hitTest(point: Point): string | null;
  entitiesInRect(rect: Rect): string[];
  pick(targetType: string, point: Point): Record<string, unknown> | null;
  toWorld(point: Point): Point;
  toViewport(world: Point): Point;
  locate(entityId: string): Point | null;
  snap(world: Point, archetypeId: string): Point;
  placementAt(archetypeId: string, point: Point): PlacementEval | null;
  previewPlacement(point: Point, archetypeId: string): PlacementPreview;
  previewOrigin(origin: Point, archetypeId: string): PlacementPreview;
  dispose(): void;
}

// ------------------------------------------------------------------------------------------------------- view mode

export type ViewMode = '3d' | '2d';
export const VIEW_MODE_KEY = 'dc:rts-view';

export interface ViewModeStore {
  get(): ViewMode;
  /** True when 3D cannot run here (no WebGL, or the context was lost for good). */
  unavailable(): boolean;
  /** Switch live. `persist` (default true) remembers the choice for the next visit. */
  set(mode: ViewMode, persist?: boolean): void;
  /** The 3D view could not start: show 2D now, keep the saved preference as it is. */
  fallBack(): void;
  subscribe(listener: () => void): () => void;
}

let webglProbe: boolean | null = null;
/** True when this browser can create a WebGL context. Never throws; false outside a browser (and in jsdom). */
export function webglAvailable(): boolean {
  if (webglProbe !== null) return webglProbe;
  let ok = false;
  try {
    if (typeof window !== 'undefined' && typeof document !== 'undefined' && typeof (window as { WebGLRenderingContext?: unknown }).WebGLRenderingContext !== 'undefined') {
      const c = document.createElement('canvas');
      const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as { getParameter?: unknown; getExtension?: (n: string) => { loseContext?: () => void } | null } | null;
      ok = !!gl && typeof gl.getParameter === 'function';
      gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    }
  } catch {
    ok = false;
  }
  webglProbe = ok;
  return ok;
}
/** Test hook: forget the probe result. */
export function resetWebglProbe(): void {
  webglProbe = null;
}

/** The mode a visit starts in: `?view=` wins, then the saved choice, then 3D. */
export function resolveViewMode(search: string, saved: string | null): ViewMode {
  const q = new URLSearchParams(search).get('view');
  if (q === '2d' || q === '3d') return q;
  return saved === '2d' || saved === '3d' ? saved : '3d';
}

export interface ViewModeDeps {
  readonly search?: string;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly webgl?: () => boolean;
}

export function createViewModeStore(deps: ViewModeDeps = {}): ViewModeStore {
  const storage = deps.storage !== undefined ? deps.storage : typeof localStorage !== 'undefined' ? localStorage : null;
  const search = deps.search ?? (typeof location !== 'undefined' ? location.search : '');
  const webgl = deps.webgl ?? webglAvailable;
  let saved: string | null = null;
  try {
    saved = storage?.getItem(VIEW_MODE_KEY) ?? null;
  } catch {
    saved = null;
  }
  let broken = !webgl();
  let mode: ViewMode = broken ? '2d' : resolveViewMode(search, saved);
  const ls = new Set<() => void>();
  const emit = (): void => ls.forEach((l) => l());
  return {
    get: () => mode,
    unavailable: () => broken,
    set(next, persist = true) {
      if (next === '3d' && broken) return;
      if (persist) {
        try {
          storage?.setItem(VIEW_MODE_KEY, next);
        } catch {
          /* a full or blocked storage only loses the preference */
        }
      }
      if (next !== mode) {
        mode = next;
        emit();
      }
    },
    fallBack() {
      broken = true;
      if (mode !== '2d') {
        mode = '2d';
        emit();
      } else emit();
    },
    subscribe(l) {
      ls.add(l);
      return () => void ls.delete(l);
    },
  };
}

// ------------------------------------------------------------------------------------------- helpers both views share

export const prefersReducedMotion = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Edge scrolling waits while a dialog is open (setup, menu, help, saved games, result) or the window is not the one being used. */
export function edgeScrollBlocked(doc: Document = document): boolean {
  return !doc.hasFocus() || doc.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

/** True when the event target is the map (its canvas or the viewport layer around it), not a control or panel drawn over or beside it. */
export function onTheMap(root: HTMLElement, target: EventTarget | null): boolean {
  const t = target as Node | null;
  if (!t || !(t instanceof Node)) return false;
  if (root.contains(t)) return !(t as Element).closest?.('[data-rts-map-controls]');
  return t.contains(root); // the surface's hit layer around the map
}
