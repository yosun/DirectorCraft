import { Plane, Raycaster, Vector2, Vector3, type Camera } from 'three';
import type { Point, Rect, StateView } from '@directorcraft/core';
import { FLOOR, MARK_IDS, performerPositionAt, quantisePoint, type FilmState, type MarkId, type Pt } from '../shot';
import { objectsOf } from '../objects/model';

/** Stage point (x, y) maps to world (x, 0, y). Heights are in world units. */
export const BODY_HEIGHT = 0.95;
export const HIT_RADIUS_PX = 30;
/** A click snaps to a mark only when it lands this close to it (stage units, about 16 px at the default camera), so a point beside a mark stays a free point (RA1 L-2). */
export const MARK_PICK_RADIUS = 0.8;

export interface CameraView {
  readonly camera: Camera;
  readonly size: { readonly w: number; readonly h: number };
}

export function toScreen(p: Pt, cam: CameraView, height = BODY_HEIGHT): Point | null {
  cam.camera.updateMatrixWorld(true);
  const v = new Vector3(p.x, height, p.y).project(cam.camera);
  if (v.z > 1 || v.z < -1) return null;
  return { x: ((v.x + 1) / 2) * cam.size.w, y: ((1 - v.y) / 2) * cam.size.h };
}

/** Where a viewport-local point meets the ground plane, in stage coordinates. */
export function groundPoint(pt: Point, cam: CameraView): Pt | null {
  cam.camera.updateMatrixWorld(true);
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2((pt.x / cam.size.w) * 2 - 1, -(pt.y / cam.size.h) * 2 + 1), cam.camera);
  const hit = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), new Vector3());
  return hit ? { x: hit.x, y: hit.z } : null;
}

/** A ground point counts as "on the stage" up to this far past the floor edge (it is then clamped); further out is empty space. */
const FLOOR_MARGIN = 0.5;
const onFloor = (g: Pt) => g.x >= FLOOR.x0 - FLOOR_MARGIN && g.x <= FLOOR.x1 + FLOOR_MARGIN && g.y >= FLOOR.y0 - FLOOR_MARGIN && g.y <= FLOOR.y1 + FLOOR_MARGIN;

export function nearestMark(ground: Pt, marks: FilmState['marks'], radius = MARK_PICK_RADIUS): MarkId | null {
  let best: MarkId | null = null;
  let bestD = radius;
  for (const id of MARK_IDS) {
    const m = marks[id];
    const d = Math.hypot(m.x - ground.x, m.y - ground.y);
    if (d <= bestD) {
      best = id;
      bestD = d;
    }
  }
  return best;
}

/** Renderer contract bound to a live camera. `time` supplies the shot time being drawn (hit-testing follows the performers). */
export function makeStageContract(getCam: () => CameraView | null, getTime: () => number, getState: (view: StateView) => FilmState) {
  const bodies = (view: StateView) => {
    const cam = getCam();
    if (!cam) return [];
    const s = getState(view);
    const t = getTime();
    const performers = s.performerIds.flatMap((id) => {
      const at = toScreen(performerPositionAt(s, id, t), cam);
      return at ? [{ id, at, object: false }] : [];
    });
    // 3D objects are hit at their middle height. Performers win a tie (they are listed first).
    const objects = objectsOf(view).flatMap((o) => {
      const at = toScreen({ x: o.x, y: o.y }, cam, o.lift + Math.min(o.size, 3) / 2);
      return at ? [{ id: o.id, at, object: true }] : [];
    });
    return [...performers, ...objects];
  };
  return {
    hitTest(pt: Point, view: StateView): string | null {
      let best: string | null = null;
      let bestD = HIT_RADIUS_PX;
      for (const b of bodies(view)) {
        const d = Math.hypot(b.at.x - pt.x, b.at.y - pt.y);
        if (d <= bestD) {
          best = b.id;
          bestD = d;
        }
      }
      return best;
    },
    /** A box picks performers; it picks 3D objects only when no performer is inside it (so a box round the cast never grabs the set). */
    entitiesInRect(rect: Rect, view: StateView): string[] {
      const inside = bodies(view).filter((b) => b.at.x >= rect.x && b.at.x <= rect.x + rect.w && b.at.y >= rect.y && b.at.y <= rect.y + rect.h);
      const cast = inside.filter((b) => !b.object);
      return (cast.length ? cast : inside).map((b) => b.id);
    },
    /** A mark when the click is near one (payload unchanged), else a free floor point quantised to 0.05 and clamped (R-q). */
    pick(targetType: string, pt: Point, view: StateView): Record<string, unknown> | null {
      if (targetType !== 'stage-point') return null;
      const cam = getCam();
      if (!cam) return null;
      const g = groundPoint(pt, cam);
      if (!g) return null;
      const mark = nearestMark(g, getState(view).marks);
      if (mark) return { type: 'stage-point', mark };
      return onFloor(g) ? { type: 'stage-point', ...quantisePoint(g) } : null;
    },
    /** Viewport point to stage coordinates (placing a performer); unclamped so the preview can say "off the stage". */
    toWorld(pt: Point): Point {
      const cam = getCam();
      const g = cam ? groundPoint(pt, cam) : null;
      return g ?? pt;
    },
  };
}
