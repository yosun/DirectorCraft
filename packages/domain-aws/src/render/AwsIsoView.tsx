import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { SurfaceRendererProps } from '@directorcraft/surface';
import { ID } from '../ids';
import { SHORE as SHORE_TILES, SUBNET_RECTS } from '../layout';
import { selectFleet } from '../state';
import { PING_MS, PULSE_MS, SPAWN_MS } from './anim';
import { BODY_BOX, RING, SERVICE_NAME, drawBody, groundLabel, measureLabel } from './art';
import { ZOOM_STEP, applyView, centerOn, mapView, panBy, zoomAt } from './camera';
import { minimapGeom, renderMinimap } from './minimap';
import { createEngine, makeContract, place, syncAnim, type Engine, type Placed } from './engine';
import { BODY_K, fitCamera, project, type Pt } from './iso';
import { screenToTile, tileHeight } from './map';
import { buildScene, kindOf, type Scene } from './scene';
import { drawTerrain, type TerrainTokens } from './terrain';

interface Tokens extends TerrainTokens {
  select: string;
  target: string;
  ok: string;
  bad: string;
  warn: string;
  accent: string;
  text: string;
}

const EDGE_STYLE: Record<string, { color: string; dash: number[]; w: number }> = {
  'alias-of': { color: '#c9a8ff', dash: [], w: 2 },
  'has-listener': { color: '#c9a8ff', dash: [2, 3], w: 1.5 },
  'forwards-to': { color: '#c9a8ff', dash: [], w: 2 },
  'routes-to': { color: '#ffd166', dash: [], w: 1.6 },
  queries: { color: '#7aa2ff', dash: [5, 3], w: 1.4 },
  'launched-from': { color: '#ffb066', dash: [4, 4], w: 1.5 },
  'member-of': { color: '#ff9f43', dash: [2, 5], w: 1.2 },
  in: { color: '#86efac', dash: [7, 4], w: 1.6 },
};

/** Theme comes only from CSS variables (INV-015). Fallbacks are used only when a variable is absent. */
function readTokens(el: Element): Tokens {
  const cs = getComputedStyle(el);
  const v = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
  return {
    bg: v('--dc-world-bg', '#14283a'),
    ground: v('--dc-world-ground', '#3a5434'),
    grid: v('--dc-world-grid', '#2a3a2a'),
    select: v('--dc-select', '#7CFC00'),
    target: v('--dc-target', '#ff5a36'),
    ok: v('--dc-ok', '#3ddc84'),
    bad: v('--dc-bad', '#ff4d4d'),
    warn: v('--dc-warn', '#ffb020'),
    accent: v('--dc-accent', '#ffd166'),
    text: v('--dc-text', '#f2efe6'),
  };
}
const tokenColor = (t: Tokens, name: string): string => ({ '--dc-ok': t.ok, '--dc-accent': t.accent, '--dc-bad': t.bad, '--dc-target': t.target } as Record<string, string>)[name] ?? t.accent;

/** Archetype ids reach the renderer as "aws/rds-instance"; the art and placement hints key on the bare id. */
const bareId = (archetypeId: string) => archetypeId.split('/').pop() ?? archetypeId;
const isRds = (archetypeId: string) => bareId(archetypeId) === 'rds-instance';

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
}

function drawTileDiamond(ctx: CanvasRenderingContext2D, cam: Engine['cam'], tx: number, ty: number, w: number, fill: string, stroke: string) {
  const z = tileHeight(tx, ty);
  const pts = [project(cam, tx - w / 2, ty - w / 2, z), project(cam, tx + w / 2, ty - w / 2, z), project(cam, tx + w / 2, ty + w / 2, z), project(cam, tx - w / 2, ty + w / 2, z)];
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.stroke();
}

interface EdgeLabel {
  type: string;
  color: string;
  p0: Pt;
  c: Pt;
  p1: Pt;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function drawEdges(ctx: CanvasRenderingContext2D, eng: Engine, scene: Scene, placed: Map<string, Placed>, hot: Set<string>, sel: Set<string>, now: number): EdgeLabel[] {
  const s = eng.cam.scale;
  const present = new Set<string>();
  const labels: EdgeLabel[] = [];
  const labelled = new Set<string>();
  for (const e of scene.edges) {
    const a = placed.get(e.from);
    const b = placed.get(e.to);
    if (!a || !b) continue;
    const st = EDGE_STYLE[e.type] ?? { color: '#cbd5e1', dash: [3, 3], w: 1.2 };
    present.add(e.type);
    const lit = hot.has(e.from) || hot.has(e.to);
    const x0 = a.anchor.x;
    const y0 = a.anchor.y - 12 * s;
    const x1 = b.anchor.x;
    const y1 = b.anchor.y - 12 * s;
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2 - Math.min(40, Math.hypot(x1 - x0, y1 - y0) * 0.12) * s;
    ctx.save();
    ctx.globalAlpha = lit ? 0.95 : e.type === 'member-of' ? 0.22 : 0.42;
    ctx.strokeStyle = st.color;
    ctx.lineWidth = (lit ? st.w + 1 : st.w) * Math.max(0.8, s);
    ctx.setLineDash(st.dash.map((d) => d * s));
    ctx.lineDashOffset = e.type === 'routes-to' || e.type === 'queries' ? -(now / 60) : 0;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();
    ctx.setLineDash([]);
    const ang = Math.atan2(y1 - my, x1 - mx);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - 8 * s * Math.cos(ang - 0.45), y1 - 8 * s * Math.sin(ang - 0.45));
    ctx.lineTo(x1 - 8 * s * Math.cos(ang + 0.45), y1 - 8 * s * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fillStyle = st.color;
    ctx.fill();
    // one label per relationship type, only for edges of a SELECTED entity; drawn later by drawEdgeLabels so it can avoid name plates
    if ((sel.has(e.from) || sel.has(e.to)) && !labelled.has(e.type)) {
      labelled.add(e.type);
      labels.push({ type: e.type, color: st.color, p0: { x: x0, y: y0 }, c: { x: mx, y: my }, p1: { x: x1, y: y1 } });
    }
    ctx.restore();
  }
  // legend (bottom-left of the battlefield): which typed relationships are drawn
  if (present.size) {
    ctx.save();
    const types = [...present];
    const lh = 14;
    const pad = 8;
    const w = 150;
    const h = types.length * lh + pad * 2 + 12;
    const x = 10;
    const y = eng.cam.h - h - 10;
    ctx.fillStyle = 'rgba(8,14,20,.62)';
    ctx.strokeStyle = 'rgba(255,255,255,.18)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.font = 'bold 9px Verdana, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#9fb3c8';
    ctx.fillText('TYPED EDGES', x + pad, y + pad + 3);
    types.forEach((t, i) => {
      const st = EDGE_STYLE[t] ?? { color: '#cbd5e1', dash: [3, 3], w: 1.2 };
      const yy = y + pad + 15 + i * lh;
      ctx.strokeStyle = st.color;
      ctx.lineWidth = 2;
      ctx.setLineDash(st.dash);
      ctx.beginPath();
      ctx.moveTo(x + pad, yy);
      ctx.lineTo(x + pad + 26, yy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(t, x + pad + 34, yy);
    });
    ctx.restore();
  }
  return labels;
}

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Small plates on the selected entity's edges, slid along the curve to the spot that covers the least name plate, body or earlier label. */
function drawEdgeLabels(ctx: CanvasRenderingContext2D, eng: Engine, labels: EdgeLabel[], plates: Box[], bodies: Box[]) {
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

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > max && cur) {
      out.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

function drawFrame(ctx: CanvasRenderingContext2D, eng: Engine, terrain: HTMLCanvasElement, terrainCam: Engine['cam'], dpr: number, scene: Scene, tok: Tokens, p: SurfaceRendererProps, mouse: { x: number; y: number } | null) {
  const now = eng.now();
  const cam = eng.cam;
  const s = cam.scale;
  syncAnim(eng, scene, now);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (terrainCam === eng.cam || (terrainCam.scale === cam.scale && terrainCam.ox === cam.ox && terrainCam.oy === cam.oy)) ctx.drawImage(terrain, 0, 0);
  else {
    // camera moved since the terrain was painted: water first, then the old terrain mapped onto the new camera
    const k = cam.scale / terrainCam.scale;
    ctx.fillStyle = tok.bg;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(terrain, 0, 0, terrain.width, terrain.height, (cam.ox - terrainCam.ox * k) * dpr, (cam.oy - terrainCam.oy * k) * dpr, terrain.width * k, terrain.height * k);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const placed = scene.drawables.map((d) => place(eng, d, now)).sort((a, b) => a.depth - b.depth);
  const byId = new Map(placed.map((q) => [q.d.id, q] as const));
  const sel = new Set(p.selection);
  const hot = new Set<string>([...sel, ...(p.hover ? [p.hover] : [])]);

  // placement zone hint: the legal ground glows while a resource is being placed (shore for S3, private subnets for RDS)
  if (p.placement) {
    const pulse = 0.5 + 0.5 * Math.sin(now / 260);
    const rects = isRds(p.placement.archetypeId) ? Object.entries(SUBNET_RECTS).filter(([id]) => id.endsWith('private')).map(([, r]) => r) : [SHORE_TILES];
    ctx.save();
    for (const R of rects) {
      const corners = [project(cam, R.x, R.y, tileHeight(R.x + 0.1, R.y + 0.1)), project(cam, R.x + R.w, R.y, tileHeight(R.x + 0.1, R.y + 0.1)), project(cam, R.x + R.w, R.y + R.h, tileHeight(R.x + 0.1, R.y + 0.1)), project(cam, R.x, R.y + R.h, tileHeight(R.x + 0.1, R.y + 0.1))];
      ctx.beginPath();
      corners.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
      ctx.fillStyle = tok.ok;
      ctx.globalAlpha = 0.1 + 0.08 * pulse;
      ctx.fill();
      ctx.globalAlpha = 0.8;
      ctx.setLineDash([10, 6]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = tok.ok;
      ctx.stroke();
    }
    ctx.restore();
  }

  // command feedback on the ground: pings
  for (const pg of eng.anim.pings) {
    const t = (now - pg.start) / PING_MS;
    if (t > 1 || t < 0) continue;
    const q = project(cam, pg.tile.x, pg.tile.y, tileHeight(pg.tile.x, pg.tile.y));
    const col = pg.kind === 'bad' ? tok.bad : pg.kind === 'target' ? tok.target : tok.ok;
    ctx.save();
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = col;
    ctx.lineWidth = 3;
    ellipse(ctx, q.x, q.y, (10 + 40 * t) * s, (5 + 20 * t) * s);
    ctx.stroke();
    ellipse(ctx, q.x, q.y, (4 + 18 * t) * s, (2 + 9 * t) * s);
    ctx.stroke();
    ctx.restore();
  }

  const edgeLabels = drawEdges(ctx, eng, scene, byId, hot, sel, now);

  // rally line from the selection to the armed target under the cursor
  if (p.armed && mouse) {
    const tile = screenToTile(cam, mouse.x, mouse.y);
    const q = project(cam, tile.x, tile.y, tileHeight(tile.x, tile.y));
    ctx.save();
    ctx.strokeStyle = tok.target;
    ctx.globalAlpha = 0.6 + 0.4 * Math.sin(now / 120);
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    for (const id of p.selection) {
      const o = byId.get(id);
      if (!o) continue;
      ctx.beginPath();
      ctx.moveTo(o.anchor.x, o.anchor.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ellipse(ctx, q.x, q.y, 22 * s, 11 * s);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(q.x - 14 * s, q.y);
    ctx.lineTo(q.x + 14 * s, q.y);
    ctx.moveTo(q.x, q.y - 7 * s);
    ctx.lineTo(q.x, q.y + 7 * s);
    ctx.stroke();
    ctx.restore();
  }

  const objective = safeFleet(p);

  const sb = s * BODY_K;
  for (const q of placed) {
    const d = q.d;
    const selected = sel.has(d.id);
    const hovered = p.hover === d.id;
    const ring = RING[d.kind];
    for (const pu of eng.anim.pulses) {
      if (pu.id !== d.id) continue;
      const t = (now - pu.start) / PULSE_MS;
      if (t > 1 || t < 0) continue;
      ctx.save();
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = tokenColor(tok, pu.color);
      ctx.lineWidth = 3;
      ellipse(ctx, q.anchor.x, q.anchor.y, (ring.rx + 40 * t) * sb, (ring.ry + 20 * t) * sb);
      ctx.stroke();
      ctx.restore();
    }
    if (selected || hovered) {
      ctx.save();
      ctx.lineWidth = selected ? 2.5 : 1.5;
      ctx.strokeStyle = selected ? tok.select : tok.accent;
      ctx.shadowColor = selected ? tok.select : tok.accent;
      ctx.shadowBlur = selected ? 8 : 4;
      ellipse(ctx, q.anchor.x, q.anchor.y, ring.rx * sb, ring.ry * sb);
      ctx.stroke();
      if (selected) {
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = tok.select;
        ctx.fill();
        ctx.globalAlpha = 1;
        for (const a of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
          ctx.beginPath();
          ctx.ellipse(q.anchor.x, q.anchor.y, (ring.rx + 5) * sb, (ring.ry + 2.5) * sb, 0, a - 0.22, a + 0.22);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    drawBody(ctx, d.kind, q.anchor, sb, { t: now, health: d.health, alpha: 1, deploy: q.deploying ? Math.min(1, q.progress / 0.18) : 1, label: d.label });
    if (q.deploying) {
      ctx.save();
      ctx.globalAlpha = 0.5 * (1 - q.progress);
      ctx.fillStyle = tok.ok;
      ellipse(ctx, q.anchor.x, q.anchor.y, 26 * sb, 12 * sb);
      ctx.fill();
      ctx.restore();
    }
    if (d.kind === 'ec2') {
      const w = 34 * sb;
      const x = q.anchor.x - w / 2;
      const y = q.anchor.y + BODY_BOX.ec2.t * sb - 6 * sb;
      ctx.fillStyle = 'rgba(0,0,0,.7)';
      ctx.fillRect(x - 1, y - 1, w + 2, 6 * sb + 2);
      const frac = d.health === 'healthy' ? 1 : d.health === 'warming' ? 0.45 : d.health === 'unhealthy' ? 0.2 : 0.3;
      ctx.fillStyle = d.health === 'healthy' ? tok.ok : d.health === 'unhealthy' ? tok.bad : tok.warn;
      ctx.fillRect(x, y, w * frac, 6 * sb);
    }
    if (d.id === ID.asg && objective?.objectiveActive) {
      // in-world objective banner over the barracks, derived from observed state (never scripted)
      const bx = q.anchor.x;
      const by = q.anchor.y + BODY_BOX.asg.t * sb - 20 * sb;
      ctx.save();
      ctx.font = `bold ${Math.max(11, 13 * sb)}px "Trebuchet MS", Verdana, sans-serif`;
      const tw = ctx.measureText(objective.objective).width;
      ctx.fillStyle = 'rgba(10,16,22,.78)';
      ctx.strokeStyle = objective.converged ? tok.ok : tok.warn;
      ctx.lineWidth = 2;
      ctx.fillRect(bx - tw / 2 - 8, by - 12, tw + 16, 22);
      ctx.strokeRect(bx - tw / 2 - 8, by - 12, tw + 16, 22);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = objective.converged ? tok.ok : '#fff';
      ctx.fillText(objective.objective, bx, by);
      ctx.restore();
    }
  }

  // name plates last, so no body hides a label. Plates are laid out first: a plate that would cover an earlier one slides down.
  const plates: Box[] = [];
  const blocks = placed
    .map((q) => {
      const [main, sub] = splitLabel(q.d.label);
      const m = measureLabel(ctx, main, s);
      const sm = sub ? measureLabel(ctx, sub, s * 0.85) : { w: 0, h: 0 };
      return { q, main, sub, w: Math.max(m.w, sm.w), h: m.h + (sub ? 13 * s : 0), x: q.anchor.x, y: q.anchor.y + (BODY_BOX[q.d.kind].b - 8) * sb };
    })
    .sort((a, b) => a.y - b.y);
  const placedBlocks: Box[] = [];
  for (const b of blocks) {
    let y = b.y;
    for (let tries = 0; tries < 6; tries++) {
      const box = { x: b.x - b.w / 2 - 2, y, w: b.w + 4, h: b.h };
      const hit = placedBlocks.find((o) => overlap(box, o) > 0);
      if (!hit) break;
      y = hit.y + hit.h + 1;
    }
    placedBlocks.push({ x: b.x - b.w / 2 - 2, y, w: b.w + 4, h: b.h });
    const col = sel.has(b.q.d.id) ? tok.select : '#f1f5f9';
    plates.push(groundLabel(ctx, b.main, b.x, y, s, col));
    if (b.sub) plates.push(groundLabel(ctx, b.sub, b.x, y + 13 * s, s * 0.85, '#aebdcc'));
  }
  drawEdgeLabels(ctx, eng, edgeLabels, plates, placed.map((q) => q.rect));

  // floating text over new deployments
  for (const [id, sp] of eng.anim.spawn) {
    const t = (now - sp.start) / (SPAWN_MS + 600);
    const q = byId.get(id);
    if (!q || t > 1 || t < 0) continue;
    const y = q.anchor.y + (BODY_BOX[q.d.kind].t - 16 - 30 * t) * sb;
    const text = q.d.kind === 'ec2' ? '+1 EC2 deployed' : `+ ${SERVICE_NAME[q.d.kind]}`;
    ctx.save();
    ctx.globalAlpha = 1 - t;
    ctx.font = `bold ${Math.max(11, 13 * s)}px "Trebuchet MS", Verdana, sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,.8)';
    ctx.strokeText(text, q.anchor.x, y);
    ctx.fillStyle = tok.ok;
    ctx.fillText(text, q.anchor.x, y);
    ctx.restore();
  }

  // placement ghost
  if (p.placement?.point) {
    const tile = screenToTile(cam, p.placement.point.x, p.placement.point.y);
    const ok = p.placement.preview?.valid !== false;
    const col = ok ? tok.ok : tok.bad;
    drawTileDiamond(ctx, cam, Math.floor(tile.x) + 0.5, Math.floor(tile.y) + 0.5, 1.6, ok ? 'rgba(61,220,132,.30)' : 'rgba(255,77,77,.32)', col);
    const q = project(cam, tile.x, tile.y, tileHeight(tile.x, tile.y));
    ctx.save();
    ctx.globalAlpha = 0.6;
    drawBody(ctx, kindOf(bareId(p.placement.archetypeId)), q, sb, { t: now, health: 'unknown', alpha: 1, deploy: 1, label: '' });
    ctx.restore();
    const reason = p.placement.preview && !p.placement.preview.valid ? p.placement.preview.reason : isRds(p.placement.archetypeId) ? 'Valid: private subnet' : 'Valid: regional services shore';
    ctx.save();
    ctx.font = 'bold 11px Verdana, sans-serif';
    const lines = wrap(ctx, reason, 260);
    const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14;
    const bh = lines.length * 14 + 10;
    const bx = Math.min(cam.w - bw - 6, Math.max(6, q.x + 18));
    const by = Math.max(6, q.y - bh - 40 * s);
    ctx.fillStyle = 'rgba(8,12,18,.88)';
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.fillStyle = ok ? '#d9ffe8' : '#ffd6d6';
    ctx.textBaseline = 'top';
    lines.forEach((l, i) => ctx.fillText(l, bx + 7, by + 6 + i * 14));
    ctx.restore();
  }
}

/** "Gate (ALB)" -> ["Gate", "ALB"]: keeps name plates short so neighbouring bodies do not collide. */
function splitLabel(label: string): [string, string] {
  const m = /^(.*?)\s*\((.*)\)\s*$/.exec(label);
  return m ? [m[1]!, m[2]!] : [label, ''];
}

function safeFleet(p: SurfaceRendererProps) {
  try {
    return selectFleet(p.view);
  } catch {
    return null;
  }
}

/** The isometric AWS battlefield. Read-only over `view`; feedback is state-derived or pointer-derived, never authored. */
export function AwsIsoView(p: SurfaceRendererProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const eng = useMemo(() => createEngine(), []);
  const latest = useRef(p);
  latest.current = p;
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const terrain = useRef<{ canvas: HTMLCanvasElement; key: string; cam: Engine['cam'] } | null>(null);
  const camMoved = useRef({ sig: '', at: 0 });
  const tokens = useRef<Tokens | null>(null);

  const [, bump] = useState(0);
  useEffect(() => mapView.subscribe(() => bump((n) => n + 1)), []);
  const base = fitCamera(p.size.w, p.size.h);
  eng.cam = applyView(base, mapView.get());
  mapView.publish(base, eng.cam);
  useEffect(() => () => mapView.unpublish(), []);
  const scene = buildScene(p.view);

  useEffect(() => {
    p.bindContract(makeContract(eng));
    return () => p.bindContract(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eng]);

  // pointer feedback: cursor position (rally line) and right-click / armed-click pings. Listeners never stop propagation.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const local = (ev: PointerEvent) => {
      const r = root.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top, inside: ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom };
    };
    const onMove = (ev: PointerEvent) => {
      const l = local(ev);
      mouse.current = l.inside ? { x: l.x, y: l.y } : null;
    };
    let panning: { x: number; y: number } | null = null;
    const onDown = (ev: PointerEvent) => {
      const l = local(ev);
      if (!l.inside || (ev.target as Element | null)?.closest?.('[data-aws-map-controls]')) return;
      if (ev.button === 1) {
        // middle button drags the map
        ev.preventDefault();
        panning = { x: ev.clientX, y: ev.clientY };
        return;
      }
      const armed = latest.current.armed;
      if (ev.button === 2 || (ev.button === 0 && armed)) {
        eng.anim.pings.push({ start: eng.now(), tile: screenToTile(eng.cam, l.x, l.y), kind: armed ? 'target' : 'move' });
      }
    };
    const onPanMove = (ev: PointerEvent) => {
      if (!panning) return;
      mapView.commit(panBy(mapView.get(), ev.clientX - panning.x, ev.clientY - panning.y));
      panning = { x: ev.clientX, y: ev.clientY };
    };
    const onUp = () => {
      panning = null;
    };
    const onWheel = (ev: WheelEvent) => {
      const b = mapView.base();
      if (!b) return;
      ev.preventDefault();
      const l = root.getBoundingClientRect();
      mapView.commit(zoomAt(b, mapView.get(), Math.exp(-ev.deltaY * 0.0015), ev.clientX - l.left, ev.clientY - l.top));
    };
    const noAutoscroll = (ev: MouseEvent) => {
      if (ev.button === 1) ev.preventDefault();
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointermove', onPanMove, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('mousedown', noAutoscroll);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointermove', onPanMove, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('mousedown', noAutoscroll);
    };
  }, [eng]);

  // draw loop (the timer lives here, never at import)
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let alive = true;
    const frame = () => {
      if (!alive) return;
      const cur = latest.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.floor(cur.size.w));
      const h = Math.max(1, Math.floor(cur.size.h));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const key = `${w}x${h}@${dpr}:${cur.themeId}`;
      const sig = `${eng.cam.scale.toFixed(4)},${eng.cam.ox.toFixed(1)},${eng.cam.oy.toFixed(1)}`;
      const t = performance.now();
      if (camMoved.current.sig !== sig) camMoved.current = { sig, at: t };
      const stale = terrain.current && terrain.current.key === key && tokens.current ? sig !== `${terrain.current.cam.scale.toFixed(4)},${terrain.current.cam.ox.toFixed(1)},${terrain.current.cam.oy.toFixed(1)}` : true;
      // While the camera is moving, the last terrain is drawn shifted and scaled (cheap); it is repainted exactly once the camera rests.
      const moving = t - camMoved.current.at < 140;
      if (!terrain.current || terrain.current.key !== key || !tokens.current || (stale && !moving)) {
        const tk = readTokens(root);
        tokens.current = tk;
        const tc = document.createElement('canvas');
        tc.width = canvas.width;
        tc.height = canvas.height;
        drawTerrain(tc.getContext('2d')!, eng.cam, tk, dpr);
        terrain.current = { canvas: tc, key, cam: eng.cam };
      }
      drawFrame(ctx, eng, terrain.current.canvas, terrain.current.cam, dpr, buildScene(cur.view), tokens.current, cur, mouse.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [eng]);

  // The minimap belongs to the surface. Redraw it when the camera moves (it shows the visible frame) and let a click or drag on it jump the camera.
  const minimapCanvas = () => p.minimapCanvas?.() ?? null;
  const camKey = `${eng.cam.scale.toFixed(4)},${eng.cam.ox.toFixed(1)},${eng.cam.oy.toFixed(1)}`;
  useEffect(() => {
    const c = minimapCanvas();
    if (c) renderMinimap(c, p.view, { selection: p.selection, themeId: p.themeId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camKey, p.view, p.selection, p.themeId]);
  useEffect(() => {
    const c = minimapCanvas();
    if (!c) return;
    const jump = (ev: PointerEvent) => {
      const b = mapView.base();
      if (!b) return;
      const r = c.getBoundingClientRect();
      const g = minimapGeom(c.width, c.height);
      const t = g.tileAt(((ev.clientX - r.left) / r.width) * c.width, ((ev.clientY - r.top) / r.height) * c.height);
      mapView.commit(centerOn(b, mapView.get(), t.x, t.y));
    };
    const down = (ev: PointerEvent) => {
      if (ev.button === 0) jump(ev);
    };
    const move = (ev: PointerEvent) => {
      if (ev.buttons & 1) jump(ev);
    };
    // Keyboard: the minimap is a tab stop and the arrow keys move the view like the Pan buttons (X8).
    const key = (ev: KeyboardEvent) => {
      const step = Math.max(40, Math.min(eng.cam.w, eng.cam.h) * 0.2);
      const by: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      const d = by[ev.key];
      if (!d || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      ev.preventDefault();
      mapView.commit(panBy(mapView.get(), d[0], d[1]));
    };
    const was = { role: c.getAttribute('role'), label: c.getAttribute('aria-label'), tab: c.getAttribute('tabindex') };
    c.setAttribute('role', 'application');
    c.setAttribute('aria-label', 'Minimap of the whole map. Click to jump there, or use the arrow keys to move the view.');
    c.tabIndex = 0;
    c.style.cursor = 'pointer';
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('keydown', key);
    return () => {
      c.removeEventListener('pointerdown', down);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('keydown', key);
      for (const [k, v] of [['role', was.role], ['aria-label', was.label], ['tabindex', was.tab]] as const) v === null ? c.removeAttribute(k) : c.setAttribute(k, v);
    };
  }, []);

  const objective = safeFleet(p);
  const sel = new Set(p.selection);
  const stepPx = Math.max(40, Math.min(eng.cam.w, eng.cam.h) * 0.2);
  const zoomed = mapView.get().zoom;
  const ctl = (label: string, onClick: () => void, extra: CSSProperties = {}, disabled = false) => (
    <button type="button" className="dc-btn" aria-label={label} title={label} disabled={disabled} onClick={onClick} style={{ minWidth: 28, padding: '2px 6px', ...extra }}>
      {{ 'Zoom in': '+', 'Zoom out': '\u2212', 'Reset view': 'Reset view', 'Pan left': '\u25C0', 'Pan right': '\u25B6', 'Pan up': '\u25B2', 'Pan down': '\u25BC' }[label]}
    </button>
  );
  const at = () => ({ x: eng.cam.w / 2, y: eng.cam.h / 2 });

  return (
    <div
      ref={rootRef}
      data-testid="aws-battlefield"
      data-renderer="aws-iso"
      data-entity-count={scene.drawables.length}
      data-selected-ids={p.selection.join(',')}
      data-armed={p.armed ? p.armed.capability : ''}
      data-placing={p.placement ? p.placement.archetypeId : ''}
      data-placement-valid={p.placement?.preview ? String(p.placement.preview.valid) : ''}
      data-objective={objective?.objectiveActive ? objective.objective : ''}
      data-art-status="placeholder"
      data-cam={`${eng.cam.scale.toFixed(4)},${eng.cam.ox.toFixed(2)},${eng.cam.oy.toFixed(2)}`}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', userSelect: 'none' }}
    >
      <canvas ref={canvasRef} data-testid="aws-canvas" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />
      <div
        data-aws-map-controls=""
        data-testid="aws-map-controls"
        data-zoom={zoomed.toFixed(2)}
        role="group"
        aria-label="Map view"
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
        style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 3, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60%' }}
      >
        {ctl('Pan left', () => mapView.commit(panBy(mapView.get(), stepPx, 0)))}
        {ctl('Pan up', () => mapView.commit(panBy(mapView.get(), 0, stepPx)))}
        {ctl('Pan down', () => mapView.commit(panBy(mapView.get(), 0, -stepPx)))}
        {ctl('Pan right', () => mapView.commit(panBy(mapView.get(), -stepPx, 0)))}
        {ctl('Zoom out', () => mapView.commit(zoomAt(mapView.base() ?? eng.cam, mapView.get(), 1 / ZOOM_STEP, at().x, at().y)), {}, zoomed <= 1)}
        {ctl('Zoom in', () => mapView.commit(zoomAt(mapView.base() ?? eng.cam, mapView.get(), ZOOM_STEP, at().x, at().y)))}
        {ctl('Reset view', () => mapView.reset())}
      </div>
      {p.placement && (
        <div
          role="status"
          data-testid="aws-placement-status"
          style={{ position: 'absolute', left: 6, bottom: 6, maxWidth: '55%', padding: '3px 8px', background: 'rgba(8,12,18,.88)', border: `1px solid ${p.placement.preview?.valid === false ? 'var(--dc-bad)' : 'var(--dc-ok)'}`, color: 'var(--dc-text)', fontSize: 12, pointerEvents: 'none' }}
        >
          {!p.placement.preview ? 'Move over the map to see where it can go.' : p.placement.preview.valid ? (isRds(p.placement.archetypeId) ? 'Valid: private subnet' : 'Valid: regional services shore') : p.placement.preview.reason}
        </div>
      )}
      {/* Layout markers for tests and assistive tech: where the in-world bodies stand. Never the proof of a count. */}
      {scene.drawables.map((d) => {
        const q = place(eng, d, Number.POSITIVE_INFINITY);
        return (
          <div
            key={d.id}
            data-testid={`aws-body-${d.id}`}
            data-entity-id={d.id}
            data-kind={d.kind}
            data-archetype={d.archetype}
            data-selected={sel.has(d.id) ? 'true' : 'false'}
            data-health={d.health}
            data-anchor-x={Math.round(q.anchor.x)}
            data-anchor-y={Math.round(q.anchor.y)}
            role="img"
            aria-label={`${SERVICE_NAME[d.kind]}: ${d.label}`}
            style={{ position: 'absolute', left: q.rect.x, top: q.rect.y, width: q.rect.w, height: q.rect.h, pointerEvents: 'none' }}
          />
        );
      })}
    </div>
  );
}
