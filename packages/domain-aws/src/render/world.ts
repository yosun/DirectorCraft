/**
 * The terrain model: where the land is, drawn from the container entities in state (Region, VPC, Availability Zone, Subnet), never from constants.
 * Pure (no DOM). `buildWorld(view)` is memoised on the view, so the frame loop, hit-testing and the minimap share one result.
 *
 * Rules (docs/awscraft-architecture.md, spatial semantics):
 *  - a Region's `props.rect` is its island; a region-scoped resource (S3, Lambda without VPC config, SQS, DynamoDB) stands on the island's shore, outside every VPC;
 *  - a VPC is a plateau inside an island; Availability Zones divide it and Subnets sit in zones;
 *  - global services stand on a strip outside every island.
 * The seeded single-region fixture has a region rect that only covers the shore (legacy): its island is the 22 x 12 world it always had.
 */
import type { StateView } from '@directorcraft/core';
import { ID } from '../ids';
import { INTERNET_EDGE, WORLD } from '../layout';
import { ontologyTypeOf, typeDef } from '../ontology';
import { ELEV, LEGACY_BOUNDS, type Rect4 } from './iso';

export const CFN = {
  region: 'AWS::Region',
  vpc: 'AWS::EC2::VPC',
  zone: 'AWS::EC2::AvailabilityZone',
  subnet: 'AWS::EC2::Subnet',
  global: 'AWS::Global',
} as const;
const CONTAINERS: ReadonlySet<string> = new Set([CFN.region, CFN.vpc, CFN.zone, CFN.subnet, CFN.global]);
export const isContainerType = (cfnType: string): boolean => CONTAINERS.has(cfnType);

/** CloudFormation type of an entity: its own `cfnType` prop, else the ontology's mapping of the archetype id (seeded base ids included). */
export function cfnTypeOf(archetype: string, props: Readonly<Record<string, unknown>> | undefined): string {
  if (typeof props?.cfnType === 'string' && props.cfnType) return props.cfnType;
  const bare = archetype.includes('/') ? archetype.slice(archetype.lastIndexOf('/') + 1) : archetype;
  return ontologyTypeOf(bare);
}

export interface SubnetGeo {
  readonly id: string;
  readonly label: string;
  readonly tier: 'public' | 'private';
  readonly rect: Rect4;
}
export interface AzGeo {
  readonly id: string;
  readonly label: string;
  readonly rect: Rect4;
}
export interface VpcGeo {
  readonly id: string;
  readonly label: string;
  readonly cidr: string | undefined;
  readonly rect: Rect4;
  readonly azs: readonly AzGeo[];
  readonly subnets: readonly SubnetGeo[];
}
export interface IslandGeo {
  readonly id: string;
  /** Region name, e.g. "us-east-1". */
  readonly name: string;
  readonly rect: Rect4;
  /** Where region-scoped services stand: the island outside every VPC. */
  readonly shore: Rect4;
  readonly vpcs: readonly VpcGeo[];
}
export interface StripGeo {
  readonly rect: Rect4;
}
export interface WorldGeo {
  readonly islands: readonly IslandGeo[];
  readonly strip: StripGeo | null;
  /** Every tile the camera frames: islands, the global strip and every body. */
  readonly bounds: Rect4;
  readonly vpcs: readonly VpcGeo[];
  readonly subnets: readonly SubnetGeo[];
  readonly zones: readonly AzGeo[];
  /** Plateau height in px under a point (VPC = ELEV). */
  heightAt(x: number, y: number): number;
  /** The island (or the global strip) the point stands on, else undefined (water). */
  landAt(x: number, y: number): Rect4 | undefined;
}

export const inRect = (r: Rect4, x: number, y: number): boolean => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;
const overlaps = (a: Rect4, b: Rect4): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const union = (a: Rect4, b: Rect4): Rect4 => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const contains = (outer: Rect4, inner: Rect4): boolean => inner.x0 >= outer.x0 && inner.y0 >= outer.y0 && inner.x1 <= outer.x1 && inner.y1 <= outer.y1;
const centre = (r: Rect4) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** `{x,y,w,h}` (ContainerProps) or an already min/max rect; anything else is not a rectangle. */
export function rectOf(v: unknown): Rect4 | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const x = num(r.x);
  const y = num(r.y);
  const w = num(r.w);
  const h = num(r.h);
  if (x === undefined || y === undefined || w === undefined || h === undefined || w <= 0 || h <= 0) return undefined;
  return { x0: x, y0: y, x1: x + w, y1: y + h };
}

const tierOf = (label: string, props: Record<string, unknown>): 'public' | 'private' => {
  if (props.tier === 'public' || props.tier === 'private') return props.tier;
  const cfg = props.config as Record<string, unknown> | undefined;
  if (typeof cfg?.MapPublicIpOnLaunch === 'boolean') return cfg.MapPublicIpOnLaunch ? 'public' : 'private';
  return /public/i.test(label) ? 'public' : 'private';
};

/** Region island, shore and VPC membership from the container entities. */
function build(view: StateView): WorldGeo {
  interface C {
    id: string;
    label: string;
    props: Record<string, unknown>;
    rect: Rect4;
  }
  const kinds: Record<string, C[]> = { [CFN.region]: [], [CFN.vpc]: [], [CFN.zone]: [], [CFN.subnet]: [], [CFN.global]: [] };
  const bodies: { x: number; y: number; scope: string | undefined }[] = [];
  for (const e of view.entities()) {
    const props = (e.props ?? {}) as Record<string, unknown>;
    const cfn = cfnTypeOf(e.archetype, props);
    if (isContainerType(cfn)) {
      const rect = rectOf(props.rect);
      if (rect) kinds[cfn]!.push({ id: e.id, label: e.label ?? e.id, props, rect });
      continue;
    }
    const x = num(props.x);
    const y = num(props.y);
    if (x !== undefined && y !== undefined) bodies.push({ x, y, scope: typeDef(cfn)?.scope });
  }
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const list of Object.values(kinds)) list.sort(byId);

  const edgesIn = new Map<string, string>();
  for (const ed of view.edges()) if (ed.type === 'in') edgesIn.set(ed.from, ed.to);

  const subnets: SubnetGeo[] = kinds[CFN.subnet]!.map((c) => ({ id: c.id, label: c.label, tier: tierOf(c.label, c.props), rect: c.rect }));
  const zones: AzGeo[] = kinds[CFN.zone]!.map((c) => ({ id: c.id, label: c.label, rect: c.rect }));
  const vpcOf = (c: C): VpcGeo => {
    const within = (r: Rect4) => inRect(c.rect, centre(r).x, centre(r).y);
    const cidr = typeof c.props.cidr === 'string' ? c.props.cidr : typeof (c.props.config as Record<string, unknown> | undefined)?.CidrBlock === 'string' ? ((c.props.config as Record<string, unknown>).CidrBlock as string) : undefined;
    return { id: c.id, label: c.label, cidr, rect: c.rect, azs: zones.filter((z) => within(z.rect)), subnets: subnets.filter((s) => within(s.rect)) };
  };
  const vpcs = kinds[CFN.vpc]!.map((c) => ({ c, v: vpcOf(c) }));

  const islands: IslandGeo[] = kinds[CFN.region]!.map((r) => {
    const name = typeof r.props.region === 'string' && r.props.region ? r.props.region : r.label;
    const mine = vpcs.filter(({ c }) => edgesIn.get(c.id) === r.id || c.props.region === name || inRect(r.rect, centre(c.rect).x, centre(c.rect).y));
    const mineRects = mine.map(({ v }) => v.rect);
    const legacy = mineRects.some((v) => !contains(r.rect, v));
    let island = rectOf(r.props.island) ?? r.rect;
    let shore = rectOf(r.props.shore);
    if (legacy) {
      // The seeded region carries only its shore: its island is the world the fixture was drawn on.
      const all = mineRects.reduce(union, r.rect);
      const w: Rect4 = { x0: WORLD.x, y0: WORLD.y, x1: WORLD.x + WORLD.w, y1: WORLD.y + WORLD.h };
      island = r.id === ID.region && contains(w, all) ? w : { x0: all.x0 - 1, y0: all.y0 - 1, x1: all.x1 + 1, y1: all.y1 + 1 };
      shore = shore ?? r.rect;
    } else if (!shore) {
      const east = mineRects.reduce((m, v) => Math.max(m, v.x1), island.x0);
      shore = mineRects.length && island.x1 - east >= 3 ? { x0: east + 1, y0: island.y0 + 1, x1: island.x1, y1: island.y1 - 1 } : { x0: island.x0 + 1, y0: island.y0 + 1, x1: island.x1 - 1, y1: island.y1 - 1 };
    }
    return { id: r.id, name, rect: island, shore, vpcs: mine.map(({ v }) => v) };
  });
  // A VPC that no region claims still stands somewhere: it gets a plateau on its own small island so it is never drawn on water.
  const claimed = new Set(islands.flatMap((i) => i.vpcs.map((v) => v.id)));
  for (const { c, v } of vpcs) {
    if (claimed.has(c.id)) continue;
    const host = islands.find((i) => contains(i.rect, v.rect));
    if (host) (host.vpcs as VpcGeo[]).push(v);
    else islands.push({ id: `island:${c.id}`, name: v.label, rect: { x0: v.rect.x0 - 1, y0: v.rect.y0 - 1, x1: v.rect.x1 + 1, y1: v.rect.y1 + 1 }, shore: v.rect, vpcs: [v] });
  }
  if (!islands.length) islands.push({ id: 'island:default', name: '', rect: LEGACY_BOUNDS, shore: LEGACY_BOUNDS, vpcs: [] });

  // Global strip: an explicit container, else the west edge the layout engine keeps for global services (INTERNET_EDGE), grown to hold any global
  // body that stands further out, and never over an island.
  let strip: StripGeo | null = null;
  const explicit = kinds[CFN.global]![0];
  if (explicit) strip = { rect: explicit.rect };
  else {
    const loose = bodies.filter((b) => b.scope === 'global' && !islands.some((i) => inRect(i.rect, b.x, b.y)));
    if (loose.length) {
      const pad = 1.4;
      const edge: Rect4 = { x0: INTERNET_EDGE.x, y0: INTERNET_EDGE.y, x1: INTERNET_EDGE.x + INTERNET_EDGE.w, y1: INTERNET_EDGE.y + INTERNET_EDGE.h };
      let r = loose.every((b) => inRect(edge, b.x, b.y)) ? edge : loose.reduce<Rect4>((m, b) => union(m, { x0: b.x - pad, y0: b.y - pad, x1: b.x + pad, y1: b.y + pad }), edge);
      for (const i of islands) if (overlaps(i.rect, r)) r = i.rect.x0 >= (r.x0 + r.x1) / 2 ? { ...r, x1: i.rect.x0 } : { ...r, x0: i.rect.x1 };
      strip = r.x1 > r.x0 && r.y1 > r.y0 ? { rect: r } : null;
    }
  }

  let bounds = islands.map((i) => i.rect).reduce(union);
  if (strip) bounds = union(bounds, strip.rect);
  for (const b of bodies) bounds = union(bounds, { x0: b.x - 0.5, y0: b.y - 0.5, x1: b.x + 0.5, y1: b.y + 0.5 });

  const allVpcs = islands.flatMap((i) => i.vpcs);
  return {
    islands,
    strip,
    bounds,
    vpcs: allVpcs,
    subnets,
    zones,
    heightAt: (x, y) => (allVpcs.some((v) => inRect(v.rect, x, y)) ? ELEV : 0),
    landAt: (x, y) => (strip && inRect(strip.rect, x, y) ? strip.rect : islands.find((i) => inRect(i.rect, x, y))?.rect),
  };
}

const cache = new WeakMap<object, WorldGeo>();
/** The terrain of a view. Memoised: the same view returns the same object. */
export function buildWorld(view: StateView): WorldGeo {
  let w = cache.get(view);
  if (!w) {
    w = build(view);
    cache.set(view, w);
  }
  return w;
}

/** Bounds of the world in tiles, from the containers (what WORLD's `worldBounds` reports once it computes them). */
export const worldBoundsOf = (view: StateView): Rect4 => buildWorld(view).bounds;

/**
 * The rectangle a body may be arranged inside: the container of its own scope that holds its resting position
 * (a subnet-scope body stays in its subnet, a VPC-scope body on its plateau, a region-scope body on the shore, a global body on the strip).
 * When the data puts a body somewhere its scope would not (a seeded launch template inside a VPC), the deepest container that holds it applies,
 * so arranging never teleports a body to another container.
 */
export function containerRectFor(world: WorldGeo, base: { x: number; y: number }, scope: string | undefined): Rect4 {
  const at = (r: Rect4) => inRect(r, base.x, base.y);
  const subnet = world.subnets.find((s) => at(s.rect))?.rect;
  const zone = world.zones.find((z) => at(z.rect))?.rect;
  const vpc = world.vpcs.find((v) => at(v.rect))?.rect;
  const island = world.islands.find((i) => at(i.shore))?.shore ?? world.islands.find((i) => at(i.rect))?.rect;
  const strip = world.strip && at(world.strip.rect) ? world.strip.rect : undefined;
  const byScope: Record<string, Rect4 | undefined> = { subnet, 'availability-zone': zone, vpc, region: island, global: strip };
  return (scope ? byScope[scope] : undefined) ?? subnet ?? zone ?? vpc ?? island ?? strip ?? world.bounds;
}

/** Clamp a tile position inside a rectangle, keeping the body's footprint off its edge. */
export function clampInto(rect: Rect4, p: { x: number; y: number }, margin = 0.35): { x: number; y: number } {
  const m = Math.min(margin, (rect.x1 - rect.x0) / 2, (rect.y1 - rect.y0) / 2);
  return { x: Math.min(rect.x1 - m, Math.max(rect.x0 + m, p.x)), y: Math.min(rect.y1 - m, Math.max(rect.y0 + m, p.y)) };
}
