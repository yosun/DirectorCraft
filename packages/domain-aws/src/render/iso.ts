/** Isometric projection helpers (pure, no DOM). Tile (tx,ty) -> screen; 2:1 diamonds. */
export const TW = 64;
export const TH = 32;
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

export interface Camera {
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
  readonly w: number;
  readonly h: number;
}

/** Unscaled screen position of tile coordinates at height z px. */
export const rawProject = (tx: number, ty: number, z = 0): Pt => ({ x: ((tx - ty) * TW) / 2, y: ((tx + ty) * TH) / 2 - z });

// World bounds in raw screen space (land only, plus room for tall buildings above and a margin).
export const MIN_X = ((0 - GRID_H) * TW) / 2 - 24;
export const MAX_X = ((GRID_W - 0) * TW) / 2 + 24;
export const MIN_Y = -70;
export const MAX_Y = ((GRID_W + GRID_H) * TH) / 2 + 24;

/** Fit the whole battlefield into a box of w x h CSS px. */
export function fitCamera(w: number, h: number): Camera {
  const bw = MAX_X - MIN_X;
  const bh = MAX_Y - MIN_Y;
  const scale = Math.max(0.2, Math.min(w / bw, h / bh));
  return { scale, ox: w / 2 - ((MIN_X + MAX_X) / 2) * scale, oy: h / 2 - ((MIN_Y + MAX_Y) / 2) * scale, w, h };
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
