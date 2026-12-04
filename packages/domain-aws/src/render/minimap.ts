import type { StateView } from '@directorcraft/core';
import type { MinimapRenderer } from '@directorcraft/surface';
import { FAMILIES } from '../assets/registry';
import { parseColor, rgb, scaleRgb } from './color';
import { mapView, visibleTiles } from './camera';
import { filterViewOf } from './filterBridge';
import { LEGACY_BOUNDS, type Rect4 } from './iso';
import { layoutStore } from './layoutStore';
import { buildScene } from './scene';
import { buildWorld } from './world';

/** Minimap geometry for a canvas of W x H px framing a world of `b` tiles: tile -> canvas px and back. Shared by the painter and click-to-jump. */
export function minimapGeom(W: number, H: number, b: Rect4 = LEGACY_BOUNDS) {
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  const u = Math.min(W / (bw + bh), H / ((bw + bh) / 2)) * 0.96;
  const ox = W / 2 - ((b.x0 + b.x1 - (b.y0 + b.y1)) / 2) * u;
  const oy = H / 2 - ((b.x0 + b.x1 + b.y0 + b.y1) / 4) * u;
  return {
    P: (tx: number, ty: number): [number, number] => [ox + (tx - ty) * u, oy + ((tx + ty) * u) / 2],
    tileAt(x: number, y: number) {
      const a = (x - ox) / u;
      const c = ((y - oy) * 2) / u;
      return { x: (a + c) / 2, y: (c - a) / 2 };
    },
  };
}

/** The bounds the mounted minimap of a view frames (so click-to-jump and the painter agree). */
export const minimapBounds = (view: StateView): Rect4 => buildWorld(view).bounds;

/** Tactical minimap: the whole isometric world from its containers, entity dots, selection rings. Theme from CSS variables only. */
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
  const world = buildWorld(view);
  const { P } = minimapGeom(W, H, world.bounds);
  g.clearRect(0, 0, W, H);
  g.fillStyle = rgb(scaleRgb(water, 0.9));
  g.fillRect(0, 0, W, H);
  const poly = (r: Rect4, fill: string, stroke?: string) => {
    const pts = [P(r.x0, r.y0), P(r.x1, r.y0), P(r.x1, r.y1), P(r.x0, r.y1)];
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
  for (const i of world.islands) {
    poly(i.rect, rgb(ground));
    poly(i.shore, 'rgb(201,178,124)');
  }
  if (world.strip) poly(world.strip.rect, rgb(scaleRgb(ground, 1.4)), 'rgba(255,255,255,.6)');
  for (const vpc of world.vpcs) poly(vpc.rect, rgb(scaleRgb(ground, 1.25)), '#facc15');
  for (const s of world.subnets) poly(s.rect, s.tier === 'public' ? 'rgba(235,225,170,.45)' : 'rgba(40,90,60,.45)');
  const scene = buildScene(view);
  const fv = filterViewOf(view, ctx.selection);
  const sel = new Set(ctx.selection);
  const arranged = layoutStore.get(scene.account);
  for (const d of scene.drawables) {
    const at = Object.hasOwn(arranged, d.id) ? arranged[d.id]! : d.tile;
    const [x, y] = P(at.x, at.y);
    const r = d.spec.rep === 'plate' ? 2.2 : 3;
    const vis = fv.decide(d.id).visibility;
    g.globalAlpha = vis === 'ghost' ? 0.2 : vis === 'context' ? 0.55 : 1;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = FAMILIES[d.spec.family]?.color ?? '#94a3b8';
    g.fill();
    g.strokeStyle = '#000';
    g.lineWidth = 0.8;
    g.stroke();
    g.globalAlpha = 1;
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
