import type { Point } from '@directorcraft/core';
import { ID } from './ids';

/** World coordinates are isometric tile units. Renderers project them; the domain logic only needs these rects. */
export interface TileRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const WORLD: TileRect = { x: 0, y: 0, w: 22, h: 12 };
/** West strip outside the VPC where the internet edge (Route 53 alias) stands. */
export const INTERNET_EDGE: TileRect = { x: 0, y: 1, w: 2, h: 10 };
export const VPC_FOOTPRINT: TileRect = { x: 2, y: 1, w: 12, h: 10 };
/** "Regional services shore": where regional services (S3) stand, outside the VPC footprint (R-j). */
export const SHORE: TileRect = { x: 15, y: 1, w: 7, h: 10 };

export const SUBNET_RECTS: Readonly<Record<string, TileRect>> = {
  [ID.subnetAPublic]: { x: 2, y: 1, w: 4, h: 5 },
  [ID.subnetAPrivate]: { x: 6, y: 1, w: 8, h: 5 },
  [ID.subnetBPublic]: { x: 2, y: 6, w: 4, h: 5 },
  [ID.subnetBPrivate]: { x: 6, y: 6, w: 8, h: 5 },
};

export const inRect = (p: Point, r: TileRect): boolean => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

export const subnetAt = (p: Point): string | undefined => Object.entries(SUBNET_RECTS).find(([, r]) => inRect(p, r))?.[0];

/**
 * Slot k of a private subnet: ec2-1 is slot 0 of subnet-a-private at (9, 3.5).
 * Extra slots fan out south and west, away from the Auto Scaling group (12, 3.5) so a new instance never stands on it.
 */
const SLOT_OFFSETS: readonly Point[] = [{ x: 3, y: 2.5 }, { x: 1.3, y: 3.9 }, { x: 4.2, y: 4.2 }, { x: 1.3, y: 1.5 }];
export const unitSlot = (subnetId: string, k: number): Point => {
  const r = SUBNET_RECTS[subnetId]!;
  const o = SLOT_OFFSETS[k % SLOT_OFFSETS.length]!;
  return { x: r.x + o.x, y: r.y + o.y };
};
