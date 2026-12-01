import type { Edge, StateView } from '@directorcraft/core';
import { ARCH, DOMAIN, ID } from '../ids';
import type { AwsState } from '../state';
import type { Pt } from './iso';

/** Visual kinds the art pipeline can draw. Logical-only archetypes (vpc, zone, subnet) are terrain, not bodies. */
export type Kind = 'route53' | 'alb' | 'listener' | 'target-group' | 'asg' | 'launch-template' | 'ec2' | 'rds' | 's3' | 'region' | 'generic';

const KIND_OF_ARCH: Readonly<Record<string, Kind>> = {
  [ARCH.alias]: 'route53',
  [ARCH.alb]: 'alb',
  [ARCH.listener]: 'listener',
  [ARCH.targetGroup]: 'target-group',
  [ARCH.asg]: 'asg',
  [ARCH.launchTemplate]: 'launch-template',
  [ARCH.unit]: 'ec2',
  [ARCH.rds]: 'rds',
  [ARCH.bucket]: 's3',
  [ARCH.region]: 'region',
};
export const kindOf = (archetype: string): Kind => KIND_OF_ARCH[archetype] ?? 'generic';

export type Health = 'healthy' | 'warming' | 'unhealthy' | 'unknown';

export interface Drawable {
  readonly id: string;
  readonly kind: Kind;
  readonly archetype: string;
  readonly label: string;
  /** Tile position at rest (from the entity's x / y props). */
  readonly tile: Pt;
  readonly health: Health;
  readonly props: Record<string, unknown>;
  /** Stable key of props, used to detect state changes for pulse feedback. */
  readonly propsKey: string;
}

export interface EdgeLine {
  readonly id: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
}

export interface Scene {
  readonly drawables: readonly Drawable[];
  readonly byId: ReadonlyMap<string, Drawable>;
  readonly edges: readonly EdgeLine[];
  /** Id of the barracks (spawn point), if present. */
  readonly barracks: Drawable | undefined;
}

/**
 * Visual-only nudges (tiles) so tall bodies do not overlap or sit inside the box that selects the two original EC2 units.
 * Logical position (entity props) is untouched; edges and placement rules never read this.
 * shortcut: one hard-coded id; move the entity's props.x/y in model.ts instead once G1 can.
 */
const VISUAL_NUDGE: Readonly<Record<string, Pt>> = { [ID.targetGroup]: { x: -1.3, y: -1.0 }, [ID.launchTemplate]: { x: 1.2, y: -0.3 } };

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function healthOf(id: string, health: Readonly<Record<string, string>>): Health {
  const h = health[id];
  if (h === 'healthy') return 'healthy';
  if (h === 'unhealthy') return 'unhealthy';
  if (h === 'initial') return 'warming';
  return 'unknown';
}

/** Build the read-only scene from authored state. Edges are copied from the first-class typed edges only (INV-005). */
export function buildScene(view: StateView): Scene {
  let health: Readonly<Record<string, string>> = {};
  try {
    health = view.domainState<AwsState>(DOMAIN).health ?? {};
  } catch {
    /* domain state absent (renderer mounted on another domain): no health overlay */
  }
  const drawables: Drawable[] = [];
  for (const e of view.entities()) {
    const kind = kindOf(e.archetype);
    if (kind === 'generic') continue;
    const props = (e.props ?? {}) as Record<string, unknown>;
    const x = num(props.x);
    const y = num(props.y);
    if (x === undefined || y === undefined) continue;
    drawables.push({
      id: e.id,
      kind,
      archetype: e.archetype,
      label: e.label ?? e.id,
      tile: { x: x + (VISUAL_NUDGE[e.id]?.x ?? 0), y: y + (VISUAL_NUDGE[e.id]?.y ?? 0) },
      health: kind === 'ec2' ? healthOf(e.id, health) : 'unknown',
      props,
      propsKey: JSON.stringify(props) + (health[e.id] ?? ''),
    });
  }
  const byId = new Map(drawables.map((d) => [d.id, d] as const));
  const edges: EdgeLine[] = view
    .edges()
    .filter((ed: Edge) => byId.has(ed.from) && byId.has(ed.to))
    .map((ed) => ({ id: ed.id, type: ed.type, from: ed.from, to: ed.to }));
  return { drawables, byId, edges, barracks: byId.get(ID.asg) };
}
