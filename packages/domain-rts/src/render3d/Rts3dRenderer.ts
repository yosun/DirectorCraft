import * as THREE from 'three';
import type { PlacementPreview, Point, Rect } from '@directorcraft/core';
import { nodeUnder } from '../sim/economy';
import { inBounds } from '../sim/map';
import { entityKey, parseEntityKey, type EngineEvent, type Entity } from '../sim/state';
import { createLocalCamera, type CameraState, type CameraStore, type Size } from '../render/camera';
import { createDomCanvas, type ArtImage, type ArtPack, type CreateCanvas } from '../render/canvasTypes';
import type { RGB } from '../render/color';
import { relationOf, type EngineView } from '../render/engineView';
import { Interpolator } from '../render/interp';
import { buildingDefFor, evaluatePlacement, snapFootprintOrigin, type PlacementEval } from '../render/placement';
import { PICK_ENTITY_FILTERS, type UiState } from '../render/renderer';
import { tokensKey, type RtsTokens } from '../render/tokens';
import {
  FOV_DEG,
  clampCamera3d,
  groundPoint,
  makePose,
  minZoomFor,
  pickAt,
  pickBoxes,
  project,
  selectInRect,
  visibleQuad,
  type HeightFn,
  type PickItem,
  type Pose,
} from './camera3d';
import { createEntityLayer } from './entities3d';
import { createFogLayer } from './fog3d';
import { createHeightHolder, type Frame3d, type Layer3d, type LayerFactory, type Pickable } from './frame';
import { createOverlayLayer, setOverlaySource } from './overlays3d';
import type { PingKind, RtsPing, RtsRendererApi } from './rendererApi';
import { createTerrainLayer } from './terrain3d';

/** The frame as the layers get it: `Frame3d` plus the live pings (move, target and alert rings the surface and the engine raised). */
export interface Frame3dWithPings extends Frame3d {
  readonly pings: readonly RtsPing[];
}

export interface Rts3dDeps {
  readonly engine: EngineView;
  readonly camera?: CameraStore;
  readonly art?: ArtPack;
  readonly recolour?: (img: ArtImage, team: RGB) => ArtImage;
  readonly createCanvas?: CreateCanvas;
  readonly reducedMotion?: () => boolean;
  /** Bottom to top. Default: terrain, entities, fog and light, overlays. Tests pass their own. */
  readonly layers?: readonly LayerFactory[];
}

const PING_MS = 900;
/** Time constant (s) of the look-at height easing, so the view does not jerk over a cliff edge. */
const FOCUS_EASE_S = 0.18;

const NOT_IN_GAME: PlacementPreview = { valid: false, reason: 'That building is not part of this game.' };
const verdictOf = (ev: PlacementEval): PlacementPreview => (ev.valid ? { valid: true } : { valid: false, reason: ev.reason ?? 'It cannot be built there.' });

export const DEFAULT_LAYERS: readonly LayerFactory[] = [createTerrainLayer, createEntityLayer, createFogLayer, createOverlayLayer];

/**
 * What the entity layer would report for the engine's entities, from the engine alone: used until (and unless) the entity layer
 * fills `pickables()`. Sizes are the simple ones: a unit is as wide as its radius and a tile and a tile tall; a building as wide as
 * its footprint.
 */
export function derivePickables(engine: EngineView, interp: Interpolator, alpha: number): Pickable[] {
  const s = engine.state();
  const out: Pickable[] = [];
  for (const k in s.entities) {
    const e = s.entities[k] as Entity;
    if (e.kind !== 'unit' && e.kind !== 'building' && e.kind !== 'resource') continue;
    if (engine.entityVisibility(e) === 'hidden') continue;
    if (e.kind === 'unit') {
      const p = interp.pos(e, alpha);
      out.push({ key: entityKey(e), kind: 'unit', wx: p.x, wy: p.y, lift: e.layer === 'air' ? 1.2 : 0, w: Math.max(0.6, (2 * e.radius) / 1000 + 0.3), h: 1.1, fw: 0, fh: 0 });
    } else {
      out.push({ key: entityKey(e), kind: e.kind, wx: e.x / 1000, wy: e.y / 1000, lift: 0, w: Math.max(1, e.fw), h: Math.max(1, Math.max(e.fw, e.fh) * 0.9), fw: e.fw, fh: e.fh });
    }
  }
  return out;
}

/**
 * The 3D map: a three.js scene drawn by a stack of layers (terrain, entities, fog and light, overlays) through a tilted
 * perspective camera. Public surface and semantics match `RtsRenderer`: the camera state is still the look-at tile and zoom,
 * the contract methods still answer in viewport CSS px and world tiles.
 *
 * The WebGL context is made by `attach(canvas)`. Without it (tests, a headless check) every contract method still works.
 */
export class Rts3dRenderer implements RtsRendererApi {
  readonly engine: EngineView;
  readonly scene = new THREE.Scene();
  readonly threeCamera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.5, 400);
  readonly height = createHeightHolder();
  readonly interp = new Interpolator();

  private cam: CameraStore;
  private readonly localCam: CameraStore;
  private camUnsub: (() => void) | null = null;
  private readonly camListeners = new Set<() => void>();
  private readonly artPack: ArtPack | undefined;
  private readonly recolour: Rts3dDeps['recolour'];
  private readonly createCanvas: CreateCanvas;
  private readonly reduced: () => boolean;
  private readonly factories: readonly LayerFactory[];
  private layers: Layer3d[] = [];
  private failed = new Set<Layer3d>();
  private gl: THREE.WebGLRenderer | null = null;
  private glCanvas: HTMLCanvasElement | null = null;
  private lost = false;

  private size: Size = { w: 1, h: 1 };
  private dpr = 1;
  private tk: RtsTokens | null = null;
  private tkey = '';
  private alpha = 1;
  private nowMs = 0;
  private lastNow = 0;
  private focusH = 0;
  private focusInit = false;
  private pings: RtsPing[] = [];
  private unsubEvents: (() => void) | null = null;
  private picks: readonly Pickable[] | null = null;
  private pickTick = -1;
  private pickAlpha = -1;
  private mapW = 0;
  private mapH = 0;
  private artHits = 0;
  private artMisses = 0;
  private lastDrawn = 0;

  constructor(deps: Rts3dDeps) {
    this.engine = deps.engine;
    this.localCam = createLocalCamera();
    this.cam = deps.camera ?? this.localCam;
    this.camUnsub = this.cam.subscribe(() => this.camListeners.forEach((l) => l()));
    this.artPack = deps.art;
    this.recolour = deps.recolour;
    this.createCanvas = deps.createCanvas ?? createDomCanvas;
    this.reduced = deps.reducedMotion ?? (() => false);
    this.factories = deps.layers ?? DEFAULT_LAYERS;
    this.threeCamera.up.set(0, 1, 0);
    this.unsubEvents = this.engine.subscribeEvents((ev) => this.onEvent(ev));
    this.camera.set(this.fit(this.camera.get()));
  }

  // ------------------------------------------------------------------------------------------------ lifecycle
  /**
   * Creates the WebGL renderer on `canvas` and builds the layers. Returns false (and leaves everything as it was) when WebGL
   * cannot be had; the caller falls back to the 2D view.
   */
  attach(canvas: HTMLCanvasElement): boolean {
    this.detach();
    try {
      const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
      gl.setPixelRatio(this.dpr);
      gl.setSize(this.size.w, this.size.h, false);
      gl.shadowMap.enabled = true;
      gl.shadowMap.type = THREE.PCFShadowMap;
      this.gl = gl;
      this.glCanvas = canvas;
      this.lost = false;
      canvas.addEventListener('webglcontextlost', this.onLost);
      canvas.addEventListener('webglcontextrestored', this.onRestored);
    } catch {
      this.gl = null;
      this.glCanvas = null;
      return false;
    }
    this.ensureLayers();
    return true;
  }

  /** Releases the GL context and the layers (the view unmounted or switched to 2D). The renderer can be attached again. */
  detach(): void {
    this.disposeLayers();
    if (this.glCanvas) {
      this.glCanvas.removeEventListener('webglcontextlost', this.onLost);
      this.glCanvas.removeEventListener('webglcontextrestored', this.onRestored);
    }
    if (this.gl) {
      this.gl.dispose();
      this.gl.forceContextLoss();
    }
    this.gl = null;
    this.glCanvas = null;
  }

  dispose(): void {
    this.detach();
    this.unsubEvents?.();
    this.unsubEvents = null;
    this.camUnsub?.();
    this.camUnsub = null;
  }

  private readonly onLost = (ev: Event): void => {
    ev.preventDefault();
    this.lost = true;
  };
  private readonly onRestored = (): void => {
    this.lost = false;
    // the layers' GPU resources are gone with the context: build them again
    this.disposeLayers();
    this.ensureLayers();
  };

  /** True while the browser has taken the GL context away. */
  get contextLost(): boolean {
    return this.lost;
  }
  /** The raw WebGL context (read-only hook for tests that simulate a context loss). */
  get glContext(): WebGLRenderingContext | WebGL2RenderingContext | null {
    return this.gl ? (this.gl.getContext() as WebGLRenderingContext | WebGL2RenderingContext) : null;
  }
  get attached(): boolean {
    return this.gl !== null;
  }

  private ensureLayers(): void {
    if (this.layers.length > 0 || this.factories.length === 0) return;
    const ctx = {
      engine: this.engine,
      scene: this.scene,
      tokens: (): RtsTokens => this.tk as RtsTokens,
      reduced: this.reduced,
      createCanvas: this.createCanvas,
      art: this.artPack ? (slot: string): ArtImage | undefined => this.lookupArt(slot) : undefined,
      recolour: this.recolour,
      height: this.height,
      interp: this.interp,
    };
    for (const make of this.factories) this.layers.push(make(ctx));
    // the overlay layer stands health bars on the entity layer's real body heights
    for (const l of this.layers) setOverlaySource(l, { pickables: () => this.picks ?? [] });
  }

  private lookupArt(slot: string): ArtImage | undefined {
    const img = this.artPack?.(slot);
    if (img) this.artHits++;
    else this.artMisses++;
    return img;
  }
  /** Where the art came from so far: the pack for all, for none, or both. */
  get artStatus(): 'placeholder' | 'mixed' | 'pack' {
    return this.artHits === 0 ? 'placeholder' : this.artMisses === 0 ? 'pack' : 'mixed';
  }

  private disposeLayers(): void {
    for (const l of this.layers) {
      try {
        l.dispose();
      } catch (err) {
        console.error('rts3d: a layer failed to dispose', err);
      }
    }
    this.layers = [];
    this.failed.clear();
    this.picks = null;
  }

  // ------------------------------------------------------------------------------------------------ camera
  get camera(): CameraStore {
    return this.cam;
  }

  /** Use the surface's camera (view state saved per domain). Null goes back to the local one. A camera still at the origin moves to the player's start. */
  bindCamera(store: CameraStore | null): void {
    const next = store ?? this.localCam;
    if (next === this.cam) return;
    this.camUnsub?.();
    this.cam = next;
    this.camUnsub = next.subscribe(() => this.camListeners.forEach((l) => l()));
    const c = next.get();
    if (c.x === 0 && c.y === 0) {
      const start = this.engine.state().map.starts[Math.max(0, this.engine.localPlayer())];
      if (start) next.set(this.fit({ x: start.x + 0.5, y: start.y + 0.5, zoom: c.zoom }));
    } else next.set(this.fit(c));
    this.focusInit = false;
    this.camListeners.forEach((l) => l());
  }

  subscribeCamera(listener: () => void): () => void {
    this.camListeners.add(listener);
    return () => void this.camListeners.delete(listener);
  }

  setViewport(size: Size, dpr = 1): void {
    this.size = { w: Math.max(1, size.w), h: Math.max(1, size.h) };
    this.dpr = Math.max(1, dpr);
    if (this.gl) {
      this.gl.setPixelRatio(this.dpr);
      this.gl.setSize(this.size.w, this.size.h, false);
    }
    this.camera.set(this.fit(this.camera.get()));
  }
  get viewport(): Size {
    return this.size;
  }

  setTokens(t: RtsTokens): void {
    const k = tokensKey(t);
    if (k !== this.tkey) {
      this.tk = t;
      this.tkey = k;
    } else this.tk = t;
  }
  get tokens(): RtsTokens | null {
    return this.tk;
  }

  private fit(cam: CameraState): CameraState {
    const s = this.engine.state();
    return clampCamera3d(cam, this.size, { w: s.tiles.w, h: s.tiles.h });
  }

  /** Writes a camera, clamped to the map and the viewport. */
  setCamera(cam: CameraState): void {
    this.camera.set(this.fit(cam));
  }

  /** The smallest zoom at which the view still lies inside the map (plus a small margin) for this viewport. */
  get minZoom(): number {
    const s = this.engine.state();
    return minZoomFor(this.size, { w: s.tiles.w, h: s.tiles.h });
  }

  /** Height of the ground the camera looks at (eased). */
  get focusHeight(): number {
    return this.focusH;
  }

  /** The pose of the camera now. */
  pose(): Pose {
    return makePose(this.camera.get(), this.size, this.focusH);
  }
  private readonly heightFn: HeightFn = (x, y) => this.height.at(x, y);

  /** The ground the view shows, as a polygon in tiles (for the minimap). */
  visibleQuad(): ReadonlyArray<{ readonly x: number; readonly y: number }> {
    return visibleQuad(this.camera.get(), this.size, this.focusH, this.heightFn);
  }

  // ------------------------------------------------------------------------------------------------ events and pings
  private onEvent(ev: EngineEvent): void {
    if (ev.type !== 'alert') return;
    const local = this.engine.localPlayer();
    if (local < 0 || relationOf(this.engine.state(), local, ev.owner) !== 'enemy') this.addPing(ev.x / 1000, ev.y / 1000, 'alert', this.nowMs);
  }

  /** A ground ping at world tile coordinates (command acknowledgement, alert). */
  addPing(x: number, y: number, kind: PingKind, now = this.nowMs): void {
    // the engine's alert and the surface's alert for the same attack arrive together: one ring, not two
    const last = this.pings[this.pings.length - 1];
    if (last && last.kind === kind && now - last.born < 400 && Math.abs(last.x - x) < 1 && Math.abs(last.y - y) < 1) return;
    this.pings.push({ x, y, kind, born: now });
    if (this.pings.length > 32) this.pings.shift();
  }
  activePings(now: number): readonly RtsPing[] {
    return this.pings.filter((p) => now - p.born < PING_MS);
  }

  // ------------------------------------------------------------------------------------------------ picking
  /** What the picking works from: the entity layer's report of what it drew, or the engine's own entities until it reports. */
  private pickables(): readonly Pickable[] {
    const drawn = this.picks;
    if (drawn) return drawn;
    const tick = this.engine.tick();
    const alpha = this.reduced() ? 1 : this.engine.alpha();
    if (!this.derived || this.pickTick !== tick || this.pickAlpha !== alpha) {
      this.interp.update(this.engine.state());
      this.derived = derivePickables(this.engine, this.interp, alpha);
      this.pickTick = tick;
      this.pickAlpha = alpha;
    }
    return this.derived;
  }
  private derived: Pickable[] | null = null;

  private hittable(e: Entity): boolean {
    if (e.kind !== 'unit' && e.kind !== 'building' && e.kind !== 'resource') return false;
    const v = this.engine.entityVisibility(e);
    return v === 'visible' || (v === 'remembered' && e.kind === 'resource');
  }

  private items(): PickItem[] {
    const pose = this.pose();
    const s = this.engine.state();
    const local = this.engine.localPlayer();
    const out: PickItem[] = [];
    for (const p of this.pickables()) {
      const ref = parseEntityKey(p.key);
      const e = ref ? s.entities[ref.id] : undefined;
      if (!e || entityKey(e) !== p.key || !this.hittable(e)) continue;
      const rank = e.kind === 'unit' ? (e.layer === 'air' ? 4 : 3) : e.kind === 'building' ? 2 : 1;
      out.push({ key: p.key, id: e.id, rank, kind: e.kind as 'unit' | 'building' | 'resource', own: relationOf(s, local, e.owner) === 'own', boxes: pickBoxes(pose, p, this.heightFn) });
    }
    return out;
  }

  /**
   * Entity under a viewport point. A unit is hit by its drawn body or by the ground it stands on. Air above ground units above
   * buildings above resource nodes; within a rank the one whose centre is nearest the pointer wins.
   */
  hitTest(point: Point): string | null {
    return pickAt(this.items(), point.x, point.y)?.key ?? null;
  }

  /**
   * Box select, RTS convention: own units win (all of them); with none, a single own building; with none, one visible entity (the
   * front-most unit, else building, else resource). Corpses, projectiles and anything in the fog are never returned.
   */
  entitiesInRect(rect: Rect): string[] {
    const r = { x: Math.min(rect.x, rect.x + rect.w), y: Math.min(rect.y, rect.y + rect.h), w: Math.abs(rect.w), h: Math.abs(rect.h) };
    return selectInRect(this.items(), r, (it) => (it.own ? 'own' : 'other'));
  }

  /** Resolves a click to a typed target. Same answers as the 2D renderer: ground picks snap to the tile centre (milli-tiles); entity picks need a matching entity. */
  pick(targetType: string, point: Point): Record<string, unknown> | null {
    const w = this.toWorld(point);
    const tx = Math.floor(w.x);
    const ty = Math.floor(w.y);
    const key = this.hitTest(point);
    const s = this.engine.state();
    const hit = key ? s.entities[parseEntityKey(key)?.id ?? -1] : undefined;
    const filter = PICK_ENTITY_FILTERS[targetType];
    if (filter) {
      const under = targetType === 'resource' && hit && relationOf(s, this.engine.localPlayer(), hit.owner) === 'own' ? nodeUnder(s, hit) : undefined;
      if (under) return { type: targetType, entityId: entityKey(under), x: under.x, y: under.y, tx: Math.floor(under.x / 1000), ty: Math.floor(under.y / 1000) };
      if (!hit || !filter(relationOf(s, this.engine.localPlayer(), hit.owner), hit.kind)) return null;
      return { type: targetType, entityId: key, x: hit.x, y: hit.y, tx: Math.floor(hit.x / 1000), ty: Math.floor(hit.y / 1000) };
    }
    if (!inBounds(s.tiles, tx, ty)) return null;
    return { type: targetType, x: tx * 1000 + 500, y: ty * 1000 + 500, tx, ty, ...(key ? { entityId: key } : {}) };
  }

  /** Viewport px to world tiles (floats): the ground point under the pixel, relief included. */
  toWorld(point: Point): Point {
    const g = groundPoint(this.pose(), point.x, point.y, this.heightFn);
    return { x: g.x, y: g.y };
  }

  /** Inverse of `toWorld`: where a ground point is on screen. */
  toViewport(world: Point): Point {
    const s = project(this.pose(), world.x, this.height.at(world.x, world.y), world.y);
    return { x: s.x, y: s.y };
  }

  /** World position (tiles) of a core entity id, or null when it is gone or hidden in the fog. */
  locate(entityId: string): Point | null {
    const p = parseEntityKey(entityId);
    const e = p ? this.engine.state().entities[p.id] : undefined;
    if (!e || entityKey(e) !== entityId || this.engine.entityVisibility(e) === 'hidden') return null;
    return { x: e.x / 1000, y: e.y / 1000 };
  }

  /** Placement snap: a building's world point becomes its footprint origin tile (integers, tiles). Anything else keeps its point. */
  snap(world: Point, archetypeId: string): Point {
    const def = buildingDefFor(this.engine.ruleset, archetypeId);
    if (!def) return world;
    const o = snapFootprintOrigin(def, world.x, world.y);
    return { x: o.tx, y: o.ty };
  }

  /** Placement outline under a viewport point: the footprint origin tile and per-tile validity. */
  placementAt(archetypeId: string, point: Point): PlacementEval | null {
    const def = buildingDefFor(this.engine.ruleset, archetypeId);
    if (!def) return null;
    const w = this.toWorld(point);
    const o = snapFootprintOrigin(def, w.x, w.y);
    return evaluatePlacement(this.engine.state(), this.engine.ruleset, this.engine.localPlayer(), def, o.tx, o.ty);
  }

  /** Placement verdict for a VIEWPORT point (CSS px in the map box). */
  previewPlacement(point: Point, archetypeId: string): PlacementPreview {
    const ev = this.placementAt(archetypeId, point);
    return ev ? verdictOf(ev) : NOT_IN_GAME;
  }

  /** Placement verdict for a footprint ORIGIN in world tiles: the point `snap` returned. */
  previewOrigin(origin: Point, archetypeId: string): PlacementPreview {
    const def = buildingDefFor(this.engine.ruleset, archetypeId);
    if (!def) return NOT_IN_GAME;
    return verdictOf(evaluatePlacement(this.engine.state(), this.engine.ruleset, this.engine.localPlayer(), def, Math.round(origin.x), Math.round(origin.y)));
  }

  // ------------------------------------------------------------------------------------------------ frame
  /** Points the three.js camera where the pose says (the two agree: see camera3d.test.ts). */
  private aimCamera(cam: CameraState): void {
    const p = makePose(cam, this.size, this.focusH);
    const c = this.threeCamera;
    c.fov = FOV_DEG;
    c.aspect = p.w / p.h;
    c.near = Math.max(0.3, p.dist * 0.1);
    c.far = p.dist * 6 + 120;
    c.position.set(p.cx, p.cy, p.cz);
    c.lookAt(p.tx, p.ty, p.tz);
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
  }

  /** Draws one frame: updates every layer, then renders the scene. Call `setTokens` first. */
  draw3d(ui: UiState, nowMs: number): { drawn: number } {
    if (!this.tk) throw new Error('Rts3dRenderer.draw3d: call setTokens first');
    const dt = this.lastNow ? Math.min(0.1, Math.max(0, (nowMs - this.lastNow) / 1000)) : 0.016;
    this.lastNow = nowMs;
    this.nowMs = nowMs;
    const s = this.engine.state();
    if (s.tiles.w !== this.mapW || s.tiles.h !== this.mapH) {
      this.mapW = s.tiles.w;
      this.mapH = s.tiles.h;
      this.interp.reset();
      this.picks = null;
      this.disposeLayers();
    }
    this.ensureLayers();
    this.interp.update(s);
    this.alpha = this.reduced() ? 1 : this.engine.alpha();

    // keep the view on the map (the surface's camera does not know the map), then ease the look-at height
    const c0 = this.camera.get();
    const fitted = this.fit(c0);
    if (fitted.x !== c0.x || fitted.y !== c0.y || fitted.zoom !== c0.zoom) this.camera.set(fitted);
    const cam = this.camera.get();
    const target = this.height.at(cam.x, cam.y);
    if (!this.focusInit || this.reduced()) {
      this.focusH = target;
      this.focusInit = true;
    } else this.focusH += (target - this.focusH) * (1 - Math.exp(-dt / FOCUS_EASE_S));
    this.aimCamera(cam);

    this.pings = this.pings.filter((p) => nowMs - p.born < PING_MS);
    const frame: Frame3dWithPings = {
      now: nowMs,
      alpha: this.alpha,
      tick: s.tick,
      ui,
      camera: cam,
      viewport: this.size,
      threeCamera: this.threeCamera,
      dt,
      pings: this.pings,
    };
    let picks: readonly Pickable[] | null = null;
    for (const l of this.layers) {
      if (this.failed.has(l)) continue;
      try {
        l.update(frame);
        if (l.pickables) picks = l.pickables();
      } catch (err) {
        // one broken layer must not blank the map: report it once and carry on without it
        this.failed.add(l);
        console.error('rts3d: a layer failed and is skipped', err);
      }
    }
    this.picks = picks;
    this.lastDrawn = picks ? picks.length : 0;
    if (this.gl && !this.lost) this.gl.render(this.scene, this.threeCamera);
    return { drawn: this.lastDrawn };
  }

  /** Estimated draw-call and triangle counts of the last frame, for the perf check. */
  get glInfo(): { calls: number; triangles: number } | null {
    return this.gl ? { calls: this.gl.info.render.calls, triangles: this.gl.info.render.triangles } : null;
  }
}
