import type { PlacementPreview, Point, Rect } from '@directorcraft/core';
import type { Ruleset } from '../ruleset/schema';
import { nodeUnder } from '../sim/economy';
import { seenBuildings, type SeenBuilding } from '../sim/fog';
import { footprintOrigin, inBounds } from '../sim/map';
import { entityKey, parseEntityKey, type EngineEvent, type EngineState, type Entity, type Order } from '../sim/state';
import { clampCamera, createLocalCamera, screenToWorld, tilePx, visibleTiles, worldToScreen, type CameraState, type CameraStore, type Size } from './camera';
import { createDomCanvas, type ArtImage, type ArtPack, type CanvasLike, type CreateCanvas, type Ctx2D } from './canvasTypes';
import { hashString, mix, shade, toCss, type RGB } from './color';
import type { EngineView } from './engineView';
import { relationOf } from './engineView';
import { FogLayer, computeFogMask, fogRim, fogShroud, smoothMask } from './fog';
import { Interpolator } from './interp';
import { buildPalette, buildingPalette, descriptorBounds, paintDescriptor, placeholderArt, styleOfRuleset, unitArt, type ArtDescriptor, type ArtPalette, type ArtStyle } from './placeholderArt';
import { buildingDefFor, evaluatePlacement, snapFootprintOrigin, type PlacementEval } from './placement';
import { SpatialGrid } from './spatial';
import { SpriteCache, roleOf, slotOf, spriteSpec, type SpriteSpec } from './sprites';
import { TerrainLayer, CHUNK, CHUNK_TILE_PX } from './terrain';
import { relationColour, teamColour, tokensKey, type Relation, type RtsTokens } from './tokens';

/** Everything the surface tells the renderer about the interaction, per frame (view state: never journaled). */
export interface UiState {
  readonly selection: readonly string[];
  readonly hover: string | null;
  readonly flagged?: readonly string[];
  /** A command waiting for a target click. `pick` is the target type. */
  readonly armed?: { readonly pick?: string } | null;
  readonly placement?: { readonly archetypeId: string; readonly point: Point | null; readonly preview: PlacementPreview | null } | null;
  /** Pointer or keyboard crosshair in viewport px, for the armed-target tile highlight. */
  readonly cursor?: Point | null;
}

export interface FrameStats {
  /** Entities considered, drawn, and skipped because they were off screen or hidden by fog. */
  readonly total: number;
  readonly drawn: number;
  readonly culled: number;
  /** Placeholder sprites painted this frame (cache misses) and terrain chunks painted. */
  readonly spritesBuilt: number;
  readonly chunksBuilt: number;
  /** Where the art came from this frame. */
  readonly art: { readonly pack: number; readonly placeholder: number };
}

export interface RendererDeps {
  readonly engine: EngineView;
  readonly camera?: CameraStore;
  readonly art?: ArtPack;
  /** Optional: returns the image with its magenta team ramp replaced by `team` (host composes addon-art's recolourTeam). */
  readonly recolour?: (img: ArtImage, team: RGB) => ArtImage;
  readonly createCanvas?: CreateCanvas;
  readonly reducedMotion?: () => boolean;
}

type PingKind = 'move' | 'target' | 'bad' | 'alert';
interface Ping {
  readonly x: number;
  readonly y: number;
  readonly kind: PingKind;
  readonly born: number;
}
interface Effect {
  readonly x: number;
  readonly y: number;
  readonly colour: RGB;
  readonly born: number;
  readonly ttl: number;
  readonly radius: number;
}

interface Item {
  readonly e: Entity;
  readonly spec: SpriteSpec | null;
  readonly wx: number;
  readonly wy: number;
  /** Foot point on screen. */
  readonly fx: number;
  readonly fy: number;
  readonly box: Box;
  readonly rel: Relation;
  readonly remembered: boolean;
  readonly z: number;
  /** Units: the ground they stand on (the unit's own x, y is its centre), a second place a click or box can land. */
  readonly foot?: Box;
}
interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const AIR_LIFT = 22;
const PING_MS = 900;
const EFFECT_MS = 700;
const MAX_EFFECTS = 48;
const MAX_ORDER_LINES = 24;

/** An entity standing for what the local player last saw of a building (the engine's seen list). Never the live one: it may have changed or be gone. */
export function ghostEntity(b: SeenBuilding): Entity {
  return {
    id: b.id, kind: 'building', defId: b.d, role: b.r, faction: b.f, owner: b.o, layer: 'ground', x: b.x, y: b.y, facing: 4, radius: 0, fw: b.w, fh: b.h,
    hp: b.hp, maxHp: b.mh, shield: 0, maxShield: 0, energy: 0, maxEnergy: 0, speed: 0, sight: 0, vis: { x: -1, y: -1, r: 0 }, orders: [], nav: null, queue: [], rally: null,
    construction: b.cp >= 0 ? { progress: b.cp, total: 1000, builders: [] } : null,
    cooldowns: {}, status: [], carry: null, node: null, projectile: null, corpse: null, bornTick: 0, data: {},
  };
}

/** A resource node as drawn: it shrinks toward its foot as it is mined out (a full node is full size, an almost empty one about 60%). */
export function depletedBox(b: Box, amount: number, max: number): Box {
  const f = Math.max(0, Math.min(1, amount / Math.max(1, max)));
  const k = 0.6 + 0.4 * Math.sqrt(f);
  return { x: b.x + (b.w * (1 - k)) / 2, y: b.y + b.h * (1 - k), w: b.w * k, h: b.h * k };
}

const boxHit = (b: Box, p: Point): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const boxOverlap = (b: Box, r: Rect): boolean => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;

/** Target types the renderer's `pick` understands. R3 registers capabilities against these ids. */
export const PICK_ENTITY_FILTERS: Readonly<Record<string, (rel: Relation, kind: Entity['kind']) => boolean>> = {
  entity: (_r, k) => k === 'unit' || k === 'building' || k === 'resource',
  unit: (_r, k) => k === 'unit',
  building: (_r, k) => k === 'building',
  resource: (_r, k) => k === 'resource',
  enemy: (r, k) => r === 'enemy' && (k === 'unit' || k === 'building'),
  own: (r, k) => (r === 'own' || r === 'ally') && (k === 'unit' || k === 'building'),
};


/** Where an order points, in world tiles, or undefined when it has no place (stop, hold, a target that is gone). */
function orderTarget(o: Order, s: Pick<EngineState, 'entities'>): [number, number] | undefined {
  const at = (id: number): [number, number] | undefined => {
    const t = s.entities[id];
    return t ? [t.x / 1000, t.y / 1000] : undefined;
  };
  switch (o.type) {
    case 'move':
    case 'attack-move':
    case 'build':
    case 'unload':
      return [o.x / 1000, o.y / 1000];
    case 'patrol':
      return [o.bx / 1000, o.by / 1000];
    case 'cast':
      return o.target === 0 ? [o.x / 1000, o.y / 1000] : at(o.target);
    case 'attack':
    case 'follow':
    case 'repair':
    case 'load':
      return at(o.target);
    case 'gather':
      return at(o.node);
    case 'return':
      return at(o.dropOff);
    default:
      return undefined;
  }
}

const NOT_IN_GAME: PlacementPreview = { valid: false, reason: 'That building is not part of this game.' };
const verdictOf = (ev: PlacementEval): PlacementPreview => (ev.valid ? { valid: true } : { valid: false, reason: ev.reason ?? 'It cannot be built there.' });

export class RtsRenderer {
  readonly engine: EngineView;
  private cam: CameraStore;
  private readonly localCam: CameraStore;
  private camUnsub: (() => void) | null = null;
  private readonly camListeners = new Set<() => void>();
  private readonly artPack: ArtPack | undefined;
  private readonly recolour: RendererDeps['recolour'];
  private readonly createCanvas: CreateCanvas;
  private readonly reduced: () => boolean;

  private size: Size = { w: 1, h: 1 };
  private dpr = 1;
  private tk: RtsTokens | null = null;
  private tkey = '';
  private readonly interp = new Interpolator();
  private alpha = 1;
  private grid: SpatialGrid | null = null;
  private gridTick = -1;
  private mapW = 0;
  private mapH = 0;
  private fogTarget = new Uint8Array(0);
  private fogCur = new Uint8Array(0);
  private fogLayer: FogLayer | null = null;
  private fogTick = -1;
  private fogColour = '';
  private fogPaintedAt = 0;
  private fogDirty = false;
  private lastFrameMs = 0;
  private readonly terrain: TerrainLayer;
  private readonly sprites = new SpriteCache();
  private readonly palettes = new Map<string, ArtPalette>();
  private readonly bounds = new Map<string, { x0: number; y0: number; x1: number; y1: number }>();
  private pings: Ping[] = [];
  private effects: Effect[] = [];
  private unsubEvents: (() => void) | null = null;
  private builtThisFrame = 0;
  private nowMs = 0;
  lastStats: FrameStats = { total: 0, drawn: 0, culled: 0, spritesBuilt: 0, chunksBuilt: 0, art: { pack: 0, placeholder: 0 } };

  constructor(deps: RendererDeps) {
    this.engine = deps.engine;
    this.localCam = createLocalCamera();
    this.cam = deps.camera ?? this.localCam;
    this.camUnsub = this.cam.subscribe(() => this.camListeners.forEach((l) => l()));
    this.artPack = deps.art;
    this.recolour = deps.recolour;
    this.createCanvas = deps.createCanvas ?? createDomCanvas;
    this.reduced = deps.reducedMotion ?? (() => false);
    this.terrain = new TerrainLayer(this.createCanvas);
    this.unsubEvents = this.engine.subscribeEvents((ev) => this.onEvent(ev));
    const s = this.engine.state();
    this.camera.set(this.fit(this.camera.get(), s));
  }

  dispose(): void {
    this.unsubEvents?.();
    this.unsubEvents = null;
    this.camUnsub?.();
    this.camUnsub = null;
  }

  /** The camera store in use: the surface's when bound, else a local one. */
  get camera(): CameraStore {
    return this.cam;
  }

  /**
   * Use the surface's camera (view state saved per domain). Pass null to go back to the local one. A camera still at the
   * origin (never positioned) is moved to the local player's start tile.
   */
  bindCamera(store: CameraStore | null): void {
    const next = store ?? this.localCam;
    if (next === this.cam) return;
    this.camUnsub?.();
    this.cam = next;
    this.camUnsub = next.subscribe(() => this.camListeners.forEach((l) => l()));
    const c = next.get();
    if (c.x === 0 && c.y === 0) {
      const start = this.engine.state().map.starts[Math.max(0, this.engine.localPlayer())];
      if (start) next.set(this.fit({ x: start.x + 0.5, y: start.y + 0.5, zoom: c.zoom }, this.engine.state()));
    } else next.set(this.fit(c, this.engine.state()));
    this.camListeners.forEach((l) => l());
  }

  /** Called whenever the camera changes, whichever store is bound. */
  subscribeCamera(listener: () => void): () => void {
    this.camListeners.add(listener);
    return () => void this.camListeners.delete(listener);
  }

  // ------------------------------------------------------------------------------------------------ configuration
  setViewport(size: Size, dpr = 1): void {
    this.size = { w: Math.max(1, size.w), h: Math.max(1, size.h) };
    this.dpr = Math.max(1, dpr);
    this.camera.set(this.fit(this.camera.get(), this.engine.state()));
  }
  get viewport(): Size {
    return this.size;
  }
  setTokens(t: RtsTokens): void {
    const k = tokensKey(t);
    if (k !== this.tkey) {
      this.tk = t;
      this.tkey = k;
      this.palettes.clear();
      this.sprites.clear();
      this.fogLayer?.invalidate();
    }
  }
  get tokens(): RtsTokens | null {
    return this.tk;
  }

  private fit(cam: CameraState, s: Pick<EngineState, 'tiles'>): CameraState {
    return clampCamera(cam, this.size, { w: s.tiles.w, h: s.tiles.h });
  }

  /** Writes a camera, clamped to the map and the viewport. */
  setCamera(cam: CameraState): void {
    this.camera.set(this.fit(cam, this.engine.state()));
  }

  get style(): ArtStyle {
    return styleOfRuleset(this.engine.ruleset.id);
  }

  // ------------------------------------------------------------------------------------------------------ events
  private onEvent(ev: EngineEvent): void {
    const now = this.nowMs;
    const local = this.engine.localPlayer();
    const s = this.engine.state();
    if (ev.type === 'alert' && (local < 0 || relationOf(s, local, ev.owner) !== 'enemy')) this.addPing(ev.x / 1000, ev.y / 1000, 'alert', now);
    else if (ev.type === 'complete') {
      const e = s.entities[ev.id];
      if (e && this.tk) this.pushEffect({ x: e.x / 1000, y: e.y / 1000, colour: this.tk.ok, born: now, ttl: EFFECT_MS, radius: Math.max(1, e.fw / 2) });
    } else if (ev.type === 'custom' && (ev.name === 'cast' || ev.name === 'spell') && this.tk) {
      const d = ev.data as { x?: unknown; y?: unknown; spell?: unknown };
      if (typeof d.x === 'number' && typeof d.y === 'number') this.pushEffect({ x: d.x / 1000, y: d.y / 1000, colour: this.spellColour(typeof d.spell === 'string' ? d.spell : ''), born: now, ttl: EFFECT_MS, radius: 1.2 });
    }
  }

  private spellColour(spellId: string): RGB {
    const t = this.tk as RtsTokens;
    const sp = this.engine.ruleset.spells.find((x) => x.id === spellId);
    switch (sp?.effect.kind) {
      case 'heal':
        return t.ok;
      case 'damage':
        return t.bad;
      case 'summon':
        return t.select;
      case 'reveal':
        return t.warn;
      default:
        return t.accent;
    }
  }

  private pushEffect(e: Effect): void {
    this.effects.push(e);
    if (this.effects.length > MAX_EFFECTS) this.effects.shift();
  }

  /** A ground ping at world tile coordinates (command acknowledgement, alert). */
  addPing(x: number, y: number, kind: PingKind, now = this.nowMs): void {
    // the engine's alert and the surface's alert for the same attack arrive together: one ring, not two
    const last = this.pings[this.pings.length - 1];
    if (last && last.kind === kind && now - last.born < 400 && Math.abs(last.x - x) < 1 && Math.abs(last.y - y) < 1) return;
    this.pings.push({ x, y, kind, born: now });
    if (this.pings.length > 32) this.pings.shift();
  }
  /** Live pings, for the minimap. */
  activePings(now: number): readonly Ping[] {
    return this.pings.filter((p) => now - p.born < PING_MS);
  }

  // ------------------------------------------------------------------------------------------------- per-tick data
  private sync(): void {
    const s = this.engine.state();
    if (s.tiles.w !== this.mapW || s.tiles.h !== this.mapH) {
      this.mapW = s.tiles.w;
      this.mapH = s.tiles.h;
      this.grid = new SpatialGrid(this.mapW, this.mapH, 2);
      this.gridTick = -1;
      this.fogTarget = new Uint8Array(this.mapW * this.mapH);
      this.fogCur = new Uint8Array(this.mapW * this.mapH).fill(255);
      this.fogLayer = new FogLayer({ w: this.mapW, h: this.mapH }, this.createCanvas);
      this.fogTick = -1;
      this.interp.reset();
      this.terrain.clear();
    }
    if (this.interp.update(s) || this.gridTick < 0) {
      this.rebuildGrid(s);
      this.gridTick = s.tick;
    }
    this.alpha = this.reduced() ? 1 : this.engine.alpha();
  }

  private hittable(e: Entity): boolean {
    if (e.kind !== 'unit' && e.kind !== 'building' && e.kind !== 'resource') return false;
    const v = this.engine.entityVisibility(e);
    return v === 'visible' || (v === 'remembered' && e.kind === 'resource');
  }

  private rebuildGrid(s: EngineState): void {
    const g = this.grid as SpatialGrid;
    g.clear();
    for (const k in s.entities) {
      const e = s.entities[k] as Entity;
      if (!this.hittable(e)) continue;
      if (e.fw > 0 && e.fh > 0) {
        const o = footprintOrigin(e);
        g.insert(e.id, o.tx, o.ty, o.tx + e.fw, o.ty + e.fh);
      } else g.insert(e.id, e.x / 1000 - 1, e.y / 1000 - 1, e.x / 1000 + 1, e.y / 1000 + 1);
    }
  }

  // ----------------------------------------------------------------------------------------------------- layout
  private unitBounds(role: string): { x0: number; y0: number; x1: number; y1: number } {
    const key = `${this.style}/${role}`;
    let b = this.bounds.get(key);
    if (!b) this.bounds.set(key, (b = descriptorBounds(unitArt(role as never, this.style, 'e'))));
    return b;
  }

  private layout(e: Entity, cam: CameraState, spec: SpriteSpec | null, pos: { x: number; y: number }): Item {
    const s = this.engine.state();
    const local = this.engine.localPlayer();
    const t = tilePx(cam);
    const k = t / 32;
    const rel = relationOf(s, local, e.owner);
    const vis = this.engine.entityVisibility(e);
    if (e.fw > 0 && e.fh > 0) {
      const o = footprintOrigin(e);
      const p = worldToScreen(cam, this.size, o.tx, o.ty);
      const box = { x: p.x, y: p.y, w: e.fw * t, h: e.fh * t };
      return { e, spec, wx: e.x / 1000, wy: e.y / 1000, fx: p.x + box.w / 2, fy: p.y + box.h, box, rel, remembered: vis === 'remembered', z: e.kind === 'corpse' ? -1 : 0 };
    }
    const foot = worldToScreen(cam, this.size, pos.x, pos.y);
    const lift = e.layer === 'air' && e.kind === 'unit' ? AIR_LIFT * k : 0;
    if (e.kind === 'projectile') {
      const r = 0.3 * t;
      return { e, spec, wx: pos.x, wy: pos.y, fx: foot.x, fy: foot.y, box: { x: foot.x - r, y: foot.y - r, w: 2 * r, h: 2 * r }, rel, remembered: false, z: 4 };
    }
    const b = this.unitBounds(spec?.role ?? e.role);
    const box = { x: foot.x + (b.x0 - 32) * k, y: foot.y - lift + (b.y0 - 54) * k, w: (b.x1 - b.x0) * k, h: (b.y1 - b.y0) * k };
    const fr = Math.max(0.5, e.radius / 1000 + 0.2) * t;
    return { e, spec, wx: pos.x, wy: pos.y, fx: foot.x, fy: foot.y, box, rel, remembered: false, z: e.kind === 'corpse' ? -1 : e.layer === 'air' ? 3 : 1, foot: { x: foot.x - fr, y: foot.y - 0.7 * fr, w: 2 * fr, h: 1.4 * fr } };
  }

  private posOf(e: Entity): { x: number; y: number } {
    return e.kind === 'unit' || e.kind === 'projectile' ? this.interp.pos(e, this.alpha) : { x: e.x / 1000, y: e.y / 1000 };
  }

  // ----------------------------------------------------------------------------------------------- contract
  /**
   * Entity under a viewport point. A unit is hit by its drawn sprite box or by the ground it stands on (a click at the unit's own x, y
   * lands, G-RTS-181). Layers first: air above ground units above buildings above resource nodes; within a layer the one whose centre
   * is nearest to the pointer wins.
   */
  hitTest(point: Point): string | null {
    this.sync();
    const cam = this.camera.get();
    const w = screenToWorld(cam, this.size, point.x, point.y);
    const s = this.engine.state();
    let best: Item | null = null;
    let bestRank = -1;
    let bestDist = Infinity;
    for (const id of (this.grid as SpatialGrid).query(w.x - 1, w.y - 1, w.x + 1, w.y + 4)) {
      const e = s.entities[id];
      if (!e) continue;
      const it = this.layout(e, cam, null, this.posOf(e));
      const onFoot = it.foot !== undefined && boxHit(it.foot, point);
      if (!onFoot && !boxHit(it.box, point)) continue;
      const rank = e.kind === 'unit' ? (e.layer === 'air' ? 4 : 3) : e.kind === 'building' ? 2 : 1;
      const dist = Math.min(Math.hypot(point.x - it.fx, point.y - it.fy), Math.hypot(point.x - (it.box.x + it.box.w / 2), point.y - (it.box.y + it.box.h / 2)));
      if (rank > bestRank || (rank === bestRank && (dist < bestDist || (dist === bestDist && e.id < (best as Item).e.id)))) {
        best = it;
        bestRank = rank;
        bestDist = dist;
      }
    }
    return best ? entityKey(best.e) : null;
  }

  /**
   * Box select, RTS convention: own units win (all of them, even if a building or enemy is also in the box); with none, a
   * single own or allied building; with none, one visible entity (the front-most unit, else building, else resource). Corpses,
   * projectiles and anything in the fog are never returned. A unit counts when any part of its body is in the box.
   */
  entitiesInRect(rect: Rect): string[] {
    this.sync();
    const cam = this.camera.get();
    const a = screenToWorld(cam, this.size, rect.x, rect.y);
    const b = screenToWorld(cam, this.size, rect.x + rect.w, rect.y + rect.h);
    const s = this.engine.state();
    const ownUnits: Entity[] = [];
    const ownBuildings: Item[] = [];
    const others: Item[] = [];
    for (const id of (this.grid as SpatialGrid).query(a.x - 1, a.y - 1, b.x + 1, b.y + 4)) {
      const e = s.entities[id];
      if (!e) continue;
      const it = this.layout(e, cam, null, this.posOf(e));
      if (!boxOverlap(it.box, rect) && !(it.foot && boxOverlap(it.foot, rect))) continue;
      if (e.kind === 'unit' && (it.rel === 'own')) ownUnits.push(e);
      else if (e.kind === 'building' && it.rel === 'own') ownBuildings.push(it);
      else others.push(it);
    }
    if (ownUnits.length > 0) return ownUnits.sort((p, q) => p.id - q.id).map(entityKey);
    if (ownBuildings.length > 0) return [entityKey(ownBuildings.sort((p, q) => q.fy - p.fy)[0]!.e)];
    if (others.length === 0) return [];
    const rank = (i: Item): number => (i.e.kind === 'unit' ? 3 : i.e.kind === 'building' ? 2 : 1);
    others.sort((p, q) => rank(q) - rank(p) || q.fy - p.fy);
    return [entityKey((others[0] as Item).e)];
  }

  /**
   * Resolves a click to a typed target. Ground picks snap to the centre of the tile (milli-tiles, what the engine takes) and
   * carry the entity under the pointer, if any. Entity picks (`unit`, `building`, `resource`, `enemy`, `own`, `entity`) need
   * a matching entity under the pointer and return null otherwise (a `resource` pick on the player's own finished extractor answers with
   * the vent beneath it). A point outside the map returns null.
   */
  pick(targetType: string, point: Point): Record<string, unknown> | null {
    const cam = this.camera.get();
    const w = screenToWorld(cam, this.size, point.x, point.y);
    const tx = Math.floor(w.x);
    const ty = Math.floor(w.y);
    const key = this.hitTest(point);
    const hit = key ? this.engine.state().entities[parseEntityKey(key)?.id ?? -1] : undefined;
    const filter = PICK_ENTITY_FILTERS[targetType];
    if (filter) {
      // The player's own finished extractor covers its vent, so it is what a click lands on: for a gatherer it IS the resource (G-RTS-174).
      const under = targetType === 'resource' && hit && relationOf(this.engine.state(), this.engine.localPlayer(), hit.owner) === 'own' ? nodeUnder(this.engine.state(), hit) : undefined;
      if (under) return { type: targetType, entityId: entityKey(under), x: under.x, y: under.y, tx: Math.floor(under.x / 1000), ty: Math.floor(under.y / 1000) };
      if (!hit || !filter(relationOf(this.engine.state(), this.engine.localPlayer(), hit.owner), hit.kind)) return null;
      return { type: targetType, entityId: key, x: hit.x, y: hit.y, tx: Math.floor(hit.x / 1000), ty: Math.floor(hit.y / 1000) };
    }
    if (!inBounds(this.engine.state().tiles, tx, ty)) return null;
    return { type: targetType, x: tx * 1000 + 500, y: ty * 1000 + 500, tx, ty, ...(key ? { entityId: key } : {}) };
  }

  /**
   * Viewport px to world coordinates, in TILES (floats). The camera, `locate` and the surface's placement all use the same
   * world: tiles. Targets that go to the engine (`pick`) carry milli-tiles as well.
   */
  toWorld(point: Point): Point {
    return screenToWorld(this.camera.get(), this.size, point.x, point.y);
  }

  /** Inverse of `toWorld`. */
  toViewport(world: Point): Point {
    return worldToScreen(this.camera.get(), this.size, world.x, world.y);
  }

  /** World position (tiles) of a core entity id, or null when it is gone or hidden in the fog. */
  locate(entityId: string): Point | null {
    const p = parseEntityKey(entityId);
    const e = p ? this.engine.state().entities[p.id] : undefined;
    if (!e || entityKey(e) !== entityId || this.engine.entityVisibility(e) === 'hidden') return null;
    return { x: e.x / 1000, y: e.y / 1000 };
  }

  /**
   * Placement snap: a building's world point becomes its footprint origin tile (integers, tiles) so the outline, the validity
   * colour and the `build` command agree. Anything that is not a building keeps its point.
   */
  snap(world: Point, archetypeId: string): Point {
    const def = buildingDefFor(this.engine.ruleset, archetypeId);
    if (!def) return world;
    const o = snapFootprintOrigin(def, world.x, world.y);
    return { x: o.tx, y: o.ty };
  }

  /** Placement outline under a viewport point: the footprint origin tile snapped to the grid, and per-tile validity. */
  placementAt(archetypeId: string, point: Point): PlacementEval | null {
    const def = buildingDefFor(this.engine.ruleset, archetypeId);
    if (!def) return null;
    const w = screenToWorld(this.camera.get(), this.size, point.x, point.y);
    const o = snapFootprintOrigin(def, w.x, w.y);
    return evaluatePlacement(this.engine.state(), this.engine.ruleset, this.engine.localPlayer(), def, o.tx, o.ty);
  }

  /**
   * Placement verdict for a VIEWPORT point (CSS px in the map box): converts it to the footprint origin tile, then judges that tile.
   * Not what the surface calls: it hands `contract.previewPlacement` a point that already went through `toWorld` and `snap`
   * (see `previewOrigin` and `.crew/rts/placement-units.md`).
   */
  previewPlacement(point: Point, archetypeId: string): PlacementPreview {
    const ev = this.placementAt(archetypeId, point);
    return ev ? verdictOf(ev) : NOT_IN_GAME;
  }

  /**
   * Placement verdict for a footprint ORIGIN in world tiles: the point `snap` returned (integers, tiles; x and y are the footprint's
   * top-left tile). This is the unit the surface passes to `RendererContract.previewPlacement` and `placement.toCommand`; passing it
   * through the viewport conversion again made every hover judge a tile near the camera's corner ("off the map", "not explored").
   */
  previewOrigin(origin: Point, archetypeId: string): PlacementPreview {
    const def = buildingDefFor(this.engine.ruleset, archetypeId);
    if (!def) return NOT_IN_GAME;
    return verdictOf(evaluatePlacement(this.engine.state(), this.engine.ruleset, this.engine.localPlayer(), def, Math.round(origin.x), Math.round(origin.y)));
  }

  // ------------------------------------------------------------------------------------------------------ frame
  private paletteFor(owner: number, building = false): ArtPalette {
    const key = `${this.style}|${owner < 0 ? 'n' : owner}${building ? '|b' : ''}`;
    let p = this.palettes.get(key);
    if (!p) this.palettes.set(key, (p = (building ? buildingPalette : buildPalette)(this.tk as RtsTokens, this.style, Math.max(0, owner))));
    return p;
  }

  /**
   * Paints a descriptor into `c` with a one-pixel dark outline, so a sprite stands out from any ground: the art is drawn once aside, stamped
   * in the four directions, turned into a flat silhouette, and drawn again over it. Sprites are cached, so this runs once per sprite.
   */
  private paintOutlined(c: CanvasLike, d: ArtDescriptor, pal: ArtPalette, ppu: number, mirrored: boolean): void {
    const tmp = this.createCanvas(c.width, c.height);
    paintDescriptor(tmp.getContext('2d') as Ctx2D, d, pal, ppu, mirrored);
    const g = c.getContext('2d') as Ctx2D;
    const o = Math.max(1, Math.round(ppu * 0.75));
    for (const [dx, dy] of [[-o, 0], [o, 0], [0, -o], [0, o]] as const) g.drawImage(tmp as unknown as CanvasImageSource, dx, dy);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = toCss(shade((this.tk as RtsTokens).bg, -0.35));
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-over';
    g.drawImage(tmp as unknown as CanvasImageSource, 0, 0);
  }

  private descriptor(spec: SpriteSpec, e: Entity): ArtDescriptor {
    return placeholderArt(spec.role, this.style, {
      facing: spec.stored,
      pose: { state: spec.pose, frame: spec.frame, carrying: spec.carrying },
      footprint: { w: Math.max(1, e.fw), h: Math.max(1, e.fh) },
      stage: spec.stage,
    });
  }

  private drawSprite(g: Ctx2D, it: Item, k: number, art: { pack: number; placeholder: number }): void {
    const spec = it.spec as SpriteSpec;
    const e = it.e;
    const slot = this.artPack ? (slotOf(this.engine.ruleset, spec.slotId) ?? slotOf(this.engine.ruleset, spec.idleSlotId)) : undefined;
    let img = this.artPack?.(spec.slotId);
    let frame = spec.frame;
    if (!img && this.artPack) {
      img = this.artPack(spec.idleSlotId);
      frame = 0;
    }
    const lift = e.layer === 'air' && e.kind === 'unit' ? AIR_LIFT * k : 0;
    const box = e.kind === 'resource' && e.node ? depletedBox(it.box, e.node.amount, e.node.max) : it.box;
    if (img && slot) {
      art.pack++;
      const team = e.owner >= 0 ? teamColour(this.tk as RtsTokens, e.owner) : null;
      const src = this.recolour && team ? this.recolour(img, team) : img;
      const frames = Math.max(1, Math.round(src.width / slot.cell.w));
      const f = frame % frames;
      if (e.fw > 0 && e.fh > 0) g.drawImage(src as unknown as CanvasImageSource, f * slot.cell.w, 0, slot.cell.w, slot.cell.h, box.x, box.y, box.w, box.h);
      else {
        const dw = slot.cell.w * k;
        const dh = slot.cell.h * k;
        const dx = it.fx - dw / 2;
        const dy = it.fy - lift - (54 / 64) * dh;
        if (spec.mirrored) {
          g.save();
          g.translate(it.fx, 0);
          g.scale(-1, 1);
          g.drawImage(src as unknown as CanvasImageSource, f * slot.cell.w, 0, slot.cell.w, slot.cell.h, -dw / 2, dy, dw, dh);
          g.restore();
        } else g.drawImage(src as unknown as CanvasImageSource, f * slot.cell.w, 0, slot.cell.w, slot.cell.h, dx, dy, dw, dh);
      }
      return;
    }
    art.placeholder++;
    const d = this.descriptor(spec, e);
    const ppu = Math.max(1, Math.min(3, Math.ceil(k * this.dpr)));
    const key = [this.style, spec.role, spec.pose, spec.frame, spec.stored, spec.mirrored ? 1 : 0, spec.carrying ? 1 : 0, spec.stage, e.fw, e.fh, e.owner < 0 ? 'n' : e.owner, ppu, this.tkey].join('|');
    const sprite = this.sprites.get(key, () => {
      const c = this.createCanvas(Math.ceil(d.cell.w * ppu), Math.ceil(d.cell.h * ppu));
      this.paintOutlined(c, d, this.paletteFor(e.owner, d.kind !== 'unit'), ppu, spec.mirrored && d.kind === 'unit');
      this.builtThisFrame++;
      return c;
    });
    if (e.fw > 0 && e.fh > 0) g.drawImage(sprite as unknown as CanvasImageSource, box.x, box.y, box.w, box.h);
    else g.drawImage(sprite as unknown as CanvasImageSource, it.fx - d.anchor.x * k, it.fy - lift - d.anchor.y * k, d.cell.w * k, d.cell.h * k);
  }

  /** Draws one frame. All coordinates are CSS px; the caller has applied the device-pixel-ratio transform. */
  draw(g: Ctx2D, ui: UiState, nowMs: number): FrameStats {
    const tk = this.tk;
    if (!tk) throw new Error('RtsRenderer.draw: call setTokens first');
    this.nowMs = nowMs;
    this.builtThisFrame = 0;
    const chunksBefore = this.terrain.built;
    this.sync();
    const s = this.engine.state();
    const rs = this.engine.ruleset;
    const cam = this.camera.get();
    const size = this.size;
    const t = tilePx(cam);
    const k = t / 32;
    const reduced = this.reduced();
    const map = { w: s.tiles.w, h: s.tiles.h };

    g.fillStyle = toCss(tk.worldBg);
    g.fillRect(0, 0, size.w, size.h);

    // terrain: only the chunks on screen, one drawImage each
    const vt = visibleTiles(cam, size, map);
    g.imageSmoothingEnabled = false;
    for (let cy = Math.floor(vt.y0 / CHUNK); cy <= Math.floor(vt.y1 / CHUNK); cy++) {
      for (let cx = Math.floor(vt.x0 / CHUNK); cx <= Math.floor(vt.x1 / CHUNK); cx++) {
        const c = this.terrain.chunk(s, rs, tk, this.tkey, cx, cy);
        const p = worldToScreen(cam, size, cx * CHUNK, cy * CHUNK);
        // whole pixels, one more than the chunk is wide, so the seam between two chunks never shows the background (a fractional camera left a hairline)
        g.drawImage(c as unknown as CanvasImageSource, 0, 0, CHUNK * CHUNK_TILE_PX, CHUNK * CHUNK_TILE_PX, Math.floor(p.x), Math.floor(p.y), Math.ceil(CHUNK * t) + 1, Math.ceil(CHUNK * t) + 1);
      }
    }

    // collect what is on screen
    const pad = 3 * t;
    const items: Item[] = [];
    const projectiles: Item[] = [];
    let total = 0;
    let culled = 0;
    const ctx: Parameters<typeof spriteSpec>[1] = { ruleset: rs, tick: s.tick, reducedMotion: reduced };
    for (const key in s.entities) {
      const e = s.entities[key] as Entity;
      total++;
      const vis = this.engine.entityVisibility(e);
      if (vis === 'hidden' || (vis === 'remembered' && e.kind === 'building')) {
        culled++;
        continue;
      }
      const pos = this.posOf(e);
      const p = worldToScreen(cam, size, pos.x, pos.y);
      const reach = (Math.max(e.fw, e.fh, 2) + 2) * t;
      if (p.x < -pad - reach || p.y < -pad - reach || p.x > size.w + pad + reach || p.y > size.h + pad + reach) {
        culled++;
        continue;
      }
      if (e.kind === 'projectile') {
        projectiles.push(this.layout(e, cam, null, pos));
        continue;
      }
      const spec = spriteSpec(e, ctx);
      if (!spec) {
        culled++;
        continue;
      }
      const it = this.layout(e, cam, spec, pos);
      if (it.box.x > size.w + pad || it.box.y > size.h + pad || it.box.x + it.box.w < -pad || it.box.y + it.box.h < -pad) {
        culled++;
        continue;
      }
      items.push(it);
    }
    // buildings the player saw earlier and cannot see now, as they were last seen (also those destroyed since)
    for (const b of seenBuildings(s, this.engine.localPlayer())) {
      const live = s.entities[b.id];
      if (live && this.engine.entityVisibility(live) === 'visible' && live.x === b.x && live.y === b.y) continue;
      const ghost = ghostEntity(b);
      const spec = spriteSpec(ghost, ctx);
      if (!spec) continue;
      const it = this.layout(ghost, cam, spec, { x: b.x / 1000, y: b.y / 1000 });
      if (it.box.x > size.w + pad || it.box.y > size.h + pad || it.box.x + it.box.w < -pad || it.box.y + it.box.h < -pad) continue;
      total++;
      items.push({ ...it, remembered: true });
    }
    items.sort((a, b) => a.z - b.z || a.fy - b.fy);

    const dark = shade(tk.bg, -0.6);
    // shadows (one path), then team rings per team (one stroke each)
    g.fillStyle = toCss(dark);
    g.globalAlpha = 0.32;
    g.beginPath();
    for (const it of items) {
      if (it.e.kind !== 'unit') continue;
      const r = Math.max(0.3, it.e.radius / 1000 + 0.1) * t;
      const air = it.e.layer === 'air';
      g.moveTo(it.fx + r * (air ? 0.7 : 1), it.fy + (air ? 0.15 * t : 0));
      g.ellipse(it.fx, it.fy + (air ? 0.15 * t : 0), r * (air ? 0.7 : 1), r * 0.45 * (air ? 0.7 : 1), 0, 0, Math.PI * 2);
    }
    g.fill();
    // buildings: a long soft shadow thrown to the lower right (a flat parallelogram on the ground)
    g.beginPath();
    for (const it of items) {
      if (it.e.kind !== 'building' || it.remembered) continue;
      const { x, y, w, h } = it.box;
      const lean = Math.min(0.5 * h, 0.9 * t);
      g.moveTo(x + 2, y + h);
      g.lineTo(x + w, y + h);
      g.lineTo(x + w + lean, y + h - lean * 0.55);
      g.lineTo(x + lean * 0.7, y + h - lean * 0.55);
      g.closePath();
    }
    g.fill();
    g.globalAlpha = 1;
    for (let team = 0; team < 4; team++) {
      let any = false;
      g.beginPath();
      for (const it of items) {
        if (it.e.kind !== 'unit' || it.e.owner % 4 !== team || it.e.owner < 0 || it.e.layer === 'air') continue;
        const r = Math.max(0.3, it.e.radius / 1000 + 0.05) * t;
        g.moveTo(it.fx + r, it.fy);
        g.ellipse(it.fx, it.fy, r, r * 0.45, 0, 0, Math.PI * 2);
        any = true;
      }
      if (any) {
        g.strokeStyle = toCss(teamColour(tk, team));
        g.lineWidth = Math.max(1.5, 2 * cam.zoom);
        g.stroke();
      }
    }

    // sprites, back to front
    const art = { pack: 0, placeholder: 0 };
    for (const it of items) {
      const e = it.e;
      let a = it.remembered ? 0.9 : 1;
      if (e.kind === 'corpse' && e.corpse) a = Math.max(0.05, Math.min(1, e.corpse.ticksLeft / (3 * s.ticksPerSecond)));
      if (a !== 1) g.globalAlpha = a;
      this.drawSprite(g, it, k, art);
      if (a !== 1) g.globalAlpha = 1;
    }

    this.drawProjectiles(g, projectiles, t, tk);
    this.drawEffects(g, nowMs, cam, reduced, tk, items);

    // fog of war, smooth edges
    this.drawFog(g, cam, nowMs, reduced, tk);

    // overlays that fog must not dim
    this.drawOverlays(g, items, ui, cam, nowMs, reduced, tk);

    this.lastFrameMs = nowMs;
    this.lastStats = { total, drawn: items.length + projectiles.length, culled, spritesBuilt: this.builtThisFrame, chunksBuilt: this.terrain.built - chunksBefore, art };
    return this.lastStats;
  }

  private drawFog(g: Ctx2D, cam: CameraState, now: number, reduced: boolean, tk: RtsTokens): void {
    const s = this.engine.state();
    const layer = this.fogLayer as FogLayer;
    const n = this.mapW * this.mapH;
    const shroud = fogShroud(tk);
    const colour = toCss(shroud) + toCss(fogRim(tk));
    const dt = this.lastFrameMs ? Math.min(100, now - this.lastFrameMs) : 16;
    const first = this.fogTick < 0;
    if (s.tick !== this.fogTick) {
      computeFogMask(s, this.engine.localPlayer(), this.fogTarget);
      this.fogTick = s.tick;
    }
    const changed = smoothMask(this.fogCur, this.fogTarget, n, Math.max(1, Math.round((255 * dt) / 250)), reduced || first);
    if (changed) this.fogDirty = true;
    // The texture is hundreds of thousands of pixels; repaint it at most about 30 times a second while it fades.
    if (layer.needsPaint || this.fogColour !== colour || first || reduced || (this.fogDirty && now - this.fogPaintedAt >= 32)) {
      layer.paint(this.fogCur, shroud, fogRim(tk));
      this.fogColour = colour;
      this.fogPaintedAt = now;
      this.fogDirty = false;
    }
    layer.draw(g, cam, this.size);
  }

  private drawProjectiles(g: Ctx2D, list: readonly Item[], t: number, tk: RtsTokens): void {
    if (list.length === 0) return;
    const colours = [tk.text, tk.accent, tk.warn, tk.target];
    const groups: Item[][] = [[], [], [], []];
    for (const it of list) (groups[hashString(it.e.projectile?.damageType ?? '') % 4] as Item[]).push(it);
    groups.forEach((grp, i) => {
      if (grp.length === 0) return;
      g.strokeStyle = toCss(colours[i] as RGB);
      g.fillStyle = toCss(colours[i] as RGB);
      g.lineWidth = Math.max(1.5, t / 14);
      // a fading tail behind the head
      g.globalAlpha = 0.35;
      g.beginPath();
      for (const it of grp) {
        const p = it.e.projectile;
        if (!p) continue;
        const len = Math.hypot(p.tx / 1000 - it.wx, p.ty / 1000 - it.wy) || 1;
        const ux = (p.tx / 1000 - it.wx) / len;
        const uy = (p.ty / 1000 - it.wy) / len;
        const lift = p.splash > 0 ? Math.min(1, len / 6) * 0.5 * t : 0;
        const near = (p.splash > 0 ? 0.12 : 0.4) * t;
        g.moveTo(it.fx - ux * near * 3, it.fy - uy * near * 3 - lift);
        g.lineTo(it.fx - ux * near, it.fy - uy * near - lift);
      }
      g.stroke();
      g.globalAlpha = 1;
      g.beginPath();
      for (const it of grp) {
        const p = it.e.projectile;
        if (!p) continue;
        const dx = p.tx / 1000 - it.wx;
        const dy = p.ty / 1000 - it.wy;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const lift = p.splash > 0 ? Math.min(1, len / 6) * 0.5 * t : 0;
        const L = (p.splash > 0 ? 0.12 : 0.4) * t;
        g.moveTo(it.fx - ux * L, it.fy - uy * L - lift);
        g.lineTo(it.fx, it.fy - lift);
      }
      g.stroke();
      g.beginPath();
      for (const it of grp) {
        const p = it.e.projectile;
        if (!p || p.splash === 0) continue;
        const len = Math.hypot(p.tx / 1000 - it.wx, p.ty / 1000 - it.wy);
        const lift = Math.min(1, len / 6) * 0.5 * t;
        g.moveTo(it.fx + 0.13 * t, it.fy - lift);
        g.arc(it.fx, it.fy - lift, 0.13 * t, 0, Math.PI * 2);
      }
      g.fill();
    });
  }

  private drawEffects(g: Ctx2D, now: number, cam: CameraState, reduced: boolean, tk: RtsTokens, items: readonly Item[]): void {
    const t = tilePx(cam);
    this.effects = this.effects.filter((f) => now - f.born < f.ttl);
    for (const f of this.effects) {
      const p = worldToScreen(cam, this.size, f.x, f.y);
      const age = (now - f.born) / f.ttl;
      const r = (reduced ? 0.7 : 0.3 + age) * f.radius * t;
      // a soft disc under a bright ring, with a few sparks flung outward
      g.globalAlpha = (1 - age) * 0.22;
      g.fillStyle = toCss(f.colour);
      g.beginPath();
      g.ellipse(p.x, p.y, r, r * 0.55, 0, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1 - age;
      g.strokeStyle = toCss(f.colour);
      g.lineWidth = 3;
      g.beginPath();
      g.ellipse(p.x, p.y, r, r * 0.55, 0, 0, Math.PI * 2);
      g.stroke();
      if (!reduced) {
        g.lineWidth = 2;
        g.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + f.born * 0.001;
          g.moveTo(p.x + Math.cos(a) * r * 1.05, p.y + Math.sin(a) * r * 0.58);
          g.lineTo(p.x + Math.cos(a) * r * (1.05 + 0.25 * (1 - age)), p.y + Math.sin(a) * r * 0.58 * (1 + 0.25 * (1 - age)));
        }
        g.stroke();
      }
    }
    g.globalAlpha = 1;
    // channelling ring on units that are casting
    for (const it of items) {
      const o = it.e.orders[0];
      if (!o || o.type !== 'cast' || it.e.kind !== 'unit') continue;
      g.strokeStyle = toCss(this.spellColour(o.spell));
      g.lineWidth = 2;
      g.beginPath();
      const pulse = reduced ? 0.75 : 0.6 + 0.2 * ((this.engine.tick() & 3) / 3);
      g.ellipse(it.fx, it.fy, pulse * t, pulse * t * 0.5, 0, 0, Math.PI * 2);
      g.stroke();
    }
    void tk;
  }

  private ringFor(it: Item, t: number): { rx: number; ry: number } {
    if (it.e.fw > 0) return { rx: (it.e.fw / 2) * t + 3, ry: (it.e.fh / 2) * t + 3 };
    const r = Math.max(0.4, it.e.radius / 1000 + 0.18) * t;
    return { rx: r, ry: r * 0.5 };
  }

  private drawOverlays(g: Ctx2D, items: readonly Item[], ui: UiState, cam: CameraState, now: number, reduced: boolean, tk: RtsTokens): void {
    const t = tilePx(cam);
    const sel = new Set<number>();
    for (const key of ui.selection) {
      const p = parseEntityKey(key);
      if (p) sel.add(p.id);
    }
    const hov = ui.hover ? parseEntityKey(ui.hover)?.id : undefined;
    const flagged = new Set<number>();
    for (const key of ui.flagged ?? []) {
      const p = parseEntityKey(key);
      if (p) flagged.add(p.id);
    }

    // order markers and rally flags for the selection
    this.drawOrders(g, items, sel, cam, tk);

    // selection, hover and warning rings, one stroke per colour
    const strokeRings = (pick: (it: Item) => boolean, colour: RGB, width: number): void => {
      let any = false;
      g.beginPath();
      for (const it of items) {
        if (it.remembered || !pick(it)) continue;
        const { rx, ry } = this.ringFor(it, t);
        const cy = it.e.fw > 0 ? it.box.y + it.box.h / 2 : it.fy;
        g.moveTo(it.fx + rx, cy);
        g.ellipse(it.fx, cy, rx, ry, 0, 0, Math.PI * 2);
        any = true;
      }
      if (any) {
        g.strokeStyle = toCss(colour);
        g.lineWidth = width;
        g.stroke();
      }
    };
    for (const rel of ['own', 'ally', 'enemy', 'neutral'] as const) strokeRings((it) => sel.has(it.e.id) && it.rel === rel, relationColour(tk, rel), 2);
    if (hov !== undefined) strokeRings((it) => it.e.id === hov && !sel.has(hov), tk.accent, 1.5);
    if (flagged.size > 0) strokeRings((it) => flagged.has(it.e.id), tk.warn, 3);

    // bars, batched by colour
    const back: Box[] = [];
    const ok: Box[] = [];
    const warn: Box[] = [];
    const bad: Box[] = [];
    const prog: Box[] = [];
    const shield: Box[] = [];
    const energy: Box[] = [];
    for (const it of items) {
      const e = it.e;
      if (e.kind === 'corpse' || e.kind === 'projectile' || it.remembered) continue;
      const isSel = sel.has(e.id);
      const w = e.fw > 0 ? Math.min(it.box.w, 3 * t) : Math.max(0.7, Math.min(1.4, e.radius / 1000 + 0.45)) * t;
      const x = it.fx - w / 2;
      const y = it.box.y - 6;
      const h = Math.max(3, t / 9);
      if (e.construction) {
        back.push({ x, y, w, h });
        prog.push({ x, y, w: (w * e.construction.progress) / Math.max(1, e.construction.total), h });
        continue;
      }
      const showHp = e.maxHp > 1 && e.kind !== 'resource' && (isSel || e.id === hov || e.hp < e.maxHp);
      if (showHp) {
        const f = Math.max(0, Math.min(1, e.hp / e.maxHp));
        back.push({ x, y, w, h });
        (f > 0.6 ? ok : f > 0.3 ? warn : bad).push({ x, y, w: w * f, h });
        if (e.maxShield > 0) {
          back.push({ x, y: y - h - 1, w, h: h * 0.7 });
          shield.push({ x, y: y - h - 1, w: (w * e.shield) / e.maxShield, h: h * 0.7 });
        }
        if (isSel && e.maxEnergy > 0) {
          back.push({ x, y: y + h + 1, w, h: h * 0.7 });
          energy.push({ x, y: y + h + 1, w: (w * e.energy) / e.maxEnergy, h: h * 0.7 });
        }
      } else if (isSel && e.kind === 'resource' && e.node) {
        back.push({ x, y, w, h });
        ok.push({ x, y, w: (w * e.node.amount) / Math.max(1, e.node.max), h });
      }
    }
    const fillBoxes = (boxes: readonly Box[], colour: RGB): void => {
      if (boxes.length === 0) return;
      g.fillStyle = toCss(colour);
      g.beginPath();
      for (const b of boxes) g.rect(b.x, b.y, b.w, b.h);
      g.fill();
    };
    fillBoxes(back, shade(tk.bg, -0.4));
    fillBoxes(ok, tk.ok);
    fillBoxes(warn, tk.warn);
    fillBoxes(bad, tk.bad);
    fillBoxes(prog, tk.accent);
    fillBoxes(shield, mix(tk.accent, tk.text, 0.5));
    fillBoxes(energy, tk.accent);

    // armed target tile
    if (ui.armed && ui.cursor && !ui.placement) {
      const w = screenToWorld(cam, this.size, ui.cursor.x, ui.cursor.y);
      if (inBounds(this.engine.state().tiles, Math.floor(w.x), Math.floor(w.y))) {
        const p = worldToScreen(cam, this.size, Math.floor(w.x), Math.floor(w.y));
        g.strokeStyle = toCss(tk.target);
        g.lineWidth = 2;
        g.strokeRect(p.x + 1, p.y + 1, t - 2, t - 2);
      }
    }

    if (ui.placement?.point) this.drawPlacement(g, ui.placement, cam, tk);

    // pings
    this.pings = this.pings.filter((p) => now - p.born < PING_MS);
    for (const p of this.pings) {
      const q = worldToScreen(cam, this.size, p.x, p.y);
      const age = (now - p.born) / PING_MS;
      g.globalAlpha = 1 - age;
      g.strokeStyle = toCss(p.kind === 'move' ? tk.ok : p.kind === 'target' ? tk.target : tk.bad);
      g.lineWidth = 2.5;
      const r = (reduced ? 0.45 : 0.15 + 0.5 * age) * t;
      g.beginPath();
      g.ellipse(q.x, q.y, r, r * 0.55, 0, 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  private drawOrders(g: Ctx2D, items: readonly Item[], sel: ReadonlySet<number>, cam: CameraState, tk: RtsTokens): void {
    if (sel.size === 0) return;
    const t = tilePx(cam);
    const s = this.engine.state();
    const lines: Record<'ok' | 'target' | 'bad' | 'accent', number[]> = { ok: [], target: [], bad: [], accent: [] };
    const marks = new Map<string, { x: number; y: number; c: keyof typeof lines }>();
    let used = 0;
    const colourOf = (type: string): keyof typeof lines => (type === 'move' || type === 'follow' ? 'ok' : type === 'attack-move' ? 'target' : type === 'attack' ? 'bad' : 'accent');
    const flags: Item[] = [];
    for (const it of items) {
      const e = it.e;
      if (!sel.has(e.id) || it.rel !== 'own' || it.remembered) continue;
      if (e.kind === 'building') {
        if (e.rally) flags.push(it);
        continue;
      }
      if (e.kind !== 'unit' || used >= MAX_ORDER_LINES) continue;
      used++;
      let fromX = it.fx;
      let fromY = it.fy;
      for (const o of e.orders) {
        const at = orderTarget(o, s);
        if (!at) continue;
        const [tx, ty] = at;
        const p = worldToScreen(cam, this.size, tx, ty);
        const c = colourOf(o.type);
        lines[c].push(fromX, fromY, p.x, p.y);
        marks.set(`${c}:${Math.round(tx * 2)}:${Math.round(ty * 2)}`, { x: p.x, y: p.y, c });
        fromX = p.x;
        fromY = p.y;
      }
    }
    g.globalAlpha = 0.55;
    g.lineWidth = 1.5;
    g.setLineDash([4, 4]);
    for (const c of ['ok', 'target', 'bad', 'accent'] as const) {
      const v = lines[c];
      if (v.length === 0) continue;
      g.strokeStyle = toCss(tk[c]);
      g.beginPath();
      for (let i = 0; i < v.length; i += 4) {
        g.moveTo(v[i] as number, v[i + 1] as number);
        g.lineTo(v[i + 2] as number, v[i + 3] as number);
      }
      g.stroke();
    }
    g.setLineDash([]);
    g.globalAlpha = 1;
    for (const c of ['ok', 'target', 'bad', 'accent'] as const) {
      const ms = [...marks.values()].filter((m) => m.c === c);
      if (ms.length === 0) continue;
      g.strokeStyle = toCss(tk[c]);
      g.lineWidth = 2;
      g.beginPath();
      for (const m of ms) {
        const r = 0.2 * t;
        g.moveTo(m.x - r, m.y - r);
        g.lineTo(m.x + r, m.y + r);
        g.moveTo(m.x + r, m.y - r);
        g.lineTo(m.x - r, m.y + r);
      }
      g.stroke();
    }
    // rally flags: pole, pennant in the owner's team colour, dashed line from the building
    for (const it of flags) {
      const r = it.e.rally as NonNullable<Entity['rally']>;
      const p = worldToScreen(cam, this.size, r.x / 1000, r.y / 1000);
      g.strokeStyle = toCss(tk.ok);
      g.lineWidth = 1.5;
      g.globalAlpha = 0.6;
      g.setLineDash([3, 4]);
      g.beginPath();
      g.moveTo(it.fx, it.box.y + it.box.h / 2);
      g.lineTo(p.x, p.y);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
      g.strokeStyle = toCss(tk.text);
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(p.x, p.y - 0.9 * t);
      g.stroke();
      g.fillStyle = toCss(teamColour(tk, it.e.owner));
      g.beginPath();
      g.moveTo(p.x, p.y - 0.9 * t);
      g.lineTo(p.x + 0.55 * t, p.y - 0.7 * t);
      g.lineTo(p.x, p.y - 0.45 * t);
      g.closePath();
      g.fill();
    }
  }

  private drawPlacement(g: Ctx2D, pl: NonNullable<UiState['placement']>, cam: CameraState, tk: RtsTokens): void {
    const ev = this.placementAt(pl.archetypeId, pl.point as Point);
    if (!ev) return;
    const t = tilePx(cam);
    const valid = pl.preview ? pl.preview.valid : ev.valid;
    const reason = pl.preview ? (pl.preview.valid ? undefined : pl.preview.reason) : ev.reason;
    const good = toCss(tk.ok);
    const badc = toCss(tk.bad);
    // tiles: green when the building is allowed, otherwise red on the tiles at fault (all red when none is)
    const anyBad = ev.cells.some((c) => !c.ok);
    g.globalAlpha = 0.42;
    for (const [colour, want] of [[good, true], [badc, false]] as const) {
      g.fillStyle = colour;
      g.beginPath();
      for (const c of ev.cells) {
        const cellOk = valid ? true : anyBad ? c.ok : false;
        if (cellOk !== want) continue;
        const p = worldToScreen(cam, this.size, c.tx, c.ty);
        g.rect(p.x + 1, p.y + 1, t - 2, t - 2);
      }
      g.fill();
    }
    g.globalAlpha = 1;
    // the building itself, translucent
    const o = worldToScreen(cam, this.size, ev.tx, ev.ty);
    const spec: SpriteSpec = { role: ev.def.role, kind: 'building', slotId: '', idleSlotId: '', state: 'idle', pose: 'idle', stored: 's', mirrored: false, frame: 0, stage: 0, carrying: false };
    const fake = { e: { fw: ev.def.footprint.w, fh: ev.def.footprint.h, owner: this.engine.localPlayer(), layer: 'ground', kind: 'building' } as Entity, spec, wx: 0, wy: 0, fx: o.x + (ev.def.footprint.w * t) / 2, fy: o.y + ev.def.footprint.h * t, box: { x: o.x, y: o.y, w: ev.def.footprint.w * t, h: ev.def.footprint.h * t }, rel: 'own' as Relation, remembered: false, z: 0 };
    g.globalAlpha = 0.6;
    this.drawSprite(g, fake, t / 32, { pack: 0, placeholder: 0 });
    g.globalAlpha = 1;
    g.strokeStyle = valid ? good : badc;
    g.lineWidth = 2;
    g.strokeRect(o.x, o.y, ev.def.footprint.w * t, ev.def.footprint.h * t);
    if (reason) {
      g.font = '12px sans-serif';
      const w = g.measureText(reason).width + 12;
      const bx = Math.min(Math.max(2, o.x), this.size.w - w - 2);
      const by = Math.max(2, o.y - 24);
      g.fillStyle = toCss(shade(tk.panel, 0));
      g.fillRect(bx, by, w, 20);
      g.strokeStyle = badc;
      g.lineWidth = 1;
      g.strokeRect(bx, by, w, 20);
      g.fillStyle = toCss(tk.text);
      g.fillText(reason, bx + 6, by + 14);
    }
  }
}
