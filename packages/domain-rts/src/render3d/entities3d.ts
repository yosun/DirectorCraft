import * as THREE from 'three';
import type { Ruleset } from '../ruleset/schema';
import { mix, shade, type RGB } from '../render/color';
import type { Pos } from '../render/interp';
import { ghostEntity } from '../render/renderer';
import { spriteSpec, type SpriteSpec } from '../render/sprites';
import { seenBuildings } from '../sim/fog';
import { entityKey, type Entity } from '../sim/state';
import type { RtsTokens } from '../render/tokens';
import { SpriteAtlas, type AtlasPage, type AtlasRegion } from './entities3d-atlas';
import { InstancedBatch, centredQuad, unitQuad } from './entities3d-batch';
import {
  AIR_LIFT,
  computeBasis,
  corpseOpacity,
  depletedScale,
  footprintBaseZ,
  footprintBillboard,
  footprintShadow,
  newBasis,
  newShadow,
  sunShadow,
  unitBillboard,
  unitShadow,
  uvRect,
  type BillboardSize,
} from './entities3d-math';
import { SpritePainter } from './entities3d-paint';
import { LightRig, newLightUniforms, shadowMaterial, sharedUniforms, spriteMaterial } from './entities3d-shaders';
import type { Frame3d, Layer3d, Layer3dContext, LayerFactory, Pickable } from './frame';

/**
 * Units, buildings and resource nodes as lit billboards (see entities3d-math.ts for how a billboard stands). One instanced draw
 * call per sprite-atlas page, one for the ground shadows, one for building foundations.
 *
 * Per sim tick (10 Hz) the layer walks the engine state once and rebuilds a flat list of records (what to draw, which atlas
 * picture, how big); per frame it only moves them: interpolated position, ground height, camera facing, culling, instance writes.
 * The 2D renderer's rules are kept: hidden things are not drawn, a remembered building is drawn from the engine's seen list (as it
 * was last seen) and dimmed, a remembered resource node is drawn live, corpses fade out, a depleted node shrinks.
 */

/** New pictures painted per frame at most; the rest wait a frame (a whole new game needs a few frames to fill the atlas). */
const PAINT_BUDGET = 96;
const FOOT_LIFT = 0.02;

type Kind = Pickable['kind'];

interface Rec {
  /** Milli-tile position and id, so the record can be handed to `Interpolator.pos`. */
  id: number;
  x: number;
  y: number;
  key: string;
  kind: Kind;
  /** Moves between ticks (a live unit). */
  moving: boolean;
  air: boolean;
  /** Tile position: the foot point for units, the middle of the front edge for footprints. */
  px: number;
  pz: number;
  /** Footprint centre and size in tiles (0 for units). */
  cx: number;
  cz: number;
  fw: number;
  fh: number;
  /** Quad size in tiles and the share of it under the feet. */
  w: number;
  h: number;
  anchor: number;
  /** Body size for picking and for the shadow. */
  bodyW: number;
  bodyH: number;
  radius: number;
  region: AtlasRegion | null;
  mirrored: boolean;
  opacity: number;
  dim: boolean;
  /** Takes part in picking (a remembered building does not). */
  pickable: boolean;
  shadow: boolean;
  /** A flat darkened patch of ground under a building, the same size as its footprint. */
  foundation: boolean;
}

const newRec = (): Rec => ({
  id: 0, x: 0, y: 0, key: '', kind: 'unit', moving: false, air: false, px: 0, pz: 0, cx: 0, cz: 0, fw: 0, fh: 0, w: 1, h: 1, anchor: 0, bodyW: 1, bodyH: 1, radius: 0,
  region: null, mirrored: false, opacity: 1, dim: false, pickable: true, shadow: true, foundation: false,
});

interface MutablePickable {
  key: string;
  kind: Kind;
  wx: number;
  wy: number;
  lift: number;
  w: number;
  h: number;
  fw: number;
  fh: number;
}

export interface EntityLayerStats {
  /** Records on the current tick list, drawn after culling, and sprites waiting for the paint budget. */
  readonly records: number;
  readonly drawn: number;
  readonly pending: number;
  readonly pages: number;
  readonly sprites: number;
  readonly drawCalls: number;
}

export interface EntityLayer3d extends Layer3d {
  stats(): EntityLayerStats;
  readonly group: THREE.Group;
}

const linear = (c: RGB, out = new THREE.Color()): THREE.Color => out.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);

export function createEntityLayerImpl(ctx: Layer3dContext): EntityLayer3d {
  const engine = ctx.engine;
  const ruleset: Ruleset = engine.ruleset;
  const group = new THREE.Group();
  group.name = 'entities3d';
  ctx.scene.add(group);

  const atlas = new SpriteAtlas(ctx.createCanvas);
  const painter = new SpritePainter(ruleset, ctx.createCanvas, ctx.art, ctx.recolour);
  const lights = newLightUniforms();
  const rig = new LightRig();
  const shared = sharedUniforms(lights);

  // ---- batches: one per atlas page (created when the page is), shadows, foundations
  const quad = unitQuad();
  const spriteLayout = [
    { name: 'iPos', size: 3 },
    { name: 'iSize', size: 3 },
    { name: 'iUv', size: 4 },
    { name: 'iTint', size: 4 },
  ] as const;
  interface PageDraw {
    readonly page: AtlasPage;
    readonly material: THREE.ShaderMaterial;
    readonly batch: InstancedBatch;
  }
  const pageDraws = new Map<AtlasPage, PageDraw>();
  const drawFor = (page: AtlasPage): PageDraw => {
    let d = pageDraws.get(page);
    if (!d) {
      const material = spriteMaterial(page.texture, shared);
      const batch = new InstancedBatch(quad, spriteLayout, material, 128);
      batch.mesh.name = `entities3d-sprites-${page.index}`;
      batch.mesh.renderOrder = 2;
      group.add(batch.mesh);
      d = { page, material, batch };
      pageDraws.set(page, d);
    }
    return d;
  };

  const shadowColor = new THREE.Color();
  const shadowMat = shadowMaterial(shadowColor);
  const shadows = new InstancedBatch(
    centredQuad(),
    [
      { name: 'iPos', size: 3 },
      { name: 'iA', size: 4 },
      { name: 'iB', size: 4 },
    ],
    shadowMat,
    128,
  );
  shadows.mesh.name = 'entities3d-shadows';
  shadows.mesh.renderOrder = 1;
  group.add(shadows.mesh);

  // the foundation: the same soft quad as a shadow with a crisper edge and the ground's colour, darkened
  const foundColor = new THREE.Color();
  const foundMat = shadowMaterial(foundColor);
  const foundations = new InstancedBatch(
    centredQuad(),
    [
      { name: 'iPos', size: 3 },
      { name: 'iA', size: 4 },
      { name: 'iB', size: 4 },
    ],
    foundMat,
    32,
  );
  foundations.mesh.name = 'entities3d-foundations';
  foundations.mesh.renderOrder = 0;
  group.add(foundations.mesh);

  // ---- state
  const recs: Rec[] = [];
  let recCount = 0;
  let lastTick = -1;
  let gen = -1;
  let frameNo = 0;
  let refreshNeeded = true;
  let pending = 0;
  let drawn = 0;
  let tk: RtsTokens | null = null;
  const basis = newBasis();
  const dir = new THREE.Vector3();
  const frustum = new THREE.Frustum();
  const pv = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const tmpPos: Pos = { x: 0, y: 0 };
  const shadowShape = newShadow();
  // the fog sheets already darken what stands in them: only a modest extra dim here
  const dimTint: [number, number, number] = [0.86, 0.89, 0.96];
  const pickPool: MutablePickable[] = [];
  const pickList: Pickable[] = [];
  const uv: [number, number, number, number] = [0, 0, 0, 0];

  const spriteCtx = { ruleset, tick: 0, reducedMotion: false };

  const acquire = (n: number): Rec => (recs[n] ??= newRec());

  /** Fills record `n` from an entity. Returns false when it has nothing to draw. */
  function fill(n: number, e: Entity, spec: SpriteSpec, ghost: boolean, remembered: boolean, ticksPerSecond: number): boolean {
    const r = acquire(n);
    const footprint = e.fw > 0 && e.fh > 0;
    const res = painter.resolve(atlas, frameNo, spec, { owner: e.owner, fw: e.fw, fh: e.fh });
    r.region = res ? res.region : null;
    if (!res) pending++;
    r.id = e.id;
    r.x = e.x;
    r.y = e.y;
    r.key = entityKey(e);
    r.kind = e.kind === 'corpse' ? 'corpse' : e.kind === 'resource' ? 'resource' : spec.kind === 'unit' ? 'unit' : 'building';
    r.moving = e.kind === 'unit' && !ghost;
    r.air = e.layer === 'air' && e.kind === 'unit';
    r.fw = footprint ? e.fw : 0;
    r.fh = footprint ? e.fh : 0;
    r.cx = e.x / 1000;
    r.cz = e.y / 1000;
    r.radius = e.radius / 1000;
    r.mirrored = spec.mirrored && spec.kind === 'unit';
    r.dim = remembered;
    r.opacity = e.kind === 'corpse' && e.corpse ? corpseOpacity(e.corpse.ticksLeft, 3 * ticksPerSecond) : 1;
    let size: BillboardSize;
    if (footprint) {
      size = footprintBillboard(e.fw, e.fh);
      const k = e.kind === 'resource' && e.node ? depletedScale(e.node.amount, e.node.max) : 1;
      r.w = size.w * k;
      r.h = size.h * k;
      r.anchor = 0;
      r.px = r.cx;
      r.pz = footprintBaseZ(r.cz, e.fh);
      r.bodyW = r.w;
      r.bodyH = r.h;
    } else {
      size = res ? unitBillboard(res.cellW, res.cellH) : unitBillboard(64, 64);
      r.w = size.w;
      r.h = size.h;
      r.anchor = size.anchor;
      r.px = r.cx;
      r.pz = r.cz;
      const body = painter.bodyOf(spec.role);
      r.bodyW = body.w;
      r.bodyH = body.h;
    }
    const isCorpse = e.kind === 'corpse';
    r.pickable = !remembered || e.kind === 'resource';
    r.shadow = !remembered && !(isCorpse && !footprint);
    r.foundation = footprint && spec.kind === 'building' && !isCorpse;
    return true;
  }

  /** Walks the engine state once and rebuilds the record list. */
  function refresh(): void {
    const state = engine.state();
    spriteCtx.tick = state.tick;
    spriteCtx.reducedMotion = ctx.reduced();
    painter.budget = PAINT_BUDGET;
    pending = 0;
    const startGen = atlas.generation;
    let n = 0;
    for (const key in state.entities) {
      const e = state.entities[key] as Entity;
      if (e.kind === 'projectile') continue;
      const vis = engine.entityVisibility(e);
      // a remembered building is drawn from the seen list below, as it was last seen, never from the live entity
      if (vis === 'hidden' || (vis === 'remembered' && e.kind === 'building')) continue;
      const spec = spriteSpec(e, spriteCtx);
      if (!spec) continue;
      if (fill(n, e, spec, false, vis === 'remembered', state.ticksPerSecond)) n++;
    }
    const local = engine.localPlayer();
    if (local >= 0) {
      for (const b of seenBuildings(state, local)) {
        const live = state.entities[b.id];
        if (live && engine.entityVisibility(live) === 'visible' && live.x === b.x && live.y === b.y) continue;
        const ghost = ghostEntity(b);
        const spec = spriteSpec(ghost, spriteCtx);
        if (!spec) continue;
        if (fill(n, ghost, spec, true, true, state.ticksPerSecond)) n++;
      }
    }
    recCount = n;
    gen = atlas.generation;
    // a page was wiped while the list was being built: the pictures looked up earlier on this pass may be gone
    refreshNeeded = pending > 0 || startGen !== atlas.generation;
    lastTick = state.tick;
  }

  function applyTokens(next: RtsTokens): void {
    tk = next;
    if (painter.setTokens(next)) {
      atlas.clear();
      refreshNeeded = true;
    }
    linear(shade(next.bg, -0.6), shadowColor);
    linear(shade(mix(next.ground, next.bg, 0.25), -0.3), foundColor);
  }

  function update(frame: Frame3d): void {
    frameNo++;
    const state = engine.state();
    ctx.interp.update(state);
    const now = ctx.tokens();
    if (now !== tk) applyTokens(now);
    if (state.tick !== lastTick || refreshNeeded || gen !== atlas.generation) refresh();

    // camera: the basis billboards stand on, and the view frustum to cull against
    const cam = frame.threeCamera;
    cam.updateMatrixWorld();
    cam.getWorldDirection(dir);
    computeBasis(dir, basis);
    pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pv);

    rig.read(ctx.scene, lights);
    const sun = sunShadow(lights.sunDir.x, lights.sunDir.y, lights.sunDir.z);
    const normal = shared.uNormal.value;
    normal.set(basis.nx, basis.ny, basis.nz);
    const reduced = ctx.reduced();
    const tSec = frame.now / 1000;

    for (const d of pageDraws.values()) {
      const u = d.material.uniforms;
      (u.uRight!.value as THREE.Vector3).set(basis.rx, 0, basis.rz);
      (u.uUp!.value as THREE.Vector3).set(basis.ux, basis.uy, basis.uz);
      (u.uBack!.value as THREE.Vector3).set(basis.bx, 0, basis.bz);
      d.batch.begin();
    }
    shadows.begin();
    foundations.begin();
    pickList.length = 0;
    drawn = 0;
    const h = ctx.height;
    const alpha = frame.alpha;

    for (let i = 0; i < recCount; i++) {
      const r = recs[i] as Rec;
      const region = r.region;
      if (!region) continue;
      if (!region.valid) {
        refreshNeeded = true;
        continue;
      }
      let x = r.px;
      let z = r.pz;
      if (r.moving) {
        ctx.interp.pos(r, alpha, tmpPos);
        x = tmpPos.x;
        z = tmpPos.y;
      }

      // ground under the feet (a footprint stands on the ground at its front edge)
      const gy = h.at(x, z);
      let lift = 0;
      if (r.air) lift = AIR_LIFT + (reduced ? 0 : 0.07 * Math.sin(tSec * 2.2 + r.id * 1.7));
      const fy = gy + lift + FOOT_LIFT;

      // cull: a sphere around the quad
      const reach = Math.max(r.w, r.h) * 0.8 + 0.6 + (r.fw > 0 ? 0 : 0.4);
      sphere.center.set(x - basis.bx * r.h * 0.2, fy + r.h * 0.4, z - basis.bz * r.h * 0.2);
      sphere.radius = reach;
      if (!frustum.intersectsSphere(sphere)) continue;
      drawn++;

      const draw = drawFor(region.page);
      const bt = draw.batch;
      const k = bt.next();
      bt.set3(0, k, x, fy, z);
      bt.set3(1, k, r.w, r.h, r.anchor);
      uvRect(region.x, region.y, region.w, region.h, region.page.size, r.mirrored, uv);
      bt.set4(2, k, uv[0], uv[1], uv[2], uv[3]);
      if (r.dim) bt.set4(3, k, dimTint[0], dimTint[1], dimTint[2], r.opacity);
      else bt.set4(3, k, 1, 1, 1, r.opacity);

      if (r.foundation) {
        const f = foundations.next();
        const fx = r.cx;
        const fz = r.cz;
        const hx = Math.max(0.5, r.fw / 2);
        const hz = Math.max(0.5, r.fh / 2);
        foundations.set3(0, f, fx, h.at(fx, fz), fz);
        foundations.set4(1, f, r.fw / 2 + 0.08, r.fh / 2 + 0.08, 0, r.dim ? 0.5 : 0.62);
        foundations.set4(2, f, 6, (h.at(fx + hx, fz) - h.at(fx - hx, fz)) / (2 * hx), (h.at(fx, fz + hz) - h.at(fx, fz - hz)) / (2 * hz), 0.78);
      }

      if (r.shadow) {
        const sp = shadows.next();
        let slx = 0;
        let slz = 0;
        if (r.fw > 0) {
          const sc = r.kind === 'resource' ? 0.8 : 1;
          footprintShadow(shadowShape, r.cx, r.cz, r.fw * sc, r.fh * sc, r.kind === 'resource' ? r.h * 0.6 : r.h, sun);
          if (r.kind === 'resource') shadowShape.alpha *= 0.8;
          const hx = Math.max(0.5, r.fw / 2);
          const hz = Math.max(0.5, r.fh / 2);
          slx = (h.at(r.cx + hx, r.cz) - h.at(r.cx - hx, r.cz)) / (2 * hx);
          slz = (h.at(r.cx, r.cz + hz) - h.at(r.cx, r.cz - hz)) / (2 * hz);
        } else {
          unitShadow(shadowShape, x, z, r.radius + 0.15, r.bodyH, r.air, sun);
          slx = (h.at(x + 0.4, z) - h.at(x - 0.4, z)) / 0.8;
          slz = (h.at(x, z + 0.4) - h.at(x, z - 0.4)) / 0.8;
        }
        const baseY = r.fw > 0 ? h.at(r.cx, r.cz) : gy;
        // a shadow lies on the ground, whatever the sprite is doing above it
        shadows.set3(0, sp, shadowShape.cx, baseY, shadowShape.cz);
        shadows.set4(1, sp, shadowShape.rx, shadowShape.rz, shadowShape.rot, shadowShape.alpha * r.opacity);
        shadows.set4(2, sp, shadowShape.n, slx, slz, 0);
      }

      if (r.pickable) {
        let p = pickPool[pickList.length];
        if (!p) {
          p = { key: '', kind: 'unit', wx: 0, wy: 0, lift: 0, w: 0, h: 0, fw: 0, fh: 0 };
          pickPool.push(p);
        }
        p.key = r.key;
        p.kind = r.kind;
        p.wx = r.fw > 0 ? r.cx : x;
        p.wy = r.fw > 0 ? r.cz : z;
        p.lift = lift;
        p.w = r.bodyW;
        p.h = r.bodyH;
        p.fw = r.fw;
        p.fh = r.fh;
        pickList.push(p);
      }
    }

    for (const d of pageDraws.values()) d.batch.end();
    shadows.end();
    foundations.end();
    atlas.flush();
  }

  function dispose(): void {
    ctx.scene.remove(group);
    for (const d of pageDraws.values()) {
      d.batch.dispose();
      d.material.dispose();
    }
    pageDraws.clear();
    shadows.dispose();
    shadowMat.dispose();
    foundations.dispose();
    foundMat.dispose();
    quad.dispose();
    atlas.dispose();
    recs.length = 0;
    recCount = 0;
    pickList.length = 0;
  }

  return {
    group,
    update,
    dispose,
    pickables: () => pickList,
    stats: () => ({ records: recCount, drawn, pending, pages: atlas.pages.length, sprites: atlas.count, drawCalls: [...pageDraws.values()].filter((d) => d.batch.count > 0).length + (shadows.count > 0 ? 1 : 0) + (foundations.count > 0 ? 1 : 0) }),
  };
}

export const createEntityLayer: LayerFactory = createEntityLayerImpl;
