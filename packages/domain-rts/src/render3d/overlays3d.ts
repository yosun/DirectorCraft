import * as THREE from 'three';
import { inBounds, footprintOrigin } from '../sim/map';
import { parseEntityKey, type EngineEvent, type EngineState, type Entity } from '../sim/state';
import { relationOf } from '../render/engineView';
import { buildingDefFor, evaluatePlacement, snapFootprintOrigin, type PlacementEval } from '../render/placement';
import type { RtsTokens } from '../render/tokens';
import { PITCH_DEG, groundPoint, project, type Pose, type ScreenPoint } from './camera3d';
import type { Frame3d, Layer3d, LayerFactory, Layer3dContext, Pickable } from './frame';
import {
  Batch,
  DECAL_LIFT,
  EffectPool,
  FxKind,
  PING_MS,
  ProjectileTracker,
  barPlan,
  barQuad,
  billboard,
  dashedRibbon,
  discFan,
  flatQuad,
  hash01,
  hpClass,
  overlayPalette,
  pingAge,
  pingColourKey,
  pingRadius,
  projectileClass,
  rectFill,
  rectOutline,
  relationLin,
  ringRibbon,
  segmentRibbon,
  softDiscPixels,
  solidTri,
  stripQuad,
  wallQuad,
  type BarPlan,
  type Lin,
  type OverlayPalette,
  type OverlayPing,
  type PingKind,
} from './overlays3d-geom';
import { CombatWatcher, type CastHit } from './overlays3d-combat';
import { GhostSprites, ghostCorners, tintOf } from './overlays3d-ghost';
import { orderColourSlot, orderPoint } from './overlays3d-orders';

/**
 * OVERLAYS (W5). Everything that is drawn over the map and is not terrain, a sprite or fog: selection, hover and flagged rings,
 * health bars, order lines and rally flags, the building placement ghost, the armed-target tile, pings, shots with trails,
 * hit sparks, smoke where things died and spell effects.
 *
 * HOW IT IS DRAWN. Three dynamic batches, each one draw call, rebuilt every frame into preallocated typed arrays (no allocation in
 * the frame loop):
 *  - decals: strips and fills draped over the terrain (every vertex at `ctx.height.at` plus a small lift, with a polygon offset
 *    so they never z-fight with the ground). Rings, grid lines, ping rings, order lines.
 *  - fx: upright and camera-facing quads in the world, depth-tested: flags, shots, trails, sparks, smoke, the ghost's walls.
 *  - hud: camera-facing bars above heads, never hidden by the world.
 * All of them are drawn after the fog sheets (renderOrder 1000+): overlays are not dimmed by fog, like in the 2D view.
 *
 * WIRING (W1). The layer reads the engine events itself (`ctx.engine.subscribeEvents`, unsubscribed in `dispose`).
 *  - PINGS come on the frame: `Frame3dWithPings.pings` (what `Rts3dRenderer` already passes; `born` on the `frame.now` clock). When
 *    the frame has no `pings` the layer falls back to `source.activePings(now)`, then to its own list (`addPing`, fed by the
 *    engine's alert events only).
 *  - `setOverlaySource(layer, { pickables })` is optional: with the entity layer's `pickables()` a health bar stands exactly above
 *    the top of the drawn sprite (key, `h`, `lift`). Without it the bar height comes from `frame.ts` defaults / a footprint guess.
 * `ctx.interp` must be updated once per frame by the renderer before the layers run (the overlay layer only reads it).
 */

/** What W1 hands the overlay layer. Both members are optional. */
export interface OverlaySource {
  activePings?(now: number): readonly OverlayPing[];
  pickables?(): readonly Pickable[];
}

export interface OverlayLayer extends Layer3d {
  setSource(source: OverlaySource | null): void;
  /** A ground ping at world tile coordinates. Only used when no `activePings` source is set. */
  addPing(x: number, y: number, kind: PingKind, now: number): void;
  /** Counters of the last frame, for tests and the perf harness. */
  readonly stats: { readonly decalVerts: number; readonly fxVerts: number; readonly hudVerts: number; readonly dropped: number; readonly effects: number };
}

/** Hands the layer its source. A no-op for a layer that is not an overlay layer. */
export function setOverlaySource(layer: Layer3d, source: OverlaySource | null): void {
  (layer as Partial<OverlayLayer>).setSource?.(source);
}

/** The pose of the camera the frame is drawn with, read back from the three.js camera (so the eased look-at height is honoured). */
export function poseOf(frame: Pick<Frame3d, 'camera' | 'viewport' | 'threeCamera'>): Pose {
  const c = frame.threeCamera;
  const cam = frame.camera;
  const dist = Math.max(0.001, (c.position.z - cam.y) / COS_P);
  const h = Math.max(1, frame.viewport.h);
  return { cx: c.position.x, cy: c.position.y, cz: c.position.z, tx: cam.x, ty: c.position.y - dist * SIN_P, tz: cam.y, dist, focal: h / 2 / Math.tan((c.fov * Math.PI) / 360), w: Math.max(1, frame.viewport.w), h };
}

const SIN_P = Math.sin((PITCH_DEG * Math.PI) / 180);
const COS_P = Math.cos((PITCH_DEG * Math.PI) / 180);
/** The camera never yaws: its right vector is +X, its up vector tilts back with the pitch, it looks along (0, -SIN_P, -COS_P). */
const UP_Y = COS_P;
const UP_Z = -SIN_P;

const AIR_LIFT = 22 / 32;
const MAX_ORDER_LINES = 24;
const MAX_LOCAL_PINGS = 32;
const CULL_PX = 140;
/** Ground-level things we draw a ring or bar for, in the order the 2D renderer shows them. */
const RENDER_DECAL = 1000;
const RENDER_FX = 1010;
const RENDER_HUD = 1100;

interface Pass {
  readonly batch: Batch;
  readonly geometry: THREE.BufferGeometry;
  readonly mesh: THREE.Mesh;
  readonly position: THREE.BufferAttribute;
  readonly colour: THREE.BufferAttribute;
  readonly uv: THREE.BufferAttribute;
  readonly index: THREE.BufferAttribute;
}

function makePass(batch: Batch, material: THREE.Material, order: number): Pass {
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(batch.pos, 3).setUsage(THREE.DynamicDrawUsage);
  const colour = new THREE.BufferAttribute(batch.col, 4).setUsage(THREE.DynamicDrawUsage);
  const uv = new THREE.BufferAttribute(batch.uv, 2).setUsage(THREE.DynamicDrawUsage);
  const index = new THREE.BufferAttribute(batch.idx, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('color', colour);
  geometry.setAttribute('uv', uv);
  geometry.setIndex(index);
  geometry.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  mesh.visible = false;
  return { batch, geometry, mesh, position, colour, uv, index };
}

/** Uploads only the used part of the batch. */
function flush(p: Pass): void {
  const b = p.batch;
  p.mesh.visible = b.iCount > 0;
  p.geometry.setDrawRange(0, b.iCount);
  if (b.iCount === 0) return;
  const set = (a: THREE.BufferAttribute, n: number): void => {
    a.clearUpdateRanges();
    a.addUpdateRange(0, n);
    a.needsUpdate = true;
  };
  set(p.position, b.vCount * 3);
  set(p.colour, b.vCount * 4);
  set(p.uv, b.vCount * 2);
  set(p.index, b.iCount);
}

function basicMaterial(opts: { map?: THREE.Texture; depthTest: boolean; offset?: boolean }): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: opts.depthTest,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    ...(opts.map ? { map: opts.map } : {}),
    ...(opts.offset ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 } : {}),
  });
}

interface BodyBox {
  readonly h: number;
  readonly lift: number;
}

class OverlayLayerImpl implements OverlayLayer {
  private readonly group = new THREE.Group();
  private readonly decals: Pass;
  private readonly fx: Pass;
  private readonly hud: Pass;
  private readonly discTexture: THREE.DataTexture;
  private readonly materials: THREE.Material[] = [];
  private unsub: (() => void) | null = null;
  private source: OverlaySource | null = null;
  private pingFeed: readonly OverlayPing[] | null = null;

  private pal: OverlayPalette | null = null;
  private palTokens: RtsTokens | null = null;
  private now = 0;
  private reduced = false;
  private wpp = 1 / 32;
  private pose: Pose | null = null;
  private readonly sp: ScreenPoint = { x: 0, y: 0, depth: 0 };
  private vw = 1;
  private vh = 1;

  private readonly effects = new EffectPool();
  private readonly tracker = new ProjectileTracker();
  private readonly watcher = new CombatWatcher();
  private readonly ghostSprites: GhostSprites;
  private readonly ghostGeometry = new THREE.BufferGeometry();
  private readonly ghostMaterial: THREE.MeshBasicMaterial;
  private readonly ghostMesh: THREE.Mesh;
  private readonly ghostPos = new Float32Array(12);
  private readonly localPings: OverlayPing[] = [];
  private readonly sel = new Set<number>();
  private readonly flagged = new Set<number>();
  private readonly bodies = new Map<number, BodyBox>();
  private readonly plan: BarPlan = { hp: -1, shield: -1, energy: -1, build: -1, node: -1 };
  private readonly xy = { x: 0, y: 0 };
  private readonly pos = { x: 0, y: 0 };
  private readonly gp = { x: 0, y: 0, h: 0 };
  private orderBudget = 0;
  private evalKey = '';
  private evalValue: PlacementEval | null = null;
  readonly stats = { decalVerts: 0, fxVerts: 0, hudVerts: 0, dropped: 0, effects: 0 };

  private readonly h: (x: number, z: number) => number;

  constructor(private readonly ctx: Layer3dContext) {
    this.h = (x, z) => ctx.height.at(x, z);
    this.discTexture = new THREE.DataTexture(softDiscPixels(32), 32, 32, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.discTexture.magFilter = THREE.LinearFilter;
    this.discTexture.minFilter = THREE.LinearFilter;
    this.discTexture.needsUpdate = true;
    const decalMat = basicMaterial({ depthTest: true, offset: true });
    const fxMat = basicMaterial({ map: this.discTexture, depthTest: true });
    const hudMat = basicMaterial({ map: this.discTexture, depthTest: false });
    this.materials.push(decalMat, fxMat, hudMat);
    this.decals = makePass(new Batch(60000), decalMat, RENDER_DECAL);
    this.fx = makePass(new Batch(24000), fxMat, RENDER_FX);
    this.hud = makePass(new Batch(24000), hudMat, RENDER_HUD);
    this.ghostSprites = new GhostSprites(ctx.engine.ruleset, ctx.createCanvas);
    this.ghostGeometry.setAttribute('position', new THREE.BufferAttribute(this.ghostPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.ghostGeometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    this.ghostGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.ghostMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.6, depthWrite: false, depthTest: true, side: THREE.DoubleSide, fog: false, toneMapped: false });
    this.ghostMesh = new THREE.Mesh(this.ghostGeometry, this.ghostMaterial);
    this.ghostMesh.frustumCulled = false;
    this.ghostMesh.renderOrder = RENDER_FX + 5;
    this.ghostMesh.visible = false;
    this.group.name = 'overlays';
    this.group.add(this.decals.mesh, this.fx.mesh, this.hud.mesh, this.ghostMesh);
    ctx.scene.add(this.group);
    this.unsub = ctx.engine.subscribeEvents((ev) => this.onEvent(ev));
  }

  setSource(source: OverlaySource | null): void {
    this.source = source;
  }

  addPing(x: number, y: number, kind: PingKind, now: number): void {
    const last = this.localPings[this.localPings.length - 1];
    if (last && last.kind === kind && now - last.born < 400 && Math.abs(last.x - x) < 1 && Math.abs(last.y - y) < 1) return;
    this.localPings.push({ x, y, kind, born: now });
    if (this.localPings.length > MAX_LOCAL_PINGS) this.localPings.shift();
  }

  // ------------------------------------------------------------------------------------------------------ events
  private onEvent(ev: EngineEvent): void {
    const pal = this.pal;
    if (!pal) return;
    const local = this.ctx.engine.localPlayer();
    const s = this.ctx.engine.state();
    if (ev.type === 'alert') {
      if (!this.pingFeed && !this.source?.activePings && (local < 0 || relationOf(s, local, ev.owner) !== 'enemy')) this.addPing(ev.x / 1000, ev.y / 1000, 'alert', this.now);
    } else if (ev.type === 'complete') {
      const e = s.entities[ev.id];
      if (e) this.effects.add(FxKind.Pulse, e.x / 1000, e.y / 1000, Math.max(1, e.fw / 2), pal.ok, this.now);
    } else if (ev.type === 'custom' && (ev.name === 'cast' || ev.name === 'spell')) {
      const d = ev.data as { x?: unknown; y?: unknown; spell?: unknown };
      if (typeof d.x === 'number' && typeof d.y === 'number') this.effects.add(FxKind.Pulse, d.x / 1000, d.y / 1000, 1.2, this.spellColour(typeof d.spell === 'string' ? d.spell : ''), this.now);
    } else if (ev.type === 'spawn' && ev.kind === 'corpse') {
      // something died here: smoke, sized by what it was (a building throws a bigger cloud)
      const x = ev.x / 1000;
      const y = ev.y / 1000;
      if (local >= 0 && this.ctx.engine.tileVisibility(Math.floor(x), Math.floor(y)) !== 'visible') return;
      const b = this.ctx.engine.ruleset.buildings.find((d) => d.id === ev.defId);
      this.effects.add(FxKind.Puff, x, y, b ? Math.max(b.footprint.w, b.footprint.h) * 0.6 : 0.55, pal.smoke, this.now);
    }
  }

  private spellColour(spellId: string): Lin {
    const pal = this.pal as OverlayPalette;
    const sp = this.ctx.engine.ruleset.spells.find((x) => x.id === spellId);
    switch (sp?.effect.kind) {
      case 'heal':
        return pal.spell.heal;
      case 'damage':
        return pal.spell.damage;
      case 'summon':
        return pal.spell.summon;
      case 'reveal':
        return pal.spell.reveal;
      default:
        return pal.spell.other;
    }
  }

  // ----------------------------------------------------------------------------------------------------- helpers
  /** Is the ground point (wx, wz) near enough to the screen to be worth drawing? */
  private onScreen(wx: number, wz: number, reach: number): boolean {
    const pose = this.pose as Pose;
    const y = this.h(wx, wz);
    project(pose, wx, y, wz, this.sp);
    const m = CULL_PX + (reach * pose.focal) / Math.max(0.5, this.sp.depth);
    return this.sp.depth > 0 && this.sp.x > -m && this.sp.y > -m && this.sp.x < this.vw + m && this.sp.y < this.vh + m;
  }

  private lin(slot: 'ok' | 'target' | 'bad' | 'accent' | 'warn' | 'text'): Lin {
    return (this.pal as OverlayPalette)[slot];
  }

  /** Height of the top of an entity above its feet (tiles), from the entity layer when it told us, else a guess. */
  private bodyOf(e: Entity): BodyBox {
    const known = this.bodies.get(e.id);
    if (known) return known;
    if (e.fw > 0) return { h: Math.max(e.fw, e.fh) * 0.75 + 0.5, lift: 0 };
    if (e.kind === 'resource') return { h: 1, lift: 0 };
    return { h: 1.35, lift: e.layer === 'air' ? AIR_LIFT : 0 };
  }

  // ------------------------------------------------------------------------------------------------------ frame
  update(frame: Frame3d): void {
    const tk = this.ctx.tokens();
    if (tk !== this.palTokens) {
      this.palTokens = tk;
      const next = overlayPalette(tk);
      if (!this.pal || this.pal.key !== next.key) this.pal = next;
    }
    const pal = this.pal as OverlayPalette;
    const engine = this.ctx.engine;
    const s = engine.state();
    const ui = frame.ui;
    const now = frame.now;
    this.now = now;
    this.pingFeed = (frame as Frame3d & { readonly pings?: readonly OverlayPing[] }).pings ?? null;
    this.reduced = this.ctx.reduced();
    this.vw = Math.max(1, frame.viewport.w);
    this.vh = Math.max(1, frame.viewport.h);
    const cam = frame.camera;
    const pose = poseOf(frame);
    this.pose = pose;
    this.wpp = pose.dist / pose.focal;
    const dec = this.decals.batch;
    const fx = this.fx.batch;
    const hud = this.hud.batch;
    dec.reset();
    fx.reset();
    hud.reset();

    // selection, hover and flagged sets
    this.sel.clear();
    for (const key of ui.selection) {
      const p = parseEntityKey(key);
      if (p) this.sel.add(p.id);
    }
    const hov = ui.hover ? (parseEntityKey(ui.hover)?.id ?? -1) : -1;
    this.flagged.clear();
    for (const key of ui.flagged ?? []) {
      const p = parseEntityKey(key);
      if (p) this.flagged.add(p.id);
    }
    this.bodies.clear();
    const picks = this.source?.pickables?.();
    if (picks) {
      for (const pk of picks) {
        const p = parseEntityKey(pk.key);
        const id = p ? p.id : Number(pk.key);
        if (Number.isFinite(id)) this.bodies.set(id, { h: pk.h, lift: pk.lift });
      }
    }

    this.ghostMesh.visible = false;
    this.tracker.begin();
    this.orderBudget = MAX_ORDER_LINES;
    const local = engine.localPlayer();
    const alpha = frame.alpha;

    for (const k in s.entities) {
      const e = s.entities[k] as Entity;
      const kind = e.kind;
      if (kind === 'corpse') continue;
      if (kind === 'projectile') {
        this.projectile(e, alpha, pal);
        continue;
      }
      if (engine.entityVisibility(e) !== 'visible') continue;
      let wx = e.x / 1000;
      let wz = e.y / 1000;
      if (kind === 'unit') {
        this.ctx.interp.pos(e, alpha, this.pos);
        wx = this.pos.x;
        wz = this.pos.y;
      }
      const reach = e.fw > 0 ? Math.max(e.fw, e.fh) : 2;
      if (!this.onScreen(wx, wz, reach + 2)) continue;
      const isSel = this.sel.has(e.id);
      const isHov = e.id === hov;
      const isFlag = this.flagged.size > 0 && this.flagged.has(e.id);
      const rel = relationOf(s, local, e.owner);
      if (isSel) this.ring(e, wx, wz, relationLin(pal, rel), 2.6, 1);
      else if (isHov) this.ring(e, wx, wz, pal.accent, 2, 0.9);
      if (isFlag) this.ring(e, wx, wz, pal.warn, 3.6, 1);
      if (isSel && rel === 'own') this.orders(e, wx, wz, s.entities, pal);
      if (kind === 'unit') {
        const o = e.orders[0];
        if (o && o.type === 'cast') this.channelRing(wx, wz, this.spellColour(o.spell), s.tick);
      }
      this.bar(e, wx, wz, isSel, isHov, pal);
    }
    this.tracker.end(this.projectileGone, this.projectileImpact);
    this.watcher.scan(s, engine.ruleset, this.instantHit, this.spellCast);

    if (ui.armed && ui.cursor && !ui.placement) this.armedTile(ui.cursor, s.tiles, pal);
    if (ui.placement?.point) this.placement(ui.placement, frame, pal);
    this.pings(now, pal);
    this.drawEffects(now, pal);

    this.stats.decalVerts = dec.vCount;
    this.stats.fxVerts = fx.vCount;
    this.stats.hudVerts = hud.vCount;
    this.stats.dropped = dec.dropped + fx.dropped + hud.dropped;
    this.stats.effects = this.effects.count;
    flush(this.decals);
    flush(this.fx);
    flush(this.hud);
  }

  // ------------------------------------------------------------------------------------------------------- rings
  /** A ring (units) or an outline (buildings and nodes) in `colour`, with a soft wider glow under it. `px` is the line width in screen pixels. */
  private ring(e: Entity, wx: number, wz: number, colour: Lin, px: number, a: number): void {
    const b = this.decals.batch;
    const w = px * this.wpp;
    b.tint(colour);
    if (e.fw > 0) {
      const o = footprintOrigin(e);
      const m = 0.1;
      rectOutline(b, this.h, o.tx - m, o.ty - m, o.tx + e.fw + m, o.ty + e.fh + m, w * 2.6, a * 0.22, DECAL_LIFT);
      rectOutline(b, this.h, o.tx - m, o.ty - m, o.tx + e.fw + m, o.ty + e.fh + m, w, a, DECAL_LIFT + 0.005);
    } else {
      const r = Math.max(0.4, e.radius / 1000 + 0.18);
      ringRibbon(b, this.h, wx, wz, r, r, w * 2.6, a * 0.22, DECAL_LIFT);
      ringRibbon(b, this.h, wx, wz, r, r, w, a, DECAL_LIFT + 0.005);
    }
  }

  private channelRing(wx: number, wz: number, colour: Lin, tick: number): void {
    const b = this.decals.batch;
    b.tint(colour);
    const r = this.reduced ? 0.75 : 0.6 + 0.2 * ((tick & 3) / 3);
    ringRibbon(b, this.h, wx, wz, r, r, 2 * this.wpp, 0.9, DECAL_LIFT + 0.01);
  }

  // -------------------------------------------------------------------------------------------------- orders
  private orders(e: Entity, wx: number, wz: number, entities: Record<string, Entity>, pal: OverlayPalette): void {
    const b = this.decals.batch;
    if (e.kind === 'building') {
      if (e.rally) this.rallyFlag(e, wx, wz, pal);
      return;
    }
    if (e.kind !== 'unit' || this.orderBudget <= 0) return;
    this.orderBudget--;
    let fx = wx;
    let fz = wz;
    const lineW = 1.6 * this.wpp;
    for (const o of e.orders) {
      if (!orderPoint(o, { entities }, this.xy)) continue;
      const slot = orderColourSlot(o.type);
      const colour = this.lin(slot);
      b.tint(colour);
      dashedRibbon(b, this.h, fx, fz, this.xy.x, this.xy.y, lineW, 0.6, 0.28, 0.2);
      // an X where the order ends
      const r = 0.2;
      segmentRibbon(b, this.h, this.xy.x - r, this.xy.y - r, this.xy.x + r, this.xy.y + r, 2.2 * this.wpp, 0.95, 0.95, DECAL_LIFT + 0.01, 0.5, 0);
      segmentRibbon(b, this.h, this.xy.x + r, this.xy.y - r, this.xy.x - r, this.xy.y + r, 2.2 * this.wpp, 0.95, 0.95, DECAL_LIFT + 0.01, 0.5, 0);
      fx = this.xy.x;
      fz = this.xy.y;
    }
  }

  private rallyFlag(e: Entity, wx: number, wz: number, pal: OverlayPalette): void {
    const r = e.rally as NonNullable<Entity['rally']>;
    const rx = r.x / 1000;
    const rz = r.y / 1000;
    const dec = this.decals.batch;
    dec.tint(pal.ok);
    dashedRibbon(dec, this.h, wx, wz, rx, rz, 1.6 * this.wpp, 0.6, 0.2, 0.2);
    ringRibbon(dec, this.h, rx, rz, 0.28, 0.28, 2 * this.wpp, 0.8, DECAL_LIFT + 0.01);
    const fx = this.fx.batch;
    const y0 = this.h(rx, rz);
    const hw = 1.8 * this.wpp;
    fx.tint(pal.text);
    stripQuad(fx, rx, y0, rz, rx, y0 + 1.15, rz, hw, 0, 0, 1, 1);
    fx.tint(pal.team[(((e.owner % 4) + 4) % 4) as 0 | 1 | 2 | 3]);
    solidTri(fx, rx, y0 + 1.15, rz, rx + 0.7, y0 + 0.92, rz, rx, y0 + 0.62, rz, 1);
  }

  // ------------------------------------------------------------------------------------------------------ bars
  private bar(e: Entity, wx: number, wz: number, isSel: boolean, isHov: boolean, pal: OverlayPalette): void {
    const plan = barPlan(e, isSel, isHov, this.plan);
    if (plan.hp < 0 && plan.build < 0 && plan.node < 0) return;
    const body = this.bodyOf(e);
    const ground = this.h(wx, wz);
    const wpp = this.wpp;
    // the bar sits above the sprite's head, 6 px clear of it, centred on the foot (buildings: on the footprint centre)
    const ax = wx;
    const ay = ground + body.lift + body.h + 6 * wpp * UP_Y;
    const az = wz + 6 * wpp * UP_Z;
    const tilePx = 1 / wpp;
    const worldW = e.fw > 0 ? Math.min(Math.max(e.fw, e.fh), 3) : Math.max(0.7, Math.min(1.4, e.radius / 1000 + 0.45));
    const w = Math.max(worldW, 16 * wpp);
    const hh = Math.max(3, tilePx / 9) * wpp;
    const pad = wpp;
    const b = this.hud.batch;
    const rowQuad = (row: number, frac: number, height: number, colour: Lin): void => {
      const t0 = row * (hh + pad * 2);
      b.tint(pal.barBack);
      barQuad(b, ax, ay, az, -w / 2 - pad, w / 2 + pad, t0 - pad, t0 + height + pad, 1, 0, 0, 0, UP_Y, UP_Z, 0.85);
      if (frac <= 0) return;
      b.tint(colour);
      barQuad(b, ax, ay, az, -w / 2, -w / 2 + w * frac, t0, t0 + height, 1, 0, 0, 0, UP_Y, UP_Z, 1);
    };
    if (plan.build >= 0) {
      rowQuad(0, plan.build, hh, pal.accent);
      return;
    }
    if (plan.node >= 0) {
      rowQuad(0, plan.node, hh, pal.ok);
      return;
    }
    rowQuad(0, plan.hp, hh, hpClass(plan.hp) === 0 ? pal.ok : hpClass(plan.hp) === 1 ? pal.warn : pal.bad);
    if (plan.shield >= 0) rowQuad(1, plan.shield, hh * 0.7, pal.shield);
    if (plan.energy >= 0) rowQuad(-1, plan.energy, hh * 0.7, pal.accent);
  }

  // ------------------------------------------------------------------------------------------------ projectiles
  private projectile(e: Entity, alpha: number, pal: OverlayPalette): void {
    const p = e.projectile;
    if (!p) return;
    const tx = p.tx / 1000;
    const tz = p.ty / 1000;
    const cls = projectileClass(p.damageType);
    const splashTiles = p.splash / 1000;
    if (this.ctx.engine.entityVisibility(e) !== 'visible') return;
    this.tracker.see(e.id, tx, tz, splashTiles, cls);
    this.ctx.interp.pos(e, alpha, this.pos);
    const x = this.pos.x;
    const z = this.pos.y;
    if (!this.onScreen(x, z, 3)) return;
    const dx = tx - x;
    const dz = tz - z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;
    const arc = p.splash > 0;
    const lift = arc ? Math.min(1, len / 6) * 0.5 + 0.2 : 0.38;
    const y = this.h(x, z) + lift;
    const wpp = this.wpp;
    const colour = pal.projectile[cls] as Lin;
    const fx = this.fx.batch;
    const tail = arc ? 0.36 : 1.2;
    // tail: a strip behind the head that fades out, as wide as 1.5 px at least; the side vector is across the line of sight
    const sx = uz * SIN_P;
    const sy = ux * COS_P;
    const sz = -ux * SIN_P;
    const sl = Math.hypot(sx, sy, sz) || 1;
    const half = Math.max(2 * wpp, arc ? 0.05 : 0.03);
    fx.tint(colour);
    stripQuad(fx, x - ux * tail, y, z - uz * tail, x, y, z, (sx / sl) * half, (sy / sl) * half, (sz / sl) * half, 0, 0.8);
    // head
    const r = arc ? 0.16 : Math.max(0.07, 3 * wpp);
    fx.tint(colour);
    billboard(fx, x, y, z, r, r, 1, 0, 0, 0, UP_Y, UP_Z, 1, true);
    // a small shadow on the ground gives the shot its height
    const dec = this.decals.batch;
    dec.tint(pal.shadow);
    discFan(dec, this.h, x, z, arc ? 0.18 : 0.1, arc ? 0.18 : 0.1, 0.32, 0, DECAL_LIFT, 12);
  }

  private readonly projectileGone = (id: number): boolean => this.ctx.engine.state().entities[id] === undefined;

  private readonly projectileImpact = (tx: number, tz: number, splash: number, cls: number): void => {
    const pal = this.pal;
    if (!pal) return;
    if (this.ctx.engine.localPlayer() >= 0 && this.ctx.engine.tileVisibility(Math.floor(tx), Math.floor(tz)) !== 'visible') return;
    if (splash > 0) this.effects.add(FxKind.Splash, tx, tz, Math.max(0.6, Math.min(3, splash)), pal.projectile[cls] as Lin, this.now);
    else this.effects.add(FxKind.Hit, tx, tz, 0.3, pal.projectile[cls] as Lin, this.now);
  };

  /** An attack without a projectile landed (melee, rifles): sparks at the target. */
  private readonly instantHit = (x: number, z: number, cls: number): void => {
    const pal = this.pal;
    if (!pal) return;
    if (this.ctx.engine.localPlayer() >= 0 && this.ctx.engine.tileVisibility(Math.floor(x), Math.floor(z)) !== 'visible') return;
    this.effects.add(FxKind.Hit, x, z, 0.3, pal.projectile[cls] as Lin, this.now);
  };

  /** A spell resolved: a bolt from the caster and a pulse where it lands. */
  private readonly spellCast = (c: CastHit): void => {
    const pal = this.pal;
    if (!pal) return;
    const sp = this.ctx.engine.ruleset.spells[c.spellIndex];
    if (!sp) return;
    if (this.ctx.engine.localPlayer() >= 0 && this.ctx.engine.tileVisibility(Math.floor(c.toX), Math.floor(c.toY)) !== 'visible' && this.ctx.engine.tileVisibility(Math.floor(c.fromX), Math.floor(c.fromY)) !== 'visible') return;
    const colour = this.spellColour(sp.id);
    const e = sp.effect as { radiusTiles?: number };
    const R = Math.max(1, Math.min(4, e.radiusTiles || 1.2));
    if (Math.hypot(c.toX - c.fromX, c.toY - c.fromY) > 0.5) this.effects.add(FxKind.Beam, c.fromX, c.fromY, 1, colour, this.now, undefined, c.toX, c.toY);
    this.effects.add(FxKind.Pulse, c.toX, c.toY, R, colour, this.now);
  };

  // -------------------------------------------------------------------------------------------------- the cursor
  private armedTile(cursor: { x: number; y: number }, tiles: EngineState['tiles'], pal: OverlayPalette): void {
    const pose = this.pose as Pose;
    const g = groundPoint(pose, cursor.x, cursor.y, this.h);
    const tx = Math.floor(g.x);
    const ty = Math.floor(g.y);
    if (!inBounds(tiles, tx, ty)) return;
    const b = this.decals.batch;
    b.tint(pal.target);
    rectFill(b, this.h, tx, ty, tx + 1, ty + 1, 0.16, 2, DECAL_LIFT);
    rectOutline(b, this.h, tx + 0.04, ty + 0.04, tx + 0.96, ty + 0.96, 2.2 * this.wpp, 0.95, DECAL_LIFT + 0.005);
  }

  private evaluate(archetypeId: string, tx: number, ty: number, tick: number): PlacementEval | null {
    const engine = this.ctx.engine;
    const key = `${archetypeId}|${tx}|${ty}|${tick}|${engine.localPlayer()}`;
    if (key === this.evalKey) return this.evalValue;
    const def = buildingDefFor(engine.ruleset, archetypeId);
    this.evalKey = key;
    this.evalValue = def ? evaluatePlacement(engine.state(), engine.ruleset, engine.localPlayer(), def, tx, ty) : null;
    return this.evalValue;
  }

  /** The building ghost: green or red tiles on the ground, a grid, an outline and a faint box where the building will stand. */
  private placement(pl: NonNullable<Frame3d['ui']['placement']>, frame: Frame3d, pal: OverlayPalette): void {
    const point = pl.point;
    if (!point) return;
    const engine = this.ctx.engine;
    const def = buildingDefFor(engine.ruleset, pl.archetypeId);
    if (!def) return;
    const g = groundPoint(this.pose as Pose, point.x, point.y, this.h);
    const o = snapFootprintOrigin(def, g.x, g.y);
    const ev = this.evaluate(pl.archetypeId, o.tx, o.ty, frame.tick);
    if (!ev) return;
    const valid = pl.preview ? pl.preview.valid : ev.valid;
    const anyBad = ev.cells.some((c) => !c.ok);
    const wpp = this.wpp;
    const dec = this.decals.batch;
    const good = pal.ok;
    const bad = pal.bad;
    // tiles: green when the building is allowed, otherwise red on the tiles at fault (all red when none is)
    for (const c of ev.cells) {
      const cellOk = valid ? true : anyBad ? c.ok : false;
      dec.tint(cellOk ? good : bad);
      rectFill(dec, this.h, c.tx + 0.03, c.ty + 0.03, c.tx + 0.97, c.ty + 0.97, 0.55, 2, DECAL_LIFT);
    }
    const fw = ev.def.footprint.w;
    const fh = ev.def.footprint.h;
    // the grid between the tiles
    dec.tint(pal.text);
    for (let i = 1; i < fw; i++) segmentRibbon(dec, this.h, ev.tx + i, ev.ty, ev.tx + i, ev.ty + fh, 1.2 * wpp, 0.35, 0.35, DECAL_LIFT + 0.004, 0.5, 0);
    for (let j = 1; j < fh; j++) segmentRibbon(dec, this.h, ev.tx, ev.ty + j, ev.tx + fw, ev.ty + j, 1.2 * wpp, 0.35, 0.35, DECAL_LIFT + 0.004, 0.5, 0);
    const edge = valid ? good : bad;
    dec.tint(edge);
    rectOutline(dec, this.h, ev.tx, ev.ty, ev.tx + fw, ev.ty + fh, 3.2 * wpp, 1, DECAL_LIFT + 0.008);
    const gx0 = ev.tx;
    const gx1 = ev.tx + fw;
    const gz0 = ev.ty;
    const gz1 = ev.ty + fh;
    // the building itself, translucent and tinted: the same art the entity layer paints, on the same footprint billboard
    const tex = this.palTokens ? this.ghostSprites.texture(ev.def.role, fw, fh, Math.max(0, engine.localPlayer()), this.palTokens) : null;
    if (tex) {
      const gy = this.h(ev.tx + fw / 2, ev.ty + fh / 2);
      ghostCorners(ev.tx, ev.ty, fw, fh, gy, (PITCH_DEG * Math.PI) / 180, this.ghostPos);
      (this.ghostGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      if (this.ghostMaterial.map !== tex) {
        this.ghostMaterial.map = tex;
        this.ghostMaterial.needsUpdate = true;
      }
      const t = tintOf(valid ? good : bad, valid ? 0.3 : 0.65);
      this.ghostMaterial.color.setRGB(t[0], t[1], t[2], THREE.LinearSRGBColorSpace);
      this.ghostMaterial.opacity = valid ? 0.68 : 0.6;
      this.ghostMesh.visible = true;
      return;
    }
    // no art: a translucent volume, the south wall and the roof, four posts
    const base = Math.max(this.h(gx0, gz0), this.h(gx1, gz0), this.h(gx0, gz1), this.h(gx1, gz1), this.h(ev.tx + fw / 2, ev.ty + fh / 2));
    const top = base + Math.min(2.4, 0.7 + 0.32 * Math.max(fw, fh));
    const fx = this.fx.batch;
    fx.tint(edge);
    wallQuad(fx, gx0, gz1, gx1, gz1, base, top, 0.22);
    flatQuad(fx, gx0, gz0, gx1, gz1, top, 0.16);
    const post = 0.9 * wpp;
    for (const [px, pz] of [[gx0, gz0], [gx1, gz0], [gx0, gz1], [gx1, gz1]] as const) stripQuad(fx, px, this.h(px, pz), pz, px, top, pz, post, 0, 0, 0.8, 0.8);
    segmentRibbon(fx, this.h, gx0, gz1, gx1, gz1, 1.6 * wpp, 0.9, 0.9, top, 0.5, 0, true);
    segmentRibbon(fx, this.h, gx0, gz0, gx1, gz0, 1.6 * wpp, 0.9, 0.9, top, 0.5, 0, true);
  }

  // ------------------------------------------------------------------------------------------------------ pings
  private pings(now: number, pal: OverlayPalette): void {
    const list = this.pingFeed ?? this.source?.activePings?.(now) ?? this.localPings;
    const b = this.decals.batch;
    for (let i = 0; i < list.length; i++) {
      const p = list[i] as OverlayPing;
      const age = pingAge(now, p.born);
      if (age < 0 || age >= 1) continue;
      const colour = pal[pingColourKey(p.kind)];
      b.tint(colour);
      const fade = 1 - age;
      const r = pingRadius(p.kind, age, this.reduced);
      ringRibbon(b, this.h, p.x, p.y, r, r, 2.6 * this.wpp, fade, DECAL_LIFT + 0.012);
      if (p.kind === 'alert') discFan(b, this.h, p.x, p.y, r, r, fade * 0.25, fade * 0.05, DECAL_LIFT + 0.006);
      if (!this.reduced && age > 0.2) {
        const r2 = pingRadius(p.kind, age - 0.2, false);
        ringRibbon(b, this.h, p.x, p.y, r2, r2, 1.6 * this.wpp, fade * 0.6, DECAL_LIFT + 0.012);
      }
    }
    this.localPings.length > 0 && this.pruneLocal(now);
  }

  private pruneLocal(now: number): void {
    while (this.localPings.length > 0 && now - (this.localPings[0] as OverlayPing).born >= PING_MS) this.localPings.shift();
  }

  // ---------------------------------------------------------------------------------------------------- effects
  private drawEffects(now: number, _pal: OverlayPalette): void {
    const pool = this.effects;
    pool.expire(now);
    const dec = this.decals.batch;
    const fx = this.fx.batch;
    const wpp = this.wpp;
    const reduced = this.reduced;
    const col: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < pool.count; i++) {
      const x = pool.x[i] as number;
      const z = pool.z[i] as number;
      if (!this.onScreen(x, z, (pool.radius[i] as number) + 2)) continue;
      const a = pool.age(i, now);
      const R = pool.radius[i] as number;
      const born = pool.born[i] as number;
      col[0] = pool.rgb[i * 3] as number;
      col[1] = pool.rgb[i * 3 + 1] as number;
      col[2] = pool.rgb[i * 3 + 2] as number;
      const g = this.h(x, z);
      const seed = Math.floor(born);
      switch (pool.kind[i] as number) {
        case FxKind.Pulse: {
          const r = (reduced ? 0.7 : 0.3 + a) * R;
          dec.tint(col);
          discFan(dec, this.h, x, z, r, r, (1 - a) * 0.3, (1 - a) * 0.08, DECAL_LIFT + 0.004);
          ringRibbon(dec, this.h, x, z, r, r, 3 * wpp, 1 - a, DECAL_LIFT + 0.01);
          if (!reduced) {
            fx.tint(col);
            for (let k = 0; k < 6; k++) {
              const ang = (k / 6) * Math.PI * 2 + born * 0.001;
              const rr = r * (1.05 + 0.25 * (1 - a));
              billboard(fx, x + Math.cos(ang) * rr, g + 0.15 + 0.6 * a, z + Math.sin(ang) * rr, 0.12, 0.12, 1, 0, 0, 0, UP_Y, UP_Z, 1 - a, true);
            }
          }
          break;
        }
        case FxKind.Hit: {
          // a flash where the blow lands (bright, gone in a fraction of a second), a ring of dust on the ground and sparks flying up
          const flash = Math.max(0, 1 - a * 2.2);
          dec.tint(col);
          discFan(dec, this.h, x, z, 0.4, 0.4, (1 - a) * 0.55, 0, DECAL_LIFT + 0.004, 14);
          fx.tint(_pal.text);
          if (flash > 0) billboard(fx, x, g + 0.45, z, 0.3 * (0.6 + 0.4 * flash), 0.3 * (0.6 + 0.4 * flash), 1, 0, 0, 0, UP_Y, UP_Z, flash, true);
          if (!reduced) {
            fx.tint(col);
            const t = (a * (pool.ttl[i] as number)) / 1000;
            for (let k = 0; k < 7; k++) {
              const ang = hash01(seed, k) * Math.PI * 2;
              const v = 1.2 + hash01(k, seed) * 1.6;
              const y = g + 0.4 + 2.6 * t - 7 * t * t;
              const sz = Math.max(0.11, 3 * wpp);
              billboard(fx, x + Math.cos(ang) * v * t, Math.max(g + 0.03, y), z + Math.sin(ang) * v * t, sz, sz, 1, 0, 0, 0, UP_Y, UP_Z, 1 - a * a, true);
            }
          }
          break;
        }
        case FxKind.Splash: {
          const r = reduced ? R * 0.7 : (0.2 + 0.8 * a) * R;
          dec.tint(col);
          discFan(dec, this.h, x, z, r, r, (1 - a) * 0.35, (1 - a) * 0.06, DECAL_LIFT + 0.004);
          ringRibbon(dec, this.h, x, z, r, r, 3 * wpp, 1 - a, DECAL_LIFT + 0.01);
          if (!reduced) {
            fx.tint(col);
            const t = (a * (pool.ttl[i] as number)) / 1000;
            for (let k = 0; k < 8; k++) {
              const ang = (k / 8) * Math.PI * 2 + hash01(seed, k) * 0.6;
              const v = (1 + hash01(k, seed)) * R * 1.4;
              const y = g + 0.2 + 2.6 * t - 7 * t * t;
              billboard(fx, x + Math.cos(ang) * v * t, Math.max(g + 0.02, y), z + Math.sin(ang) * v * t, 0.11, 0.11, 1, 0, 0, 0, UP_Y, UP_Z, 1 - a, true);
            }
          }
          break;
        }
        case FxKind.Puff: {
          // dust and smoke where something fell: a ring of dust on the ground and a few clouds that rise and spread
          dec.tint(col);
          discFan(dec, this.h, x, z, R * (0.5 + 0.8 * a), R * (0.5 + 0.8 * a), (1 - a) * 0.45, 0, DECAL_LIFT + 0.004, 18);
          fx.tint(col);
          if (reduced) {
            billboard(fx, x, g + 0.4 * R, z, 0.7 * R, 0.7 * R, 1, 0, 0, 0, UP_Y, UP_Z, (1 - a) * 0.6, true);
            break;
          }
          for (let k = 0; k < 6; k++) {
            const ox = (hash01(seed, k) - 0.5) * R * 1.3;
            const oz = (hash01(k + 7, seed) - 0.5) * R * 1.3;
            const rise = (0.35 + hash01(seed + 3, k) * 0.6) * a * (1 + R * 0.7);
            const size = (0.38 + 0.55 * a) * R * (0.75 + hash01(k, seed + 5) * 0.6);
            billboard(fx, x + ox, g + 0.3 * R + rise, z + oz, size, size, 1, 0, 0, 0, UP_Y, UP_Z, (1 - a) * 0.8, true);
          }
          break;
        }
        case FxKind.Beam: {
          const x2 = pool.x2[i] as number;
          const z2 = pool.z2[i] as number;
          const y0 = g + 0.95;
          const y1 = this.h(x2, z2) + 0.55;
          const dx = x2 - x;
          const dy = y1 - y0;
          const dz = z2 - z;
          // side vector across the line of sight: d x forward, forward = (0, -SIN_P, -COS_P)
          const sx = dy * -COS_P - dz * -SIN_P;
          const sy = dz * 0 - dx * -COS_P;
          const sz = dx * -SIN_P - dy * 0;
          const sl = Math.hypot(sx, sy, sz) || 1;
          const fade = 1 - a * a;
          const wide = Math.max(4.5 * wpp, 0.09) * (reduced ? 1 : 1 + 0.5 * (1 - a));
          const core = Math.max(1.6 * wpp, 0.035);
          fx.tint(col);
          stripQuad(fx, x, y0, z, x2, y1, z2, (sx / sl) * wide, (sy / sl) * wide, (sz / sl) * wide, 0.28 * fade, 0.5 * fade);
          fx.tint(_pal.text);
          stripQuad(fx, x, y0, z, x2, y1, z2, (sx / sl) * core, (sy / sl) * core, (sz / sl) * core, 0.6 * fade, fade);
          fx.tint(col);
          billboard(fx, x2, y1, z2, 0.28 * (1 - a * 0.5), 0.28 * (1 - a * 0.5), 1, 0, 0, 0, UP_Y, UP_Z, fade, true);
          break;
        }
        default:
          break;
      }
    }
  }

  dispose(): void {
    this.unsub?.();
    this.unsub = null;
    this.ctx.scene.remove(this.group);
    for (const p of [this.decals, this.fx, this.hud]) p.geometry.dispose();
    for (const m of this.materials) m.dispose();
    this.discTexture.dispose();
    this.ghostGeometry.dispose();
    this.ghostMaterial.dispose();
    this.ghostSprites.clear();
    this.effects.clear();
    this.tracker.clear();
    this.watcher.reset();
    this.localPings.length = 0;
  }
}

export const createOverlayLayer: LayerFactory = (ctx) => new OverlayLayerImpl(ctx);
