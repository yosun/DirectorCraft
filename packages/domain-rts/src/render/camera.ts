/**
 * Camera and projection (pure, no DOM).
 *
 * View: three-quarter top-down. The ground plane is drawn as an axis-aligned grid (one tile = BASE_TILE_PX px at zoom 1), and
 * sprites stand upright on it with their feet on the ground point, so tall things (buildings, trees, air units lifted by a
 * height) reach up the screen. World units here are TILES (floats); the engine's milli-tiles divide by 1000.
 *
 * `CameraState` is what a surface-owned camera would hold (G-RTS-110 asks D2 for it). Until then `createLocalCamera` keeps it
 * in memory behind the same `CameraStore` interface, so swapping the store changes nothing in the renderer.
 */
export const BASE_TILE_PX = 32;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 3;
export const ZOOM_STEP = 1.25;

export interface CameraState {
  /** World tile coordinate at the centre of the viewport. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface Size {
  readonly w: number;
  readonly h: number;
}
export interface MapSize {
  readonly w: number;
  readonly h: number;
}

export interface CameraStore {
  get(): CameraState;
  set(next: CameraState): void;
  subscribe(listener: () => void): () => void;
}

export function createLocalCamera(initial: CameraState = { x: 0, y: 0, zoom: 1 }): CameraStore {
  let cur = initial;
  const ls = new Set<() => void>();
  return {
    get: () => cur,
    set(next) {
      if (next.x === cur.x && next.y === cur.y && next.zoom === cur.zoom) return;
      cur = next;
      for (const l of ls) l();
    },
    subscribe(l) {
      ls.add(l);
      return () => void ls.delete(l);
    },
  };
}

export const tilePx = (cam: CameraState): number => BASE_TILE_PX * cam.zoom;

/** World tiles -> viewport CSS px. */
export function worldToScreen(cam: CameraState, size: Size, wx: number, wy: number): { x: number; y: number } {
  const t = tilePx(cam);
  return { x: (wx - cam.x) * t + size.w / 2, y: (wy - cam.y) * t + size.h / 2 };
}

/** Viewport CSS px -> world tiles (the ground point under the pixel). */
export function screenToWorld(cam: CameraState, size: Size, px: number, py: number): { x: number; y: number } {
  const t = tilePx(cam);
  return { x: (px - size.w / 2) / t + cam.x, y: (py - size.h / 2) / t + cam.y };
}

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : 1));

/**
 * Keeps the viewport inside the map. When the map is smaller than the viewport on an axis, the map is centred on that axis.
 */
export function clampCamera(cam: CameraState, size: Size, map: MapSize): CameraState {
  const zoom = clampZoom(cam.zoom);
  const t = BASE_TILE_PX * zoom;
  const hw = size.w / (2 * t);
  const hh = size.h / (2 * t);
  const ax = (v: number, half: number, len: number): number => (half * 2 >= len ? len / 2 : Math.min(len - half, Math.max(half, v)));
  return { x: ax(cam.x, hw, map.w), y: ax(cam.y, hh, map.h), zoom };
}

/** Pan by a screen-pixel delta (dragging the map: the world follows the pointer). */
export function panByPixels(cam: CameraState, dxPx: number, dyPx: number): CameraState {
  const t = tilePx(cam);
  return { ...cam, x: cam.x - dxPx / t, y: cam.y - dyPx / t };
}

/** Zoom by `factor`, keeping the world point under (px, py) where it is. */
export function zoomAtPixel(cam: CameraState, size: Size, factor: number, px: number, py: number): CameraState {
  const before = screenToWorld(cam, size, px, py);
  const zoom = clampZoom(cam.zoom * factor);
  const t = BASE_TILE_PX * zoom;
  return { x: before.x - (px - size.w / 2) / t, y: before.y - (py - size.h / 2) / t, zoom };
}

export const centreOn = (cam: CameraState, wx: number, wy: number): CameraState => ({ ...cam, x: wx, y: wy });

export interface TileRect {
  readonly x0: number;
  readonly y0: number;
  /** Inclusive. */
  readonly x1: number;
  readonly y1: number;
}

/** Tiles intersecting the viewport, clipped to the map, with `margin` extra tiles (tall sprites reach in from outside). */
export function visibleTiles(cam: CameraState, size: Size, map: MapSize, margin = 0): TileRect {
  const a = screenToWorld(cam, size, 0, 0);
  const b = screenToWorld(cam, size, size.w, size.h);
  return {
    x0: Math.max(0, Math.floor(a.x) - margin),
    y0: Math.max(0, Math.floor(a.y) - margin),
    x1: Math.min(map.w - 1, Math.floor(b.x) + margin),
    y1: Math.min(map.h - 1, Math.floor(b.y) + margin),
  };
}

/** Pan speed (tiles per second at zoom 1) of the edge-scroll and keyboard pan. */
export const EDGE_SCROLL_TILES_PER_SECOND = 14;

/**
 * Edge scroll: direction (-1, 0, 1 per axis) from the pointer position, with a `zone` px band along every edge. A zero vector
 * when the pointer is in the middle or outside the box.
 */
export function edgeScrollDirection(px: number, py: number, size: Size, zone = 8): { x: -1 | 0 | 1; y: -1 | 0 | 1 } {
  if (px < 0 || py < 0 || px > size.w || py > size.h) return { x: 0, y: 0 };
  return { x: px < zone ? -1 : px > size.w - zone ? 1 : 0, y: py < zone ? -1 : py > size.h - zone ? 1 : 0 };
}

/** Zoom steps for the control buttons and keys. */
export const zoomIn = (cam: CameraState): CameraState => ({ ...cam, zoom: clampZoom(cam.zoom * ZOOM_STEP) });
export const zoomOut = (cam: CameraState): CameraState => ({ ...cam, zoom: clampZoom(cam.zoom / ZOOM_STEP) });
