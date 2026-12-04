import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { SurfaceRendererProps } from '@directorcraft/surface';
import { ID } from '../ids';
import { selectFleet } from '../state';
import type { FilterDecision, Visibility } from '../world/contract';
import { PING_MS, PULSE_MS, SPAWN_MS, ease } from './anim';
import { assetFor } from './assets';
import { bodyMetrics, drawBody, groundLabel, measureLabel } from './art';
import { ZOOM_STEP, applyView, centerOn, mapView, panBy, viewFor, zoomAt } from './camera';
import { createEngine, makeContract, place, restTile, syncAnim, type Engine, type Placed } from './engine';
import { filterViewOf, registerFlyTo } from './filterBridge';
import { BODY_K, fitCamera, project, type Rect4 } from './iso';
import { layoutStore } from './layoutStore';
import { screenToTile } from './map';
import { minimapGeom, minimapBounds, renderMinimap } from './minimap';
import { renderOptions } from './options';
import { drawBoundaries, drawEdgeLabels, drawEdges, drawLegend, type Box } from './overlays';
import { assetPack } from './pack';
import { buildScene, type Drawable, type Scene } from './scene';
import { drawIndustrialMark, spritesLoaded } from './sprites';
import { drawTerrain, terrainSpritesLoaded } from './terrain';
import { readTokens, tokenColor, type Tokens } from './tokens';
import { arrangeStore, layerStore, reducedMotion, type LayerState } from './viewStores';
import { buildWorld, cfnTypeOf, clampInto, containerRectFor, type WorldGeo } from './world';

/** Archetype ids reach the renderer as "aws/rds-instance"; the art and placement hints key on the bare id. */
const bareId = (archetypeId: string) => archetypeId.split('/').pop() ?? archetypeId;

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
}

function drawTileDiamond(ctx: CanvasRenderingContext2D, cam: Engine['cam'], world: WorldGeo, tx: number, ty: number, w: number, fill: string, stroke: string) {
  const z = world.heightAt(tx, ty);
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

/** Cost of the frames drawn so far (JavaScript time spent recording the canvas commands). */
export const renderStats = { frames: 0, ms: 0, max: 0 };

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Where a resource of this archetype may be placed, as ground rectangles (the legal ground glows while placing). */
function placementZones(world: WorldGeo, archetypeId: string): { rects: Rect4[]; hint: string } {
  const spec = assetFor(cfnTypeOf(bareId(archetypeId), undefined));
  const cfn = spec.cfnType;
  if (spec.scope === 'subnet') return { rects: world.subnets.filter((s) => s.tier === 'private' || !/DBInstance|Instance/.test(cfn)).map((s) => s.rect), hint: 'Valid: private subnet' };
  if (spec.scope === 'vpc') return { rects: world.vpcs.map((v) => v.rect), hint: 'Valid: inside a VPC' };
  if (spec.scope === 'global') return { rects: world.strip ? [world.strip.rect] : [], hint: 'Valid: global services strip' };
  return { rects: world.islands.map((i) => i.shore), hint: 'Valid: regional services shore' };
}

const sweep = (t: number): number => {
  const p = (t / 1700) % 2;
  return 0.3 + 0.6 * (p < 1 ? p : 2 - p);
};

interface DrawExtras {
  readonly layers: LayerState;
  readonly fv: ReturnType<typeof filterViewOf>;
  readonly motion: boolean;
  /** Container the dragged body is confined to, while a drag is running. */
  readonly arrangeRect: Rect4 | null;
  readonly arranging: boolean;
}

type Glyph = 'warning' | 'failed' | 'agent' | 'pinned' | 'critical';

function drawGlyph(ctx: CanvasRenderingContext2D, kind: Glyph, x: number, y: number, k: number, tok: Tokens, agent: string | undefined) {
  ctx.save();
  ctx.lineWidth = Math.max(1, 1.4 * k);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${Math.round(9 * k)}px Verdana, sans-serif`;
  const tri = (fill: string) => {
    ctx.beginPath();
    ctx.moveTo(x, y - 7 * k);
    ctx.lineTo(x + 7 * k, y + 6 * k);
    ctx.lineTo(x - 7 * k, y + 6 * k);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = tok.bg;
    ctx.stroke();
    ctx.fillStyle = tok.bg;
    ctx.fillText('!', x, y + 2 * k);
  };
  if (kind === 'warning') tri(tok.warn);
  else if (kind === 'critical') tri(tok.bad);
  else if (kind === 'failed') {
    ellipse(ctx, x, y, 7 * k, 7 * k);
    ctx.fillStyle = tok.bad;
    ctx.fill();
    ctx.strokeStyle = tok.text;
    ctx.beginPath();
    ctx.moveTo(x - 3 * k, y - 3 * k);
    ctx.lineTo(x + 3 * k, y + 3 * k);
    ctx.moveTo(x + 3 * k, y - 3 * k);
    ctx.lineTo(x - 3 * k, y + 3 * k);
    ctx.stroke();
  } else if (kind === 'agent') {
    ctx.beginPath();
    ctx.roundRect(x - 7 * k, y - 6 * k, 14 * k, 12 * k, 3 * k);
    ctx.fillStyle = tok.accent;
    ctx.fill();
    ctx.fillStyle = tok.bg;
    ctx.fillText((agent ?? 'A').slice(0, 1).toUpperCase(), x, y + 0.5 * k);
  } else {
    // pin: a head and a needle
    ellipse(ctx, x, y - 2 * k, 4 * k, 4 * k);
    ctx.fillStyle = tok.select;
    ctx.fill();
    ctx.strokeStyle = tok.select;
    ctx.beginPath();
    ctx.moveTo(x, y + 2 * k);
    ctx.lineTo(x, y + 8 * k);
    ctx.stroke();
  }
  ctx.restore();
}

function glyphsOf(d: Drawable, dec: FilterDecision | undefined): Glyph[] {
  const out: Glyph[] = [];
  if (d.failed) out.push('failed');
  if (d.warning) out.push('warning');
  if (d.health === 'critical' || d.health === 'unhealthy') out.push('critical');
  if (d.agent) out.push('agent');
  if (dec?.pinnedBy.includes('pinned')) out.push('pinned');
  return out;
}

const FADE: Record<Visibility, number> = { match: 1, context: 0.55, ghost: 0.16 };

function drawFrame(ctx: CanvasRenderingContext2D, eng: Engine, terrain: HTMLCanvasElement, terrainCam: Engine['cam'], dpr: number, scene: Scene, tok: Tokens, p: SurfaceRendererProps, mouse: { x: number; y: number } | null, ex: DrawExtras) {
  const now = eng.now();
  const clock = ex.motion ? now : 0;
  const cam = eng.cam;
  const world = eng.world;
  const s = cam.scale;
  syncAnim(eng, scene, now, ex.motion);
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
  const decisions = new Map<string, FilterDecision>();
  const decide = (id: string): FilterDecision => {
    let d = decisions.get(id);
    if (!d) decisions.set(id, (d = ex.fv.decide(id)));
    return d;
  };
  const vis = (id: string): Visibility => decide(id).visibility;
  const oc = { eng, scene, placed: byId, tok, layers: ex.layers, vis, hot, sel, now, motion: ex.motion };

  // placement zone hint: the legal ground glows while a resource is being placed (shore for S3, private subnets for RDS)
  if (p.placement) {
    const pulse = 0.5 + 0.5 * Math.sin(clock / 260);
    ctx.save();
    for (const R of placementZones(world, p.placement.archetypeId).rects) {
      const z = world.heightAt(R.x0 + 0.1, R.y0 + 0.1);
      const corners = [project(cam, R.x0, R.y0, z), project(cam, R.x1, R.y0, z), project(cam, R.x1, R.y1, z), project(cam, R.x0, R.y1, z)];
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

  // arranging: the container the dragged body is confined to
  if (ex.arrangeRect) {
    const R = ex.arrangeRect;
    const z = world.heightAt(R.x0 + 0.1, R.y0 + 0.1);
    ctx.save();
    ctx.beginPath();
    [project(cam, R.x0, R.y0, z), project(cam, R.x1, R.y0, z), project(cam, R.x1, R.y1, z), project(cam, R.x0, R.y1, z)].forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.setLineDash([8, 5]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = tok.accent;
    ctx.stroke();
    ctx.restore();
  }

  // command feedback on the ground: pings
  for (const pg of eng.anim.pings) {
    const t = (now - pg.start) / PING_MS;
    if (t > 1 || t < 0) continue;
    const q = project(cam, pg.tile.x, pg.tile.y, world.heightAt(pg.tile.x, pg.tile.y));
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

  const edgeLabels = drawEdges(ctx, oc);
  drawLegend(ctx, oc);

  // rally line from the selection to the armed target under the cursor
  if (p.armed && mouse) {
    const tile = screenToTile(cam, world, mouse.x, mouse.y);
    const q = project(cam, tile.x, tile.y, world.heightAt(tile.x, tile.y));
    ctx.save();
    ctx.strokeStyle = tok.target;
    ctx.globalAlpha = 0.6 + 0.4 * Math.sin(clock / 120);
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

  drawBoundaries(ctx, oc);

  const sb = s * BODY_K;
  const onScreen = (q: Placed) => q.rect.x + q.rect.w > -80 && q.rect.x < cam.w + 80 && q.rect.y + q.rect.h > -80 && q.rect.y < cam.h + 80;
  const visible = placed.filter(onScreen);
  for (const q of visible) {
    const d = q.d;
    const v = vis(d.id);
    const selected = sel.has(d.id);
    const hovered = p.hover === d.id;
    const { ring, box } = bodyMetrics(d.spec);
    ctx.save();
    ctx.globalAlpha = FADE[v];
    let invoked = false;
    if (v !== 'ghost') {
      for (const pu of eng.anim.pulses) {
        if (pu.id !== d.id) continue;
        const t = (now - pu.start) / PULSE_MS;
        if (t > 1 || t < 0) continue;
        if (pu.invoked) invoked = true;
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = tokenColor(tok, pu.color);
        ctx.lineWidth = 3;
        ellipse(ctx, q.anchor.x, q.anchor.y, (ring.rx + 40 * t) * sb, (ring.ry + 20 * t) * sb);
        ctx.stroke();
        ctx.restore();
      }
    }
    if ((selected || hovered) && v !== 'ghost') {
      ctx.save();
      ctx.lineWidth = selected ? 2.5 : 1.5;
      ctx.strokeStyle = selected ? tok.select : tok.accent;
      ctx.shadowColor = selected ? tok.select : tok.accent;
      ctx.shadowBlur = selected ? 8 : 4;
      ellipse(ctx, q.anchor.x, q.anchor.y, ring.rx * sb, ring.ry * sb);
      ctx.stroke();
      if (selected) {
        ctx.shadowBlur = 0;
        ctx.globalAlpha *= 0.18;
        ctx.fillStyle = tok.select;
        ctx.fill();
        ctx.globalAlpha = FADE[v];
        for (const a of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
          ctx.beginPath();
          ctx.ellipse(q.anchor.x, q.anchor.y, (ring.rx + 5) * sb, (ring.ry + 2.5) * sb, 0, a - 0.22, a + 0.22);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    const arriving = q.deploying && ex.motion;
    const look = arriving ? 'provisioning' : d.look;
    const reveal = look !== 'provisioning' ? 1 : arriving ? ease(q.progress) : ex.motion ? sweep(now) : 0.6;
    drawBody(ctx, d.spec, q.anchor, sb, { t: clock, look, reveal, alpha: 1, labels: renderOptions.labels, busy: !!d.operationId, invoked, industrialVariant: d.industrialVariant, ...(d.plateText ? { plateText: d.plateText } : {}), selected: selected ? tok.select : null, hovered: hovered && !selected ? tok.accent : null });
    ctx.restore();
    if (v === 'ghost') continue;
    ctx.save();
    ctx.globalAlpha = FADE[v];
    if (d.spec.assetId === 'ec2:instance') {
      const w = 34 * sb;
      const x = q.anchor.x - w / 2;
      const y = q.anchor.y + box.t * sb - 6 * sb;
      ctx.fillStyle = 'rgba(0,0,0,.7)';
      ctx.fillRect(x - 1, y - 1, w + 2, 6 * sb + 2);
      const bad = d.health === 'unhealthy' || d.health === 'critical';
      const frac = d.health === 'healthy' ? 1 : d.health === 'warming' ? 0.45 : d.health === 'warning' ? 0.6 : bad ? 0.2 : 0.3;
      ctx.fillStyle = d.health === 'healthy' ? tok.ok : bad ? tok.bad : tok.warn;
      ctx.fillRect(x, y, w * frac, 6 * sb);
    }
    // status glyphs above the body: failed, warning, critical, agent, pinned
    const glyphs = glyphsOf(d, decide(d.id));
    const k = Math.max(0.85, s * 1.25);
    glyphs.forEach((g, i) => drawGlyph(ctx, g, q.rect.x + q.rect.w - 8 * k - i * 16 * k, q.rect.y + 2 * k, k, tok, d.agent));
    if (d.id === ID.asg && objective?.objectiveActive && renderOptions.labels) {
      // in-world objective banner over the Auto Scaling group, derived from observed state (never scripted)
      const bx = q.anchor.x;
      const by = q.anchor.y + box.t * sb - 20 * sb;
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
      ctx.fillStyle = objective.converged ? tok.ok : tok.text;
      ctx.fillText(objective.objective, bx, by);
      ctx.restore();
    }
    ctx.restore();
  }

  const keepLabel = (d: Drawable) => sel.has(d.id) || p.hover === d.id || d.health === 'critical' || !!d.operationId;
  const industrial = assetPack.get() === 'industrial';
  const plates: Box[] = [];
  if (industrial) {
    // The nearest machines get the first slots, except for resources the operator is working with.
    const ordered = visible.slice().reverse().sort((a, b) => Number(keepLabel(b.d)) - Number(keepLabel(a.d)));
    for (const { d, anchor } of ordered) {
      const visibility = vis(d.id);
      if (!d.spec.assetId || visibility === 'ghost') continue;
      const alpha = FADE[visibility] * (d.look === 'deleting' ? 0.55 : 1);
      const mark = drawIndustrialMark(ctx, d.spec.assetId, anchor, sb, alpha, plates);
      if (mark) plates.push(mark);
    }
  }

  // Position instance names below their type plates, sliding them down when a nearby plate is in the way.
  const overview = industrial && visible.length > 36 && s < 0.8;
  const blocks = (renderOptions.labels ? visible.filter(({ d }) => vis(d.id) !== 'ghost' && (!overview || keepLabel(d))) : [])
    .map((q) => {
      const [main, sub] = splitLabel(q.d.label);
      const m = measureLabel(ctx, main, s);
      const sm = sub ? measureLabel(ctx, sub, s * 0.85) : { w: 0, h: 0 };
      return { q, main, sub, w: Math.max(m.w, sm.w), h: m.h + (sub ? 13 * s : 0), x: q.anchor.x, y: q.anchor.y + (bodyMetrics(q.d.spec).box.b - 8) * sb };
    })
    // what a person must be able to read comes first and keeps its plate: the selection, anything critical, anything being changed
    .map((b) => ({ ...b, must: keepLabel(b.q.d) }))
    .sort((a, b) => Number(b.must) - Number(a.must) || a.y - b.y);
  const placedBlocks = [...plates];
  for (const b of blocks) {
    let y = b.y;
    let hit: Box | undefined;
    for (let tries = 0; tries < 6; tries++) {
      const box = { x: b.x - b.w / 2 - 2, y, w: b.w + 4, h: b.h };
      hit = placedBlocks.find((o) => overlap(box, o) > 0);
      if (!hit) break;
      y = hit.y + hit.h + 1;
    }
    // shortcut: a plate that still collides after sliding is left out (the body keeps its accessible name and the inspector names it); zooming in makes room. Upgrade: hover plates.
    if (hit && !b.must) continue;
    placedBlocks.push({ x: b.x - b.w / 2 - 2, y, w: b.w + 4, h: b.h });
    const col = sel.has(b.q.d.id) ? tok.select : tok.text;
    ctx.save();
    ctx.globalAlpha = FADE[vis(b.q.d.id)];
    plates.push(groundLabel(ctx, b.main, b.x, y, s, col));
    if (b.sub) plates.push(groundLabel(ctx, b.sub, b.x, y + 13 * s, s * 0.85, tok.text));
    ctx.restore();
  }
  drawEdgeLabels(ctx, eng, edgeLabels, plates, visible.map((q) => q.rect));

  // floating text over new deployments
  // shortcut: a discovery lands a hundred bodies at once and their captions would pile on each other, so only a handful of new bodies get a caption.
  for (const [id, sp] of renderOptions.labels && ex.motion && eng.anim.spawn.size <= 6 ? eng.anim.spawn : []) {
    const t = (now - sp.start) / (SPAWN_MS + 600);
    const q = byId.get(id);
    if (!q || t > 1 || t < 0) continue;
    const y = q.anchor.y + (bodyMetrics(q.d.spec).box.t - 16 - 30 * t) * sb;
    const text = `+ ${q.d.spec.noun}`;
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
    const tile = screenToTile(cam, world, p.placement.point.x, p.placement.point.y);
    const ok = p.placement.preview?.valid !== false;
    const col = ok ? tok.ok : tok.bad;
    drawTileDiamond(ctx, cam, world, Math.floor(tile.x) + 0.5, Math.floor(tile.y) + 0.5, 1.6, ok ? 'rgba(61,220,132,.30)' : 'rgba(255,77,77,.32)', col);
    const q = project(cam, tile.x, tile.y, world.heightAt(tile.x, tile.y));
    ctx.save();
    ctx.globalAlpha = 0.6;
    drawBody(ctx, assetFor(cfnTypeOf(bareId(p.placement.archetypeId), undefined)), q, sb, { t: 0, look: 'operational', reveal: 1, alpha: 1, labels: false, busy: false });
    ctx.restore();
    const reason = p.placement.preview && !p.placement.preview.valid ? p.placement.preview.reason : placementZones(world, p.placement.archetypeId).hint;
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

/** "Name (ALB)" -> ["Name", "ALB"]: keeps name plates short so neighbouring bodies do not collide. */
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

interface Drag {
  readonly id: string;
  readonly startX: number;
  readonly startY: number;
  /** resting tile minus the tile under the pointer at press: the body keeps its grip. */
  readonly grab: { x: number; y: number };
  readonly rect: Rect4;
  moved: boolean;
}

/** Visibility of a body in DOM markers (tests and assistive tech). */
const markerVisibility = (fv: ReturnType<typeof filterViewOf>, id: string): Visibility => fv.decide(id).visibility;

/** The isometric AWS world. Read-only over `view`; feedback is state-derived or pointer-derived, never authored. */
export function AwsIsoView(p: SurfaceRendererProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const eng = useMemo(() => createEngine(), []);
  const contract = useMemo(() => makeContract(eng), [eng]);
  const latest = useRef(p);
  latest.current = p;
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const terrain = useRef<{ canvas: HTMLCanvasElement; key: string; cam: Engine['cam']; world: WorldGeo } | null>(null);
  const camMoved = useRef({ sig: '', at: 0 });
  const tokens = useRef<Tokens | null>(null);
  const drag = useRef<Drag | null>(null);
  const dragRect = useRef<Rect4 | null>(null);
  const fly = useRef<{ from: { px: number; py: number }; to: { px: number; py: number }; start: number } | null>(null);
  const seenIds = useRef<Set<string>>(new Set());

  const [, bump] = useState(0);
  useEffect(() => mapView.subscribe(() => bump((n) => n + 1)), []);
  const scene = buildScene(p.view);
  const world = buildWorld(p.view);
  const layout = useSyncExternalStore(layoutStore.subscribe, () => layoutStore.get(scene.account));
  const arranging = useSyncExternalStore(arrangeStore.subscribe, arrangeStore.get);
  const layers = useSyncExternalStore(layerStore.subscribe, layerStore.get);
  const pack = useSyncExternalStore(assetPack.subscribe, assetPack.get);
  const base = fitCamera(p.size.w, p.size.h, world.bounds);
  eng.world = world;
  eng.layout = layout;
  eng.selection = p.selection;
  eng.cam = applyView(base, mapView.get());
  mapView.publish(base, eng.cam);
  useEffect(() => () => mapView.unpublish(), []);
  const fv = filterViewOf(p.view, p.selection);

  useEffect(() => {
    p.bindContract(contract);
    return () => p.bindContract(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contract]);

  // an arranged position of a body that no longer exists is dropped; a body that merely has not arrived yet keeps its position
  useEffect(() => {
    const now = new Set(scene.drawables.map((d) => d.id));
    const gone = [...seenIds.current].filter((id) => !now.has(id));
    for (const id of now) seenIds.current.add(id);
    if (gone.length) {
      for (const id of gone) seenIds.current.delete(id);
      layoutStore.drop(scene.account, gone);
    }
  }, [scene]);

  // Search moves the camera: ease to centre the body, never change the zoom.
  useEffect(
    () =>
      registerFlyTo((x, y) => {
        const cur = latest.current;
        const sc = buildScene(cur.view);
        const hit = sc.drawables.find((d) => Math.abs(d.tile.x - x) < 0.05 && Math.abs(d.tile.y - y) < 0.05);
        const at = hit ? restTile(eng, hit) : { x, y };
        const b = mapView.base();
        if (!b) return;
        const v = mapView.get();
        const cam = applyView(b, centerOn(b, v, at.x, at.y, eng.world.heightAt(at.x, at.y)));
        const to = viewFor(b, v.zoom, cam.ox, cam.oy);
        if (reducedMotion()) mapView.set(to);
        else fly.current = { from: { px: v.px, py: v.py }, to: { px: to.px, py: to.py }, start: performance.now() };
      }),
    [eng],
  );

  // L toggles Arrange mode (unless a text field has the keyboard)
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key.toLowerCase() !== 'l' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const t = ev.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
      arrangeStore.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // pointer feedback: cursor position (rally line), right-click / armed-click pings, middle-button pan, and Arrange-mode dragging.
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
      const cur = latest.current;
      if (ev.button === 0 && arrangeStore.get() && !cur.armed && !cur.placement) {
        // Arrange mode: a press on a body starts a layout drag. The press still reaches the surface, so a click selects as usual.
        const id = contract.hitTest({ x: l.x, y: l.y }, cur.view);
        const d = id ? buildScene(cur.view).byId.get(id) : undefined;
        if (d) {
          const rest = restTile(eng, d);
          const t0 = screenToTile(eng.cam, eng.world, l.x, l.y);
          drag.current = { id: d.id, startX: ev.clientX, startY: ev.clientY, grab: { x: rest.x - t0.x, y: rest.y - t0.y }, rect: containerRectFor(eng.world, d.tile, d.spec.scope), moved: false };
          return;
        }
      }
      const armed = cur.armed;
      if (ev.button === 2 || (ev.button === 0 && armed)) {
        eng.anim.pings.push({ start: eng.now(), tile: screenToTile(eng.cam, eng.world, l.x, l.y), kind: armed ? 'target' : 'move' });
      }
    };
    const onPanMove = (ev: PointerEvent) => {
      const dr = drag.current;
      if (dr) {
        if (!dr.moved && Math.hypot(ev.clientX - dr.startX, ev.clientY - dr.startY) < 4) return;
        dr.moved = true;
        dragRect.current = dr.rect;
        // The surface must not see this gesture as a box selection: it never gets the move events of a layout drag.
        ev.stopPropagation();
        const l = local(ev);
        const t = screenToTile(eng.cam, eng.world, l.x, l.y);
        layoutStore.move(buildScene(latest.current.view).account, dr.id, clampInto(dr.rect, { x: t.x + dr.grab.x, y: t.y + dr.grab.y }));
        return;
      }
      if (!panning) return;
      mapView.commit(panBy(mapView.get(), ev.clientX - panning.x, ev.clientY - panning.y));
      panning = { x: ev.clientX, y: ev.clientY };
    };
    const onUp = () => {
      if (drag.current?.moved) layoutStore.commit();
      drag.current = null;
      dragRect.current = null;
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
    window.addEventListener('pointercancel', onUp, true);
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('mousedown', noAutoscroll);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointermove', onPanMove, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('mousedown', noAutoscroll);
    };
  }, [eng, contract]);

  // draw loop (the timer lives here, never at import)
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let alive = true;
    let visSig = '';
    // dev and e2e only: frame cost read by the performance test
    if (!import.meta.env.PROD) (window as unknown as { __awsRender?: typeof renderStats }).__awsRender = renderStats;
    let last: unknown[] = [];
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
      const sc = buildScene(cur.view);
      const wd = buildWorld(cur.view);
      const f = fly.current;
      if (f) {
        const t = (performance.now() - f.start) / 320;
        const e = ease(t);
        mapView.set({ ...mapView.get(), px: f.from.px + (f.to.px - f.from.px) * e, py: f.from.py + (f.to.py - f.from.py) * e });
        if (t >= 1) fly.current = null;
      }
      const terrainVersion = terrainSpritesLoaded();
      const key = `${w}x${h}@${dpr}:${cur.themeId}:${renderOptions.labels ? 'L' : 'n'}:${assetPack.get()}:${terrainVersion}`;
      const sig = `${eng.cam.scale.toFixed(4)},${eng.cam.ox.toFixed(1)},${eng.cam.oy.toFixed(1)}`;
      const t = performance.now();
      if (camMoved.current.sig !== sig) camMoved.current = { sig, at: t };
      const stale = terrain.current && terrain.current.key === key && terrain.current.world === wd && tokens.current ? sig !== `${terrain.current.cam.scale.toFixed(4)},${terrain.current.cam.ox.toFixed(1)},${terrain.current.cam.oy.toFixed(1)}` : true;
      // While the camera is moving, the last terrain is drawn shifted and scaled (cheap); it is repainted exactly once the camera rests.
      const moving = t - camMoved.current.at < 140;
      if (!terrain.current || terrain.current.key !== key || terrain.current.world !== wd || !tokens.current || (stale && !moving)) {
        const tk = readTokens(root);
        tokens.current = tk;
        const tc = document.createElement('canvas');
        tc.width = canvas.width;
        tc.height = canvas.height;
        drawTerrain(tc.getContext('2d')!, eng.cam, wd, tk, dpr);
        terrain.current = { canvas: tc, key, cam: eng.cam, world: wd };
      }
      eng.world = wd;
      const fvNow = filterViewOf(cur.view, cur.selection);
      // the DOM markers carry each body's visibility: re-render them when the filter changes who is ghosted
      let sg = `${fvNow.active}:${fvNow.ghosted}`;
      for (const d of sc.drawables) sg += fvNow.decide(d.id).visibility[0];
      if (sg !== visSig) {
        visSig = sg;
        bump((n) => n + 1);
      }
      // A still world is painted once: a frame is drawn only when something it shows changed, or something on screen moves by itself.
      const motion = !reducedMotion();
      const an = eng.anim;
      const nowMs = eng.now();
      const hotNow = cur.selection.length > 0 || cur.hover !== null;
      const animating = !!fly.current || an.pings.length > 0 || an.pulses.length > 0 || [...an.spawn.values()].some((sp) => nowMs - sp.start < SPAWN_MS + 700) || (motion && (sc.animated || (hotNow && sc.hasFlow)));
      const pointerMatters = !!cur.armed || !!cur.placement;
      // Machinery advances at eight frames per second while idle. Camera motion and interactions still draw immediately.
      const machineryFrame = motion && assetPack.get() === 'industrial' ? Math.floor(nowMs / 125) : 0;
      const now = [cur.view, cur.selection.join(','), cur.hover, cur.armed, cur.placement, eng.layout, layerStore.get(), assetPack.get(), cur.themeId, w, h, renderOptions.labels, terrain.current, terrainVersion, machineryFrame, arrangeStore.get(), dragRect.current, spritesLoaded(), sg, sig, pointerMatters ? mouse.current?.x : 0, pointerMatters ? mouse.current?.y : 0];
      if (animating || now.some((v, i) => v !== last[i])) {
        last = now;
        const t0 = performance.now();
        drawFrame(ctx, eng, terrain.current.canvas, terrain.current.cam, dpr, sc, tokens.current, cur, mouse.current, {
          layers: layerStore.get(),
          fv: fvNow,
          motion,
          arrangeRect: dragRect.current,
          arranging: arrangeStore.get(),
        });
        const ms = performance.now() - t0;
        renderStats.frames++;
        renderStats.ms += ms;
        renderStats.max = Math.max(renderStats.max, ms);
      }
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
  }, [camKey, p.view, p.selection, p.themeId, layout, fv]);
  useEffect(() => {
    const c = minimapCanvas();
    if (!c) return;
    const jump = (ev: PointerEvent) => {
      const b = mapView.base();
      if (!b) return;
      const r = c.getBoundingClientRect();
      const g = minimapGeom(c.width, c.height, minimapBounds(latest.current.view));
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
  }, [eng]);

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
  const arranged = layoutStore.count(scene.account);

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
      data-art-pack={pack}
      data-filter-active={String(fv.active)}
      data-ghosted={fv.ghosted}
      data-arranging={String(arranging)}
      data-arranged={arranged}
      data-regions={world.islands.map((i) => i.name).join(',')}
      data-world-bounds={`${world.bounds.x0},${world.bounds.y0},${world.bounds.x1},${world.bounds.y1}`}
      data-layers={Object.entries(layers).filter(([, on]) => on).map(([l]) => l).join(',')}
      data-cam={`${eng.cam.scale.toFixed(4)},${eng.cam.ox.toFixed(2)},${eng.cam.oy.toFixed(2)}`}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', userSelect: 'none', cursor: arranging ? 'move' : undefined }}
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
        <button
          type="button"
          className="dc-btn"
          data-testid="aws-arrange-toggle"
          aria-pressed={arranging}
          title="Arrange layout (L): drag bodies to tidy the map. This changes the view only, never AWS."
          onClick={() => arrangeStore.toggle()}
          style={{ padding: '2px 6px', ...(arranging ? { outline: '2px solid var(--dc-accent)' } : {}) }}
        >
          Arrange layout
        </button>
        {arranging && (
          <button type="button" className="dc-btn" data-testid="aws-layout-reset" disabled={!arranged} title={arranged ? 'Put every body back where the layout engine placed it' : 'Nothing has been moved'} onClick={() => layoutStore.reset(scene.account)} style={{ padding: '2px 6px' }}>
            Reset layout
          </button>
        )}
        {ctl('Pan left', () => mapView.commit(panBy(mapView.get(), stepPx, 0)))}
        {ctl('Pan up', () => mapView.commit(panBy(mapView.get(), 0, stepPx)))}
        {ctl('Pan down', () => mapView.commit(panBy(mapView.get(), 0, -stepPx)))}
        {ctl('Pan right', () => mapView.commit(panBy(mapView.get(), -stepPx, 0)))}
        {ctl('Zoom out', () => mapView.commit(zoomAt(mapView.base() ?? eng.cam, mapView.get(), 1 / ZOOM_STEP, at().x, at().y)), {}, zoomed <= 1)}
        {ctl('Zoom in', () => mapView.commit(zoomAt(mapView.base() ?? eng.cam, mapView.get(), ZOOM_STEP, at().x, at().y)))}
        {ctl('Reset view', () => mapView.reset())}
      </div>
      {arranging && (
        <div
          role="status"
          data-testid="aws-arrange-banner"
          style={{ position: 'absolute', left: 6, top: 6, maxWidth: '40%', padding: '3px 8px', background: 'var(--dc-panel)', border: '1px solid var(--dc-accent)', color: 'var(--dc-text)', fontSize: 12, pointerEvents: 'none' }}
        >
          Arranging layout: does not change AWS
        </div>
      )}
      {p.placement && (
        <div
          role="status"
          data-testid="aws-placement-status"
          style={{ position: 'absolute', right: 6, bottom: 6, maxWidth: '55%', padding: '3px 8px', background: 'rgba(8,12,18,.88)', border: `1px solid ${p.placement.preview?.valid === false ? 'var(--dc-bad)' : 'var(--dc-ok)'}`, color: 'var(--dc-text)', fontSize: 12, pointerEvents: 'none' }}
        >
          {!p.placement.preview ? 'Move over the map to see where it can go.' : p.placement.preview.valid ? placementZones(world, p.placement.archetypeId).hint : p.placement.preview.reason}
        </div>
      )}
      {/* Layout markers for tests and assistive tech: where the in-world bodies stand. Never the proof of a count. */}
      {scene.drawables.map((d) => {
        const q = place(eng, d, Number.POSITIVE_INFINITY);
        const vis = markerVisibility(fv, d.id);
        return (
          <div
            key={d.id}
            data-testid={`aws-body-${d.id}`}
            data-entity-id={d.id}
            data-kind={d.kind}
            data-cfn-type={d.cfnType}
            data-rep={d.spec.rep}
            data-archetype={d.archetype}
            data-selected={sel.has(d.id) ? 'true' : 'false'}
            data-health={d.health}
            data-lifecycle={d.lifecycle}
            data-visibility={vis}
            data-anchor-x={Math.round(q.anchor.x)}
            data-anchor-y={Math.round(q.anchor.y)}
            data-tile-x={q.tile.x.toFixed(2)}
            data-tile-y={q.tile.y.toFixed(2)}
            role={vis === 'ghost' ? 'presentation' : 'img'}
            {...(vis === 'ghost' ? { 'aria-hidden': true } : { 'aria-label': `${d.spec.noun}: ${d.label}` })}
            style={{ position: 'absolute', left: q.rect.x, top: q.rect.y, width: q.rect.w, height: q.rect.h, pointerEvents: 'none' }}
          />
        );
      })}
    </div>
  );
}

