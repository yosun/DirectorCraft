/** Isometric projection helpers (pure, no DOM). Tile (tx,ty) -> screen; 2:1 diamonds. */
export const TW = 64;
export const TH = 32;
/** The single-region fixture the renderer started with: still the default frame when a view has no containers. */
export const GRID_W = 22;
export const GRID_H = 12;
/** VPC plateau height in px at scale 1. */
export const ELEV = 10;
/** Bodies are drawn larger than a tile so units read clearly (RTS sprites overlap tile edges). */
export const BODY_K = 1.3;

export interface Pt {
  readonly x: number;
  readonly y: number;
}

/** A rectangle in tile units as min/max corners. */
export interface Rect4 {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Raw (unscaled) screen-space box of a world: land plus room for tall bodies above and a margin. */
export interface IsoBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface Camera {
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
  readonly w: number;
  readonly h: number;
  /** Raw screen box of the world this camera frames. Absent = the single-region fixture. */
  readonly iso?: IsoBounds;
}

/** Unscaled screen position of tile coordinates at height z px. */
export const rawProject = (tx: number, ty: number, z = 0): Pt => ({ x: ((tx - ty) * TW) / 2, y: ((tx + ty) * TH) / 2 - z });

export const LEGACY_BOUNDS: Rect4 = { x0: 0, y0: 0, x1: GRID_W, y1: GRID_H };
/** World bounds (tiles) -> raw screen box. Land only, plus a margin and room above for tall buildings. */
export const isoBoundsOf = (b: Rect4): IsoBounds => ({
  minX: ((b.x0 - b.y1) * TW) / 2 - 24,
  maxX: ((b.x1 - b.y0) * TW) / 2 + 24,
  minY: ((b.x0 + b.y0) * TH) / 2 - 70,
  maxY: ((b.x1 + b.y1) * TH) / 2 + 24,
});
export const LEGACY_ISO: IsoBounds = isoBoundsOf(LEGACY_BOUNDS);
export const isoOf = (cam: Pick<Camera, 'iso'>): IsoBounds => cam.iso ?? LEGACY_ISO;

// Bounds of the single-region fixture (kept as constants for callers and tests that frame the default world).
export const MIN_X = LEGACY_ISO.minX;
export const MAX_X = LEGACY_ISO.maxX;
export const MIN_Y = LEGACY_ISO.minY;
export const MAX_Y = LEGACY_ISO.maxY;

/** Fit the whole world (default: the single-region fixture) into a box of w x h CSS px. */
export function fitCamera(w: number, h: number, bounds?: Rect4): Camera {
  const iso = bounds ? isoBoundsOf(bounds) : LEGACY_ISO;
  const bw = iso.maxX - iso.minX;
  const bh = iso.maxY - iso.minY;
  const scale = Math.max(bounds ? 0.05 : 0.2, Math.min(w / bw, h / bh));
  return { scale, ox: w / 2 - ((iso.minX + iso.maxX) / 2) * scale, oy: h / 2 - ((iso.minY + iso.maxY) / 2) * scale, w, h, ...(bounds ? { iso } : {}) };
}

export function project(cam: Camera, tx: number, ty: number, z = 0): Pt {
  const p = rawProject(tx, ty, z);
  return { x: cam.ox + p.x * cam.scale, y: cam.oy + p.y * cam.scale };
}

/** Screen px -> tile coordinates on the plane at height z (px, unscaled). */
export function unprojectAt(cam: Camera, px: number, py: number, z = 0): Pt {
  const rx = (px - cam.ox) / cam.scale;
  const ry = (py - cam.oy) / cam.scale + z;
  const a = (rx * 2) / TW; // tx - ty
  const b = (ry * 2) / TH; // tx + ty
  return { x: (a + b) / 2, y: (b - a) / 2 };
}
