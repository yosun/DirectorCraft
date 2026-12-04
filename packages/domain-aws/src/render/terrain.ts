import { renderOptions } from './options';
import { hash2, mixRgb, parseColor, rgb, scaleRgb, type RGB } from './color';
import { ELEV, rawProject, type Camera, type Rect4 } from './iso';
import { inRect, type IslandGeo, type VpcGeo, type WorldGeo } from './world';
import { assetPack } from './pack';
import reel from '../../assets/industrial/terrain/cable-reel.png?url';
import outfall from '../../assets/industrial/terrain/cooling-outfall.png?url';
import pylon from '../../assets/industrial/terrain/utility-pylon.png?url';
import cooler from '../../assets/industrial/terrain/fan-cooler.png?url';

export interface TerrainTokens {
  readonly bg: string;
  readonly ground: string;
  readonly grid: string;
}

const SAND: RGB = [201, 178, 124];
const STONE: RGB = [120, 128, 138];
const ROADC: RGB = [150, 126, 92];

type Ctx = CanvasRenderingContext2D;

const terrainUrls = { reel, outfall, pylon, cooler };
type Prop = keyof typeof terrainUrls;
const terrainImages = new Map<Prop, HTMLImageElement>();
let terrainRevision = 0;
export const terrainSpritesLoaded = () => terrainRevision;

function machineProp(ctx: Ctx, kind: Prop, tx: number, ty: number, z: number, h: number) {
  if (typeof Image === 'undefined') return;
  let image = terrainImages.get(kind);
  if (!image) {
    image = new Image();
    image.onload = () => { terrainRevision++; };
    image.src = terrainUrls[kind];
    terrainImages.set(kind, image);
  }
  if (!image.naturalWidth) return;
  const p = rawProject(tx, ty, z);
  const w = h * image.naturalWidth / image.naturalHeight;
  ctx.fillStyle = 'rgba(7,14,17,.32)';
  ctx.beginPath();
  ctx.ellipse(p.x, p.y + 2, w * 0.43, w * 0.17, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.drawImage(image, p.x - w / 2, p.y - h + 1, w, h);
}

/** Seams, fasteners and conduits share the ground projection and stay below the selectable resources. */
function deckDetail(ctx: Ctx, tx: number, ty: number, z: number, n: number, onRoad: boolean, shore: boolean) {
  const seam = (x0: number, y0: number, x1: number, y1: number, color: string, width: number) => {
    const a = rawProject(tx + x0, ty + y0, z);
    const b = rawProject(tx + x1, ty + y1, z);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  };
  seam(0.05, 0.08, 0.94, 0.08, 'rgba(235,240,218,.12)', 0.9);
  if (onRoad || shore) {
    seam(0, 0.27, 1, 0.27, 'rgba(11,20,22,.55)', 3);
    seam(0, 0.27, 1, 0.27, shore ? 'rgba(123,207,184,.53)' : 'rgba(209,165,92,.67)', 1);
  }
  if (n > 0.46) {
    const p = rawProject(tx + 0.13, ty + 0.18, z);
    ctx.fillStyle = 'rgba(13,20,22,.52)';
    ctx.fillRect(p.x, p.y, 2.4, 1.5);
    ctx.fillStyle = 'rgba(221,226,211,.24)';
    ctx.fillRect(p.x, p.y - 0.8, 1.3, 0.9);
  }
}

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
  if (!renderOptions.labels) return;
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

const cx = (r: Rect4) => (r.x0 + r.x1) / 2;
const cy = (r: Rect4) => (r.y0 + r.y1) / 2;

/** The lane from the island's west coast to a VPC, along the boundary between its first two zones (or through its middle). */
function roadOf(island: IslandGeo, vpc: VpcGeo, strip: Rect4 | undefined): Rect4 {
  const zs = [...vpc.azs].sort((a, b) => a.rect.y0 - b.rect.y0);
  const y = zs.length >= 2 ? zs[0]!.rect.y1 : cy(vpc.rect);
  return { x0: Math.min(strip?.x0 ?? island.rect.x0, island.rect.x0), y0: y - 0.5, x1: vpc.rect.x1, y1: y + 0.5 };
}

/** "AZ a" -> "AVAILABILITY ZONE A"; a real zone name ("us-east-1a") is shown as it is. */
const zoneCaption = (label: string): string => {
  const m = /^az\s*([a-z0-9])$/i.exec(label.trim());
  return m ? `AVAILABILITY ZONE ${m[1]!.toUpperCase()}` : label.toUpperCase();
};

/** Paint the static terrain (everything except bodies and overlays) into ctx using camera cam, from the containers in `world`. */
export function drawTerrain(ctx: Ctx, cam: Camera, world: WorldGeo, tok: TerrainTokens, dpr = 1) {
  const bg = parseColor(tok.bg, [20, 36, 52]);
  const industrial = assetPack.get() === 'industrial';
  const ground = mixRgb(parseColor(tok.ground, [58, 84, 52]), industrial ? [85, 106, 103] : [78, 118, 56], industrial ? 0.88 : 0.6);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cam.w, cam.h);
  // water: base + banded sheen
  const wg = ctx.createLinearGradient(0, 0, 0, cam.h);
  wg.addColorStop(0, rgb(scaleRgb(mixRgb(bg, industrial ? [28, 77, 80] : [30, 90, 140], 0.55), 0.95)));
  wg.addColorStop(1, rgb(scaleRgb(mixRgb(bg, industrial ? [13, 41, 54] : [20, 60, 110], 0.55), 0.75)));
  ctx.fillStyle = wg;
  ctx.fillRect(0, 0, cam.w, cam.h);
  ctx.setTransform(cam.scale * dpr, 0, 0, cam.scale * dpr, cam.ox * dpr, cam.oy * dpr);

  const b = world.bounds;
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;

  // water ripples (deterministic; one per ~5.6 tiles of sea around the land)
  ctx.strokeStyle = 'rgba(200,235,255,.14)';
  ctx.lineWidth = 1;
  const ripples = Math.min(500, Math.round((90 * (bw + 6) * (bh + 6)) / (28 * 18)));
  for (let i = 0; i < ripples; i++) {
    const tx = b.x0 - 3 + hash2(i, 7) * (bw + 6);
    const ty = b.y0 - 3 + hash2(i, 11) * (bh + 6);
    if (world.landAt(tx, ty)) continue;
    const p = rawProject(tx, ty);
    ctx.beginPath();
    ctx.moveTo(p.x - 9, p.y);
    ctx.quadraticCurveTo(p.x, p.y - 2, p.x + 9, p.y);
    ctx.stroke();
  }

  // land tiles: every integer tile of an island or the global strip
  const land = new Set<string>();
  const rects: { r: Rect4; strip: boolean }[] = [...world.islands.map((i) => ({ r: i.rect, strip: false })), ...(world.strip ? [{ r: world.strip.rect, strip: true }] : [])];
  const tiles: { tx: number; ty: number; strip: boolean }[] = [];
  for (const { r, strip } of rects) {
    for (let tx = Math.floor(r.x0); tx < Math.ceil(r.x1); tx++) {
      for (let ty = Math.floor(r.y0); ty < Math.ceil(r.y1); ty++) {
        const k = `${tx},${ty}`;
        if (land.has(k)) continue;
        land.add(k);
        tiles.push({ tx, ty, strip });
      }
    }
  }
  tiles.sort((p, q) => p.tx + p.ty - (q.tx + q.ty) || p.tx - q.tx);
  const isLand = (tx: number, ty: number) => land.has(`${tx},${ty}`);

  // land slab thickness (cliffs) on the two visible outer edges
  const depth = industrial ? 22 : 14;
  for (const face of ['right', 'left'] as const) {
    for (const t of tiles) {
      if (isLand(t.tx + Number(face === 'right'), t.ty + Number(face === 'left'))) continue;
      side(ctx, t.tx, t.ty, -depth, 0, face, rgb(scaleRgb(ground, face === 'right' ? 0.38 : 0.5)));
      if (industrial) side(ctx, t.tx, t.ty, -15, -11, face, rgb(scaleRgb(ground, 0.7)));
    }
  }

  const roads = world.islands.flatMap((i) => i.vpcs.map((v) => roadOf(i, v, world.strip && world.strip.rect.x1 === i.rect.x0 ? world.strip.rect : undefined)));
  const shores = world.islands.map((i) => i.shore);
  const inAnyVpc = (x: number, y: number) => world.vpcs.some((v) => inRect(v.rect, x, y));

  for (const { tx, ty, strip } of tiles) {
    const px = tx + 0.5;
    const py = ty + 0.5;
    const z = world.heightAt(px, py);
    const n = hash2(tx, ty);
    let base: RGB;
    const shore = shores.some((r) => inRect(r, px, py));
    if (strip) base = mixRgb(industrial ? [95, 109, 121] : STONE, ground, 0.3 + 0.12 * n);
    else if (shore) base = mixRgb(industrial ? [119, 101, 82] : SAND, ground, 0.08 + 0.1 * n);
    else if (inAnyVpc(px, py)) base = mixRgb(ground, STONE, 0.18 + 0.1 * n);
    else base = scaleRgb(ground, 0.88 + 0.22 * n);
    const onRoad = roads.some((r) => inRect(r, px, py));
    if (onRoad) base = mixRgb(ROADC, ground, 0.12 * n);
    const sub = world.subnets.find((s) => inRect(s.rect, px, py));
    if (sub) base = sub.tier === 'public'
      ? mixRgb(base, industrial ? [129, 133, 132] : [196, 188, 150], 0.45)
      : mixRgb(base, industrial ? [64, 79, 84] : [60, 90, 70], 0.35);
    diamond(ctx, tx, ty, z, rgb(base), 'rgba(0,0,0,.14)');
    if (industrial) deckDetail(ctx, tx, ty, z, n, onRoad, shore);
    // texture flecks
    if (!onRoad && n > 0.55) {
      const p = rawProject(tx + 0.3 + 0.4 * hash2(ty, tx), ty + 0.3 + 0.4 * hash2(tx + 5, ty), z);
      ctx.fillStyle = n > 0.8 ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.14)';
      ctx.fillRect(p.x - 1, p.y - 0.5, 3, 1.5);
    }
    // plateau cliffs where a VPC meets lower ground
    if (z > 0) {
      if (!inAnyVpc(px + 1, py)) side(ctx, tx, ty, 0, ELEV, 'right', rgb(scaleRgb(STONE, 0.55)));
      if (!inAnyVpc(px, py + 1)) side(ctx, tx, ty, 0, ELEV, 'left', rgb(scaleRgb(STONE, 0.7)));
    }
  }

  // outlines: the global strip's border, VPC and availability-zone walls (low lines on the plateau), subnet edges
  const rectOutline = (r: Rect4, color: string, z: number, dash: number[] = []) => {
    const pts = [rawProject(r.x0, r.y0, z), rawProject(r.x1, r.y0, z), rawProject(r.x1, r.y1, z), rawProject(r.x0, r.y1, z)];
    ctx.setLineDash(dash);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  if (world.strip) {
    ctx.lineWidth = 2.5;
    rectOutline(world.strip.rect, 'rgba(255,255,255,.6)', 0);
  }
  ctx.lineWidth = 3;
  for (const v of world.vpcs) rectOutline(v.rect, 'rgba(250,204,21,.9)', ELEV);
  ctx.lineWidth = 2;
  for (const z of world.zones) rectOutline(z.rect, 'rgba(255,255,255,.55)', ELEV, [8, 5]);
  ctx.lineWidth = 1.5;
  for (const s of world.subnets) rectOutline(s.rect, s.tier === 'public' ? 'rgba(255,238,170,.55)' : 'rgba(150,230,170,.5)', ELEV);

  // road lane markings
  ctx.strokeStyle = 'rgba(255,255,255,.35)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 6]);
  for (const r of roads) {
    const r0 = rawProject(r.x0, cy(r), ELEV);
    const r1 = rawProject(r.x1, cy(r), ELEV);
    ctx.beginPath();
    ctx.moveTo(r0.x, r0.y);
    ctx.lineTo(r1.x, r1.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // ground captions (only with labels on)
  for (const v of world.vpcs) {
    const top = cy(v.rect);
    for (const s of v.subnets) {
      const upper = cy(s.rect) < top;
      groundText(ctx, s.label.toUpperCase(), cx(s.rect), upper ? s.rect.y0 + 0.75 : s.rect.y1 - 0.45, ELEV, 11, s.tier === 'public' ? 'rgba(80,60,10,.75)' : 'rgba(210,255,225,.7)');
    }
    const zs = [...v.azs].sort((p, q) => p.rect.y0 - q.rect.y0);
    zs.forEach((z, i) => groundText(ctx, zoneCaption(z.label), cx(v.rect), i === zs.length - 1 && zs.length > 1 ? z.rect.y1 - 0.35 : z.rect.y0 + 0.35, ELEV, 10, 'rgba(255,255,255,.6)'));
    groundText(ctx, `VPC ${v.cidr ?? v.label}`, cx(v.rect), cy(v.rect), ELEV, 10, 'rgba(250,204,21,.9)');
  }
  for (const i of world.islands) {
    const ink = industrial ? 'rgba(255,238,209,.87)' : 'rgba(60,40,10,.9)';
    if (i.name) groundText(ctx, `REGION ${i.name.toUpperCase()}`, cx(i.shore), i.shore.y0 + 0.5, 0, 11, ink);
    groundText(ctx, 'REGIONAL SERVICES SHORE', cx(i.shore), i.shore.y1 - 0.8, 0, 10, industrial ? ink : 'rgba(90,60,20,.85)');
  }
  if (world.strip) groundText(ctx, 'GLOBAL SERVICES', cx(world.strip.rect), world.strip.rect.y0 + 0.6, 0, 10, 'rgba(255,255,255,.75)');
  const first = world.islands[0];
  if (first && roads.length && !world.strip) groundText(ctx, 'INTERNET', first.rect.x0 + 1, cy(roads[0]!) + 2.2, 0, 8, 'rgba(255,255,255,.55)');

  // shore pier planks
  ctx.strokeStyle = 'rgba(100,70,30,.35)';
  ctx.lineWidth = 1;
  for (const i of world.islands) {
    for (let ty = i.shore.y0; ty < i.shore.y1; ty += 2) {
      const a = rawProject(i.shore.x0, ty, 0);
      const c = rawProject(i.shore.x1, ty, 0);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
    }
  }
  // decor: trees on land outside the VPCs (deterministic; the first island keeps the seeds the single-region fixture always had)
  world.islands.forEach((isl, k) => {
    const r = isl.rect;
    const w = r.x1 - r.x0;
    const h = r.y1 - r.y0;
    if (industrial) {
      machineProp(ctx, 'reel', isl.shore.x1 - 0.56, isl.shore.y0 + 0.7, 0, 26);
      machineProp(ctx, 'outfall', isl.shore.x1 - 0.34, isl.shore.y1 - 1.8, 0, 27);
      machineProp(ctx, 'cooler', isl.shore.x1 - 0.42, cy(isl.shore), 0, 22);
      machineProp(ctx, 'pylon', r.x0 + 0.48, r.y1 - 0.9, world.heightAt(r.x0 + 0.48, r.y1 - 0.9), 31);
      return;
    }
    const count = Math.round((16 * w * h) / 264);
    for (let i = 0; i < count; i++) {
      const tx = r.x0 + 0.4 + hash2(i + 37 * k, 3) * (w - 0.8);
      const ty = r.y0 + 0.4 + hash2(i + 37 * k, 5) * (h - 0.8);
      if (inAnyVpc(tx, ty) || inRect(isl.shore, tx, ty) || roads.some((rd) => tx < r.x0 + 2.2 && Math.abs(ty - cy(rd)) < 1.5)) continue;
      const p = rawProject(tx, ty, 0);
      ctx.fillStyle = 'rgba(0,0,0,.25)';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 1, 9, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgb(86,58,32)';
      ctx.fillRect(p.x - 1.5, p.y - 9, 3, 9);
      for (let j = 0; j < 3; j++) {
        ctx.fillStyle = rgb(scaleRgb(ground, 0.6 + 0.25 * j));
        ctx.beginPath();
        ctx.moveTo(p.x - (11 - j * 2.5), p.y - 8 - j * 7);
        ctx.lineTo(p.x, p.y - 20 - j * 7);
        ctx.lineTo(p.x + (11 - j * 2.5), p.y - 8 - j * 7);
        ctx.closePath();
        ctx.fill();
      }
    }
  });
  ctx.restore();
}
