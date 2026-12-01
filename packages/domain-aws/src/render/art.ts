/**
 * ORIGINAL placeholder art (see assets/LICENSE-NOTE.md): isometric bodies drawn with Canvas2D primitives.
 * No AWS icon is reproduced. Service names are plain text. Swap path: manifest.ts.
 */
import { shade } from './color';
import type { Health, Kind } from './scene';

export type Ctx = CanvasRenderingContext2D;
interface P {
  readonly x: number;
  readonly y: number;
}

export interface BodyState {
  /** ms clock for idle animation. */
  readonly t: number;
  readonly health: Health;
  readonly alpha: number;
  /** 0..1 deploy progress (1 = done). */
  readonly deploy: number;
  readonly label: string;
}

/** Pixel rect (unscaled, relative to the ground anchor) a body occupies: used for hit-testing and DOM markers. */
export const BODY_BOX: Record<Kind, { l: number; t: number; r: number; b: number }> = {
  ec2: { l: -26, t: -48, r: 26, b: 14 },
  alb: { l: -62, t: -92, r: 62, b: 24 },
  route53: { l: -34, t: -96, r: 34, b: 22 },
  listener: { l: -16, t: -56, r: 20, b: 12 },
  'target-group': { l: -44, t: -52, r: 44, b: 20 },
  asg: { l: -52, t: -92, r: 54, b: 28 },
  'launch-template': { l: -40, t: -48, r: 40, b: 22 },
  rds: { l: -56, t: -80, r: 56, b: 30 },
  s3: { l: -28, t: -62, r: 28, b: 22 },
  region: { l: -30, t: -110, r: 54, b: 20 },
  generic: { l: -20, t: -30, r: 20, b: 10 },
};
/** Selection ring radii (px, unscaled). */
export const RING: Record<Kind, { rx: number; ry: number }> = {
  ec2: { rx: 30, ry: 15 },
  alb: { rx: 66, ry: 33 },
  route53: { rx: 38, ry: 19 },
  listener: { rx: 22, ry: 11 },
  'target-group': { rx: 50, ry: 25 },
  asg: { rx: 58, ry: 29 },
  'launch-template': { rx: 44, ry: 22 },
  rds: { rx: 60, ry: 30 },
  s3: { rx: 32, ry: 16 },
  region: { rx: 30, ry: 15 },
  generic: { rx: 24, ry: 12 },
};

// ---------------------------------------------------------------- colour helpers
const PAL = {
  compute: '#e8791e',
  network: '#8c4fff',
  database: '#3b5bd6',
  storage: '#4f9a2a',
  steel: '#6b7684',
  dark: '#252b33',
  glow: '#fff3b0',
};
const LAMP: Record<Health, string> = { healthy: '#4ade80', warming: '#fbbf24', unhealthy: '#f87171', unknown: '#94a3b8' };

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

function cyl(ctx: Ctx, c: P, s: number, da: number, db: number, r: number, h: number, z0: number, color: string, rTop = r) {
  const [bx, by] = pt(c, s, da, db, z0);
  const [tx, ty] = pt(c, s, da, db, z0 + h);
  const rx = r * 44 * s;
  const ry = r * 22 * s;
  const rtx = rTop * 44 * s;
  const rty = rTop * 22 * s;
  const g = ctx.createLinearGradient(bx - rx, 0, bx + rx, 0);
  g.addColorStop(0, shade(color, 0.95));
  g.addColorStop(0.55, shade(color, 0.72));
  g.addColorStop(1, shade(color, 0.5));
  ctx.beginPath();
  ctx.moveTo(bx - rx, by);
  ctx.lineTo(tx - rtx, ty);
  ctx.ellipse(tx, ty, rtx, rty, 0, Math.PI, 0, true);
  ctx.lineTo(bx + rx, by);
  ctx.ellipse(bx, by, rx, ry, 0, 0, Math.PI, false);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.5)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(tx, ty, rtx, rty, 0, 0, Math.PI * 2);
  ctx.fillStyle = shade(color, 1.18);
  ctx.fill();
  ctx.stroke();
}

function shadow(ctx: Ctx, c: P, s: number, rx: number, ry: number) {
  ctx.beginPath();
  ctx.ellipse(c.x, c.y + 2 * s, rx * s, ry * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,.32)';
  ctx.fill();
}

/** Text lying on the right-hand (+a) or left-hand (+b) face of a box: skewed so it follows the face. */
function faceText(ctx: Ctx, text: string, x: number, y: number, side: 'right' | 'left', size: number, color = '#fff') {
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, side === 'right' ? -0.5 : 0.5, 0, 1, 0, 0);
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

// ---------------------------------------------------------------- bodies
type Painter = (ctx: Ctx, c: P, s: number, st: BodyState) => void;

const ec2: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 24, 11);
  // tracks
  box(ctx, c, s, 0, -0.34, 0.9, 0.2, 7, 0, PAL.dark);
  box(ctx, c, s, 0, 0.34, 0.9, 0.2, 7, 0, PAL.dark);
  // hull
  const lift = Math.max(0, 1 - st.deploy) * 10; // unit "drops in" while deploying
  box(ctx, c, s, 0, 0, 0.85, 0.62, 13, 6 + lift, PAL.compute);
  // armour plate + label
  const [fx, fy] = pt(c, s, 0.425, 0, 12 + lift);
  faceText(ctx, 'EC2', fx, fy, 'right', 9 * s);
  // turret
  box(ctx, c, s, -0.08, 0, 0.38, 0.38, 7, 19 + lift, PAL.steel);
  // lamp (health)
  const blink = st.health === 'warming' ? 0.55 + 0.45 * Math.sin(st.t / 140) : 1;
  const [lx, ly] = pt(c, s, -0.08, 0, 28 + lift);
  ctx.beginPath();
  ctx.arc(lx, ly, 3.2 * s, 0, Math.PI * 2);
  ctx.fillStyle = LAMP[st.health];
  ctx.globalAlpha *= blink;
  ctx.fill();
  ctx.globalAlpha /= blink;
  // radar dish
  const [ax, ay] = pt(c, s, -0.28, -0.1, 26 + lift);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ax, ay - 8 * s);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.2 * s;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(ax, ay - 8 * s, 5 * s * Math.abs(Math.cos(st.t / 400)) + 1, 2 * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#e2e8f0';
  ctx.fill();
};

const alb: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 60, 26);
  box(ctx, c, s, 0, -0.95, 0.45, 0.45, 50, 0, PAL.network);
  box(ctx, c, s, 0, 0.95, 0.45, 0.45, 50, 0, PAL.network);
  // battlements
  for (const sb of [-0.95, 0.95]) {
    box(ctx, c, s, 0, sb, 0.55, 0.55, 5, 50, shade(PAL.network, 0.9));
  }
  // lintel with banner
  box(ctx, c, s, 0, 0, 0.34, 1.9, 12, 34, shade(PAL.network, 1.1));
  const [fx, fy] = pt(c, s, 0.17, 0, 40);
  faceText(ctx, 'ALB', fx, fy, 'right', 10 * s);
  // portcullis glow
  const [gx, gy] = pt(c, s, 0.18, 0, 14);
  ctx.save();
  ctx.transform(1, -0.5, 0, 1, gx, gy);
  ctx.fillStyle = `rgba(255,230,150,${0.25 + 0.1 * Math.sin(st.t / 300)})`;
  ctx.fillRect(-28 * s, -14 * s, 56 * s, 28 * s);
  ctx.restore();
  // flame lamps
  for (const sb of [-0.95, 0.95]) {
    const [lx, ly] = pt(c, s, 0.1, sb, 58);
    ctx.beginPath();
    ctx.arc(lx, ly - 4 * s, (2.6 + Math.sin(st.t / 120 + sb)) * s, 0, Math.PI * 2);
    ctx.fillStyle = '#fbbf24';
    ctx.fill();
  }
};

const route53: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 32, 15);
  box(ctx, c, s, 0, 0, 0.9, 0.9, 10, 0, PAL.steel);
  box(ctx, c, s, 0, 0, 0.6, 0.6, 30, 10, PAL.network);
  box(ctx, c, s, 0, 0, 0.36, 0.36, 22, 40, shade(PAL.network, 1.15));
  const [fx, fy] = pt(c, s, 0.3, 0, 26);
  faceText(ctx, '53', fx, fy, 'right', 11 * s);
  // satellite dish
  const [dx, dy] = pt(c, s, 0, 0, 66);
  ctx.beginPath();
  ctx.moveTo(dx, dy);
  ctx.lineTo(dx, dy - 8 * s);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5 * s;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(dx, dy - 10 * s, 13 * s, 6 * s, -0.5, 0, Math.PI * 2);
  ctx.fillStyle = '#e2e8f0';
  ctx.fill();
  ctx.strokeStyle = '#64748b';
  ctx.stroke();
  // signal rings
  for (let i = 0; i < 2; i++) {
    const ph = ((st.t / 1400 + i / 2) % 1);
    ctx.beginPath();
    ctx.ellipse(dx, dy - 12 * s, (8 + ph * 26) * s, (4 + ph * 13) * s, 0, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(190,160,255,${0.6 * (1 - ph)})`;
    ctx.lineWidth = 1.5 * s;
    ctx.stroke();
  }
};

const listener: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 14, 7);
  box(ctx, c, s, 0, 0, 0.2, 0.2, 34, 0, PAL.steel);
  const [px, py] = pt(c, s, 0, 0, 34);
  const w = Math.sin(st.t / 260) * 2;
  poly(ctx, [[px, py], [px + 18 * s, py + (3 + w) * s], [px + 18 * s, py + (14 + w) * s], [px, py + 12 * s]], PAL.network);
  faceText(ctx, 'L', px + 9 * s, py + (8 + w / 2) * s, 'right', 8 * s);
};

const targetGroup: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 44, 20);
  box(ctx, c, s, 0, 0, 1.4, 1.4, 4, 0, '#59506e');
  // three target slots
  for (let i = 0; i < 3; i++) {
    const [x, y] = pt(c, s, -0.3 + i * 0.3, -0.3 + i * 0.3, 5);
    ctx.beginPath();
    ctx.ellipse(x, y, 11 * s, 5.5 * s, 0, 0, Math.PI * 2);
    ctx.strokeStyle = PAL.network;
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x, y, 4 * s, 2 * s, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(190,160,255,${0.5 + 0.3 * Math.sin(st.t / 300 + i)})`;
    ctx.fill();
  }
  box(ctx, c, s, 0.5, 0.5, 0.14, 0.14, 30, 4, PAL.steel);
  const [fx, fy] = pt(c, s, 0.5, 0.5, 34);
  poly(ctx, [[fx, fy], [fx + 24 * s, fy + 4 * s], [fx + 24 * s, fy + 16 * s], [fx, fy + 12 * s]], PAL.network);
  faceText(ctx, 'TG', fx + 12 * s, fy + 9 * s, 'right', 8 * s);
};

const launchTemplate: Painter = (ctx, c, s) => {
  shadow(ctx, c, s, 38, 17);
  // drafting table with blueprint sheet
  for (const [a, b] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]] as const) box(ctx, c, s, a, b, 0.1, 0.1, 12, 0, PAL.steel);
  box(ctx, c, s, 0, 0, 1.2, 1.2, 3, 12, '#7a5a38');
  const z = 15.2;
  poly(ctx, [pt(c, s, -0.5, -0.5, z), pt(c, s, 0.5, -0.5, z), pt(c, s, 0.5, 0.5, z), pt(c, s, -0.5, 0.5, z)], '#1f6fb5', '#0b3d66');
  ctx.strokeStyle = 'rgba(190,225,255,.55)';
  ctx.lineWidth = 0.8;
  for (let i = -2; i <= 2; i++) {
    const k = i * 0.22;
    const [x0, y0] = pt(c, s, k, -0.5, z);
    const [x1, y1] = pt(c, s, k, 0.5, z);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    const [u0, v0] = pt(c, s, -0.5, k, z);
    const [u1, v1] = pt(c, s, 0.5, k, z);
    ctx.beginPath(); ctx.moveTo(u0, v0); ctx.lineTo(u1, v1); ctx.stroke();
  }
  // tiny EC2 outline on the sheet
  box(ctx, c, s, 0, 0, 0.36, 0.26, 4, 15, PAL.compute);
  // rolled scroll
  cyl(ctx, c, s, 0.7, -0.4, 0.09, 14, 12, '#e9d9a6');
};

const asg: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 66, 28);
  const A = 1.9;
  const B = 1.15;
  const h = 24;
  box(ctx, c, s, 0, 0, A, B, h, 0, PAL.compute);
  // gable and roof
  const a1 = A / 2 + 0.08;
  const a0 = -A / 2 - 0.08;
  const b1 = B / 2 + 0.1;
  const rise = 16;
  poly(ctx, [pt(c, s, A / 2, B / 2, h), pt(c, s, A / 2, -B / 2, h), pt(c, s, A / 2, 0, h + rise)], shade(PAL.compute, 0.58));
  poly(ctx, [pt(c, s, a0, b1, h), pt(c, s, a1, b1, h), pt(c, s, a1, 0, h + rise), pt(c, s, a0, 0, h + rise)], '#7a2d12');
  poly(ctx, [pt(c, s, a0, 0, h + rise), pt(c, s, a1, 0, h + rise), pt(c, s, a1, -b1, h), pt(c, s, a0, -b1, h)], '#9c3a18');
  // doors (glow while any unit is deploying is handled by renderer pulses)
  for (const da of [-0.55, 0.55]) {
    const [dx, dy] = pt(c, s, da, B / 2, 0);
    ctx.beginPath();
    ctx.moveTo(dx - 9 * s, dy + 4 * s);
    ctx.lineTo(dx - 9 * s, dy - 12 * s);
    ctx.quadraticCurveTo(dx, dy - 20 * s, dx + 9 * s, dy - 12 * s);
    ctx.lineTo(dx + 9 * s, dy - 4 * s);
    ctx.closePath();
    ctx.fillStyle = '#2a1608';
    ctx.fill();
  }
  const [tx, ty] = pt(c, s, 0, B / 2, 20);
  faceText(ctx, 'AUTO SCALING', tx, ty, 'left', 8.5 * s);
  // flag
  const [px, py] = pt(c, s, A / 2 - 0.1, 0, h + rise);
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px, py - 30 * s);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5 * s;
  ctx.stroke();
  const w = Math.sin(st.t / 240) * 3;
  poly(ctx, [[px, py - 30 * s], [px + 22 * s, py - (27 - w) * s], [px + 20 * s, py - (18 - w) * s], [px, py - 19 * s]], '#f59e0b');
};

const rds: Painter = (ctx, c, s) => {
  shadow(ctx, c, s, 58, 26);
  box(ctx, c, s, 0, 0, 1.7, 1.2, 24, 0, PAL.database);
  box(ctx, c, s, 0, 0, 1.84, 1.34, 4, 24, shade(PAL.database, 0.8));
  // stacked data tanks on the roof
  cyl(ctx, c, s, -0.35, -0.05, 0.3, 12, 28, '#c7d2fe');
  cyl(ctx, c, s, 0.4, 0.05, 0.3, 12, 28, '#a5b4fc');
  const [tx, ty] = pt(c, s, 0, 0.6, 12);
  faceText(ctx, 'RDS', tx, ty, 'left', 11 * s);
  const [dx, dy] = pt(c, s, 0.85, 0, 8);
  faceText(ctx, 'DB', dx, dy, 'right', 8 * s, '#c7d2fe');
  // loading dock crate
  box(ctx, c, s, 1.05, 0.55, 0.3, 0.3, 9, 0, '#8b6a3e');
};

const s3: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 28, 13);
  cyl(ctx, c, s, 0, 0, 0.5, 26, 0, PAL.storage, 0.62);
  const [x, y] = pt(c, s, 0, 0.45, 14);
  faceText(ctx, 'S3', x, y, 'left', 10 * s);
  // rim glint
  const [gx, gy] = pt(c, s, 0, 0, 26);
  ctx.beginPath();
  ctx.ellipse(gx, gy, 20 * s * 0.62 * 1.4, 8 * s * 0.62 * 1.4, 0, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(220,255,200,${0.35 + 0.15 * Math.sin(st.t / 500)})`;
  ctx.stroke();
};

const region: Painter = (ctx, c, s, st) => {
  shadow(ctx, c, s, 26, 12);
  box(ctx, c, s, 0, 0, 0.7, 0.7, 8, 0, '#5b6472');
  const [px, py] = pt(c, s, 0, 0, 8);
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px, py - 92 * s);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2.2 * s;
  ctx.stroke();
  const w = Math.sin(st.t / 300) * 3;
  poly(ctx, [[px, py - 92 * s], [px + 52 * s, py - (88 - w) * s], [px + 50 * s, py - (58 + w) * s], [px, py - 60 * s]], '#1d3557');
  ctx.save();
  ctx.font = `bold ${8 * s}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd166';
  ctx.fillText('REGION', px + 25 * s, py - 77 * s);
  ctx.fillText('us-east-1', px + 25 * s, py - 67 * s);
  ctx.restore();
};

const generic: Painter = (ctx, c, s) => {
  shadow(ctx, c, s, 20, 9);
  box(ctx, c, s, 0, 0, 0.6, 0.6, 14, 0, PAL.steel);
};

const PAINTERS: Record<Kind, Painter> = {
  ec2,
  alb,
  route53,
  listener,
  'target-group': targetGroup,
  asg,
  'launch-template': launchTemplate,
  rds,
  s3,
  region,
  generic,
};

/** Service name printed under each body (plain text, no logo). */
export const SERVICE_NAME: Record<Kind, string> = {
  ec2: 'EC2 unit',
  alb: 'ALB gate',
  route53: 'Route 53',
  listener: 'Listener',
  'target-group': 'Target group',
  asg: 'Auto Scaling barracks',
  'launch-template': 'Launch template',
  rds: 'RDS storehouse',
  s3: 'S3 bucket',
  region: 'Region',
  generic: 'Resource',
};

export function drawBody(ctx: Ctx, kind: Kind, anchor: P, scale: number, st: BodyState) {
  ctx.save();
  ctx.globalAlpha = st.alpha;
  PAINTERS[kind](ctx, anchor, scale, st);
  ctx.restore();
}
