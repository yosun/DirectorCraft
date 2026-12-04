/**
 * Relationship overlays and group boundaries: drawn over the terrain, under the bodies.
 * An edge belongs to a layer (containment, network, membership, traffic, data, invocation, security); a layer is switched on or off
 * in the Map layers panel and nothing ever moves when it is. Flow animation is for traffic and invocation only.
 */
import { FAMILIES, assetById } from '../assets/registry';
import { BOUNDARY_RELATION } from './assets';
import type { Engine, Placed } from './engine';
import { project, type Pt } from './iso';
import { renderOptions } from './options';
import type { Scene } from './scene';
import type { Tokens } from './tokens';
import type { LayerState } from './viewStores';
import { LAYERS, type Layer, type Visibility } from '../world/contract';

export interface LayerStyle {
  readonly label: string;
  readonly dash: readonly number[];
  readonly w: number;
  /** Marching dashes: only the layers that carry something moving. */
  readonly flow: boolean;
}
/** Colour is never the only cue: each layer also has its own dash pattern. */
export const LAYER_STYLE: Readonly<Record<Layer, LayerStyle>> = {
  containment: { label: 'Containment', dash: [1, 4], w: 1.2, flow: false },
  network: { label: 'Network', dash: [], w: 1.6, flow: false },
  membership: { label: 'Membership', dash: [2, 5], w: 1.4, flow: false },
  traffic: { label: 'Traffic', dash: [9, 5], w: 1.8, flow: true },
  data: { label: 'Data', dash: [14, 4, 2, 4], w: 1.6, flow: false },
  invocation: { label: 'Invocation', dash: [3, 4], w: 1.8, flow: true },
  security: { label: 'Security', dash: [6, 3], w: 1.4, flow: false },
};

export interface EdgeLabel {
  type: string;
  color: string;
  p0: Pt;
  c: Pt;
  p1: Pt;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OverlayCtx {
  readonly eng: Engine;
  readonly scene: Scene;
  readonly placed: ReadonlyMap<string, Placed>;
  readonly tok: Tokens;
  readonly layers: LayerState;
  readonly vis: (id: string) => Visibility;
  readonly hot: ReadonlySet<string>;
  readonly sel: ReadonlySet<string>;
  readonly now: number;
  /** false when the person asked for less motion */
  readonly motion: boolean;
}

const FADE: Record<Visibility, number> = { match: 1, context: 0.55, ghost: 0.12 };

type Ctx = CanvasRenderingContext2D;

/** Quadratic curve between two anchors, shifted sideways by `off` px (a double stroke is two of these). */
function curve(ctx: Ctx, x0: number, y0: number, mx: number, my: number, x1: number, y1: number, off: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * off;
  const ny = (dx / len) * off;
  ctx.beginPath();
  ctx.moveTo(x0 + nx, y0 + ny);
  ctx.quadraticCurveTo(mx + nx, my + ny, x1 + nx, y1 + ny);
  ctx.stroke();
}

export function drawEdges(ctx: Ctx, o: OverlayCtx): EdgeLabel[] {
  const { eng, scene, placed, tok, layers, vis, hot, sel, now, motion } = o;
  const s = eng.cam.scale;
  const labels: EdgeLabel[] = [];
  const labelled = new Set<string>();
  for (const e of scene.edges) {
    if (!layers[e.layer]) continue;
    const a = placed.get(e.from);
    const b = placed.get(e.to);
    if (!a || !b) continue;
    const st = LAYER_STYLE[e.layer];
    const color = tok.layers[e.layer];
    const lit = hot.has(e.from) || hot.has(e.to);
    const x0 = a.anchor.x;
    const y0 = a.anchor.y - 12 * s;
    const x1 = b.anchor.x;
    const y1 = b.anchor.y - 12 * s;
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2 - Math.min(40, Math.hypot(x1 - x0, y1 - y0) * 0.12) * s;
    const fade = Math.min(FADE[vis(e.from)], FADE[vis(e.to)]);
    const emphasised = e.cross && (sel.has(e.from) || sel.has(e.to));
    ctx.save();
    ctx.globalAlpha = (lit ? 0.95 : e.layer === 'membership' ? 0.22 : 0.42) * fade;
    ctx.strokeStyle = color;
    ctx.lineWidth = (lit ? st.w + 1.2 : st.w) * Math.max(0.8, s);
    ctx.setLineDash(st.dash.map((d) => d * s));
    ctx.lineDashOffset = st.flow && motion && lit ? -(now / 60) : 0; // flow runs on the edges of what is selected or hovered
    if (emphasised) {
      // a relationship across a service boundary is drawn as two strokes when one of its ends is selected
      ctx.globalAlpha = 0.95 * fade;
      curve(ctx, x0, y0, mx, my, x1, y1, -2.6 * Math.max(0.8, s));
      curve(ctx, x0, y0, mx, my, x1, y1, 2.6 * Math.max(0.8, s));
    } else curve(ctx, x0, y0, mx, my, x1, y1, 0);
    ctx.setLineDash([]);
    const ang = Math.atan2(y1 - my, x1 - mx);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - 8 * s * Math.cos(ang - 0.45), y1 - 8 * s * Math.sin(ang - 0.45));
    ctx.lineTo(x1 - 8 * s * Math.cos(ang + 0.45), y1 - 8 * s * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    // one label per relationship type, only for edges of a SELECTED entity; drawn later by drawEdgeLabels so it can avoid name plates
    if (renderOptions.labels && (sel.has(e.from) || sel.has(e.to)) && !labelled.has(e.type) && fade === 1) {
      labelled.add(e.type);
      labels.push({ type: e.type, color, p0: { x: x0, y: y0 }, c: { x: mx, y: my }, p1: { x: x1, y: y1 } });
    }
    ctx.restore();
  }
  return labels;
}

/** Legend (bottom-left of the map): only the layers that have edges, each with its line sample and whether it is on. */
export function drawLegend(ctx: Ctx, o: OverlayCtx) {
  const present = LAYERS.filter((l) => o.scene.layersPresent.has(l));
  if (!present.length || !renderOptions.labels) return;
  const lh = 14;
  const pad = 8;
  const w = 156;
  const h = present.length * lh + pad * 2 + 12;
  const x = 10;
  const y = o.eng.cam.h - h - 10;
  ctx.save();
  ctx.fillStyle = 'rgba(8,14,20,.62)';
  ctx.strokeStyle = 'rgba(255,255,255,.18)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x, y, w, h);
  ctx.font = 'bold 9px Verdana, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9fb3c8';
  ctx.fillText('LAYERS', x + pad, y + pad + 3);
  present.forEach((l, i) => {
    const yy = y + pad + 15 + i * lh;
    const on = o.layers[l];
    ctx.globalAlpha = on ? 1 : 0.4;
    ctx.strokeStyle = o.tok.layers[l];
    ctx.lineWidth = 2;
    ctx.setLineDash([...LAYER_STYLE[l].dash]);
    ctx.beginPath();
    ctx.moveTo(x + pad, yy);
    ctx.lineTo(x + pad + 26, yy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(on ? LAYER_STYLE[l].label : `${LAYER_STYLE[l].label} (off)`, x + pad + 34, yy);
  });
  ctx.restore();
}

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Small plates on the selected entity's edges, slid along the curve to the spot that covers the least name plate, body or earlier label. */
export function drawEdgeLabels(ctx: Ctx, eng: Engine, labels: EdgeLabel[], plates: Box[], bodies: Box[]) {
  const s = eng.cam.scale;
  const taken: Box[] = [];
  ctx.save();
  ctx.font = `bold ${Math.max(9, 10 * s)}px Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const l of labels) {
    const w = ctx.measureText(l.type).width + 12;
    const h = 15;
    let best: Box | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const t of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
      const u = 1 - t;
      const x = u * u * l.p0.x + 2 * u * t * l.c.x + t * t * l.p1.x;
      const y = u * u * l.p0.y + 2 * u * t * l.c.y + t * t * l.p1.y;
      const b = { x: x - w / 2, y: y - h / 2, w, h };
      let cost = Math.abs(t - 0.5) * 20;
      for (const o of plates) cost += overlap(b, o) * 4;
      for (const o of taken) cost += overlap(b, o) * 8;
      for (const o of bodies) cost += overlap(b, o) * 0.4;
      if (b.x < 0 || b.y < 0 || b.x + b.w > eng.cam.w || b.y + b.h > eng.cam.h) cost += 1e4;
      if (cost < bestCost) {
        bestCost = cost;
        best = b;
      }
    }
    if (!best) continue;
    taken.push(best);
    ctx.fillStyle = 'rgba(8,14,20,.9)';
    ctx.strokeStyle = l.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(best.x, best.y, best.w, best.h, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = l.color;
    ctx.fillText(l.type, best.x + best.w / 2, best.y + best.h / 2 + 0.5);
  }
  ctx.restore();
}

type Tile = { x: number; y: number };
/** Convex hull (monotone chain) of tile-space points. */
export function hull(points: Tile[]): Tile[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Tile, a: Tile, b: Tile) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Tile[] = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop();
    lo.push(q);
  }
  const up: Tile[] = [];
  for (const q of [...p].reverse()) {
    while (up.length >= 2 && cross(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop();
    up.push(q);
  }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

const DASH: Readonly<Record<string, readonly number[]>> = { lgDashDot: [16, 4, 3, 4], dash: [10, 5] };

/**
 * Spatial groupings. An Auto Scaling group is not a building: in AWS diagrams it is a dashed boundary around the instances it manages
 * (v2.4 "Groups" slide: orange dash-dot), and it spans Availability Zones. A target group is the same around the targets it routes to.
 * The boundary is derived from the real typed edges, so a new member extends it and a removed one shrinks it. The group's own emblem
 * stands inside it.
 */
export function drawBoundaries(ctx: Ctx, o: OverlayCtx) {
  const { eng, scene, placed, sel, now, motion } = o;
  const cam = eng.cam;
  for (const g of scene.drawables) {
    if (g.spec.rep !== 'boundary') continue;
    const gp = placed.get(g.id);
    if (!gp) continue;
    const rel = g.spec.assetId ? BOUNDARY_RELATION[g.spec.assetId] : undefined;
    const members = (rel ? (scene.members.get(g.id) ?? []) : []).map((id) => placed.get(id)).filter((m): m is Placed => !!m);
    const asset = g.spec.assetId ? assetById(g.spec.assetId) : undefined;
    const stroke = asset?.historical.boundary?.stroke ?? FAMILIES[g.spec.family]?.color ?? '#9aa5b1';
    const dash = DASH[asset?.historical.boundary?.dash ?? 'dash'] ?? DASH.dash!;
    const pad = 0.95;
    const pts: Tile[] = [];
    for (const m of [...members, gp]) for (const [dx, dy] of [[-pad, -pad], [pad, -pad], [pad, pad], [-pad, pad]] as const) pts.push({ x: m.tile.x + dx, y: m.tile.y + dy });
    const poly = hull(pts);
    if (poly.length < 3) continue;
    const path = () => {
      ctx.beginPath();
      poly.forEach((t, i) => {
        const q = project(cam, t.x, t.y, eng.world.heightAt(t.x, t.y));
        if (i) ctx.lineTo(q.x, q.y);
        else ctx.moveTo(q.x, q.y);
      });
      ctx.closePath();
    };
    const selected = sel.has(g.id) || members.some((m) => sel.has(m.d.id));
    ctx.save();
    ctx.globalAlpha = FADE[o.vis(g.id)];
    path();
    ctx.fillStyle = withAlpha(stroke, selected ? 0.18 : 0.08);
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.5, (selected ? 3 : 2.2) * cam.scale);
    ctx.strokeStyle = stroke;
    ctx.setLineDash(dash.map((d) => d * cam.scale));
    ctx.lineDashOffset = motion && selected ? -(now / 90) * cam.scale : 0; // marching dashes: the selected group is live
    ctx.shadowColor = stroke;
    ctx.shadowBlur = selected ? 10 : 0;
    path();
    ctx.stroke();
    ctx.restore();
  }
}

/** `#rrggbb` + alpha -> rgba(). Non-hex colours come back unchanged. */
function withAlpha(c: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return c;
  const n = parseInt(m[1]!, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
