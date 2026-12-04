import { mix, shade, type RGB } from '../render/color';
import { relationColour, teamColour, tokensKey, type RtsTokens } from '../render/tokens';
import type { Entity } from '../sim/state';

/**
 * Pure parts of the overlay layer: nothing here touches WebGL. Everything that the layer draws is written into a `Batch`
 * (preallocated typed arrays; one batch becomes one draw call) by the helpers below, which drape lines and fills over the
 * terrain with a height function. Tested without a GL context in `overlays3d.test.ts`.
 *
 * Coordinates are the ones of `frame.ts`: world (wx, wy) in tiles is three.js (x, z); y is up.
 */

/** Ground height at a world point (tiles). `HeightHolder.at` has this shape. */
export type HeightFn = (wx: number, wy: number) => number;

// ------------------------------------------------------------------------------------------------------- colour

/** sRGB 0..255 to linear 0..1 (three.js blends vertex colours in linear space and encodes on output). */
const LIN = new Float32Array(256).map((_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
export const srgbToLinear = (v: number): number => LIN[Math.max(0, Math.min(255, Math.round(v)))] as number;

/** A colour as linear floats, ready to write into a vertex colour attribute. */
export type Lin = readonly [number, number, number];
export const toLin = (c: RGB): Lin => [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];

/** Every colour the layer uses, derived from the theme tokens once per theme change (never per frame). */
export interface OverlayPalette {
  readonly key: string;
  readonly own: Lin;
  readonly ally: Lin;
  readonly enemy: Lin;
  readonly neutral: Lin;
  readonly accent: Lin;
  readonly warn: Lin;
  readonly ok: Lin;
  readonly bad: Lin;
  readonly target: Lin;
  readonly text: Lin;
  readonly barBack: Lin;
  readonly shield: Lin;
  readonly smoke: Lin;
  readonly shadow: Lin;
  readonly team: readonly [Lin, Lin, Lin, Lin];
  /** Projectile colours by damage-type class (see `projectileClass`). */
  readonly projectile: readonly [Lin, Lin, Lin, Lin];
  /** The sRGB source colours of spell effects, for `spellColourOf`. */
  readonly spell: { readonly heal: Lin; readonly damage: Lin; readonly summon: Lin; readonly reveal: Lin; readonly other: Lin };
}

export function overlayPalette(t: RtsTokens): OverlayPalette {
  return {
    key: tokensKey(t) + String(t.ok) + String(t.bad) + String(t.warn) + String(t.target) + String(t.text),
    own: toLin(relationColour(t, 'own')),
    ally: toLin(relationColour(t, 'ally')),
    enemy: toLin(relationColour(t, 'enemy')),
    neutral: toLin(relationColour(t, 'neutral')),
    accent: toLin(t.accent),
    warn: toLin(t.warn),
    ok: toLin(t.ok),
    bad: toLin(t.bad),
    target: toLin(t.target),
    text: toLin(t.text),
    barBack: toLin(shade(t.bg, -0.4)),
    shield: toLin(mix(t.accent, t.text, 0.5)),
    smoke: toLin(mix(t.textDim, shade(t.bg, -0.3), 0.5)),
    shadow: toLin(shade(t.bg, -0.7)),
    team: [toLin(teamColour(t, 0)), toLin(teamColour(t, 1)), toLin(teamColour(t, 2)), toLin(teamColour(t, 3))],
    projectile: [toLin(t.text), toLin(t.accent), toLin(t.warn), toLin(t.target)],
    spell: { heal: toLin(t.ok), damage: toLin(t.bad), summon: toLin(t.select), reveal: toLin(t.warn), other: toLin(t.accent) },
  };
}

export function relationLin(p: OverlayPalette, r: 'own' | 'ally' | 'enemy' | 'neutral'): Lin {
  return r === 'own' ? p.own : r === 'ally' ? p.ally : r === 'enemy' ? p.enemy : p.neutral;
}

// -------------------------------------------------------------------------------------------------------- batch

/**
 * A dynamic triangle batch with a fixed capacity. `reset()` each frame, push triangles, then upload `vCount` vertices and
 * `iCount` indices. No allocation after construction. When full, pushes are refused (return false) and counted in `dropped`.
 */
export class Batch {
  readonly pos: Float32Array;
  readonly col: Float32Array;
  readonly uv: Float32Array;
  readonly idx: Uint32Array;
  vCount = 0;
  iCount = 0;
  dropped = 0;
  private r = 1;
  private g = 1;
  private b = 1;

  constructor(readonly maxVerts: number, readonly maxIdx: number = maxVerts * 3) {
    this.pos = new Float32Array(maxVerts * 3);
    this.col = new Float32Array(maxVerts * 4);
    this.uv = new Float32Array(maxVerts * 2);
    this.idx = new Uint32Array(maxIdx);
  }

  reset(): void {
    this.vCount = 0;
    this.iCount = 0;
    this.dropped = 0;
  }

  /** Colour of the vertices pushed from now on (alpha is per vertex). */
  tint(c: Lin): void {
    this.r = c[0];
    this.g = c[1];
    this.b = c[2];
  }

  room(verts: number, indices: number): boolean {
    if (this.vCount + verts <= this.maxVerts && this.iCount + indices <= this.maxIdx) return true;
    this.dropped++;
    return false;
  }

  /** Pushes one vertex in the current colour. The caller has checked `room`. */
  v(x: number, y: number, z: number, a: number, u = 0.5, w = 0.5): number {
    const i = this.vCount++;
    const p = i * 3;
    this.pos[p] = x;
    this.pos[p + 1] = y;
    this.pos[p + 2] = z;
    const c = i * 4;
    this.col[c] = this.r;
    this.col[c + 1] = this.g;
    this.col[c + 2] = this.b;
    this.col[c + 3] = a;
    this.uv[i * 2] = u;
    this.uv[i * 2 + 1] = w;
    return i;
  }

  tri(a: number, b: number, c: number): void {
    const i = this.iCount;
    this.idx[i] = a;
    this.idx[i + 1] = b;
    this.idx[i + 2] = c;
    this.iCount = i + 3;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
}

// ------------------------------------------------------------------------------------------------- draped shapes

/** Lift above the ground so a decal never sits inside the terrain surface between two height samples. */
export const DECAL_LIFT = 0.04;

const TRIG = new Map<number, { cos: Float32Array; sin: Float32Array }>();
/** cos and sin of `segs` equally spaced angles (one extra to close the loop). Built once per segment count. */
function trig(segs: number): { cos: Float32Array; sin: Float32Array } {
  let t = TRIG.get(segs);
  if (!t) {
    const cos = new Float32Array(segs + 1);
    const sin = new Float32Array(segs + 1);
    for (let i = 0; i <= segs; i++) {
      cos[i] = Math.cos((i / segs) * Math.PI * 2);
      sin[i] = Math.sin((i / segs) * Math.PI * 2);
    }
    t = { cos, sin };
    TRIG.set(segs, t);
  }
  return t;
}

/** Segment count for an ellipse so the polygon stays round at any size. */
export const ringSegments = (r: number): number => Math.max(20, Math.min(72, Math.ceil(r * 22)));

/**
 * A ring (ellipse) on the ground, `width` wide, every vertex at the ground height under it. Alpha `a` constant.
 * Returns false when the batch is full.
 */
export function ringRibbon(b: Batch, h: HeightFn, cx: number, cz: number, rx: number, rz: number, width: number, a: number, off = DECAL_LIFT, segs = ringSegments(Math.max(rx, rz))): boolean {
  if (!b.room((segs + 1) * 2, segs * 6)) return false;
  const { cos, sin } = trig(segs);
  const hw = width / 2;
  const first = b.vCount;
  for (let i = 0; i <= segs; i++) {
    const c = cos[i] as number;
    const s = sin[i] as number;
    const ox = cx + c * (rx + hw);
    const oz = cz + s * (rz + hw);
    const ix = cx + c * Math.max(0, rx - hw);
    const iz = cz + s * Math.max(0, rz - hw);
    b.v(ox, h(ox, oz) + off, oz, a);
    b.v(ix, h(ix, iz) + off, iz, a);
  }
  for (let i = 0; i < segs; i++) {
    const p = first + i * 2;
    b.quad(p, p + 1, p + 3, p + 2);
  }
  return true;
}

/** A filled ellipse on the ground fading from `aCentre` to `aEdge`. */
export function discFan(b: Batch, h: HeightFn, cx: number, cz: number, rx: number, rz: number, aCentre: number, aEdge: number, off = DECAL_LIFT, segs = ringSegments(Math.max(rx, rz))): boolean {
  if (!b.room(segs + 2, segs * 3)) return false;
  const { cos, sin } = trig(segs);
  const c = b.v(cx, h(cx, cz) + off, cz, aCentre);
  const first = b.vCount;
  for (let i = 0; i <= segs; i++) {
    const x = cx + (cos[i] as number) * rx;
    const z = cz + (sin[i] as number) * rz;
    b.v(x, h(x, z) + off, z, aEdge);
  }
  for (let i = 0; i < segs; i++) b.tri(c, first + i, first + i + 1);
  return true;
}

/**
 * A straight strip on the ground from (x0, z0) to (x1, z1), `width` wide, subdivided every `step` tiles so it follows the terrain.
 * Alpha runs from `a0` to `a1`. `ext` lengthens both ends (so the corners of a rectangle close). `flat` puts the strip at height
 * `off` instead of on the ground (outlines of a ghost that floats).
 */
export function segmentRibbon(b: Batch, h: HeightFn, x0: number, z0: number, x1: number, z1: number, width: number, a0: number, a1: number, off = DECAL_LIFT, step = 0.5, ext = 0, flat = false): boolean {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return true;
  const ux = dx / len;
  const uz = dz / len;
  const n = Math.max(1, Math.ceil(len / step));
  if (!b.room((n + 1) * 2, n * 6)) return false;
  const nx = -uz * (width / 2);
  const nz = ux * (width / 2);
  const sx = x0 - ux * ext;
  const sz = z0 - uz * ext;
  const total = len + ext * 2;
  const first = b.vCount;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = sx + ux * total * t;
    const z = sz + uz * total * t;
    const a = a0 + (a1 - a0) * t;
    const lx = x + nx;
    const lz = z + nz;
    const rx = x - nx;
    const rz = z - nz;
    b.v(lx, flat ? off : h(lx, lz) + off, lz, a);
    b.v(rx, flat ? off : h(rx, rz) + off, rz, a);
  }
  for (let i = 0; i < n; i++) {
    const p = first + i * 2;
    b.quad(p, p + 1, p + 3, p + 2);
  }
  return true;
}

/** A dashed line on the ground. `dash` and `gap` in tiles. */
export function dashedRibbon(b: Batch, h: HeightFn, x0: number, z0: number, x1: number, z1: number, width: number, a: number, dash: number, gap: number, off = DECAL_LIFT): boolean {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 1e-6) return true;
  const ux = (x1 - x0) / len;
  const uz = (z1 - z0) / len;
  for (let s = 0; s < len; s += dash + gap) {
    const e = Math.min(len, s + dash);
    if (!segmentRibbon(b, h, x0 + ux * s, z0 + uz * s, x0 + ux * e, z0 + uz * e, width, a, a, off, dash + 0.01)) return false;
  }
  return true;
}

/** The outline of an axis-aligned rectangle on the ground (corners closed). */
export function rectOutline(b: Batch, h: HeightFn, x0: number, z0: number, x1: number, z1: number, width: number, a: number, off = DECAL_LIFT, flat = false): boolean {
  const e = width / 2;
  return (
    segmentRibbon(b, h, x0, z0, x1, z0, width, a, a, off, 0.5, e, flat) &&
    segmentRibbon(b, h, x1, z0, x1, z1, width, a, a, off, 0.5, e, flat) &&
    segmentRibbon(b, h, x1, z1, x0, z1, width, a, a, off, 0.5, e, flat) &&
    segmentRibbon(b, h, x0, z1, x0, z0, width, a, a, off, 0.5, e, flat)
  );
}

/** A filled axis-aligned rectangle draped over the ground, `sub` x `sub` cells so it bends with the terrain. */
export function rectFill(b: Batch, h: HeightFn, x0: number, z0: number, x1: number, z1: number, a: number, sub = 2, off = DECAL_LIFT): boolean {
  const n = Math.max(1, sub);
  if (!b.room((n + 1) * (n + 1), n * n * 6)) return false;
  const first = b.vCount;
  for (let j = 0; j <= n; j++) {
    const z = z0 + ((z1 - z0) * j) / n;
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      b.v(x, h(x, z) + off, z, a);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = first + j * (n + 1) + i;
      b.quad(p, p + 1, p + n + 2, p + n + 1);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------- billboards

/** Texture coordinate that lands on the opaque middle of the soft disc: a flat colour for bars. */
export const SOLID_UV = 0.5;

/**
 * A quad centred on (cx, cy, cz) spanned by `hw` along (rx, ry, rz) and `hh` along (ux, uy, uz). With `soft` it shows the whole
 * soft-disc texture (sparks, puffs), without it a flat colour.
 */
export function billboard(b: Batch, cx: number, cy: number, cz: number, hw: number, hh: number, rx: number, ry: number, rz: number, ux: number, uy: number, uz: number, a: number, soft: boolean): boolean {
  if (!b.room(4, 6)) return false;
  const u0 = soft ? 0 : SOLID_UV;
  const u1 = soft ? 1 : SOLID_UV;
  const p = b.v(cx - rx * hw - ux * hh, cy - ry * hw - uy * hh, cz - rz * hw - uz * hh, a, u0, u0);
  b.v(cx + rx * hw - ux * hh, cy + ry * hw - uy * hh, cz + rz * hw - uz * hh, a, u1, u0);
  b.v(cx + rx * hw + ux * hh, cy + ry * hw + uy * hh, cz + rz * hw + uz * hh, a, u1, u1);
  b.v(cx - rx * hw + ux * hh, cy - ry * hw + uy * hh, cz - rz * hw + uz * hh, a, u0, u1);
  b.quad(p, p + 1, p + 2, p + 3);
  return true;
}

/** A camera-facing horizontal bar: spans [s0, s1] along `right` and [t0, t1] along `up`, relative to the anchor. */
export function barQuad(b: Batch, ax: number, ay: number, az: number, s0: number, s1: number, t0: number, t1: number, rx: number, ry: number, rz: number, ux: number, uy: number, uz: number, a: number): boolean {
  if (!b.room(4, 6)) return false;
  const p = b.v(ax + rx * s0 + ux * t0, ay + ry * s0 + uy * t0, az + rz * s0 + uz * t0, a, SOLID_UV, SOLID_UV);
  b.v(ax + rx * s1 + ux * t0, ay + ry * s1 + uy * t0, az + rz * s1 + uz * t0, a, SOLID_UV, SOLID_UV);
  b.v(ax + rx * s1 + ux * t1, ay + ry * s1 + uy * t1, az + rz * s1 + uz * t1, a, SOLID_UV, SOLID_UV);
  b.v(ax + rx * s0 + ux * t1, ay + ry * s0 + uy * t1, az + rz * s0 + uz * t1, a, SOLID_UV, SOLID_UV);
  b.quad(p, p + 1, p + 2, p + 3);
  return true;
}

/** A flat, solid strip in 3D from point 0 to point 1 with the given world half-width along the side vector (trails, flag poles). */
export function stripQuad(b: Batch, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, sx: number, sy: number, sz: number, a0: number, a1: number): boolean {
  if (!b.room(4, 6)) return false;
  const p = b.v(x0 - sx, y0 - sy, z0 - sz, a0, SOLID_UV, SOLID_UV);
  b.v(x0 + sx, y0 + sy, z0 + sz, a0, SOLID_UV, SOLID_UV);
  b.v(x1 + sx, y1 + sy, z1 + sz, a1, SOLID_UV, SOLID_UV);
  b.v(x1 - sx, y1 - sy, z1 - sz, a1, SOLID_UV, SOLID_UV);
  b.quad(p, p + 1, p + 2, p + 3);
  return true;
}

/** A flat triangle (flag pennant). */
export function solidTri(b: Batch, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, a: number): boolean {
  if (!b.room(3, 3)) return false;
  const p = b.v(x0, y0, z0, a, SOLID_UV, SOLID_UV);
  b.v(x1, y1, z1, a, SOLID_UV, SOLID_UV);
  b.v(x2, y2, z2, a, SOLID_UV, SOLID_UV);
  b.tri(p, p + 1, p + 2);
  return true;
}

/** RGBA pixels (size x size) of the soft disc used by sparks and puffs: white, alpha 1 in the middle falling smoothly to 0 at the rim. */
export function softDiscPixels(size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const dy = (y + 0.5) / size - 0.5;
      const d = Math.min(1, Math.hypot(dx, dy) * 2);
      const t = Math.max(0, Math.min(1, (1 - d) / 0.6));
      const a = t * t * (3 - 2 * t);
      const o = (y * size + x) * 4;
      out[o] = 255;
      out[o + 1] = 255;
      out[o + 2] = 255;
      out[o + 3] = Math.round(a * 255);
    }
  }
  return out;
}

// -------------------------------------------------------------------------------------------------- pings

export type PingKind = 'move' | 'target' | 'bad' | 'alert';
export interface OverlayPing {
  readonly x: number;
  readonly y: number;
  readonly kind: PingKind;
  readonly born: number;
}
export const PING_MS = 900;

/** 0 at birth, 1 at the end of life; values outside 0..1 mean the ping is not alive. */
export const pingAge = (now: number, born: number): number => (now - born) / PING_MS;

/** Radius of a ping's ring in tiles. Reduced motion shows one still ring that only fades. */
export function pingRadius(kind: PingKind, age: number, reduced: boolean): number {
  const big = kind === 'alert' ? 2.2 : 1;
  return reduced ? 0.45 * big : (0.15 + 0.5 * age) * big;
}

export const pingColourKey = (kind: PingKind): 'ok' | 'target' | 'bad' => (kind === 'move' ? 'ok' : kind === 'target' ? 'target' : 'bad');

// ------------------------------------------------------------------------------------------------- effects

export const FxKind = {
  /** A ring of colour with a disc and sparks: building complete, spell cast. */
  Pulse: 0,
  /** A few sparks where a shot hit. */
  Hit: 1,
  /** A shell burst: ring, disc and sparks of the shell's blast radius. */
  Splash: 2,
  /** Smoke where something died. */
  Puff: 3,
  /** A bolt of light from a caster to its target (x, z to x2, z2). */
  Beam: 4,
} as const;
export type FxKind = (typeof FxKind)[keyof typeof FxKind];

export const FX_TTL: Readonly<Record<FxKind, number>> = { 0: 700, 1: 380, 2: 650, 3: 1000, 4: 340 };
export const MAX_EFFECTS = 96;

/** A fixed pool of effects in struct-of-arrays form. Adding to a full pool drops the oldest. */
export class EffectPool {
  count = 0;
  readonly kind = new Uint8Array(MAX_EFFECTS);
  readonly x = new Float32Array(MAX_EFFECTS);
  readonly z = new Float32Array(MAX_EFFECTS);
  /** Second point (beams). */
  readonly x2 = new Float32Array(MAX_EFFECTS);
  readonly z2 = new Float32Array(MAX_EFFECTS);
  readonly radius = new Float32Array(MAX_EFFECTS);
  readonly born = new Float64Array(MAX_EFFECTS);
  readonly ttl = new Float32Array(MAX_EFFECTS);
  readonly rgb = new Float32Array(MAX_EFFECTS * 3);

  add(kind: FxKind, x: number, z: number, radius: number, colour: Lin, born: number, ttl: number = FX_TTL[kind], x2 = x, z2 = z): void {
    if (this.count === MAX_EFFECTS) this.removeAt(0);
    const i = this.count++;
    this.kind[i] = kind;
    this.x[i] = x;
    this.z[i] = z;
    this.x2[i] = x2;
    this.z2[i] = z2;
    this.radius[i] = radius;
    this.born[i] = born;
    this.ttl[i] = ttl;
    this.rgb[i * 3] = colour[0];
    this.rgb[i * 3 + 1] = colour[1];
    this.rgb[i * 3 + 2] = colour[2];
  }

  private removeAt(i: number): void {
    const n = this.count - 1;
    if (i < n) {
      this.kind.copyWithin(i, i + 1, this.count);
      this.x.copyWithin(i, i + 1, this.count);
      this.z.copyWithin(i, i + 1, this.count);
      this.x2.copyWithin(i, i + 1, this.count);
      this.z2.copyWithin(i, i + 1, this.count);
      this.radius.copyWithin(i, i + 1, this.count);
      this.born.copyWithin(i, i + 1, this.count);
      this.ttl.copyWithin(i, i + 1, this.count);
      this.rgb.copyWithin(i * 3, (i + 1) * 3, this.count * 3);
    }
    this.count = n;
  }

  /** Drops the effects whose life is over. Keeps the order of the rest. */
  expire(now: number): void {
    let w = 0;
    for (let r = 0; r < this.count; r++) {
      if (now - (this.born[r] as number) >= (this.ttl[r] as number)) continue;
      if (w !== r) {
        this.kind[w] = this.kind[r] as number;
        this.x[w] = this.x[r] as number;
        this.z[w] = this.z[r] as number;
        this.x2[w] = this.x2[r] as number;
        this.z2[w] = this.z2[r] as number;
        this.radius[w] = this.radius[r] as number;
        this.born[w] = this.born[r] as number;
        this.ttl[w] = this.ttl[r] as number;
        this.rgb[w * 3] = this.rgb[r * 3] as number;
        this.rgb[w * 3 + 1] = this.rgb[r * 3 + 1] as number;
        this.rgb[w * 3 + 2] = this.rgb[r * 3 + 2] as number;
      }
      w++;
    }
    this.count = w;
  }

  /** 0..1 through the life of effect `i`. */
  age(i: number, now: number): number {
    return Math.max(0, Math.min(1, (now - (this.born[i] as number)) / (this.ttl[i] as number)));
  }

  clear(): void {
    this.count = 0;
  }
}

/** A deterministic 0..1 value from two integers (spark directions): same flash, same sparks, no Math.random. */
export function hash01(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// ------------------------------------------------------------------------------------------------ projectiles

/** Colour class of a projectile by its damage type, the grouping the 2D renderer uses (same hash, so a type keeps its colour). */
export function projectileClass(damageType: string): number {
  let h = 2166136261;
  for (let i = 0; i < damageType.length; i++) h = Math.imul(h ^ damageType.charCodeAt(i), 16777619);
  return (h >>> 0) % 4;
}

const MAX_TRACKED = 256;

/**
 * Remembers the shots in flight so the moment one disappears can be shown as an impact. A shot that leaves the picture because
 * it flew into the fog or off screen is not an impact: the caller tells the two apart with `isGone`.
 */
export class ProjectileTracker {
  private readonly slotOf = new Map<number, number>();
  private readonly id = new Int32Array(MAX_TRACKED);
  private readonly tx = new Float32Array(MAX_TRACKED);
  private readonly ty = new Float32Array(MAX_TRACKED);
  private readonly splash = new Float32Array(MAX_TRACKED);
  private readonly cls = new Uint8Array(MAX_TRACKED);
  private readonly seen = new Int32Array(MAX_TRACKED);
  private readonly free: number[] = [];
  private used = 0;
  private stamp = 0;

  get size(): number {
    return this.slotOf.size;
  }

  begin(): void {
    this.stamp++;
  }

  /** Records a shot seen this frame (target tile centre in tiles, splash in tiles). */
  see(id: number, tx: number, ty: number, splash: number, cls: number): void {
    let s = this.slotOf.get(id);
    if (s === undefined) {
      s = this.free.pop() ?? (this.used < MAX_TRACKED ? this.used++ : -1);
      if (s < 0) return;
      this.slotOf.set(id, s);
      this.id[s] = id;
    }
    this.tx[s] = tx;
    this.ty[s] = ty;
    this.splash[s] = splash;
    this.cls[s] = cls;
    this.seen[s] = this.stamp;
  }

  /** Forgets every shot not seen since `begin`; calls `onImpact` for those the engine no longer has. */
  end(isGone: (id: number) => boolean, onImpact: (tx: number, ty: number, splash: number, cls: number) => void): void {
    for (const [id, s] of this.slotOf) {
      if (this.seen[s] === this.stamp) continue;
      if (isGone(id)) onImpact(this.tx[s] as number, this.ty[s] as number, this.splash[s] as number, this.cls[s] as number);
      this.slotOf.delete(id);
      this.free.push(s);
    }
  }

  clear(): void {
    this.slotOf.clear();
    this.free.length = 0;
    this.used = 0;
  }
}

// ---------------------------------------------------------------------------------------------------- bars

export interface BarPlan {
  /** Which bars show, as fractions 0..1 (-1 = not shown). */
  hp: number;
  shield: number;
  energy: number;
  /** Construction progress 0..1, -1 when not under construction. A construction bar replaces the others. */
  build: number;
  /** A resource node's remaining amount 0..1 (shown for a selected node only), -1 otherwise. */
  node: number;
}

/** The rules of the 2D renderer for which bars an entity gets: full-health strangers show none. */
export function barPlan(e: Pick<Entity, 'kind' | 'hp' | 'maxHp' | 'shield' | 'maxShield' | 'energy' | 'maxEnergy' | 'construction' | 'node'>, selected: boolean, hovered: boolean, out: BarPlan): BarPlan {
  out.hp = out.shield = out.energy = out.build = out.node = -1;
  if (e.kind === 'corpse' || e.kind === 'projectile') return out;
  if (e.construction) {
    out.build = Math.max(0, Math.min(1, e.construction.progress / Math.max(1, e.construction.total)));
    return out;
  }
  if (e.maxHp > 1 && e.kind !== 'resource' && (selected || hovered || e.hp < e.maxHp)) {
    out.hp = Math.max(0, Math.min(1, e.hp / e.maxHp));
    if (e.maxShield > 0) out.shield = Math.max(0, Math.min(1, e.shield / e.maxShield));
    if (selected && e.maxEnergy > 0) out.energy = Math.max(0, Math.min(1, e.energy / e.maxEnergy));
  } else if (selected && e.kind === 'resource' && e.node) out.node = Math.max(0, Math.min(1, e.node.amount / Math.max(1, e.node.max)));
  return out;
}

/** Health colour class: 0 good, 1 warn, 2 bad (the 2D thresholds). */
export const hpClass = (f: number): 0 | 1 | 2 => (f > 0.6 ? 0 : f > 0.3 ? 1 : 2);

/** A vertical face standing on the edge (xa, za)-(xb, zb) from height y0 to y1 (the ghost's walls). */
export function wallQuad(b: Batch, xa: number, za: number, xb: number, zb: number, y0: number, y1: number, a: number): boolean {
  if (!b.room(4, 6)) return false;
  const p = b.v(xa, y0, za, a, SOLID_UV, SOLID_UV);
  b.v(xb, y0, zb, a, SOLID_UV, SOLID_UV);
  b.v(xb, y1, zb, a, SOLID_UV, SOLID_UV);
  b.v(xa, y1, za, a, SOLID_UV, SOLID_UV);
  b.quad(p, p + 1, p + 2, p + 3);
  return true;
}

/** A horizontal face at height `y` over the rectangle (x0, z0)-(x1, z1). */
export function flatQuad(b: Batch, x0: number, z0: number, x1: number, z1: number, y: number, a: number): boolean {
  if (!b.room(4, 6)) return false;
  const p = b.v(x0, y, z0, a, SOLID_UV, SOLID_UV);
  b.v(x1, y, z0, a, SOLID_UV, SOLID_UV);
  b.v(x1, y, z1, a, SOLID_UV, SOLID_UV);
  b.v(x0, y, z1, a, SOLID_UV, SOLID_UV);
  b.quad(p, p + 1, p + 2, p + 3);
  return true;
}
