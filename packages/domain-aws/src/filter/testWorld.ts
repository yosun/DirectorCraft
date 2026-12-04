/** Test helper: a synthetic world built from the world contract's types, so the filter tests do not depend on another stream's seed. */
import type { Edge, Entity, StateView } from '@directorcraft/core';
import type { WorldProps } from '../world/contract';

export interface TestWorld {
  readonly entities: Entity[];
  readonly edges: Edge[];
  /** Enough of a StateView for the filter engine, the stores and the panels. A new object on every call, like `core.view()`. */
  readonly view: () => StateView;
}

export const world = (id: string, label: string, over: Partial<WorldProps> & { cfnType: string }): Entity => {
  const props: WorldProps = {
    account: '111111111111',
    region: 'us-east-1',
    resourceId: id,
    lifecycle: 'available',
    health: 'healthy',
    tags: {},
    exposure: 'private',
    findings: 0,
    config: {},
    x: 0,
    y: 0,
    ...over,
  };
  return { id, archetype: over.cfnType, domain: 'aws', label, props: props as unknown as Record<string, unknown> };
};
export const edge = (type: string, from: string, to: string): Edge => ({ id: `${type}:${from}>${to}`, type, from, to });

export function viewOf(entities: Entity[], edges: Edge[]): StateView {
  const byId = new Map(entities.map((e) => [e.id, e] as const));
  const state = { entities: Object.fromEntries(entities.map((e) => [e.id, e])), edges: Object.fromEntries(edges.map((e) => [e.id, e])), jobs: {}, domain: {} };
  return {
    state: state as unknown as StateView['state'],
    entity: (id) => byId.get(id),
    entities: () => entities,
    edges: (f) => edges.filter((e) => (!f?.type || e.type === f.type) && (!f?.from || e.from === f.from) && (!f?.to || e.to === f.to)),
    domainState: () => undefined as never,
    job: () => undefined,
  };
}

const TYPES = ['AWS::EC2::Instance', 'AWS::Lambda::Function', 'AWS::S3::Bucket', 'AWS::RDS::DBInstance'] as const;
const HEALTH = ['healthy', 'healthy', 'healthy', 'warning', 'critical'] as const;
const LIFE = ['available', 'available', 'stopped', 'creating', 'degraded'] as const;
const ENV = ['prod', 'stage', 'dev'] as const;

/** Two regions, one VPC and two subnets each, and `n` resources spread over them with a dependency chain app -> db. */
export function makeWorld(n = 40): TestWorld {
  const entities: Entity[] = [];
  const edges: Edge[] = [];
  for (const region of ['us-east-1', 'us-west-2']) {
    entities.push(world(`region-${region}`, region, { cfnType: 'AWS::Region', region }));
    entities.push(world(`vpc-${region}`, `VPC ${region}`, { cfnType: 'AWS::EC2::VPC', region }));
    edges.push(edge('in', `vpc-${region}`, `region-${region}`));
    for (const k of ['a', 'b']) {
      const sub = `subnet-${region}-${k}`;
      entities.push(world(sub, `Subnet ${k} ${region}`, { cfnType: 'AWS::EC2::Subnet', region }));
      edges.push(edge('part-of', sub, `vpc-${region}`));
    }
  }
  for (let i = 0; i < n; i++) {
    const region = i % 3 === 0 ? 'us-west-2' : 'us-east-1';
    const sub = `subnet-${region}-${i % 2 ? 'a' : 'b'}`;
    const id = `res-${i}`;
    entities.push(
      world(id, `${['web', 'api', 'db', 'cache', 'batch'][i % 5]}-${i}`, {
        cfnType: TYPES[i % TYPES.length]!,
        region,
        health: HEALTH[i % HEALTH.length]!,
        lifecycle: LIFE[(i * 7) % LIFE.length]!,
        environment: ENV[i % ENV.length]!,
        application: i % 2 ? 'shop' : 'blog',
        tags: { Owner: i % 4 === 0 ? 'ana' : 'bo', Environment: ENV[i % ENV.length]! },
        monthlyCostUsd: (i * 37) % 400,
        utilization: ((i * 13) % 100) / 100,
        exposure: i % 6 === 0 ? 'public' : 'private',
        findings: i % 7 === 0 ? 2 : 0,
        ...(i % 11 === 0 ? { operationId: `op-${i}` } : {}),
        ...(i % 13 === 0 ? { agent: 'planner' } : {}),
      }),
    );
    edges.push(edge('placed-in', id, sub));
    if (i > 0) edges.push(edge('reads-from', id, `res-${i - 1}`));
  }
  return { entities, edges, view: () => viewOf(entities, edges) };
}
