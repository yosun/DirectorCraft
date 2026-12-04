import type { Edge, StateView } from '@directorcraft/core';
import { DOMAIN, ID } from '../ids';
import { RESOURCE_TYPES, typeDef } from '../ontology';
import type { AwsState } from '../state';
import { LAYERS, type Layer, type Lifecycle } from '../world/contract';
import { BOUNDARY_RELATION, assetFor, type AssetSpec } from './assets';
import { assetPack, type AssetPack } from './pack';
import type { Pt } from './iso';
import { industrialVariantOf } from './industrialVariant';
import type { SpriteState } from './sprites';
import { cfnTypeOf } from './world';

/** Short, stable name of what a body is, for DOM markers and tests: "ec2", "s3", "asg", "alb"... (legacy ids kept; others are the type's last segment). */
const KIND_OF_ASSET: Readonly<Record<string, string>> = {
  'ec2:instance': 'ec2',
  'elb:application-load-balancer': 'alb',
  'elb:listener': 'listener',
  'elb:target-group': 'target-group',
  'autoscaling:group': 'asg',
  'ec2:launch-template': 'launch-template',
  'route53:alias-record': 'route53',
  'route53:hosted-zone': 'hosted-zone',
  'rds:db-instance': 'rds',
  's3:bucket': 's3',
  'lambda:function': 'lambda',
};
export const kindOf = (spec: AssetSpec): string => (spec.assetId && KIND_OF_ASSET[spec.assetId]) || (spec.cfnType.split('::').pop() ?? 'resource').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** Instance health as the fleet reports it (legacy seeded EC2), or the world's own health word for everything else. */
export type HealthMark = 'healthy' | 'warming' | 'unhealthy' | 'warning' | 'critical' | 'unknown';

export interface Drawable {
  readonly id: string;
  readonly cfnType: string;
  readonly spec: AssetSpec;
  /** DOM marker kind (see kindOf). */
  readonly kind: string;
  readonly archetype: string;
  readonly label: string;
  /** Tile position at rest, from the entity's x / y props, before any layout override. */
  readonly tile: Pt;
  readonly lifecycle: Lifecycle;
  readonly health: HealthMark;
  /** How the body looks: derived from lifecycle and health only. */
  readonly look: SpriteState;
  readonly warning: boolean;
  readonly failed: boolean;
  readonly operationId: string | undefined;
  readonly agent: string | undefined;
  /** Text carried by a plate (":443", "t3.micro"). */
  readonly plateText: string | undefined;
  readonly account: string;
  readonly props: Record<string, unknown>;
  /** Stable key of props, used to detect state changes for pulse feedback. */
  readonly propsKey: string;
  readonly invocationId?: string;
  readonly industrialVariant?: string;
}

export interface EdgeLine {
  readonly id: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly layer: Layer;
  /** The relation crosses a service boundary (Lambda -> S3, ALB -> EC2): highlighted with a double stroke when an end is selected. */
  readonly cross: boolean;
}

export interface Scene {
  readonly drawables: readonly Drawable[];
  readonly byId: ReadonlyMap<string, Drawable>;
  readonly edges: readonly EdgeLine[];
  /** Layers that have at least one edge between two bodies. */
  readonly layersPresent: ReadonlySet<Layer>;
  /** Members of each boundary body (an Auto Scaling group's instances, a target group's targets), from the typed edges. */
  readonly members: ReadonlyMap<string, readonly string[]>;
  /** Something on screen moves by itself (a body is being built, updated, deleted, or has an operation running). */
  readonly animated: boolean;
  /** Edges of the layers that flow (traffic, invocation) or boundaries exist: they animate while something is selected or hovered. */
  readonly hasFlow: boolean;
  /** The account most bodies belong to (key of the saved layout). */
  readonly account: string;
}

/**
 * Visual-only nudges (tiles) so tall bodies do not overlap or sit inside the box that selects the two original EC2 instances.
 * Logical position (entity props) is untouched; edges and placement rules never read this.
 * shortcut: two hard-coded ids; move the entity's props.x/y in model.ts instead once the layout engine places them.
 */
const VISUAL_NUDGE: Readonly<Record<string, Pt>> = { [ID.targetGroup]: { x: -1.3, y: -1.0 }, [ID.launchTemplate]: { x: 1.2, y: -0.3 } };

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function fleetHealthOf(id: string, health: Readonly<Record<string, string>>): HealthMark {
  const h = health[id];
  if (h === 'healthy') return 'healthy';
  if (h === 'unhealthy') return 'unhealthy';
  if (h === 'initial') return 'warming';
  return 'unknown';
}

export function lookOf(lifecycle: Lifecycle, health: string): SpriteState {
  if (lifecycle === 'pending' || lifecycle === 'creating') return 'provisioning';
  if (lifecycle === 'updating') return 'updating';
  if (lifecycle === 'deleting') return 'deleting';
  if (lifecycle === 'stopped' || lifecycle === 'stopping') return 'stopped';
  if (lifecycle === 'degraded' || lifecycle === 'failed' || health === 'critical' || health === 'unhealthy') return 'degraded';
  return 'operational';
}

function plateTextOf(spec: AssetSpec, props: Record<string, unknown>, label: string): string {
  const cfg = (props.config ?? {}) as Record<string, unknown>;
  const port = num(props.port) ?? num(cfg.Port);
  const proto = str(props.protocol) ?? str(cfg.Protocol);
  if (spec.placeholder) return spec.short;
  if (spec.assetId === 'elb:listener') return port !== undefined ? `:${port}${proto ? ` ${proto}` : ''}` : 'Listener';
  if (spec.assetId === 'ec2:launch-template') return str(props.instanceType) ?? str(cfg.InstanceType) ?? 'Launch template';
  return label.length > 12 ? `${label.slice(0, 11)}\u2026` : label;
}

// ------------------------------------------------------------------ edge types -> overlay layers
const LEGACY_LAYER: Readonly<Record<string, Layer>> = {
  in: 'containment',
  'part-of': 'containment',
  'in-zone': 'containment',
  'placed-in': 'network',
  'alias-of': 'traffic',
  'has-listener': 'traffic',
  'forwards-to': 'traffic',
  'routes-to': 'traffic',
  serves: 'traffic',
  'member-of': 'membership',
  'launched-from': 'membership',
  queries: 'data',
};
const ontologyLayer = new Map<string, Layer>();
for (const t of RESOURCE_TYPES) for (const r of t.relations) if (!ontologyLayer.has(r.type)) ontologyLayer.set(r.type, r.layer);
/** Overlay layer of an edge type: the ontology's relation first, then the seeded base's own types. Unknown types go to `network`. */
export const layerOf = (edgeType: string): Layer => ontologyLayer.get(edgeType) ?? LEGACY_LAYER[edgeType] ?? 'network';

function isCross(ed: Edge, a: Drawable, b: Drawable): boolean {
  const rel = typeDef(a.cfnType)?.relations.find((r) => r.type === ed.type && (r.to.length === 0 || r.to.includes(b.cfnType)));
  return rel ? rel.crossService : a.spec.service !== b.spec.service;
}

const scenes: Record<AssetPack, WeakMap<object, Scene>> = { industrial: new WeakMap(), original: new WeakMap(), historical: new WeakMap(), 'classic-study': new WeakMap() };

/** The read-only scene of a view: bodies and the typed edges between them. Memoised on the view (a snapshot, so it never goes stale). */
export function buildScene(view: StateView): Scene {
  const cache = scenes[assetPack.get()];
  const hit = cache.get(view);
  if (hit) return hit;
  const scene = build(view);
  cache.set(view, scene);
  return scene;
}

function build(view: StateView): Scene {
  let fleet: Readonly<Record<string, string>> = {};
  try {
    fleet = view.domainState<AwsState>(DOMAIN).health ?? {};
  } catch {
    /* domain state absent (renderer mounted on another domain): no fleet health overlay */
  }
  const drawables: Drawable[] = [];
  const accounts = new Map<string, number>();
  const industrial = assetPack.get() === 'industrial';
  const worldEdges = view.edges();
  const replicaEdges = new Map<string, Edge[]>();
  if (industrial) {
    for (const edge of worldEdges) {
      if (edge.type !== 'replica-of') continue;
      replicaEdges.set(edge.from, [...(replicaEdges.get(edge.from) ?? []), edge]);
    }
  }
  for (const e of view.entities()) {
    const props = (e.props ?? {}) as Record<string, unknown>;
    const cfnType = cfnTypeOf(e.archetype, props);
    const spec = assetFor(cfnType);
    if (spec.container) continue;
    const x = num(props.x);
    const y = num(props.y);
    if (x === undefined || y === undefined) continue;
    const label = e.label ?? e.id;
    const fleetHealth = fleetHealthOf(e.id, fleet);
    // An instance the fleet reports on takes its lifecycle and health from the fleet's observations (warming, healthy, unhealthy);
    // every other resource carries its own lifecycle and health.
    const reported = fleet[e.id] !== undefined;
    const lifecycleProp = str(props.lifecycle) as Lifecycle | undefined;
    const worldHealth = str(props.health) ?? 'unknown';
    const lifecycle: Lifecycle = reported || !lifecycleProp ? (fleetHealth === 'warming' ? 'pending' : fleetHealth === 'unhealthy' ? 'degraded' : 'available') : lifecycleProp;
    const health: HealthMark = reported || props.health === undefined ? fleetHealth : (worldHealth as HealthMark);
    const account = str(props.account) ?? 'local';
    accounts.set(account, (accounts.get(account) ?? 0) + 1);
    drawables.push({
      id: e.id,
      cfnType,
      spec,
      kind: kindOf(spec),
      archetype: e.archetype,
      label,
      tile: { x: x + (VISUAL_NUDGE[e.id]?.x ?? 0), y: y + (VISUAL_NUDGE[e.id]?.y ?? 0) },
      lifecycle,
      health,
      look: lookOf(lifecycle, health),
      warning: health === 'warning',
      failed: lifecycle === 'failed',
      operationId: str(props.operationId),
      agent: str(props.agent),
      plateText: spec.rep === 'plate' ? plateTextOf(spec, props, label) : undefined,
      account,
      props,
      propsKey: JSON.stringify(props) + (fleet[e.id] ?? ''),
      invocationId: str((props.lastInvocation as Record<string, unknown> | undefined)?.requestId),
      industrialVariant: industrial ? industrialVariantOf(spec.assetId, props, lifecycle, replicaEdges.get(e.id) ?? []) : undefined,
    });
  }
  const byId = new Map(drawables.map((d) => [d.id, d] as const));
  const edges: EdgeLine[] = [];
  const present = new Set<Layer>();
  for (const ed of worldEdges) {
    const a = byId.get(ed.from);
    const b = byId.get(ed.to);
    if (!a || !b) continue;
    const layer = layerOf(ed.type);
    present.add(layer);
    edges.push({ id: ed.id, type: ed.type, from: ed.from, to: ed.to, layer, cross: isCross(ed, a, b) });
  }
  const members = new Map<string, string[]>();
  for (const d of drawables) {
    const rel = d.spec.assetId ? BOUNDARY_RELATION[d.spec.assetId] : undefined;
    if (!rel) continue;
    members.set(d.id, edges.filter((e) => e.type === rel.type && (rel.members === 'from' ? e.to === d.id : e.from === d.id)).map((e) => (rel.members === 'from' ? e.from : e.to)));
  }
  const account = [...accounts].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1))[0]?.[0] ?? 'local';
  return {
    drawables,
    byId,
    edges,
    layersPresent: new Set(LAYERS.filter((l) => present.has(l))),
    members,
    animated: drawables.some((d) => d.look === 'provisioning' || d.look === 'updating' || d.look === 'deleting' || d.look === 'degraded' || !!d.operationId),
    hasFlow: present.has('traffic') || present.has('invocation') || members.size > 0,
    account,
  };
}
