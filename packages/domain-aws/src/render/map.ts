import { ID } from '../ids';
import { SHORE as SHORE_T, SUBNET_RECTS, VPC_FOOTPRINT, WORLD, type TileRect } from '../layout';
import { ELEV, unprojectAt, type Camera, type Pt } from './iso';

/**
 * Battlefield geometry: the single source of truth is `../layout.ts` (domain logic: placement constraints, unit slots).
 * This module only converts it to the min/max rect form the terrain painter uses.
 */
export interface Rect4 {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
const r4 = (r: TileRect): Rect4 => ({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h });
export const inRect = (r: Rect4, x: number, y: number) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;

export const WORLD_R = r4(WORLD);
export const VPC = r4(VPC_FOOTPRINT);
/** Regional services shore: outside the VPC footprint, where S3 buckets stand (R-j). */
export const SHORE = r4(SHORE_T);
/** The road from the internet edge through the ALB gate along the AZ boundary. */
export const ROAD: Rect4 = { x0: 0, y0: 5.5, x1: VPC.x1, y1: 6.5 };

export type AzId = 'a' | 'b';
export interface SubnetDef {
  readonly id: string;
  readonly az: AzId;
  readonly tier: 'public' | 'private';
  readonly label: string;
  readonly rect: Rect4;
}
export const AZ_RECT: Record<AzId, Rect4> = {
  a: { x0: VPC.x0, y0: VPC.y0, x1: VPC.x1, y1: VPC.y0 + 5 },
  b: { x0: VPC.x0, y0: VPC.y0 + 5, x1: VPC.x1, y1: VPC.y1 },
};
const sub = (id: string, az: AzId, tier: 'public' | 'private', label: string): SubnetDef => ({ id, az, tier, label, rect: r4(SUBNET_RECTS[id]!) });
export const SUBNETS: readonly SubnetDef[] = [
  sub(ID.subnetAPublic, 'a', 'public', 'Public subnet A'),
  sub(ID.subnetAPrivate, 'a', 'private', 'Private subnet A'),
  sub(ID.subnetBPublic, 'b', 'public', 'Public subnet B'),
  sub(ID.subnetBPrivate, 'b', 'private', 'Private subnet B'),
];

/** Raised ground height (px) of a tile: the VPC is a plateau. */
export const tileHeight = (x: number, y: number) => (inRect(VPC, x, y) ? ELEV : 0);

/** Screen point -> tile coordinates, accounting for the VPC plateau height. */
export function screenToTile(cam: Camera, px: number, py: number): Pt {
  const g = unprojectAt(cam, px, py, 0);
  if (inRect(VPC, g.x, g.y)) {
    const e = unprojectAt(cam, px, py, ELEV);
    if (inRect(VPC, e.x, e.y)) return e;
  }
  return g;
}
