/**
 * 3D camera maths (pure, no DOM, no WebGL).
 *
 * The camera looks north (toward -Z) from the south, pitched down by `PITCH_DEG`, with a perspective lens of `FOV_DEG`
 * (vertical). It never yaws or rolls. `CameraState` keeps its 2D meaning: (x, y) is the ground tile at the centre of the
 * viewport and `zoom` is the same 0.5..3 scale; the camera distance is chosen so that one tile is `BASE_TILE_PX * zoom`
 * CSS px wide at the centre of the screen, like the 2D view.
 *
 * World axes: X = wx (east), Y = height above the ground base, Z = wy (south). See `frame.ts`.
 *
 * Everything here works on a `Pose` (the camera for one viewport size, zoom, look-at tile and look-at height) and matches
 * the `THREE.PerspectiveCamera` the renderer builds from the same pose (see camera3d.test.ts).
 */
import { BASE_TILE_PX, MAX_ZOOM, MIN_ZOOM, clampZoom, edgeScrollDirection, type CameraState, type MapSize, type Size } from '../render/camera';

export const PITCH_DEG = 52;
export const FOV_DEG = 32;
const RAD = Math.PI / 180;
const SIN_P = Math.sin(PITCH_DEG * RAD);
const COS_P = Math.cos(PITCH_DEG * RAD);
const TAN_HALF_FOV = Math.tan((FOV_DEG * RAD) / 2);

/** The ground is searched between these heights (tiles) when a ray hits relief. */
export const HEIGHT_MIN = -4;
export const HEIGHT_MAX = 12;

export type HeightFn = (wx: number, wy: number) => number;
export const flatGround: HeightFn = () => 0;

export interface Pose {
  /** Camera position. */
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** Look-at point. */
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  /** Distance from the camera to the look-at point. */
  readonly dist: number;
  /** Focal length in CSS px. */
  readonly focal: number;
  readonly w: number;
  readonly h: number;
}

/** The camera for a viewport, a camera state and the height of the ground at the look-at tile. */
export function makePose(cam: CameraState, size: Size, focusH = 0): Pose {
  const h = Math.max(1, size.h);
  const dist = h / (2 * TAN_HALF_FOV * BASE_TILE_PX * cam.zoom);
  return {
    cx: cam.x,
    cy: focusH + dist * SIN_P,
    cz: cam.y + dist * COS_P,
    tx: cam.x,
    ty: focusH,
    tz: cam.y,
    dist,
    focal: h / 2 / TAN_HALF_FOV,
    w: Math.max(1, size.w),
    h,
  };
}

export interface ScreenPoint {
  x: number;
  y: number;
  /** Distance along the view axis (positive in front of the camera). */
  depth: number;
}

/** World point (wx, height, wz) to viewport CSS px. */
export function project(p: Pose, wx: number, wh: number, wz: number, out: ScreenPoint = { x: 0, y: 0, depth: 0 }): ScreenPoint {
  const dx = wx - p.cx;
  const dy = wh - p.cy;
  const dz = wz - p.cz;
  const depth = -dy * SIN_P - dz * COS_P;
  const up = dy * COS_P - dz * SIN_P;
  const k = p.focal / Math.max(1e-6, depth);
  out.x = p.w / 2 + dx * k;
  out.y = p.h / 2 - up * k;
  out.depth = depth;
  return out;
}

/** The ray through a viewport pixel: origin = camera, `dir` scaled so that the parameter t is the depth. */
export function rayThrough(p: Pose, px: number, py: number): { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } {
  const nx = (px - p.w / 2) / p.focal;
  const ny = -(py - p.h / 2) / p.focal;
  return { ox: p.cx, oy: p.cy, oz: p.cz, dx: nx, dy: -SIN_P + ny * COS_P, dz: -COS_P - ny * SIN_P };
}

/**
 * The ground point under a viewport pixel, in tiles: where the ray meets the height field. Flat ground answers in closed
 * form; relief is solved by a few fixed-point steps and, when those do not settle (a cliff face), by bisection.
 */
export function groundPoint(p: Pose, px: number, py: number, heightAt: HeightFn = flatGround): { x: number; y: number; h: number } {
  const r = rayThrough(p, px, py);
  const at = (hh: number): { x: number; y: number; t: number } => {
    const t = (hh - r.oy) / r.dy;
    return { x: r.ox + t * r.dx, y: r.oz + t * r.dz, t };
  };
  let hh = p.ty;
  let q = at(hh);
  for (let i = 0; i < 4; i++) {
    const next = heightAt(q.x, q.y);
    if (Math.abs(next - hh) < 1e-6) return { x: q.x, y: q.y, h: next };
    hh = next;
    q = at(hh);
  }
  const res = (t: number): number => r.oy + t * r.dy - heightAt(r.ox + t * r.dx, r.oz + t * r.dz);
  if (Math.abs(res(q.t)) < 1e-5) return { x: q.x, y: q.y, h: hh };
  let lo = at(HEIGHT_MAX).t;
  let hi = at(HEIGHT_MIN).t;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (res(mid) > 0) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  const x = r.ox + t * r.dx;
  const y = r.oz + t * r.dz;
  return { x, y, h: heightAt(x, y) };
}

/** Viewport CSS px to world tiles (floats): the ground point under the pixel. */
export function screenToWorld3d(cam: CameraState, size: Size, px: number, py: number, focusH = 0, heightAt: HeightFn = flatGround): { x: number; y: number } {
  const g = groundPoint(makePose(cam, size, focusH), px, py, heightAt);
  return { x: g.x, y: g.y };
}

/** World tiles to viewport CSS px, standing on the ground (the height field at that point). */
export function worldToScreen3d(cam: CameraState, size: Size, wx: number, wy: number, focusH = 0, heightAt: HeightFn = flatGround): { x: number; y: number } {
  const s = project(makePose(cam, size, focusH), wx, heightAt(wx, wy), wy);
  return { x: s.x, y: s.y };
}

/** The ground quad the viewport shows: top-left, top-right, bottom-right, bottom-left, in tiles. */
export function visibleQuad(cam: CameraState, size: Size, focusH = 0, heightAt: HeightFn = flatGround): Array<{ x: number; y: number }> {
  const p = makePose(cam, size, focusH);
  return [
    groundPoint(p, 0, 0, heightAt),
    groundPoint(p, size.w, 0, heightAt),
    groundPoint(p, size.w, size.h, heightAt),
    groundPoint(p, 0, size.h, heightAt),
  ].map((g) => ({ x: g.x, y: g.y }));
}

/**
 * How far the flat ground at the top and the bottom edge of the viewport is from the look-at tile (tiles, all positive):
 * `far` and `near` along the map's north-south axis, `halfWidth` at the centre row, `farHalf` at the top row (the widest) and
 * `nearHalf` at the bottom row (the narrowest).
 */
export function groundDepths(zoom: number, size: Size): { far: number; near: number; halfWidth: number; farHalf: number; nearHalf: number } {
  const p = makePose({ x: 0, y: 0, zoom }, size, 0);
  const top = groundPoint(p, 0, 0);
  const bottom = groundPoint(p, 0, p.h);
  return { far: -top.y, near: bottom.y, halfWidth: p.w / (2 * BASE_TILE_PX * zoom), farHalf: -top.x, nearHalf: -bottom.x };
}

/** Tiles of ground the view may show beyond the map edge (the terrain apron fills it). */
export const VIEW_MARGIN = 2;

const minZoomMemo = new Map<string, number>();
/**
 * The smallest zoom at which the whole visible ground still fits inside the map plus `margin` on every side. Below it the
 * far corners would show past the map edge. Never less than the camera's own minimum nor more than its maximum (a map that
 * is smaller than the view at every zoom is centred instead).
 */
export function minZoomFor(size: Size, map: MapSize, margin = VIEW_MARGIN): number {
  const key = `${Math.round(size.w)}x${Math.round(size.h)}|${map.w}x${map.h}|${margin}`;
  const hit = minZoomMemo.get(key);
  if (hit !== undefined) return hit;
  const over = (z: number): number => {
    const d = groundDepths(z, size);
    return Math.max(2 * d.farHalf - (map.w + 2 * margin), d.far + d.near - (map.h + 2 * margin));
  };
  let out: number;
  if (over(MIN_ZOOM) <= 0) out = MIN_ZOOM;
  else if (over(MAX_ZOOM) > 0) out = MAX_ZOOM;
  else {
    let lo = MIN_ZOOM;
    let hi = MAX_ZOOM;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (over(mid) > 0) lo = mid;
      else hi = mid;
    }
    out = hi;
  }
  if (minZoomMemo.size > 64) minZoomMemo.clear();
  minZoomMemo.set(key, out);
  return out;
}

/**
 * Keeps the view on the map. North-south the whole view stays inside the map plus `VIEW_MARGIN` tiles. East-west the bottom and
 * centre rows do (so every tile up to the corners can be brought on screen); only the far corners of the trapezoid, which is wider
 * at the top, may reach past the side edge when the camera is at it, onto the apron. The zoom is raised to `minZoomFor` when the far
 * row is wider than the map at the requested zoom (no slab, no side edge in view when centred); an axis the view is still bigger
 * than (a tiny map) is centred.
 */
export function clampCamera3d(cam: CameraState, size: Size, map: MapSize, margin = VIEW_MARGIN): CameraState {
  const zoom = Math.max(minZoomFor(size, map, margin), clampZoom(cam.zoom));
  const d = groundDepths(zoom, size);
  const xlo = d.nearHalf - margin;
  const xhi = map.w - d.nearHalf + margin;
  const ylo = d.far - margin;
  const yhi = map.h - d.near + margin;
  const x = xlo >= xhi ? map.w / 2 : Math.min(xhi, Math.max(xlo, cam.x));
  const y = ylo >= yhi ? map.h / 2 : Math.min(yhi, Math.max(ylo, cam.y));
  return { x, y, zoom };
}

/** Pan by a screen-pixel delta measured at the centre of the screen (the map follows the pointer; vertical is foreshortened). */
export function panByPixels3d(cam: CameraState, dxPx: number, dyPx: number): CameraState {
  const t = BASE_TILE_PX * cam.zoom;
  return { ...cam, x: cam.x - dxPx / t, y: cam.y - dyPx / (t * SIN_P) };
}

/** Moves the camera so that the ground point `grab` sits under the pixel (px, py): drag-to-pan that keeps the ground under the pointer. */
export function panGrab3d(cam: CameraState, size: Size, grab: { x: number; y: number }, px: number, py: number, focusH = 0, heightAt: HeightFn = flatGround): CameraState {
  let c = cam;
  for (let i = 0; i < 6; i++) {
    const now = screenToWorld3d(c, size, px, py, focusH, heightAt);
    c = { ...c, x: c.x + grab.x - now.x, y: c.y + grab.y - now.y };
  }
  return c;
}

/** Zoom by `factor`, keeping the ground point under (px, py) where it is. */
export function zoomAtPixel3d(cam: CameraState, size: Size, factor: number, px: number, py: number, focusH = 0, heightAt: HeightFn = flatGround, minZoom = MIN_ZOOM): CameraState {
  const before = screenToWorld3d(cam, size, px, py, focusH, heightAt);
  const zoom = Math.max(minZoom, clampZoom(cam.zoom * factor));
  return panGrab3d({ ...cam, zoom }, size, before, px, py, focusH, heightAt);
}

export { edgeScrollDirection };

// ------------------------------------------------------------------------------------------------------------- picking

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const boxHit = (b: Box, px: number, py: number): boolean => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h;
export const boxOverlap = (b: Box, r: Box): boolean => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;

/** The part of a pickable that matters to the maths: ground point, lift, drawn size and footprint (a `Pickable` fits). */
export interface PickShape {
  readonly wx: number;
  readonly wy: number;
  readonly lift: number;
  readonly w: number;
  readonly h: number;
  readonly fw: number;
  readonly fh: number;
}

export interface PickBoxes {
  /** The drawn body on screen. */
  readonly box: Box;
  /** Units: the ground they stand on (a click at the unit's own x, y lands). */
  readonly foot?: Box;
  /** Foot point on screen, and its depth (bigger = nearer the camera). */
  readonly fx: number;
  readonly fy: number;
  readonly depth: number;
}

/** Bounding box of world points projected to the screen. */
function boundsOf(p: Pose, pts: ReadonlyArray<readonly [number, number, number]>): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const s: ScreenPoint = { x: 0, y: 0, depth: 0 };
  for (const q of pts) {
    project(p, q[0], q[1], q[2], s);
    if (s.x < x0) x0 = s.x;
    if (s.x > x1) x1 = s.x;
    if (s.y < y0) y0 = s.y;
    if (s.y > y1) y1 = s.y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const union = (a: Box, b: Box): Box => {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  return { x: x0, y: y0, w: Math.max(a.x + a.w, b.x + b.w) - x0, h: Math.max(a.y + a.h, b.y + b.h) - y0 };
};

/** Half-width (tiles) of the ground a unit is picked by. */
export const footRadius = (w: number): number => Math.max(0.5, Math.min(1.2, w * 0.35 + 0.2));

/**
 * Screen boxes of one drawn thing. A building or resource node (footprint > 0) is picked by its footprint on the ground
 * together with the body standing on it; a unit by its body and by the ground around its feet.
 */
export function pickBoxes(p: Pose, s: PickShape, heightAt: HeightFn = flatGround): PickBoxes {
  const g = heightAt(s.wx, s.wy);
  const feet = project(p, s.wx, g, s.wy);
  const lifted = g + Math.max(0, s.lift);
  const hw = Math.max(0.1, s.w) / 2;
  const body = boundsOf(p, [
    [s.wx - hw, lifted, s.wy],
    [s.wx + hw, lifted, s.wy],
    [s.wx - hw, lifted + s.h, s.wy],
    [s.wx + hw, lifted + s.h, s.wy],
  ]);
  if (s.fw > 0 && s.fh > 0) {
    const x0 = s.wx - s.fw / 2;
    const x1 = s.wx + s.fw / 2;
    const z0 = s.wy - s.fh / 2;
    const z1 = s.wy + s.fh / 2;
    const ground = boundsOf(p, [
      [x0, heightAt(x0, z0), z0],
      [x1, heightAt(x1, z0), z0],
      [x0, heightAt(x0, z1), z1],
      [x1, heightAt(x1, z1), z1],
    ]);
    return { box: union(body, ground), fx: feet.x, fy: ground.y + ground.h, depth: feet.depth };
  }
  const fr = footRadius(s.w);
  const foot = boundsOf(p, [
    [s.wx - fr, g, s.wy - 0.7 * fr],
    [s.wx + fr, g, s.wy - 0.7 * fr],
    [s.wx - fr, g, s.wy + 0.7 * fr],
    [s.wx + fr, g, s.wy + 0.7 * fr],
  ]);
  return { box: body, foot, fx: feet.x, fy: feet.y, depth: feet.depth };
}

/** Everything the pure picking step needs to know about one candidate. */
export interface PickItem {
  readonly key: string;
  readonly id: number;
  /** air unit 4 > ground unit 3 > building 2 > resource 1. */
  readonly rank: number;
  readonly own: boolean;
  readonly kind: 'unit' | 'building' | 'resource';
  readonly boxes: PickBoxes;
}

/** The thing under a point: highest rank first, then nearest to the pointer, then the lower id. */
export function pickAt(items: readonly PickItem[], px: number, py: number): PickItem | null {
  let best: PickItem | null = null;
  let bestDist = Infinity;
  for (const it of items) {
    const b = it.boxes;
    if (!(b.foot && boxHit(b.foot, px, py)) && !boxHit(b.box, px, py)) continue;
    const dist = Math.min(Math.hypot(px - b.fx, py - b.fy), Math.hypot(px - (b.box.x + b.box.w / 2), py - (b.box.y + b.box.h / 2)));
    if (!best || it.rank > best.rank || (it.rank === best.rank && (dist < bestDist || (dist === bestDist && it.id < best.id)))) {
      best = it;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Box select, RTS convention (same as the 2D renderer): own units win, all of them; with none, one own building (the one
 * nearest the camera); with none, one other entity (front-most unit, else building, else resource).
 */
export function selectInRect(items: readonly PickItem[], rect: Box, ownerRel: (it: PickItem) => 'own' | 'other'): string[] {
  const ownUnits: PickItem[] = [];
  const ownBuildings: PickItem[] = [];
  const others: PickItem[] = [];
  for (const it of items) {
    const b = it.boxes;
    if (!boxOverlap(b.box, rect) && !(b.foot && boxOverlap(b.foot, rect))) continue;
    const mine = ownerRel(it) === 'own';
    if (it.kind === 'unit' && mine) ownUnits.push(it);
    else if (it.kind === 'building' && mine) ownBuildings.push(it);
    else others.push(it);
  }
  if (ownUnits.length > 0) return ownUnits.sort((a, b) => a.id - b.id).map((i) => i.key);
  if (ownBuildings.length > 0) return [ownBuildings.sort((a, b) => b.boxes.fy - a.boxes.fy)[0]!.key];
  if (others.length === 0) return [];
  others.sort((a, b) => b.rank - a.rank || b.boxes.fy - a.boxes.fy);
  return [others[0]!.key];
}
