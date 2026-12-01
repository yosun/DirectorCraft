import { hash2, mixRgb, parseColor, rgb, scaleRgb, type RGB } from './color';
import { ELEV, GRID_H, GRID_W, TH, TW, rawProject, type Camera } from './iso';
import { AZ_RECT, ROAD, SHORE, SUBNETS, VPC, inRect, tileHeight } from './map';

export interface TerrainTokens {
  readonly bg: string;
  readonly ground: string;
  readonly grid: string;
}

const SAND: RGB = [201, 178, 124];
const STONE: RGB = [120, 128, 138];
const ROADC: RGB = [150, 126, 92];

type Ctx = CanvasRenderingContext2D;

function diamond(ctx: Ctx, tx: number, ty: number, z: number, fill: string, stroke?: string) {
  const a = rawProject(tx, ty, z);
  const b = rawProject(tx + 1, ty, z);
  const c = rawProject(tx + 1, ty + 1, z);
  const d = rawProject(tx, ty + 1, z);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(c.x, c.y);
  ctx.lineTo(d.x, d.y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }
}

/** Vertical wall quad along the +x edge (right face) or +y edge (left face) of a tile. */
function side(ctx: Ctx, tx: number, ty: number, z0: number, z1: number, face: 'right' | 'left', fill: string) {
  const [p, q] = face === 'right' ? [rawProject(tx + 1, ty, 0), rawProject(tx + 1, ty + 1, 0)] : [rawProject(tx, ty + 1, 0), rawProject(tx + 1, ty + 1, 0)];
  ctx.beginPath();
  ctx.moveTo(p.x, p.y - z1);
  ctx.lineTo(q.x, q.y - z1);
  ctx.lineTo(q.x, q.y - z0);
  ctx.lineTo(p.x, p.y - z0);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Text painted flat on the ground, following the x axis of the grid. */
function groundText(ctx: Ctx, text: string, tx: number, ty: number, z: number, size: number, color: string) {
  const p = rawProject(tx, ty, z);
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.transform(1, 0.5, -1, 0.5, 0, 0); // map text x -> +tx direction, y -> +ty direction
  ctx.scale(0.5, 1);
  ctx.font = `bold ${size}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/** Paint the static battlefield (everything except bodies and overlays) into ctx using camera cam. */
export function drawTerrain(ctx: Ctx, cam: Camera, tok: TerrainTokens, dpr = 1) {
  const bg = parseColor(tok.bg, [20, 36, 52]);
  // Land reads as grass: the theme ground colour pulled toward green (still derived from the CSS variable).
  const ground = mixRgb(parseColor(tok.ground, [58, 84, 52]), [78, 118, 56], 0.6);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cam.w, cam.h);
  // water: base + banded sheen
  const wg = ctx.createLinearGradient(0, 0, 0, cam.h);
  wg.addColorStop(0, rgb(scaleRgb(mixRgb(bg, [30, 90, 140], 0.55), 0.95)));
  wg.addColorStop(1, rgb(scaleRgb(mixRgb(bg, [20, 60, 110], 0.55), 0.75)));
  ctx.fillStyle = wg;
  ctx.fillRect(0, 0, cam.w, cam.h);
  ctx.setTransform(cam.scale * dpr, 0, 0, cam.scale * dpr, cam.ox * dpr, cam.oy * dpr);

  // water ripples (deterministic)
  ctx.strokeStyle = 'rgba(200,235,255,.14)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 90; i++) {
    const tx = -3 + hash2(i, 7) * (GRID_W + 6);
    const ty = -3 + hash2(i, 11) * (GRID_H + 6);
    if (tx >= 0 && tx < GRID_W && ty >= 0 && ty < GRID_H) continue;
    const p = rawProject(tx, ty);
    ctx.beginPath();
    ctx.moveTo(p.x - 9, p.y);
    ctx.quadraticCurveTo(p.x, p.y - 2, p.x + 9, p.y);
    ctx.stroke();
  }

  // land slab thickness (cliffs) on the two visible outer edges
  for (let ty = 0; ty < GRID_H; ty++) side(ctx, GRID_W - 1, ty, -14, 0, 'right', rgb(scaleRgb(ground, 0.38)));
  for (let tx = 0; tx < GRID_W; tx++) side(ctx, tx, GRID_H - 1, -14, 0, 'left', rgb(scaleRgb(ground, 0.5)));
  // wet edge under the slab
  ctx.fillStyle = 'rgba(160,215,245,.16)';

  for (let sum = 0; sum < GRID_W + GRID_H - 1; sum++) {
    for (let tx = 0; tx < GRID_W; tx++) {
      const ty = sum - tx;
      if (ty < 0 || ty >= GRID_H) continue;
      const cx = tx + 0.5;
      const cy = ty + 0.5;
      const z = tileHeight(cx, cy);
      const n = hash2(tx, ty);
      let base: RGB;
      if (inRect(SHORE, cx, cy)) base = mixRgb(SAND, ground, 0.08 + 0.1 * n);
      else if (inRect(VPC, cx, cy)) base = mixRgb(ground, STONE, 0.18 + 0.1 * n);
      else base = scaleRgb(ground, 0.88 + 0.22 * n);
      if (inRect(ROAD, cx, cy)) base = mixRgb(ROADC, ground, 0.12 * n);
      const sub = SUBNETS.find((s) => inRect(s.rect, cx, cy));
      if (sub) base = sub.tier === 'public' ? mixRgb(base, [196, 188, 150], 0.45) : mixRgb(base, [60, 90, 70], 0.35);
      diamond(ctx, tx, ty, z, rgb(base), 'rgba(0,0,0,.14)');
      // texture flecks
      if (!inRect(ROAD, cx, cy) && n > 0.55) {
        const p = rawProject(tx + 0.3 + 0.4 * hash2(ty, tx), ty + 0.3 + 0.4 * hash2(tx + 5, ty), z);
        ctx.fillStyle = n > 0.8 ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.14)';
        ctx.fillRect(p.x - 1, p.y - 0.5, 3, 1.5);
      }
      // plateau cliffs where the VPC meets lower ground
      if (inRect(VPC, cx, cy)) {
        if (!inRect(VPC, cx + 1, cy)) side(ctx, tx, ty, 0, ELEV, 'right', rgb(scaleRgb(STONE, 0.55)));
        if (!inRect(VPC, cx, cy + 1)) side(ctx, tx, ty, 0, ELEV, 'left', rgb(scaleRgb(STONE, 0.7)));
      }
    }
  }

  // availability-zone and VPC borders: low walls drawn as lines on the plateau
  ctx.lineWidth = 3;
  const rectOutline = (r: { x0: number; y0: number; x1: number; y1: number }, color: string, z: number, dash: number[] = []) => {
    const pts = [rawProject(r.x0, r.y0, z), rawProject(r.x1, r.y0, z), rawProject(r.x1, r.y1, z), rawProject(r.x0, r.y1, z)];
    ctx.setLineDash(dash);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  rectOutline(VPC, 'rgba(250,204,21,.9)', ELEV);
  ctx.lineWidth = 2;
  for (const az of ['a', 'b'] as const) rectOutline(AZ_RECT[az], 'rgba(255,255,255,.55)', ELEV, [8, 5]);
  ctx.lineWidth = 1.5;
  for (const s of SUBNETS) rectOutline(s.rect, s.tier === 'public' ? 'rgba(255,238,170,.55)' : 'rgba(150,230,170,.5)', ELEV);

  // road lane markings
  ctx.strokeStyle = 'rgba(255,255,255,.35)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 6]);
  const r0 = rawProject(ROAD.x0, 6, ELEV);
  const r1 = rawProject(ROAD.x1, 6, ELEV);
  ctx.beginPath();
  ctx.moveTo(r0.x, r0.y);
  ctx.lineTo(r1.x, r1.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // ground captions
  for (const s of SUBNETS) {
    const cx = (s.rect.x0 + s.rect.x1) / 2;
    const cy = s.az === 'a' ? s.rect.y0 + 0.75 : s.rect.y1 - 0.45;
    groundText(ctx, s.label.toUpperCase(), cx, cy, ELEV, 11, s.tier === 'public' ? 'rgba(80,60,10,.75)' : 'rgba(210,255,225,.7)');
  }
  groundText(ctx, 'AVAILABILITY ZONE A', 8, 1.35, ELEV, 10, 'rgba(255,255,255,.6)');
  groundText(ctx, 'AVAILABILITY ZONE B', 8, 10.65, ELEV, 10, 'rgba(255,255,255,.6)');
  groundText(ctx, 'VPC 10.0.0.0/16', 8, 6.0, ELEV, 10, 'rgba(250,204,21,.9)');
  groundText(ctx, 'REGIONAL SERVICES SHORE', 18.5, 10.2, 0, 10, 'rgba(90,60,20,.85)');
  groundText(ctx, 'INTERNET', 1, 8.2, 0, 8, 'rgba(255,255,255,.55)');

  // shore pier planks
  ctx.strokeStyle = 'rgba(100,70,30,.35)';
  ctx.lineWidth = 1;
  for (let ty = 1; ty < 11; ty += 2) {
    const a = rawProject(SHORE.x0, ty, 0);
    const b = rawProject(SHORE.x1, ty, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  // decor: trees on land outside the VPC (deterministic)
  for (let i = 0; i < 16; i++) {
    const tx = 0.4 + hash2(i, 3) * (GRID_W - 0.8);
    const ty = 0.4 + hash2(i, 5) * (GRID_H - 0.8);
    if (inRect(VPC, tx, ty) || inRect(SHORE, tx, ty) || (tx < 2.2 && ty > 4.5 && ty < 7.5)) continue;
    const p = rawProject(tx, ty, 0);
    ctx.fillStyle = 'rgba(0,0,0,.25)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + 1, 9, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgb(86,58,32)';
    ctx.fillRect(p.x - 1.5, p.y - 9, 3, 9);
    for (let k = 0; k < 3; k++) {
      ctx.fillStyle = rgb(scaleRgb(ground, 0.6 + 0.25 * k));
      ctx.beginPath();
      ctx.moveTo(p.x - (11 - k * 2.5), p.y - 8 - k * 7);
      ctx.lineTo(p.x, p.y - 20 - k * 7);
      ctx.lineTo(p.x + (11 - k * 2.5), p.y - 8 - k * 7);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
  void TW;
  void TH;
}
