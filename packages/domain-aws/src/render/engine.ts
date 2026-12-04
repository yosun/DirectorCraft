import type { Point, Rect, StateView } from '@directorcraft/core';
import type { SurfaceRendererContract } from '@directorcraft/surface';
import type { LayoutOverrides, Visibility } from '../world/contract';
import { spawnProgress, type Ping, type Pulse, type SpawnState } from './anim';
import { bodyMetrics } from './art';
import { filterViewOf } from './filterBridge';
import { BODY_K, LEGACY_BOUNDS, fitCamera, project, type Camera, type Pt } from './iso';
import { screenToTile } from './map';
import { buildScene, type Drawable, type Scene } from './scene';
import { buildWorld, inRect, type WorldGeo } from './world';

/** Mutable, render-only animation state (view state: never journaled, never authored). */
export interface AnimState {
  seen: Set<string> | null;
  readonly spawn: Map<string, SpawnState>;
  previous: Scene['byId'];
  pings: Ping[];
  pulses: Pulse[];
}
export const createAnim = (): AnimState => ({ seen: null, spawn: new Map(), previous: new Map(), pings: [], pulses: [] });

/** The terrain of a view with no containers: the single-region frame the renderer started with. */
export const EMPTY_WORLD: WorldGeo = {
  islands: [{ id: 'island:default', name: '', rect: LEGACY_BOUNDS, shore: LEGACY_BOUNDS, vpcs: [] }],
  strip: null,
  bounds: LEGACY_BOUNDS,
  vpcs: [],
  subnets: [],
  zones: [],
  heightAt: () => 0,
  landAt: (x, y) => (inRect(LEGACY_BOUNDS, x, y) ? LEGACY_BOUNDS : undefined),
};

export interface Engine {
  cam: Camera;
  /** Terrain of the view being drawn (replaced on every render). */
  world: WorldGeo;
  /** Arranged positions of the account being drawn (view state). */
  layout: LayoutOverrides;
  /** Selected ids, for the filter's "never ghost what is selected" rule. */
  selection: readonly string[];
  readonly anim: AnimState;
  now(): number;
}
export const createEngine = (now: () => number = () => performance.now()): Engine => ({ cam: fitCamera(1100, 560), world: EMPTY_WORLD, layout: {}, selection: [], anim: createAnim(), now });

/** Where a drawable stands on screen right now (anchor on the ground) and its body rect in CSS px. */
export interface Placed {
  readonly d: Drawable;
  readonly tile: Pt;
  readonly anchor: Pt;
  readonly rect: Rect;
  readonly depth: number;
  readonly progress: number;
  readonly deploying: boolean;
}

/** Resting tile of a drawable: its arranged position when the person moved it, else where the layout engine put it. */
export const restTile = (eng: Pick<Engine, 'layout'>, d: Drawable): Pt => (Object.hasOwn(eng.layout, d.id) ? eng.layout[d.id]! : d.tile);

export function place(eng: Engine, d: Drawable, now = eng.now()): Placed {
  const tile = restTile(eng, d);
  const sp = spawnProgress(eng.anim.spawn.get(d.id), now);
  const anchor = project(eng.cam, tile.x, tile.y, eng.world.heightAt(tile.x, tile.y));
  const b = bodyMetrics(d.spec).box;
  const s = eng.cam.scale * BODY_K;
  return {
    d,
    tile,
    anchor,
    rect: { x: anchor.x + b.l * s, y: anchor.y + b.t * s, w: (b.r - b.l) * s, h: (b.b - b.t) * s },
    depth: tile.x + tile.y,
    progress: sp.progress,
    deploying: sp.deploying,
  };
}

/** Detect new entities (arrival pulse) and state changes (pulse feedback). Call once per frame. */
export function syncAnim(eng: Engine, scene: Scene, now: number, motion = true) {
  const an = eng.anim;
  if (an.seen === null) {
    an.seen = new Set(scene.drawables.map((d) => d.id));
    an.previous = scene.byId;
    return;
  }
  for (const d of scene.drawables) {
    const previous = an.previous.get(d.id);
    if (!an.seen.has(d.id)) {
      an.seen.add(d.id);
      if (motion) {
        an.spawn.set(d.id, { start: now });
        an.pulses.push({ start: now, id: d.id, color: '--dc-ok' });
      }
    } else if (previous?.propsKey !== d.propsKey && motion) {
      const invoked = d.spec.assetId === 'lambda:function' && !!d.invocationId && d.invocationId !== previous?.invocationId;
      an.pulses.push({ start: now, id: d.id, color: d.health === 'healthy' ? '--dc-ok' : '--dc-accent', invoked });
    }
  }
  an.previous = scene.byId;
  an.pings = an.pings.filter((p) => now - p.start < 1200);
  an.pulses = an.pulses.filter((p) => now - p.start < 1200);
}

const inBox = (r: Rect, p: Point, shrink = 0.1) => p.x >= r.x + r.w * shrink && p.x <= r.x + r.w * (1 - shrink) && p.y >= r.y && p.y <= r.y + r.h;

/** Everything the pointer can reach: bodies the filter has not ghosted. A ghost is drawn faint, in place, and is not hit-testable or box-selectable. */
export function interactive(eng: Engine, view: StateView): Placed[] {
  eng.world = buildWorld(view);
  const fv = filterViewOf(view, eng.selection);
  return buildScene(view).drawables.filter((d) => fv.decide(d.id).visibility !== 'ghost').map((d) => place(eng, d));
}
export const visibilityOf = (view: StateView, selection: readonly string[], id: string): Visibility => filterViewOf(view, selection).decide(id).visibility;

/** Contract bound to an engine (camera + animation clock). Pure reads of `view`. */
export function makeContract(eng: Engine): SurfaceRendererContract {
  const self: SurfaceRendererContract = {
    hitTest(point: Point, view: StateView) {
      // nearest to the viewer wins (largest depth)
      const hits = interactive(eng, view)
        .filter((p) => inBox(p.rect, point))
        .sort((a, b) => b.depth - a.depth);
      return hits[0]?.d.id ?? null;
    },
    entitiesInRect(rect: Rect, view: StateView) {
      return interactive(eng, view)
        .filter((p) => {
          // RTS rule: a body is in the box when its centre of mass (ground anchor lifted by 30% of its height) is inside.
          const cx = p.anchor.x;
          const cy = p.anchor.y - p.rect.h * 0.25;
          return cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h;
        })
        .map((p) => p.d.id);
    },
    pick(targetType: string, point: Point, view: StateView) {
      const w = (eng.world = buildWorld(view));
      const tile = screenToTile(eng.cam, w, point.x, point.y);
      const hit = self.hitTest(point, view);
      const inWorld = inRect(w.bounds, tile.x, tile.y);
      if (!inWorld && !hit) return null;
      return { type: targetType, x: tile.x, y: tile.y, ...(hit ? { entityId: hit } : {}) };
    },
    toWorld(point: Point, view?: StateView) {
      if (view) eng.world = buildWorld(view);
      return screenToTile(eng.cam, eng.world, point.x, point.y);
    },
  };
  return self;
}
