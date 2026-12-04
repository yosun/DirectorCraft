import { ELEV, unprojectAt, type Camera, type Pt } from './iso';
import { inRect, type WorldGeo } from './world';

/** Screen point -> tile coordinates, accounting for the VPC plateau height. */
export function screenToTile(cam: Camera, world: WorldGeo, px: number, py: number): Pt {
  const g = unprojectAt(cam, px, py, 0);
  if (world.vpcs.some((v) => inRect(v.rect, g.x, g.y))) {
    const e = unprojectAt(cam, px, py, ELEV);
    if (world.vpcs.some((v) => inRect(v.rect, e.x, e.y))) return e;
  }
  return g;
}
