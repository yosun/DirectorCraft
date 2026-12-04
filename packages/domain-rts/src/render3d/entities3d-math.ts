import type { StoredFacing } from '../ruleset/art';

/**
 * Pure maths of the entity layer (no three.js objects, no canvas): billboard sizing, the camera basis a sprite is stood up on,
 * sprite keys and atlas packing, pickable boxes, shadow shapes. Everything here is unit tested; the GL part is thin.
 *
 * What a sprite is in the world: a quad that stands on its foot point, tilted back from the vertical by `BILLBOARD_TILT` of the
 * camera pitch (so it faces the camera almost squarely and keeps its 2D proportions instead of being squashed by the pitch). The
 * part of the quad below its foot line (the bottom margin of the art) is folded flat onto the ground toward the camera.
 */

/** Share of the camera pitch a billboard leans back by. 1 = faces the camera exactly, 0 = vertical. */
export const BILLBOARD_TILT = 0.85;
/** How far above its feet an air unit is drawn, in tiles (the 2D renderer used 22 px = 0.69 tile). */
export const AIR_LIFT = 0.9;
/** Art px per tile. */
export const ART_PX_PER_TILE = 32;
/** Unit cell and foot point of the placeholder art and of the art-slot table (64 x 64, feet at y 54). */
export const UNIT_CELL_PX = 64;
export const UNIT_FEET_Y = 54;
/** Fraction of a unit cell below the feet line (the quad's anchor measured from its bottom edge). */
export const UNIT_ANCHOR = 1 - UNIT_FEET_Y / UNIT_CELL_PX;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** The vectors a billboard is built from, for one camera. All unit length. */
export interface CameraBasis {
  /** Screen-right along the ground. */
  rx: number;
  rz: number;
  /** Quad up vector (leans away from the camera). */
  ux: number;
  uy: number;
  uz: number;
  /** Horizontal direction pointing away from the camera (north for the default camera). */
  bx: number;
  bz: number;
  /** Camera pitch below the horizon and the lean angle actually used, radians. */
  pitch: number;
  tilt: number;
  /** Normal the sprite is lit with: halfway between up and toward-the-camera. */
  nx: number;
  ny: number;
  nz: number;
}

export const newBasis = (): CameraBasis => ({ rx: 1, rz: 0, ux: 0, uy: 1, uz: 0, bx: 0, bz: -1, pitch: 0, tilt: 0, nx: 0, ny: 1, nz: 0 });

/** Fills `out` for a camera looking along `dir` (unit vector; y negative looks down). */
export function computeBasis(dir: Vec3, out: CameraBasis = newBasis()): CameraBasis {
  const hl = Math.hypot(dir.x, dir.z);
  // Looking straight down has no horizontal direction: keep north.
  const hx = hl > 1e-4 ? dir.x / hl : 0;
  const hz = hl > 1e-4 ? dir.z / hl : -1;
  const pitch = Math.max(0, Math.min(Math.PI / 2, Math.asin(Math.max(-1, Math.min(1, -dir.y)))));
  const tilt = pitch * BILLBOARD_TILT;
  out.bx = hx;
  out.bz = hz;
  out.rx = -hz;
  out.rz = hx;
  out.ux = hx * Math.sin(tilt);
  out.uy = Math.cos(tilt);
  out.uz = hz * Math.sin(tilt);
  out.pitch = pitch;
  out.tilt = tilt;
  // 0.7 up + 0.75 toward the camera: a high sun reaches the sprite, a low one still wraps around it.
  const nx = -hx * 0.75;
  const ny = 0.7;
  const nz = -hz * 0.75;
  const nl = Math.hypot(nx, ny, nz);
  out.nx = nx / nl;
  out.ny = ny / nl;
  out.nz = nz / nl;
  return out;
}

// ---------------------------------------------------------------------------------------------------------- sizing

export interface BillboardSize {
  /** Quad size in tiles. */
  readonly w: number;
  readonly h: number;
  /** Fraction of the quad height below its foot line. */
  readonly anchor: number;
}

/** Units: the cell is drawn at its own pixel size (32 px = 1 tile) with the feet at 54/64 of its height. */
export function unitBillboard(cellW: number, cellH: number): BillboardSize {
  return { w: cellW / ART_PX_PER_TILE, h: cellH / ART_PX_PER_TILE, anchor: UNIT_ANCHOR };
}

/** Buildings and nodes: the art is stretched over the footprint, bottom edge on the front of the footprint, like the 2D view. */
export function footprintBillboard(fw: number, fh: number): BillboardSize {
  return { w: Math.max(1, fw), h: Math.max(1, fh), anchor: 0 };
}

/** A resource node shrinks toward its foot as it is mined out: a full one is full size, an almost empty one about 60%. */
export function depletedScale(amount: number, max: number): number {
  const f = Math.max(0, Math.min(1, amount / Math.max(1, max)));
  return 0.6 + 0.4 * Math.sqrt(f);
}

/** Where a footprint billboard stands: the middle of the footprint's front edge, pulled in a little so it stands on its foundation. */
export const FRONT_INSET = 0.28;
export function footprintBaseZ(centreY: number, fh: number): number {
  return centreY + fh / 2 - Math.min(FRONT_INSET, fh * 0.35);
}

/** Opacity of a corpse as it fades out over its last `fadeTicks` ticks (never below 0.05, like the 2D view). */
export function corpseOpacity(ticksLeft: number, fadeTicks: number): number {
  return Math.max(0.05, Math.min(1, ticksLeft / Math.max(1, fadeTicks)));
}

// ------------------------------------------------------------------------------------------------------ sprite keys

export interface SpriteKeyParts {
  readonly style: string;
  readonly role: string;
  readonly pose: string;
  readonly frame: number;
  readonly stored: StoredFacing;
  readonly carrying: boolean;
  readonly stage: number | string;
  readonly fw: number;
  readonly fh: number;
  readonly owner: number;
  readonly tokensKey: string;
}

/**
 * Atlas key of one sprite picture. The mirrored facings (sw, w, nw) share the picture of the stored facing (se, e, ne): the
 * mirror is done by flipping the u coordinates in the instance, so it is not part of the key.
 */
export const placeholderKey = (k: SpriteKeyParts): string =>
  `h|${k.style}|${k.role}|${k.pose}|${k.frame}|${k.stored}|${k.carrying ? 1 : 0}|${k.stage}|${k.fw}x${k.fh}|${k.owner < 0 ? 'n' : k.owner}|${k.tokensKey}`;

/** Key of a picture from the art pack: the slot actually used, the frame and the team it was recoloured for. */
export const packKey = (slotId: string, frame: number, owner: number): string => `p|${slotId}|${frame}|${owner < 0 ? 'n' : owner}`;

/** Longest side, in texels, a sprite cell may take in the atlas (bigger art is scaled down). */
export const MAX_CELL_PX = 192;

/** Texels per art pixel for a placeholder sprite whose cell is `w` x `h` art px. */
export function placeholderPpu(artW: number, artH: number): number {
  return Math.min(2, MAX_CELL_PX / Math.max(artW, artH, 1));
}

/** Atlas cell size (texels) for an art cell of the given pixel size drawn at `ppu`; pack art is capped. */
export function cellTexels(artW: number, artH: number, ppu: number): { w: number; h: number } {
  const s = Math.min(1, MAX_CELL_PX / Math.max(artW * ppu, artH * ppu, 1));
  return { w: Math.max(1, Math.ceil(artW * ppu * s)), h: Math.max(1, Math.ceil(artH * ppu * s)) };
}

// ---------------------------------------------------------------------------------------------------------- atlas

export interface PackedRect {
  readonly x: number;
  readonly y: number;
}

/**
 * Shelf packer for one atlas page. Rects are placed left to right in rows; a row is as tall as its first rect. Every rect gets
 * `gutter` transparent texels all around so mip-mapping and linear filtering never pull colour from a neighbour.
 */
export class ShelfPacker {
  private rows: Array<{ y: number; h: number; x: number }> = [];
  private nextY = 0;
  constructor(
    readonly size: number,
    readonly gutter = 4,
  ) {}

  /** Top-left texel of a free `w` x `h` area (gutter excluded), or null when the page is full. */
  alloc(w: number, h: number): PackedRect | null {
    const g = this.gutter;
    const cw = w + 2 * g;
    const ch = h + 2 * g;
    if (cw > this.size || ch > this.size) return null;
    let best: { y: number; h: number; x: number } | undefined;
    for (const r of this.rows) {
      if (r.h >= ch && r.h <= ch * 1.6 + 8 && r.x + cw <= this.size && (!best || r.h < best.h)) best = r;
    }
    if (!best) {
      if (this.nextY + ch > this.size) return null;
      best = { y: this.nextY, h: ch, x: 0 };
      this.rows.push(best);
      this.nextY += ch;
    }
    const at = { x: best.x + g, y: best.y + g };
    best.x += cw;
    return at;
  }

  reset(): void {
    this.rows = [];
    this.nextY = 0;
  }

  /** Share of the page's area handed out so far, 0..1 (rows count in full). */
  get used(): number {
    return this.nextY / this.size;
  }
}

/** u,v rectangle of a region of a `size` x `size` page, written into `out` as [uLeft, vBottom, uRight, vTop]; `mirrored` swaps the u's. */
export function uvRect(x: number, y: number, w: number, h: number, size: number, mirrored: boolean, out: [number, number, number, number] = [0, 0, 0, 0]): [number, number, number, number] {
  const u0 = x / size;
  const u1 = (x + w) / size;
  out[0] = mirrored ? u1 : u0;
  out[2] = mirrored ? u0 : u1;
  // canvas row 0 is the top of the page; CanvasTexture flips it, so v = 1 is the top row
  out[1] = 1 - (y + h) / size;
  out[3] = 1 - y / size;
  return out;
}

// ------------------------------------------------------------------------------------------------------- pickables

export interface Bounds {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/**
 * Body size in tiles of a unit from the art bounds of its role (the same tight box the 2D renderer hits against): width across,
 * height from the feet up. The quad is bigger than this because the art cell has empty margins; picking uses the body.
 */
export function unitBody(b: Bounds): { w: number; h: number } {
  return { w: Math.max(0.3, (b.x1 - b.x0) / ART_PX_PER_TILE), h: Math.max(0.3, (UNIT_FEET_Y - b.y0) / ART_PX_PER_TILE) };
}

// -------------------------------------------------------------------------------------------------------- shadows

export interface ShadowOut {
  /** Centre on the ground, tiles. */
  cx: number;
  cz: number;
  /** Half extents along the local axes, tiles. */
  rx: number;
  rz: number;
  /** Rotation of the local x axis, radians (0 = world +x, toward +z positive). */
  rot: number;
  alpha: number;
  /** Super-ellipse exponent: 2 is an ellipse, 4 a soft rounded box. */
  n: number;
}

export const newShadow = (): ShadowOut => ({ cx: 0, cz: 0, rx: 0, rz: 0, rot: 0, alpha: 0, n: 2 });

/** Ground direction shadows are thrown in (unit vector) and how long a shadow is per tile of height, from the unit vector toward the sun. */
export function sunShadow(sx: number, sy: number, sz: number): { dx: number; dz: number; perTile: number } {
  const h = Math.hypot(sx, sz);
  if (h < 1e-4) return { dx: 0.6, dz: 0.8, perTile: 0 };
  return { dx: -sx / h, dz: -sz / h, perTile: Math.min(1.6, h / Math.max(0.3, sy)) };
}

/** The soft shadow under a unit: a blob the size of its body, stretched along the sun direction by its height. */
export function unitShadow(out: ShadowOut, x: number, z: number, radius: number, bodyH: number, air: boolean, sun: { dx: number; dz: number; perTile: number }, reducedAlpha = 1): ShadowOut {
  const r = Math.max(0.3, radius) * (air ? 0.75 : 1);
  const len = Math.min(1.2, bodyH * sun.perTile * (air ? 0.35 : 0.5));
  out.rx = r + len * 0.5;
  out.rz = r * 0.82;
  out.cx = x + sun.dx * len * 0.5 + (air ? sun.dx * 0.25 : 0);
  out.cz = z + sun.dz * len * 0.5 + (air ? sun.dz * 0.25 : 0);
  out.rot = Math.atan2(sun.dz, sun.dx);
  out.alpha = (air ? 0.22 : 0.4) * reducedAlpha;
  out.n = 2;
  return out;
}

/** The soft shadow of a building or node: its footprint, swept along the sun direction by about its height. */
export function footprintShadow(out: ShadowOut, centreX: number, centreZ: number, fw: number, fh: number, height: number, sun: { dx: number; dz: number; perTile: number }): ShadowOut {
  const len = Math.min(1.8, height * sun.perTile * 0.6);
  out.rx = fw / 2 + Math.abs(sun.dx) * len * 0.5 + 0.15;
  out.rz = fh / 2 + Math.abs(sun.dz) * len * 0.5 + 0.15;
  out.cx = centreX + sun.dx * len * 0.5;
  out.cz = centreZ + sun.dz * len * 0.5;
  out.rot = 0;
  out.alpha = 0.34;
  out.n = 3;
  return out;
}
