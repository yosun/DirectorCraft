import { useEffect, useRef, useState } from 'react';
import type { Edge, Entity, StateView } from '@directorcraft/core';
import type { SurfaceRendererProps } from '@directorcraft/surface';
import type { FilterView } from '../world/contract';
import { AwsIsoView } from './AwsIsoView';
import { NO_FILTER, setFilterOverride } from './filterBridge';
import { setWorldLabels } from './options';
import { assetPack, isAssetPack } from './pack';
import { preloadSprites } from './sprites';
import { layerStore } from './viewStores';

/**
 * The AWSCraft visual acceptance scene: a synthetic read-only account with two regions, a global strip, and the resources the acceptance test needs
 * (Route 53, CloudFront, ALB with listener and target group, EC2 instances in an Auto Scaling group, RDS, S3, Lambda, SQS, DynamoDB, IAM role,
 * security group), drawn by the real renderer from containers and bodies. Open it with `?aws-scene` (dev server and e2e build only).
 * Query: `labels=0` hides every text label; `awsArt=classic-study|original|historical` picks the asset pack; `n=400` adds filler bodies (performance);
 * `ghost=<environment>` ghosts every body of another environment; `select=<id,id>` selects bodies; `layersOff=data,security` switches layers off.
 */
const ACCOUNT = '123456789012';
const ent = (id: string, archetype: string, label: string, props: Record<string, unknown>): Entity => ({ id, archetype, domain: 'aws', label, props }) as unknown as Entity;
const edge = (type: string, from: string, to: string): Edge => ({ id: `${type}:${from}->${to}`, type, from, to });
const R = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

interface Res {
  readonly cfn: string;
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly region: string;
  readonly env: string;
  readonly extra?: Record<string, unknown>;
}
const res = (r: Res): Entity =>
  ent(r.id, r.cfn, r.label, { cfnType: r.cfn, account: ACCOUNT, region: r.region, resourceId: r.id, lifecycle: 'available', health: 'healthy', environment: r.env, application: 'storefront', tags: {}, exposure: 'internal', findings: 0, config: {}, x: r.x, y: r.y, ...r.extra });

const E = 'us-east-1';
const W = 'us-west-2';
const T = {
  inst: 'AWS::EC2::Instance',
  asg: 'AWS::AutoScaling::AutoScalingGroup',
  lt: 'AWS::EC2::LaunchTemplate',
  sg: 'AWS::EC2::SecurityGroup',
  alb: 'AWS::ElasticLoadBalancingV2::LoadBalancer',
  lis: 'AWS::ElasticLoadBalancingV2::Listener',
  tg: 'AWS::ElasticLoadBalancingV2::TargetGroup',
  rds: 'AWS::RDS::DBInstance',
  s3: 'AWS::S3::Bucket',
  fn: 'AWS::Lambda::Function',
  sqs: 'AWS::SQS::Queue',
  ddb: 'AWS::DynamoDB::Table',
  iam: 'AWS::IAM::Role',
  r53: 'AWS::Route53::RecordSet',
  cf: 'AWS::CloudFront::Distribution',
  esm: 'AWS::Lambda::EventSourceMapping',
};

function containers(): Entity[] {
  const c = (id: string, archetype: string, label: string, rect: ReturnType<typeof R>, extra: Record<string, unknown> = {}) => ent(id, archetype, label, { rect, ...extra });
  return [
    c('region-us-east-1', 'AWS::Region', E, R(0, 0, 22, 12), { region: E }),
    c('vpc-east', 'AWS::EC2::VPC', 'prod-vpc', R(2, 1, 12, 10), { region: E, cidr: '10.0.0.0/16' }),
    c('az-east-a', 'AWS::EC2::AvailabilityZone', 'us-east-1a', R(2, 1, 12, 5)),
    c('az-east-b', 'AWS::EC2::AvailabilityZone', 'us-east-1b', R(2, 6, 12, 5)),
    c('sn-east-pub-a', 'AWS::EC2::Subnet', 'Public subnet a', R(2, 1, 4, 5), { tier: 'public' }),
    c('sn-east-prv-a', 'AWS::EC2::Subnet', 'Private subnet a', R(6, 1, 8, 5), { tier: 'private' }),
    c('sn-east-pub-b', 'AWS::EC2::Subnet', 'Public subnet b', R(2, 6, 4, 5), { tier: 'public' }),
    c('sn-east-prv-b', 'AWS::EC2::Subnet', 'Private subnet b', R(6, 6, 8, 5), { tier: 'private' }),
    c('region-us-west-2', 'AWS::Region', W, R(26, 0, 20, 12), { region: W }),
    c('vpc-west', 'AWS::EC2::VPC', 'dr-vpc', R(27, 1, 10, 10), { region: W, cidr: '10.1.0.0/16' }),
    c('az-west-a', 'AWS::EC2::AvailabilityZone', 'us-west-2a', R(27, 1, 10, 5)),
    c('az-west-b', 'AWS::EC2::AvailabilityZone', 'us-west-2b', R(27, 6, 10, 5)),
    c('sn-west-pub-a', 'AWS::EC2::Subnet', 'Public subnet a', R(27, 1, 3, 5), { tier: 'public' }),
    c('sn-west-prv-a', 'AWS::EC2::Subnet', 'Private subnet a', R(30, 1, 7, 5), { tier: 'private' }),
    c('sn-west-pub-b', 'AWS::EC2::Subnet', 'Public subnet b', R(27, 6, 3, 5), { tier: 'public' }),
    c('sn-west-prv-b', 'AWS::EC2::Subnet', 'Private subnet b', R(30, 6, 7, 5), { tier: 'private' }),
    c('global-strip', 'AWS::Global', 'Global services', R(-7, 2, 5, 8)),
  ];
}

function world(): { entities: Entity[]; edges: Edge[] } {
  const g = (cfn: string, id: string, label: string, x: number, y: number, extra: Record<string, unknown> = {}) => res({ cfn, id, label, x, y, region: 'global', env: 'prod', extra });
  const e = (cfn: string, id: string, label: string, x: number, y: number, extra: Record<string, unknown> = {}) => res({ cfn, id, label, x, y, region: E, env: 'prod', extra });
  const w = (cfn: string, id: string, label: string, x: number, y: number, extra: Record<string, unknown> = {}) => res({ cfn, id, label, x, y, region: W, env: 'dr', extra });
  const entities: Entity[] = [
    ...containers(),
    g(T.r53, 'www', 'www.example.test', -4.6, 6, { exposure: 'public' }),
    g(T.cf, 'cdn', 'assets-cdn', -4.6, 3.4, { exposure: 'public' }),
    g(T.iam, 'fn-role', 'thumbnailer-role', -4.6, 8.7),
    e(T.alb, 'alb', 'web-alb', 4, 6, { exposure: 'public' }),
    e(T.lis, 'lis', 'web-listener', 5.2, 3.6, { port: 443, protocol: 'HTTPS' }),
    e(T.tg, 'tg', 'web-tg', 5.2, 8.4),
    e(T.sg, 'sg', 'web-sg', 3.1, 3.3),
    e(T.lt, 'lt', 'web-lt', 12, 2, { instanceType: 't3.micro' }),
    e(T.asg, 'asg', 'web-asg', 12, 3.9),
    e(T.inst, 'i1', 'web-1', 9, 3.5),
    e(T.inst, 'i2', 'web-2', 9, 8.5),
    e(T.inst, 'i3', 'web-3', 7.3, 4.9, { lifecycle: 'creating', health: 'unknown' }),
    e(T.rds, 'db', 'orders-db', 12.5, 8.5),
    e(T.s3, 'bucket', 'assets-bucket', 18.5, 3.2, { exposure: 'public' }),
    e(T.fn, 'fn', 'thumbnailer', 18.8, 6.4),
    e(T.sqs, 'queue', 'jobs-queue', 20.6, 9.6),
    e(T.ddb, 'ddb', 'sessions', 16.4, 9.6),
    e(T.esm, 'esm', 'jobs-to-thumbnailer', 16.4, 6.6),
    w(T.inst, 'wi1', 'dr-web-1', 33, 3.5, { lifecycle: 'stopped' }),
    w(T.inst, 'wi2', 'dr-web-2', 33, 8.5, { lifecycle: 'updating' }),
    w(T.rds, 'wdb', 'orders-db-replica', 35.5, 8.3, { health: 'warning' }),
    w(T.s3, 'wbucket', 'dr-assets', 41, 3.5),
    w(T.fn, 'wfn', 'dr-thumbnailer', 41, 7.5, { health: 'critical', lifecycle: 'degraded', operationId: 'op-1' }),
  ];
  const edges: Edge[] = [
    edge('alias-of', 'www', 'alb'),
    edge('routes-to', 'cdn', 'alb'),
    edge('has-listener', 'alb', 'lis'),
    edge('forwards-to', 'lis', 'tg'),
    edge('routes-to', 'tg', 'i1'),
    edge('routes-to', 'tg', 'i2'),
    edge('routes-to', 'tg', 'i3'),
    edge('member-of', 'i1', 'asg'),
    edge('member-of', 'i2', 'asg'),
    edge('member-of', 'i3', 'asg'),
    edge('launched-from', 'asg', 'lt'),
    edge('secured-by', 'alb', 'sg'),
    edge('reads-from', 'fn', 'bucket'),
    edge('writes-to', 'fn', 'ddb'),
    edge('assumes', 'fn', 'fn-role'),
    edge('triggers', 'bucket', 'fn'),
    edge('invokes', 'esm', 'fn'),
    edge('polls', 'esm', 'queue'),
    edge('reads-from', 'i1', 'db'),
    edge('reads-from', 'i2', 'db'),
    edge('writes-to', 'wfn', 'wbucket'),
    edge('triggers', 'wbucket', 'wfn'),
  ];
  return { entities, edges };
}

/** Filler bodies for the performance scene: a grid of instances over both regions' private subnets and shores. */
function filler(n: number): Entity[] {
  const out: Entity[] = [];
  const zones: [number, number, number, number, string][] = [[6.5, 1.5, 7, 4, E], [6.5, 6.5, 7, 4, E], [15.5, 1.5, 6, 9, E], [30.5, 1.5, 6, 4, W], [30.5, 6.5, 6, 4, W], [38.5, 1.5, 7, 9, W]];
  const area = zones.reduce((s, z) => s + z[2] * z[3], 0);
  const step = Math.sqrt(area / n);
  let k = 0;
  for (const [x, y, w, h, region] of zones) {
    for (let ix = 0; ix * step < w && k < n; ix++) {
      for (let iy = 0; iy * step < h && k < n; iy++, k++) {
        const fn = region === E && x > 15;
        out.push(res({ cfn: fn ? T.fn : T.inst, id: `f${k}`, label: `${fn ? 'fn' : 'i'}-${k}`, x: x + ix * step, y: y + iy * step, region, env: k % 3 === 0 ? 'dev' : region === E ? 'prod' : 'dr' }));
      }
    }
  }
  return out;
}

function makeView(n: number): StateView {
  const base = world();
  const entities = [...base.entities, ...(n > 0 ? filler(n) : [])];
  const edges = base.edges;
  return {
    state: {},
    entity: (id: string) => entities.find((e) => e.id === id),
    entities: () => entities,
    edges: () => edges,
    domainState: () => ({ health: {} }),
    job: () => undefined,
  } as unknown as StateView;
}

const views = new Map<number, StateView>();
/** The synthetic read-only account (with `n` filler bodies): the acceptance scene's view, and the fixture of the render tests. */
export const acceptanceView = (n = 0): StateView => viewOf(n);
const viewOf = (n: number): StateView => {
  let v = views.get(n);
  if (!v) views.set(n, (v = makeView(n)));
  return v;
};

export function AwsAcceptanceScene() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1100, h: 640 });
  const q = new URLSearchParams(location.search);
  const labels = q.get('labels') !== '0';
  const n = Math.max(0, Math.min(2000, Number(q.get('n')) || 0));
  const ghost = q.get('ghost');
  const selection = (q.get('select') ?? '').split(',').filter(Boolean);
  const off = (q.get('layersOff') ?? '').split(',').filter(Boolean);
  setWorldLabels(labels);
  const view = viewOf(n);
  const awsArt = q.get('awsArt');
  if (isAssetPack(awsArt)) assetPack.set(awsArt);
  useEffect(() => {
    for (const l of ['containment', 'network', 'membership', 'traffic', 'data', 'invocation', 'security'] as const) layerStore.set(l, !off.includes(l));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [off.join(',')]);
  useEffect(() => {
    if (!ghost) return setFilterOverride(null);
    const ghosts = view.entities().filter((e) => (e.props as Record<string, unknown>).environment !== ghost && !selection.includes(e.id) && !(e.props as { rect?: unknown }).rect);
    const set = new Set(ghosts.map((e) => e.id));
    const fv: FilterView = { ...NO_FILTER, active: true, ghosted: set.size, decide: (id) => (set.has(id) ? { visibility: 'ghost', pinnedBy: [] } : { visibility: 'match', pinnedBy: selection.includes(id) ? ['selected'] : [] }) };
    setFilterOverride(fv);
    return () => setFilterOverride(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ghost, selection.join(','), view]);
  useEffect(() => {
    preloadSprites();
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const props = {
    view, domain: 'aws', selection, hover: null, dragRect: null, armed: null, placement: null, playhead: 0, setPlayhead: () => undefined,
    themeId: 'neutral', size, bindContract: () => undefined, dispatch: () => undefined,
  } as unknown as SurfaceRendererProps;
  return (
    <div ref={ref} data-testid="aws-acceptance-scene" data-labels={String(labels)} style={{ position: 'fixed', inset: 0, background: '#101820' }}>
      <AwsIsoView {...props} />
    </div>
  );
}
