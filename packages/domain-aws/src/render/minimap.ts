import type { StateView } from '@directorcraft/core';
import type { MinimapRenderer } from '@directorcraft/surface';
import { parseColor, rgb, scaleRgb } from './color';
import { mapView, visibleTiles } from './camera';
import { GRID_H, GRID_W } from './iso';
import { SHORE, SUBNETS, VPC } from './map';
import { buildScene, type Kind } from './scene';

const DOT: Record<Kind, string> = {
  ec2: '#f59e0b',
  alb: '#a78bfa',
  route53: '#a78bfa',
  listener: '#a78bfa',
  'target-group': '#a78bfa',
  asg: '#fb923c',
  'launch-template': '#fb923c',
  rds: '#60a5fa',
  s3: '#4ade80',
  region: '#e2e8f0',
  generic: '#94a3b8',
};

/** Minimap geometry for a canvas of W x H px: tile -> canvas px and back. Shared by the painter and click-to-jump. */
export function minimapGeom(W: number, H: number) {
  const u = Math.min(W / (GRID_W + GRID_H), H / ((GRID_W + GRID_H) / 2)) * 0.96;
  const ox = W / 2 - ((GRID_W - GRID_H) / 2) * u;
  const oy = (H - ((GRID_W + GRID_H) / 2) * u) / 2;
  return {
    P: (tx: number, ty: number): [number, number] => [ox + (tx - ty) * u, oy + ((tx + ty) * u) / 2],
    tileAt(x: number, y: number) {
      const a = (x - ox) / u;
      const b = ((y - oy) * 2) / u;
      return { x: (a + b) / 2, y: (b - a) / 2 };
    },
  };
}

/** Tactical minimap: the whole isometric world, entity dots, selection rings. Theme from CSS variables only. */
export const renderMinimap: MinimapRenderer = (canvas, view: StateView, ctx) => {
  const g = canvas.getContext('2d');
  if (!g) return;
  const cs = getComputedStyle(canvas);
  const v = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
  const ground = parseColor(v('--dc-world-ground', '#3a5434'));
  const water = parseColor(v('--dc-world-bg', '#14283a'));
  const select = v('--dc-select', '#7CFC00');
  const W = canvas.width;
  const H = canvas.height;
  // iso bounds: x in [-GRID_H, GRID_W] tiles (half width units), y in [0, GRID_W+GRID_H]
  const { P } = minimapGeom(W, H);
  g.clearRect(0, 0, W, H);
  g.fillStyle = rgb(scaleRgb(water, 0.9));
  g.fillRect(0, 0, W, H);
  const poly = (x0: number, y0: number, x1: number, y1: number, fill: string, stroke?: string) => {
    const pts = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = 1;
      g.stroke();
    }
  };
  poly(0, 0, GRID_W, GRID_H, rgb(ground));
  poly(SHORE.x0, SHORE.y0, SHORE.x1, SHORE.y1, 'rgb(201,178,124)');
  poly(VPC.x0, VPC.y0, VPC.x1, VPC.y1, rgb(scaleRgb(ground, 1.25)), '#facc15');
  for (const s of SUBNETS) poly(s.rect.x0, s.rect.y0, s.rect.x1, s.rect.y1, s.tier === 'public' ? 'rgba(235,225,170,.45)' : 'rgba(40,90,60,.45)');
  const scene = buildScene(view);
  const sel = new Set(ctx.selection);
  for (const d of scene.drawables) {
    const [x, y] = P(d.tile.x, d.tile.y);
    const r = d.kind === 'ec2' ? 2.6 : 3.2;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = DOT[d.kind];
    g.fill();
    g.strokeStyle = '#000';
    g.lineWidth = 0.8;
    g.stroke();
    if (sel.has(d.id)) {
      g.beginPath();
      g.arc(x, y, r + 3, 0, Math.PI * 2);
      g.strokeStyle = select;
      g.lineWidth = 1.6;
      g.stroke();
    }
  }
  // the part of the map on screen, once the user has zoomed in
  const cam = mapView.cam();
  if (cam && mapView.get().zoom > 1.001) {
    const pts = visibleTiles(cam).map((t) => P(t.x, t.y));
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.strokeStyle = select;
    g.lineWidth = 2;
    g.stroke();
  }
};
