/**
 * Bodies of the world. Four ways to draw a resource, chosen by its registry row (see assets.ts):
 *   sprite / boundary emblem   a local study cutout or a historical icon on a ground pad;
 *   plate                      a small flat labelled plate in the 2014 plate style, text only when labels are on. A type with no artwork
 *                              yet is a plate carrying its service short name: a clearly marked placeholder;
 *   neutral block              a family-coloured fallback carrying the service short name.
 * Nothing here is fictional: every body is an AWS resource, a boundary, a plate or a labelled placeholder. See assets/LICENSE-NOTE.md.
 */
import { FAMILIES, assetById } from '../assets/registry';
import type { AssetSpec } from './assets';
import { shade } from './color';
import { assetPack } from './pack';
import { drawAssetSprite, drawPlateMachine, drawSpinner, spriteBox, type SpriteState } from './sprites';

export type Ctx = CanvasRenderingContext2D;
interface P {
  readonly x: number;
  readonly y: number;
}

export interface BodyState {
  /** ms clock for idle animation (frozen when the person prefers reduced motion). */
  readonly t: number;
  readonly look: SpriteState;
  readonly alpha: number;
  /** 0..1: how much of the body is built (construction reveal, bottom-up). 1 = done. */
  readonly reveal: number;
  /** Outline colours while selected / hovered (the sprite draws its own outline). */
  readonly selected?: string | null;
  readonly hovered?: string | null;
  /** An operation runs on it: a spinner ring on the pad. */
  readonly busy: boolean;
  readonly invoked?: boolean;
  readonly industrialVariant?: string;
  /** Text on a plate (":443", "t3.micro"). Drawn only when `labels` is on. */
  readonly plateText?: string;
  readonly labels: boolean;
}

export interface Box {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}
export interface Ring {
  readonly rx: number;
  readonly ry: number;
}
export interface Metrics {
  readonly box: Box;
  readonly ring: Ring;
}

const NEUTRAL: Metrics = { box: { l: -26, t: -50, r: 26, b: 16 }, ring: { rx: 30, ry: 15 } };
const PLATE: Metrics = { box: { l: -26, t: -20, r: 26, b: 12 }, ring: { rx: 28, ry: 14 } };

const metrics = new Map<string, Metrics>();
/** Pixel rect (unscaled, relative to the ground anchor) a body occupies, and its selection ring: used for hit-testing, DOM markers and outlines. Follows the art that is drawn. */
export function bodyMetrics(spec: AssetSpec): Metrics {
  const key = `${spec.cfnType}|${assetPack.get()}`;
  let m = metrics.get(key);
  if (!m) {
    const asset = spec.assetId ? assetById(spec.assetId) : undefined;
    const b = asset ? spriteBox(asset) : undefined;
    m = spec.rep === 'plate' ? PLATE : asset && b ? { box: { l: -b.w / 2 - 4, t: -b.h - 6, r: b.w / 2 + 4, b: 18 }, ring: { rx: 31 * asset.ground.tiles + 4, ry: 15.5 * asset.ground.tiles + 2 } } : NEUTRAL;
    metrics.set(key, m);
  }
  return m;
}
/** Forget measured sprite boxes (the pack changed). */
export const resetMetrics = (): void => metrics.clear();

// ---------------------------------------------------------------- primitives
const EX = { x: 32, y: 16 };
const EY = { x: -32, y: 16 };
const pt = (c: P, s: number, a: number, b: number, z: number): [number, number] => [c.x + (a * EX.x + b * EY.x) * s, c.y + (a * EX.y + b * EY.y) * s - z * s];

function poly(ctx: Ctx, pts: [number, number][], fill: string, stroke = 'rgba(0,0,0,.55)') {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** Isometric box centred at footprint (da, db) offset from anchor c; A x B tiles, from height z0 up by h px. */
function box(ctx: Ctx, c: P, s: number, da: number, db: number, A: number, B: number, h: number, z0: number, color: string, topColor?: string) {
  const a0 = da - A / 2;
  const a1 = da + A / 2;
  const b0 = db - B / 2;
  const b1 = db + B / 2;
  const z1 = z0 + h;
  poly(ctx, [pt(c, s, a0, b1, z0), pt(c, s, a1, b1, z0), pt(c, s, a1, b1, z1), pt(c, s, a0, b1, z1)], shade(color, 0.8)); // left face (+b)
  poly(ctx, [pt(c, s, a1, b1, z0), pt(c, s, a1, b0, z0), pt(c, s, a1, b0, z1), pt(c, s, a1, b1, z1)], shade(color, 0.58)); // right face (+a)
  poly(ctx, [pt(c, s, a0, b0, z1), pt(c, s, a1, b0, z1), pt(c, s, a1, b1, z1), pt(c, s, a0, b1, z1)], topColor ?? shade(color, 1.12));
}

function shadow(ctx: Ctx, c: P, s: number, rx: number, ry: number) {
  ctx.beginPath();
  ctx.ellipse(c.x, c.y + 2 * s, rx * s, ry * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,.32)';
  ctx.fill();
}

/** Text lying on the left-hand (+b) face of a box: skewed so it follows the face. */
function faceText(ctx: Ctx, text: string, x: number, y: number, size: number, color = '#fff') {
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0.5, 0, 1, 0, 0);
  ctx.font = `bold ${size}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(1, size / 5);
  ctx.strokeStyle = 'rgba(0,0,0,.6)';
  ctx.strokeText(text, 0, 0);
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/** Width and height of a ground label without drawing it (so plates can be laid out before they are painted). */
export function measureLabel(ctx: Ctx, text: string, s: number): { w: number; h: number } {
  ctx.save();
  const size = Math.max(9, 11 * s);
  ctx.font = `bold ${size}px "Trebuchet MS", Verdana, sans-serif`;
  const w = ctx.measureText(text).width;
  ctx.restore();
  return { w, h: size + 2 };
}

export function groundLabel(ctx: Ctx, text: string, x: number, y: number, s: number, color = '#fff'): { x: number; y: number; w: number; h: number } {
  ctx.save();
  const size = Math.max(9, 11 * s);
  ctx.font = `bold ${size}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,.8)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return { x: x - w / 2, y, w, h: size + 2 };
}

// ---------------------------------------------------------------- state colours (service-status hues, see check-colors exceptions)
const STATUS = { degraded: '#d9534f', stopped: '#8a96a3', updating: '#ffd166' };

/** Family colour of a body, shifted by what state it is in. */
function bodyColor(spec: AssetSpec, look: SpriteState, t: number): string {
  const base = FAMILIES[spec.family]?.color ?? '#9aa5b1';
  if (look === 'degraded') return mix(base, STATUS.degraded, 0.55 + 0.25 * Math.sin(t / 220));
  if (look === 'stopped') return mix(base, STATUS.stopped, 0.8);
  if (look === 'deleting') return mix(base, STATUS.degraded, 0.35);
  return base;
}
const mix = (a: string, b: string, k: number): string => {
  const pa = hex(a);
  const pb = hex(b);
  const m = (i: number) => Math.round(pa[i]! + (pb[i]! - pa[i]!) * k);
  return `rgb(${m(0)},${m(1)},${m(2)})`;
};
const hex = (c: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return [154, 165, 177];
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Run `paint` clipped to the built part of the body (bottom-up reveal) and mark the construction front with a scan line. */
function withReveal(ctx: Ctx, m: Metrics, c: P, s: number, st: BodyState, paint: () => void) {
  if (st.look !== 'provisioning' || st.reveal >= 1) return paint();
  const top = c.y + m.box.t * s;
  const height = (m.box.b - m.box.t) * s;
  const cut = top + height * (1 - st.reveal);
  ctx.save();
  ctx.globalAlpha *= 0.28;
  paint(); // the unbuilt part is a ghost
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(c.x - 200 * s, cut, 400 * s, height + 20 * s);
  ctx.clip();
  paint();
  ctx.restore();
  ctx.fillStyle = STATUS.updating;
  ctx.fillRect(c.x + m.box.l * s, cut - 1, (m.box.r - m.box.l) * s, Math.max(1, 1.5 * s));
}

/** Ground pad under a body that has no sprite: same standard anchor the sprites share, tinted by family. */
function pad(ctx: Ctx, c: P, s: number, spec: AssetSpec, st: BodyState, tiles = 1) {
  const f = FAMILIES[spec.family];
  const rx = 31 * tiles * s;
  const ry = 15.5 * tiles * s;
  const rim = st.look === 'degraded' || st.look === 'deleting' ? STATUS.degraded : st.look === 'provisioning' || st.look === 'updating' ? STATUS.updating : st.look === 'stopped' ? STATUS.stopped : (f?.color ?? '#9aa5b1');
  const pulse = st.look === 'provisioning' || st.look === 'updating' ? 0.55 + 0.35 * Math.sin(st.t / 180) : 1;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14,20,28,.7)';
  ctx.fill();
  ctx.globalAlpha *= pulse;
  ctx.lineWidth = Math.max(1.5, 2.2 * s);
  ctx.strokeStyle = rim;
  ctx.stroke();
  ctx.restore();
  if (st.busy) drawSpinner(ctx, c, rx * 1.1, ry * 1.1, s, st.t);
}

// ---------------------------------------------------------------- neutral block (fallback)
function drawNeutral(ctx: Ctx, spec: AssetSpec, c: P, s: number, st: BodyState) {
  const color = bodyColor(spec, st.look, st.t);
  pad(ctx, c, s, spec, st);
  const m = NEUTRAL;
  withReveal(ctx, m, c, s, st, () => {
    shadow(ctx, c, s, 24, 11);
    box(ctx, c, s, 0, 0, 0.82, 0.82, spec.rep === 'boundary' ? 16 : 30, 0, color);
    const [fx, fy] = pt(c, s, 0, 0.41, spec.rep === 'boundary' ? 8 : 15);
    faceText(ctx, spec.short.length > 6 ? spec.short.slice(0, 6) : spec.short, fx, fy, (spec.short.length > 4 ? 8 : 10) * s);
    // clearly marked placeholder: a notch on the top face
    const [nx, ny] = pt(c, s, 0, 0, spec.rep === 'boundary' ? 16 : 30);
    ctx.beginPath();
    ctx.ellipse(nx, ny, 5 * s, 2.5 * s, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    ctx.fill();
  });
  const outline = st.selected ?? st.hovered;
  if (outline) {
    const [x0, y0] = pt(c, s, -0.41, 0.41, 30);
    ctx.save();
    ctx.strokeStyle = outline;
    ctx.lineWidth = st.selected ? 2.5 : 1.5;
    ctx.strokeRect(x0 - 2 * s, y0 - 2 * s, 56 * s, 38 * s);
    ctx.restore();
  }
}

// ---------------------------------------------------------------- plate: a flat labelled slab next to its parent
function groundText(ctx: Ctx, text: string, c: P, s: number, z: number, size: number, color: string) {
  const p = pt(c, s, 0, 0, z);
  ctx.save();
  ctx.translate(p[0], p[1]);
  ctx.transform(1, 0.5, -1, 0.5, 0, 0);
  ctx.scale(0.5, 1);
  ctx.font = `bold ${size}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function drawPlate(ctx: Ctx, spec: AssetSpec, c: P, s: number, st: BodyState) {
  const f = FAMILIES[spec.family];
  const color = bodyColor(spec, st.look, st.t);
  const dark = shade(color, 0.42);
  const A = 1.0;
  const B = 0.62;
  const z = 5;
  if (st.busy) drawSpinner(ctx, c, 34 * s, 17 * s, s, st.t);
  withReveal(ctx, PLATE, c, s, st, () => {
    shadow(ctx, c, s, 26, 11);
    // slab edge, then the lit top with a family-coloured rim
    poly(ctx, [pt(c, s, -A / 2, B / 2, 0), pt(c, s, A / 2, B / 2, 0), pt(c, s, A / 2, B / 2, z), pt(c, s, -A / 2, B / 2, z)], shade(dark, 0.7));
    poly(ctx, [pt(c, s, A / 2, B / 2, 0), pt(c, s, A / 2, -B / 2, 0), pt(c, s, A / 2, -B / 2, z), pt(c, s, A / 2, B / 2, z)], shade(dark, 0.5));
    const top: [number, number][] = [pt(c, s, -A / 2, -B / 2, z), pt(c, s, A / 2, -B / 2, z), pt(c, s, A / 2, B / 2, z), pt(c, s, -A / 2, B / 2, z)];
    poly(ctx, top, dark, color);
    ctx.lineWidth = Math.max(1.2, 1.8 * s);
    ctx.stroke();
    if (spec.assetId) drawPlateMachine(ctx, spec.assetId, c, s, st.look, st.t, st.busy);
    if (st.labels && st.plateText) groundText(ctx, st.plateText, c, s, z, 10 * s, '#fff');
    else {
      // labels off: a pip carries the colour, the shape tells it is a plate
      const [px, py] = pt(c, s, -A / 2 + 0.18, 0, z);
      ctx.beginPath();
      ctx.ellipse(px, py, 3 * s, 1.5 * s, 0, 0, Math.PI * 2);
      ctx.fillStyle = f?.color ?? color;
      ctx.fill();
    }
  });
  const outline = st.selected ?? st.hovered;
  if (outline) {
    ctx.save();
    ctx.strokeStyle = outline;
    ctx.lineWidth = st.selected ? 2.5 : 1.5;
    ctx.beginPath();
    top4(ctx, c, s, A, B, z);
    ctx.stroke();
    ctx.restore();
  }
}
function top4(ctx: Ctx, c: P, s: number, A: number, B: number, z: number) {
  const pts = [pt(c, s, -A / 2, -B / 2, z), pt(c, s, A / 2, -B / 2, z), pt(c, s, A / 2, B / 2, z), pt(c, s, -A / 2, B / 2, z)];
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** Draw one body standing on the ground point `anchor` (scale = camera scale x body scale). */
export function drawBody(ctx: Ctx, spec: AssetSpec, anchor: P, scale: number, st: BodyState) {
  ctx.save();
  ctx.globalAlpha *= st.alpha;
  const done =
    spec.assetId !== null && spec.rep !== 'plate' &&
    drawAssetSprite(ctx, spec.assetId, anchor, scale, { t: st.t, state: st.look, reveal: st.reveal, selected: st.selected ?? null, hovered: st.hovered ?? null, alpha: 1, busy: st.busy, invoked: st.invoked, industrialVariant: st.industrialVariant });
  if (!done) {
    if (spec.rep === 'plate') drawPlate(ctx, spec, anchor, scale, st);
    else drawNeutral(ctx, spec, anchor, scale, st);
  }
  ctx.restore();
}
