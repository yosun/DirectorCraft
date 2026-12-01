import type { Point, Rect, StateView } from '@directorcraft/core';
import type { SurfaceRendererContract } from '@directorcraft/surface';
import { WORLD } from '../layout';
import { animatedTile, doorOf, type Ping, type Pulse, type SpawnState } from './anim';
import { BODY_BOX } from './art';
import { BODY_K, fitCamera, project, type Camera, type Pt } from './iso';
import { screenToTile, tileHeight } from './map';
import { buildScene, type Drawable, type Scene } from './scene';

/** Mutable, render-only animation state (view state: never journaled, never authored). */
export interface AnimState {
  seen: Set<string> | null;
  readonly spawn: Map<string, SpawnState>;
  readonly keys: Map<string, string>;
  pings: Ping[];
  pulses: Pulse[];
}
export const createAnim = (): AnimState => ({ seen: null, spawn: new Map(), keys: new Map(), pings: [], pulses: [] });

export interface Engine {
  cam: Camera;
  readonly anim: AnimState;
  now(): number;
}
export const createEngine = (now: () => number = () => performance.now()): Engine => ({ cam: fitCamera(1100, 560), anim: createAnim(), now });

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

export function place(eng: Engine, d: Drawable, now = eng.now()): Placed {
  const a = animatedTile(d.tile, eng.anim.spawn.get(d.id), now);
  const anchor = project(eng.cam, a.tile.x, a.tile.y, tileHeight(a.tile.x, a.tile.y));
  const b = BODY_BOX[d.kind];
  const s = eng.cam.scale * BODY_K;
  return {
    d,
    tile: a.tile,
    anchor,
    rect: { x: anchor.x + b.l * s, y: anchor.y + b.t * s, w: (b.r - b.l) * s, h: (b.b - b.t) * s },
    depth: a.tile.x + a.tile.y,
    progress: a.progress,
    deploying: a.deploying,
  };
}

/** Detect new entities (deployment animation) and state changes (pulse feedback). Call once per frame. */
export function syncAnim(eng: Engine, scene: Scene, now: number) {
  const an = eng.anim;
  if (an.seen === null) {
    an.seen = new Set(scene.drawables.map((d) => d.id));
    for (const d of scene.drawables) an.keys.set(d.id, d.propsKey);
    return;
  }
  const door = scene.barracks ? doorOf(scene.barracks.tile) : undefined;
  for (const d of scene.drawables) {
    if (!an.seen.has(d.id)) {
      an.seen.add(d.id);
      an.spawn.set(d.id, { start: now, from: d.kind === 'ec2' && door ? door : d.tile });
      an.pulses.push({ start: now, id: d.id, color: '--dc-ok' });
      if (scene.barracks) an.pulses.push({ start: now, id: scene.barracks.id, color: '--dc-accent' });
    } else if (an.keys.get(d.id) !== d.propsKey) {
      an.pulses.push({ start: now, id: d.id, color: d.health === 'healthy' ? '--dc-ok' : '--dc-accent' });
    }
    an.keys.set(d.id, d.propsKey);
  }
  an.pings = an.pings.filter((p) => now - p.start < 1200);
  an.pulses = an.pulses.filter((p) => now - p.start < 1200);
}

const inBox = (r: Rect, p: Point, shrink = 0.1) => p.x >= r.x + r.w * shrink && p.x <= r.x + r.w * (1 - shrink) && p.y >= r.y && p.y <= r.y + r.h;

/** Contract bound to an engine (camera + animation clock). Pure reads of `view`. */
export function makeContract(eng: Engine): SurfaceRendererContract {
  const placed = (view: StateView) => buildScene(view).drawables.map((d) => place(eng, d));
  return {
    hitTest(point: Point, view: StateView) {
      // nearest to the viewer wins (largest depth)
      const hits = placed(view)
        .filter((p) => inBox(p.rect, point))
        .sort((a, b) => b.depth - a.depth);
      return hits[0]?.d.id ?? null;
    },
    entitiesInRect(rect: Rect, view: StateView) {
      return placed(view)
        .filter((p) => {
          // RTS rule: a body is in the box when its centre of mass (ground anchor lifted by 30% of its height) is inside.
          const cx = p.anchor.x;
          const cy = p.anchor.y - p.rect.h * 0.25;
          return cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h;
        })
        .map((p) => p.d.id);
    },
    pick(targetType: string, point: Point, view: StateView) {
      const tile = screenToTile(eng.cam, point.x, point.y);
      const hit = this.hitTest(point, view);
      const inWorld = tile.x >= 0 && tile.y >= 0 && tile.x < WORLD.w && tile.y < WORLD.h;
      if (!inWorld && !hit) return null;
      return { type: targetType, x: tile.x, y: tile.y, ...(hit ? { entityId: hit } : {}) };
    },
    toWorld(point: Point) {
      return screenToTile(eng.cam, point.x, point.y);
    },
  };
}

