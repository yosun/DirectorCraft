/**
 * World layout engine (stage 2, WORLD-A). Pure: positions come from the inventory and the entities already in the view,
 * never from a clock or Math.random, and never from the order in which resources arrive.
 *
 * Geometry (tile units). us-east-1 keeps the coordinates of the first world (src/layout.ts); every further region is the same island
 * shifted east by 24 tiles per region. The global strip (Route 53, CloudFront, IAM) is the west edge outside every island.
 *
 *   island   {x: 2+dx, y: 0, w: 20, h: 12}   the coastline; the VPC and the region's shore stand on it
 *   VPC      {x: 2+dx, y: 1, w: 12, h: 10}   the plateau; two AZ bands, four subnets
 *   shore    {x: 15+dx, y: 1, w: 7, h: 10}   regional services (S3, SQS, DynamoDB, Lambda, launch templates)
 *   strip    {x: 0, y: 1, w: 2, h: 10}       global services
 */
import type { PlacementPreview, Point, StateView } from '@directorcraft/core';
import { GLOBAL_REGION, entityIdOf } from '../ids';
import { INTERNET_EDGE, WORLD, inRect } from '../layout';
import type { TileRect } from '../layout';
import { ontologyTypeOf, typeDef } from '../ontology';
import type { ResourceRecord, Scope } from './contract';

export type { TileRect };

/** The containers (entity ids) a point lies in. */
export interface ContainerHit {
  readonly region?: string;
  readonly vpc?: string;
  readonly az?: string;
  readonly subnet?: string;
  /** True when the point is on the region's shore: on the island, outside the VPC plateau. */
  readonly shore?: boolean;
  /** True when the point is on the global strip. */
  readonly global?: boolean;
}

const REGION = 'AWS::Region';
const VPC = 'AWS::EC2::VPC';
const AZ = 'AWS::EC2::AvailabilityZone';
const SUBNET = 'AWS::EC2::Subnet';
const CONTAINER_TYPES: ReadonlySet<string> = new Set([REGION, VPC, AZ, SUBNET]);
export const isContainerType = (cfnType: string): boolean => CONTAINER_TYPES.has(cfnType);

/** Two bodies closer than this overlap on screen. */
export const MIN_BODY_DISTANCE = 0.9;
/** Island width plus the gap between islands. */
const REGION_PITCH = 24;
const KNOWN_REGIONS: readonly string[] = ['us-east-1', 'us-west-2'];

export interface RegionGeometry {
  readonly dx: number;
  readonly island: TileRect;
  readonly vpc: TileRect;
  readonly shore: TileRect;
  readonly az: Readonly<Record<'a' | 'b', TileRect>>;
  readonly subnets: Readonly<Record<'a.public' | 'a.private' | 'b.public' | 'b.private', TileRect>>;
}
export function geometryAt(dx: number): RegionGeometry {
  return {
    dx,
    island: { x: 2 + dx, y: 0, w: 20, h: 12 },
    vpc: { x: 2 + dx, y: 1, w: 12, h: 10 },
    shore: { x: 15 + dx, y: 1, w: 7, h: 10 },
    az: { a: { x: 2 + dx, y: 1, w: 12, h: 5 }, b: { x: 2 + dx, y: 6, w: 12, h: 5 } },
    subnets: {
      'a.public': { x: 2 + dx, y: 1, w: 4, h: 5 },
      'a.private': { x: 6 + dx, y: 1, w: 8, h: 5 },
      'b.public': { x: 2 + dx, y: 6, w: 4, h: 5 },
      'b.private': { x: 6 + dx, y: 6, w: 8, h: 5 },
    },
  };
}
/** x offset of a region: known regions have a fixed slot; any other region follows in alphabetical order. */
export function regionOffset(region: string, all: readonly string[] = KNOWN_REGIONS): number {
  const known = KNOWN_REGIONS.indexOf(region);
  if (known >= 0) return known * REGION_PITCH;
  const others = [...new Set(all.filter((r) => r !== GLOBAL_REGION && !KNOWN_REGIONS.includes(r)))].sort();
  return (KNOWN_REGIONS.length + Math.max(0, others.indexOf(region))) * REGION_PITCH;
}

// ------------------------------------------------------------------ slot generators (row-major, deterministic)
const near = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) < MIN_BODY_DISTANCE;
const grid = (r: TileRect, inset: number, step: number, fromY = inset): Point[] => {
  const out: Point[] = [];
  for (let y = r.y + fromY; y <= r.y + r.h - inset + 1e-9; y += step) for (let x = r.x + inset; x <= r.x + r.w - inset + 1e-9; x += step) out.push({ x: round(x), y: round(y) });
  return out;
};
const round = (n: number): number => Math.round(n * 100) / 100;
/** Subnet slots: a grid inside the subnet. */
const subnetSlots = (r: TileRect): Point[] => grid(r, 0.8, 1.2);
/** Shore slots: a grid below the region label. */
const shoreSlots = (r: TileRect): Point[] => grid({ ...r, h: r.h - 1.2 }, 0.8, 1.1, 1.4);
/** VPC plateau slots: a lane along the boundary between the two AZ bands, then rows either side of it. */
const vpcSlots = (r: TileRect): Point[] => {
  const out: Point[] = [];
  for (const dy of [0, -0.95, 0.95, -1.9, 1.9, -2.85, 2.85]) for (let x = r.x + 0.8; x <= r.x + r.w - 0.5; x += 1.1) out.push({ x: round(x), y: round(r.y + 5 + dy) });
  return out;
};
/** Global strip slots: two staggered columns. */
const stripSlots = (r: TileRect): Point[] => {
  const out: Point[] = [];
  for (let y = r.y + 0.5; y <= r.y + r.h - 0.9; y += 0.95) out.push({ x: round(r.x + 0.55), y: round(y) }, { x: round(r.x + 1.45), y: round(y + 0.475) });
  return out;
};
const firstFree = (slots: readonly Point[], taken: readonly Point[]): Point | undefined => slots.find((s) => !taken.some((t) => near(s, t)));

// ------------------------------------------------------------------ the inventory layout
export interface Layout {
  readonly positions: ReadonlyMap<string, Point>;
  readonly rects: ReadonlyMap<string, TileRect>;
  /** The record with its `x`, `y` (when it has none) and, for a container, `config.rect` filled in. */
  apply(r: ResourceRecord): ResourceRecord;
}

const SCOPE_RANK: Readonly<Record<string, number>> = { vpc: 0, global: 1, region: 2, 'availability-zone': 3, subnet: 4 };

/** Rect of a container record, from its region's geometry. */
function rectOf(r: ResourceRecord, g: RegionGeometry): TileRect | undefined {
  const cfg = r.config as { AvailabilityZone?: unknown; ZoneName?: unknown; MapPublicIpOnLaunch?: unknown; tier?: unknown };
  switch (r.cfnType) {
    case REGION:
      return g.island;
    case VPC:
      return g.vpc;
    case AZ:
      return g.az[String(cfg.ZoneName ?? r.resourceId).endsWith('b') ? 'b' : 'a'];
    case SUBNET: {
      const az = String(cfg.AvailabilityZone ?? '').endsWith('b') ? 'b' : 'a';
      const tier = cfg.tier === 'public' || cfg.MapPublicIpOnLaunch === true ? 'public' : 'private';
      return g.subnets[`${az}.${tier}` as const];
    }
    default:
      return undefined;
  }
}

/**
 * Positions for a whole inventory. Independent of the order of `records`: records are sorted before they are placed, and a record that
 * already carries `x`,`y` (the seeded base) keeps them and is never moved. Collision-free by construction (MIN_BODY_DISTANCE).
 */
export function layoutInventory(records: readonly ResourceRecord[]): Layout {
  const regions = records.map((r) => r.region);
  const geo = (region: string): RegionGeometry => geometryAt(regionOffset(region, regions));
  const positions = new Map<string, Point>();
  const rects = new Map<string, TileRect>();
  const taken: Point[] = [];
  const idOfResource = new Map(records.map((r) => [r.resourceId, entityIdOf(r)]));

  for (const r of records) {
    const rect = isContainerType(r.cfnType) ? rectOf(r, geo(r.region)) : undefined;
    if (rect) rects.set(entityIdOf(r), rect);
    if (!isContainerType(r.cfnType) && r.x !== undefined && r.y !== undefined) {
      positions.set(entityIdOf(r), { x: r.x, y: r.y });
      taken.push({ x: r.x, y: r.y });
    }
  }
  const order = [...records]
    .filter((r) => !isContainerType(r.cfnType) && !positions.has(entityIdOf(r)))
    .sort((a, b) => (SCOPE_RANK[typeDef(a.cfnType)?.scope ?? 'region'] ?? 2) - (SCOPE_RANK[typeDef(b.cfnType)?.scope ?? 'region'] ?? 2) || a.cfnType.localeCompare(b.cfnType) || a.name.localeCompare(b.name) || a.resourceId.localeCompare(b.resourceId));
  for (const r of order) {
    const g = geo(r.region);
    const scope: Scope = typeDef(r.cfnType)?.scope ?? 'region';
    const subnetRel = r.relations.find((x) => x.type === 'placed-in' && x.toCfnType === SUBNET);
    const subnetRect = subnetRel ? rects.get(idOfResource.get(subnetRel.to) ?? '') : undefined;
    const slots =
      scope === 'subnet' ? [...subnetSlots(subnetRect ?? g.vpc), ...vpcSlots(g.vpc)]
      : scope === 'vpc' ? vpcSlots(g.vpc)
      : scope === 'global' ? stripSlots(INTERNET_EDGE)
      : shoreSlots(g.shore);
    const at = firstFree(slots, taken) ?? firstFree([...shoreSlots(g.shore), ...vpcSlots(g.vpc)], taken);
    if (!at) throw new Error(`layout: no free slot for ${r.cfnType} ${r.name} in ${r.region}`);
    positions.set(entityIdOf(r), at);
    taken.push(at);
  }
  return {
    positions,
    rects,
    apply: (r) => {
      const id = entityIdOf(r);
      const at = positions.get(id);
      const rect = rects.get(id);
      return {
        ...r,
        ...(r.x === undefined && at ? { x: at.x } : {}),
        ...(r.y === undefined && at ? { y: at.y } : {}),
        ...(rect ? { config: { ...r.config, rect } } : {}),
      };
    },
  };
}

// ------------------------------------------------------------------ queries on the world in a view
interface ContainerEntity {
  readonly id: string;
  readonly cfnType: string;
  readonly rect: TileRect;
}
const rectProp = (v: unknown): TileRect | undefined => {
  const r = v as Partial<TileRect> | undefined;
  return r && typeof r.x === 'number' && typeof r.y === 'number' && typeof r.w === 'number' && typeof r.h === 'number' ? { x: r.x, y: r.y, w: r.w, h: r.h } : undefined;
};
function containers(view: StateView): ContainerEntity[] {
  const out: ContainerEntity[] = [];
  for (const e of view.entities({ domain: 'aws' })) {
    const cfnType = ontologyTypeOf(e.archetype);
    if (!CONTAINER_TYPES.has(cfnType)) continue;
    const rect = rectProp(e.props['rect']);
    if (rect) out.push({ id: e.id, cfnType, rect });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
const bodies = (view: StateView): Point[] =>
  view.entities({ domain: 'aws' }).flatMap((e) => (CONTAINER_TYPES.has(ontologyTypeOf(e.archetype)) || typeof e.props['x'] !== 'number' || typeof e.props['y'] !== 'number' ? [] : [{ x: Number(e.props['x']), y: Number(e.props['y']) }]));

/** Is a body (anything the map draws, a region's or VPC's label excepted) within `MIN_BODY_DISTANCE` of the point? */
export const bodyNear = (view: StateView, point: Point): boolean => bodies(view).some((b) => near(b, point));

/** The bounding box of the world: every region island and the global strip. The first world (one region) is the 22 x 12 map. */
export function worldBounds(view: StateView): TileRect {
  const islands = containers(view).filter((c) => c.cfnType === REGION).map((c) => c.rect);
  if (!islands.length) return WORLD;
  const x1 = Math.max(WORLD.x + WORLD.w, ...islands.map((r) => r.x + r.w));
  const y1 = Math.max(WORLD.y + WORLD.h, ...islands.map((r) => r.y + r.h));
  return { x: 0, y: 0, w: x1, h: y1 };
}

/** The containers a point lies in. A point outside every island and inside the west strip is global. */
export function containerAt(view: StateView, point: Point): ContainerHit {
  const hit: { region?: string; vpc?: string; az?: string; subnet?: string; shore?: boolean; global?: boolean } = {};
  for (const c of containers(view)) {
    if (!inRect(point, c.rect)) continue;
    if (c.cfnType === REGION) hit.region = c.id;
    else if (c.cfnType === VPC) hit.vpc = c.id;
    else if (c.cfnType === AZ) hit.az = c.id;
    else hit.subnet = c.id;
  }
  if (hit.region) {
    const island = containers(view).find((c) => c.id === hit.region)!.rect;
    if (!hit.vpc && inRect(point, geometryAt(island.x - 2).shore)) hit.shore = true;
  } else if (inRect(point, INTERNET_EDGE)) hit.global = true;
  return hit;
}

const article = (noun: string): string => `${/^[aeiou]/i.test(noun) ? 'An' : 'A'} ${noun}`;

/** Whether a resource of `cfnType` may stand at `point`, and, when it may not, the AWS rule that says so. */
export function previewPlacement(view: StateView, cfnType: string, point: Point, ignoreBodies = false): PlacementPreview {
  const def = typeDef(cfnType);
  const scope: Scope = def?.scope ?? 'region';
  const noun = def?.name ?? cfnType;
  if (isContainerType(cfnType)) return { valid: false, reason: `${article(noun)} is part of the account's structure and is discovered, not placed` };
  const bounds = worldBounds(view);
  if (!inRect(point, bounds)) return { valid: false, reason: 'Outside the map' };
  const c = containerAt(view, point);
  const where = c.global ? 'on the global strip' : c.vpc ? 'inside a VPC' : c.shore ? "on a region's shore" : c.region ? 'on a region island' : 'outside every region';
  const fail = (reason: string): PlacementPreview => ({ valid: false, reason });
  switch (scope) {
    case 'subnet': {
      if (!c.subnet) return fail(`${article(noun)} runs in a subnet: place it in a subnet of a VPC, not ${where}`);
      if (cfnType === 'AWS::RDS::DBInstance') {
        const sn = view.entity(c.subnet);
        const tier = (sn?.props['tier'] ?? (sn?.props['config'] as { tier?: unknown } | undefined)?.tier) as string | undefined;
        if (tier !== 'private') return fail(`An RDS instance belongs in a private subnet, and ${sn?.label ?? c.subnet} is public`);
      }
      break;
    }
    case 'vpc':
      if (!c.vpc) return fail(`${article(noun)} is a VPC resource: place it inside a VPC, not ${where}`);
      break;
    case 'region':
      if (!c.shore) return fail(`${article(noun)} is a regional resource: place it on the region's shore, not ${where}`);
      break;
    case 'global':
      if (!c.global) return fail(`${article(noun)} is a global resource: place it on the global strip outside every region, not ${where}`);
      break;
    default:
      return fail(`${article(noun)} cannot be placed on the map`);
  }
  if (!ignoreBodies && bodyNear(view, point)) return fail('Another resource stands here');
  return { valid: true };
}

/** The first free slot inside a container (an entity id: subnet, VPC or region) or on the global strip (`GLOBAL_REGION`), or null when it is full. */
export function freeSlot(view: StateView, container: string, cfnType: string): Point | null {
  const taken = bodies(view);
  if (container === GLOBAL_REGION) return firstFree(stripSlots(INTERNET_EDGE), taken) ?? null;
  const c = containers(view).find((x) => x.id === container);
  if (!c) return null;
  const scope: Scope = typeDef(cfnType)?.scope ?? 'region';
  if (c.cfnType === SUBNET) return firstFree(subnetSlots(c.rect), taken) ?? null;
  if (c.cfnType === VPC) return firstFree(scope === 'subnet' ? [...vpcSlots(c.rect)] : vpcSlots(c.rect), taken) ?? null;
  if (c.cfnType === REGION) return firstFree(shoreSlots(geometryAt(c.rect.x - 2).shore), taken) ?? null;
  return null;
}

/** The container (entity id; `GLOBAL_REGION` for the strip) a record's resource stands in, from what the view knows. Empty when the container is not in the world yet. */
export function containerForRecord(view: StateView, rec: ResourceRecord): string {
  const scope: Scope = typeDef(rec.cfnType)?.scope ?? 'region';
  if (scope === 'global') return GLOBAL_REGION;
  const ents = view.entities({ domain: 'aws' });
  const typed = (cfn: string) => ents.filter((e) => ontologyTypeOf(e.archetype) === cfn && e.props['region'] === rec.region);
  if (scope === 'subnet') {
    const to = rec.relations.find((r) => r.type === 'placed-in')?.to;
    const sn = to ? ents.find((e) => e.props['resourceId'] === to && ontologyTypeOf(e.archetype) === SUBNET) : undefined;
    return sn?.id ?? typed(VPC)[0]?.id ?? '';
  }
  if (scope === 'vpc') return typed(VPC)[0]?.id ?? '';
  return typed(REGION)[0]?.id ?? '';
}
