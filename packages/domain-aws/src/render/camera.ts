import { fitCamera, isoOf, rawProject, unprojectAt, type Camera, type Pt } from './iso';

/**
 * Pan and zoom of the AWS map. View state only: never journaled, never authored (INV-007).
 * zoom 1 = the whole battlefield fits the viewport; pan is a screen-px offset on top of the fitted camera.
 */
export interface MapView {
  readonly zoom: number;
  readonly px: number;
  readonly py: number;
}
export const HOME: MapView = { zoom: 1, px: 0, py: 0 };
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
export const ZOOM_STEP = 1.25;

/**
 * Largest zoom. The single-region world allows 4x its fit. A bigger world (two regions) fits at a smaller scale, so it allows more zoom
 * to keep the same closest view: a body is as large at the closest zoom whatever the size of the world around it.
 */
export function maxZoomOf(base: Camera): number {
  if (!base.iso) return MAX_ZOOM;
  return Math.max(MAX_ZOOM, (MAX_ZOOM * fitCamera(base.w, base.h).scale) / base.scale);
}

/** The fitted camera with the user's zoom (about the viewport centre) and pan applied, kept so the map never leaves the viewport. */
export function applyView(base: Camera, v: MapView): Camera {
  const iso = isoOf(base);
  const z = Math.min(maxZoomOf(base), Math.max(MIN_ZOOM, v.zoom));
  const cx = base.w / 2;
  const cy = base.h / 2;
  const scale = base.scale * z;
  const clamp = (o: number, size: number, lo: number, hi: number) => {
    const min = size * 0.25 - hi * scale; // keep at least a quarter of the viewport covered by land
    const max = size * 0.75 - lo * scale;
    return Math.min(max, Math.max(min, o));
  };
  const ox = clamp(cx + (base.ox - cx) * z + v.px, base.w, iso.minX, iso.maxX);
  const oy = clamp(cy + (base.oy - cy) * z + v.py, base.h, iso.minY, iso.maxY);
  return { scale, ox, oy, w: base.w, h: base.h, ...(base.iso ? { iso: base.iso } : {}) };
}

/** The view that gives camera `target` (as returned by applyView), so pan can be expressed as "put this camera on screen". */
export function viewFor(base: Camera, zoom: number, ox: number, oy: number): MapView {
  const z = Math.min(maxZoomOf(base), Math.max(MIN_ZOOM, zoom));
  return { zoom: z, px: ox - (base.w / 2 + (base.ox - base.w / 2) * z), py: oy - (base.h / 2 + (base.oy - base.h / 2) * z) };
}

/** Zoom by `factor` keeping the map point under (mx, my) where it is. */
export function zoomAt(base: Camera, v: MapView, factor: number, mx: number, my: number): MapView {
  const cur = applyView(base, v);
  const z2 = Math.min(maxZoomOf(base), Math.max(MIN_ZOOM, v.zoom * factor));
  const k = z2 / v.zoom;
  return viewFor(base, z2, mx - (mx - cur.ox) * k, my - (my - cur.oy) * k);
}

export function panBy(v: MapView, dx: number, dy: number): MapView {
  return { ...v, px: v.px + dx, py: v.py + dy };
}

/** Centre the viewport on tile (tx, ty) at the current zoom. */
export function centerOn(base: Camera, v: MapView, tx: number, ty: number, z = 0): MapView {
  const r: Pt = rawProject(tx, ty, z);
  const scale = base.scale * Math.min(maxZoomOf(base), Math.max(MIN_ZOOM, v.zoom));
  return viewFor(base, v.zoom, base.w / 2 - r.x * scale, base.h / 2 - r.y * scale);
}

/** The four tile corners of the part of the map currently on screen (for the minimap frame). */
export function visibleTiles(cam: Camera): Pt[] {
  return [unprojectAt(cam, 0, 0), unprojectAt(cam, cam.w, 0), unprojectAt(cam, cam.w, cam.h), unprojectAt(cam, 0, cam.h)];
}

// ------------------------------------------------------------------ shared store (renderer writes, minimap reads)
interface Shared {
  view: MapView;
  /** Camera last applied by the mounted renderer, null when none is mounted. */
  cam: Camera | null;
  base: Camera | null;
}
const shared: Shared = { view: HOME, cam: null, base: null };
const listeners = new Set<() => void>();
export const mapView = {
  get: (): MapView => shared.view,
  set(v: MapView) {
    shared.view = v;
    listeners.forEach((l) => l());
  },
  reset() {
    this.set(HOME);
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Set a view after clamping it to the map, so repeated panning past the edge never stores an unreachable offset. */
  commit(v: MapView) {
    const b = shared.base;
    if (!b) return this.set(v);
    const cam = applyView(b, v);
    this.set(viewFor(b, v.zoom, cam.ox, cam.oy));
  },
  /** Called by the mounted renderer every render. */
  publish(base: Camera, cam: Camera) {
    shared.base = base;
    shared.cam = cam;
  },
  unpublish() {
    shared.cam = null;
    shared.base = null;
  },
  cam: (): Camera | null => shared.cam,
  base: (): Camera | null => shared.base,
};
