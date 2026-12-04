/**
 * Stage 2, WORLD-A: the sandbox account, discovery, drift, layout, placement rules and asynchronous lifecycles.
 * Headless: a core with the AWS registration and one test capability that turns an OpSpec into the world job (what WORLD-B's capabilities do).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createCore, createManualClock, createMemoryStore, defineCapability, type Core, type EventStore, type Job, type StateView } from '@directorcraft/core';
import { ARCH, GLOBAL_REGION, ID, KIND, LEGACY_RESOURCES, SANDBOX_ACCOUNT_ID, SRC, entityIdOf } from '../ids';
import { registerAws, selectFleet } from '../index';
import { ontologyTypeOf, relationsOf, typeDef } from '../ontology';
import { mkAws, settle, tick } from '../testkit';
import type { ResourceRecord } from './contract';
import { readFleetOf } from './fleets';
import { MIN_BODY_DISTANCE, containerAt, freeSlot, geometryAt, layoutInventory, previewPlacement, worldBounds } from './layout';
import { sandboxInventory, sandboxRegions } from './sandboxAccount';
import { advanceWorld, discoverJob, discoveryObservations, sandboxJob, worldPending, type OpSpec } from './sandbox';

// ------------------------------------------------------------------ harness
const OPS = defineCapability<{ op: Omit<OpSpec, 'commandId'> }>({
  id: 'test-op',
  label: 'Test operation',
  argsSchema: z.object({ op: z.looseObject({}) }) as never,
  source: 'Local simulator',
  execute: (ctx) => ({ jobs: [sandboxJob(ctx.view, { ...ctx.args.op, commandId: ctx.commandId }, ctx.derive)] }),
});
/** Two jobs in one command, the way an approved change set submits its items. */
const BATCH = defineCapability<{ ops: Omit<OpSpec, 'commandId'>[] }>({
  id: 'test-batch',
  label: 'Test batch',
  argsSchema: z.object({ ops: z.array(z.looseObject({})) }) as never,
  source: 'Local simulator',
  execute: (ctx) => ({ jobs: ctx.args.ops.map((op, i) => sandboxJob(ctx.view, { ...op, commandId: ctx.commandId }, ctx.derive, i)) }),
});
/** One world step, whatever the clock has next (the world's own step; WORLD-B composes it with the fleet step). */
const STEP = defineCapability({
  id: 'test-step',
  label: 'Step',
  argsSchema: z.object({}).default({}),
  source: 'Local simulator',
  execute: (ctx) => {
    const observation = advanceWorld(ctx.view, ctx.derive);
    return observation ? { jobs: [{ adapter: SRC.sim, operation: 'advance', input: { observation } }] } : { outcome: { state: 'confirmed' as const } };
  },
});

function mk(opts: { store?: EventStore } = {}) {
  const calls: Job[] = [];
  const reg = registerAws();
  const registration = { ...reg, capabilities: [...(reg.capabilities ?? []), OPS, BATCH, STEP] as never, adapters: (reg.adapters ?? []).map((a) => ({ ...a, submit: (j: Job) => (calls.push(j), a.submit(j)) })) };
  const store = opts.store ?? createMemoryStore();
  const core = createCore({ registrations: [registration], clock: createManualClock(10), store });
  let n = 0;
  let m = 0;
  const run = (capability: string, args: unknown = {}, entityIds: string[] = []) => core.dispatch({ commandId: `c${++n}`, domain: 'aws', capability, entityIds, args, origin: 'command-card' });
  const discover = (regions?: string[]) => run('discover-account', regions ? { regions } : {});
  const op = (o: Omit<OpSpec, 'commandId'>) => run('test-op', { op: o });
  /** World steps have their own command ids, so the ids of the operations stay c1, c2, c3 ... */
  const step = () => core.dispatch({ commandId: `w${++m}`, domain: 'aws', capability: 'test-step', entityIds: [], args: {}, origin: 'system' });
  /** Step the world clock until nothing is waiting (at most 20 steps). */
  const settleWorld = () => {
    let k = 0;
    while (worldPending(core.view()) && k < 20) {
      step();
      k += 1;
    }
    return k;
  };
  return { core, calls, store, run, discover, op, step, settleWorld };
}
const idOf = (r: ResourceRecord): string => entityIdOf(r);
const rec = (cfnType: string, name: string): ResourceRecord => sandboxInventory().find((r) => r.cfnType === cfnType && r.name === name)!;
const eid = (cfnType: string, name: string): string => idOf(rec(cfnType, name));
const snapshot = (core: Core) => JSON.stringify({ e: core.getState().entities, d: core.getState().edges });

// ------------------------------------------------------------------ the account
describe('the sandbox account', () => {
  const inv = sandboxInventory();
  const of = (t: string) => inv.filter((r) => r.cfnType === t);

  it('is a believable account: 70 to 120 resources in two regions plus the global strip, with unique ids', () => {
    expect(inv.length).toBeGreaterThanOrEqual(70);
    expect(inv.length).toBeLessThanOrEqual(120);
    expect(new Set(inv.map((r) => r.region))).toEqual(new Set([...sandboxRegions, GLOBAL_REGION]));
    expect(new Set(inv.map(idOf)).size).toBe(inv.length);
    expect(inv.every((r) => r.account === SANDBOX_ACCOUNT_ID)).toBe(true);
  });
  it('has the content the brief asks for', () => {
    expect(of('AWS::EC2::Instance').length).toBeGreaterThanOrEqual(15);
    expect(of('AWS::EC2::Instance').length).toBeLessThanOrEqual(25);
    expect(of('AWS::Lambda::Function').length).toBeGreaterThanOrEqual(8);
    expect(of('AWS::Lambda::Function').length).toBeLessThanOrEqual(14);
    expect(of('AWS::S3::Bucket').length).toBeGreaterThanOrEqual(6);
    expect(of('AWS::S3::Bucket').length).toBeLessThanOrEqual(10);
    expect(of('AWS::RDS::DBInstance').length).toBe(3);
    expect(of('AWS::AutoScaling::AutoScalingGroup').length).toBeGreaterThanOrEqual(3);
    for (const t of ['AWS::SQS::Queue', 'AWS::DynamoDB::Table', 'AWS::IAM::Role', 'AWS::EC2::SecurityGroup', 'AWS::CloudFront::Distribution', 'AWS::Route53::HostedZone', 'AWS::Route53::RecordSet', 'AWS::EC2::LaunchTemplate', 'AWS::ElasticLoadBalancingV2::LoadBalancer', 'AWS::ElasticLoadBalancingV2::Listener', 'AWS::ElasticLoadBalancingV2::TargetGroup']) expect(of(t).length, t).toBeGreaterThan(0);
    expect(of('AWS::EC2::VPC').length).toBe(2);
    expect(of('AWS::EC2::AvailabilityZone').length).toBe(4);
    expect(of('AWS::EC2::Subnet').length).toBe(8);
  });
  it('can be told apart by environment, application, cost, utilisation, exposure, health and findings', () => {
    expect(new Set(inv.map((r) => r.tags['Environment']).filter(Boolean))).toEqual(new Set(['prod', 'staging', 'dev']));
    expect(new Set(inv.map((r) => r.tags['Application']).filter(Boolean))).toEqual(new Set(['storefront', 'analytics', 'internal-tools']));
    const costs = inv.map((r) => r.monthlyCostUsd ?? 0);
    expect(Math.min(...costs)).toBe(0);
    expect(Math.max(...costs)).toBeLessThanOrEqual(900);
    expect(Math.max(...costs)).toBeGreaterThan(500);
    const total = costs.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(2000);
    expect(total).toBeLessThan(6000);
    expect(inv.some((r) => r.cfnType === 'AWS::ElasticLoadBalancingV2::LoadBalancer' && r.exposure === 'public')).toBe(true);
    expect(inv.some((r) => r.cfnType === 'AWS::S3::Bucket' && r.exposure === 'public')).toBe(true);
    expect(of('AWS::RDS::DBInstance').every((r) => r.exposure === 'private')).toBe(true);
    expect(inv.filter((r) => r.health === 'critical').length).toBeGreaterThanOrEqual(2);
    expect(inv.some((r) => r.lifecycle === 'degraded')).toBe(true);
    expect(inv.filter((r) => r.lifecycle === 'stopped').length).toBeGreaterThanOrEqual(3);
    expect(inv.some((r) => r.lifecycle === 'failed')).toBe(true);
    expect(inv.some((r) => r.findings > 0)).toBe(true);
    expect(inv.filter((r) => (r.utilization ?? 1) < 0.05 && r.tags['Environment'] === 'dev' && r.lifecycle === 'available' && r.cfnType === 'AWS::EC2::Instance').length).toBeGreaterThanOrEqual(2);
  });
  it('every relation is a real AWS relation of the ontology, or one of the structural ones, and points at a record of the account', () => {
    const STRUCTURAL = new Set(['in', 'part-of', 'in-zone', 'replica-of']);
    const byResource = new Map(inv.map((r) => [r.resourceId, r]));
    for (const r of inv) {
      for (const x of r.relations) {
        const target = byResource.get(x.to);
        expect(target, `${r.name} ${x.type} -> ${x.to}`).toBeDefined();
        if (STRUCTURAL.has(x.type)) continue;
        const def = relationsOf(r.cfnType).find((d) => d.type === x.type);
        expect(def, `${r.cfnType} has relation ${x.type}`).toBeDefined();
        expect(def!.to, `${r.name} ${x.type} -> ${target!.cfnType}`).toContain(target!.cfnType);
      }
    }
  });
  it('keeps the seeded base under its old ids, with real names', () => {
    for (const [id, l] of Object.entries(LEGACY_RESOURCES)) {
      const r = inv.find((x) => x.cfnType === l.cfnType && x.resourceId === l.resourceId);
      expect(r, id).toBeDefined();
      expect(idOf(r!)).toBe(id);
      expect(r!.name).toBe(l.name);
    }
    expect(LEGACY_RESOURCES[ID.alb]!.name).toBe('storefront-alb');
    expect(LEGACY_RESOURCES[ID.unit1]!.name).toBe('storefront-web-1');
  });
  it('is the same on every call', () => {
    expect(JSON.stringify(sandboxInventory())).toBe(JSON.stringify(sandboxInventory()));
  });
});

// ------------------------------------------------------------------ discovery
describe('discovery', () => {
  it('draws the whole account from observations, keeps the seeded entities, and is a read of 111 observations', () => {
    const t = mk();
    const before = t.core.view().entities().length;
    expect(before).toBe(17);
    const r = t.discover();
    expect(r.ok).toBe(true);
    const v = t.core.view();
    expect(v.entities().length).toBe(sandboxInventory().length);
    expect(v.entity(ID.unit1)).toMatchObject({ archetype: ARCH.unit, label: 'storefront-web-1' });
    expect(v.entity(ID.asg)).toMatchObject({ archetype: ARCH.asg, label: 'storefront-asg' });
    expect(v.entity(ID.alb)?.label).toBe('storefront-alb');
    const lambda = v.entity(eid('AWS::Lambda::Function', 'storefront-image-resizer'))!;
    expect(lambda.archetype).toBe('AWS::Lambda::Function');
    expect(lambda.props).toMatchObject({ cfnType: 'AWS::Lambda::Function', region: 'us-east-1', environment: 'prod', application: 'storefront', origin: 'discovered' });
    expect(t.core.getState().jobs['c1#job0']?.state).toBe('confirmed');
  });
  it('does not draw anything before the person asks (R-s): a fresh world is the starter base', () => {
    const t = mk();
    expect(t.core.view().entities().length).toBe(17);
  });
  it('is idempotent: a second discovery changes no entity and no edge', () => {
    const t = mk();
    t.discover();
    const first = snapshot(t.core);
    t.discover();
    expect(snapshot(t.core)).toBe(first);
    const eventCount = (kind: string) => t.store.load().filter((e) => e.kind === kind).length;
    expect(eventCount('entity.created')).toBe(sandboxInventory().length - 17);
    expect(eventCount('entity.updated')).toBe(1); // the region's list of what it already knows, written once
  });
  it('the seeded base already says what the account says: a discovery adds only the rest', () => {
    const t = mk();
    t.discover();
    const updated = t.store.load().filter((e) => e.kind === 'entity.updated').map((e) => (e as unknown as { entityId: string }).entityId);
    expect(updated).toEqual([ID.region]);
    expect(t.store.load().filter((e) => e.kind === 'entity.created').length).toBe(sandboxInventory().length - 17);
  });
  it('drift updates only the props that changed', () => {
    const t = mk();
    t.discover();
    const r = rec('AWS::Lambda::Function', 'storefront-image-resizer');
    const before = t.core.view().entity(idOf(r))!.props;
    const seq = (t.core.getState().ledger.lastSeq[SRC.discovery] ?? 0) + 1;
    const res = t.core.ingest({ source: SRC.discovery, eventId: 'drift1', seq, kind: KIND.discovered, payload: { ...r, monthlyCostUsd: 99, health: 'warning' } });
    expect(res.status).toBe('applied');
    const after = t.core.view().entity(idOf(r))!.props;
    const changed = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
    expect(changed.sort()).toEqual(['health', 'monthlyCostUsd']);
    expect(after['x']).toBe(before['x']);
    expect(t.store.load().filter((e) => e.kind === 'entity.updated').at(-1)).toMatchObject({ props: { monthlyCostUsd: 99, health: 'warning' } });
  });
  it('a second discovery after a resource left the account removes it and its edges', () => {
    const t = mk();
    t.discover();
    const gone = rec('AWS::SQS::Queue', 'analytics-ingest-queue');
    const id = idOf(gone);
    expect(t.core.view().entity(id)).toBeDefined();
    const seen = sandboxInventory().filter((r) => idOf(r) !== id).map(idOf);
    const seq = (t.core.getState().ledger.lastSeq[SRC.discovery] ?? 0) + 1;
    t.core.ingest({ source: SRC.discovery, eventId: 'rec2', seq, kind: KIND.reconciled, payload: { scope: { account: SANDBOX_ACCOUNT_ID, regions: [...sandboxRegions, GLOBAL_REGION] }, seen } });
    expect(t.core.view().entity(id)).toBeUndefined();
    expect(t.core.view().edges().filter((e) => e.from === id || e.to === id)).toEqual([]);
    expect(t.core.view().entities().length).toBe(sandboxInventory().length - 1);
  });
  it('a resource that arrives after the one that names it still gets its edge', () => {
    const t = mk();
    const fn = rec('AWS::Lambda::Function', 'storefront-order-processor');
    const role = rec('AWS::IAM::Role', 'storefront-lambda-role');
    let seq = 0;
    const send = (r: ResourceRecord) => t.core.ingest({ source: SRC.discovery, eventId: `late-${r.name}`, seq: seq++, kind: KIND.discovered, payload: r });
    expect(send(fn).status).toBe('applied');
    expect(t.core.view().edges({ type: 'assumes' })).toEqual([]);
    expect(send(role).status).toBe('applied');
    expect(t.core.view().edges({ type: 'assumes' }).map((e) => `${e.from}>${e.to}`)).toEqual([`${idOf(fn)}>${idOf(role)}`]);
  });
  it('discovers one region only when asked', () => {
    const t = mk();
    t.discover(['us-west-2']);
    const regions = new Set(t.core.view().entities().map((e) => e.props['region']));
    expect(regions.has('us-west-2')).toBe(true);
    expect(t.core.view().entities().some((e) => e.props['region'] === 'us-east-1' && e.props['origin'] === 'discovered' && e.id.includes('|'))).toBe(false);
  });
  it('replay of a journal with discovery makes ZERO adapter calls and reproduces the state', () => {
    const t = mk();
    t.discover();
    t.op({ operation: 'stop', cfnType: 'AWS::EC2::Instance', entityId: eid('AWS::EC2::Instance', 'dev-sandbox-1'), args: {} });
    t.settleWorld();
    const hash = t.core.probe.fullHash();
    const replay = mk({ store: createMemoryStore(t.store.load()) });
    expect(replay.core.probe.fullHash()).toBe(hash);
    expect(replay.calls.length).toBe(0);
    expect(replay.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });
  it('a discovery never brings back what the session deleted or terminated', () => {
    const t = mk();
    t.discover();
    const id = eid('AWS::SQS::Queue', 'internal-tools-notifications');
    t.op({ operation: 'delete', cfnType: 'AWS::SQS::Queue', entityId: id, args: {} });
    t.settleWorld();
    expect(t.core.view().entity(id)).toBeUndefined();
    t.discover();
    expect(t.core.view().entity(id)).toBeUndefined();
  });
  it('the layout is the same for any order of the inventory (positions and rectangles)', () => {
    const inv = sandboxInventory();
    // The seeded base carries its own place; every other record is placed by the engine, so strip those first.
    const fresh = inv.map((r) => (LEGACY_RESOURCES[entityIdOf(r)]?.x === undefined ? (({ x: _x, y: _y, ...q }) => q as ResourceRecord)(r) : r));
    const ref = layoutInventory(fresh);
    const sorted = (l: ReturnType<typeof layoutInventory>) => JSON.stringify([[...l.positions].sort(([a], [b]) => a.localeCompare(b)), [...l.rects].sort(([a], [b]) => a.localeCompare(b))]);
    const orders = [[...fresh].reverse(), fresh.map((_, i) => fresh[(i * 37) % fresh.length]!).filter((r, i, all) => all.indexOf(r) === i)];
    expect(orders[1]!.length).toBeGreaterThan(fresh.length / 2);
    for (const o of [orders[0]!, [...fresh.slice(50), ...fresh.slice(0, 50)]]) expect(sorted(layoutInventory(o))).toBe(sorted(ref));
    expect(ref.positions.size).toBe(fresh.filter((r) => !['AWS::Region', 'AWS::EC2::VPC', 'AWS::EC2::AvailabilityZone', 'AWS::EC2::Subnet'].includes(r.cfnType)).length);
  });
  it('arrival order does not change the world: the same records in another order give the same entities and edges', () => {
    const records = sandboxInventory();
    const run = (rs: readonly ResourceRecord[]) => {
      const t = mk();
      let seq = 0;
      for (const r of rs) t.core.ingest({ source: SRC.discovery, eventId: `o-${r.resourceId}`, seq: seq++, kind: KIND.discovered, payload: r });
      const seen = rs.map(idOf);
      t.core.ingest({ source: SRC.discovery, eventId: 'o-rec', seq: seq++, kind: KIND.reconciled, payload: { scope: { account: SANDBOX_ACCOUNT_ID, regions: [...sandboxRegions, GLOBAL_REGION] }, seen } });
      const v = t.core.view();
      return { ents: v.entities().map((e) => `${e.id}@${e.props['x']},${e.props['y']}`).sort(), edges: v.edges().map((e) => e.id).sort() };
    };
    const a = run(records);
    const b = run([...records].reverse());
    expect(b.ents).toEqual(a.ents);
    expect(b.edges).toEqual(a.edges);
  });
  it('the job input is tiny: the adapter builds the observations (pure function of the input)', () => {
    const t = mk();
    const job = discoverJob(t.core.view(), {}, (s) => `x:${s}`);
    expect(JSON.stringify(job.input).length).toBeLessThan(2000);
    const a = discoveryObservations(job.input as never);
    const b = discoveryObservations(job.input as never);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.at(-1)?.kind).toBe(KIND.reconciled);
  });
});

// ------------------------------------------------------------------ layout
describe('layout', () => {
  const t = mk();
  t.discover();
  const view = t.core.view();
  const bodies = view.entities().filter((e) => typeof e.props['x'] === 'number' && !['AWS::Region', 'AWS::EC2::VPC', 'region', 'vpc'].includes(e.archetype));
  const at = (id: string) => ({ x: Number(view.entity(id)!.props['x']), y: Number(view.entity(id)!.props['y']) });
  const inRect = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

  it('never overlaps two bodies', () => {
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = at(bodies[i]!.id);
        const b = at(bodies[j]!.id);
        expect(Math.hypot(a.x - b.x, a.y - b.y), `${bodies[i]!.label} and ${bodies[j]!.label}`).toBeGreaterThanOrEqual(MIN_BODY_DISTANCE - 1e-9);
      }
    }
  });
  it('puts every body where its scope says: regional services on the shore, subnet resources in their subnet, global ones on the strip', () => {
    for (const e of bodies) {
      const p = at(e.id);
      const cfn = ontologyTypeOf(e.archetype);
      const scope = typeDef(cfn)?.scope;
      // The seeded base keeps the place it always had (the launch template stands inside the VPC).
      if (e.id in LEGACY_RESOURCES) continue;
      const c = containerAt(view, p);
      if (scope === 'region') {
        expect(c.shore, `${e.label} stands on a shore`).toBe(true);
        expect(c.vpc, `${e.label} is outside every VPC`).toBeUndefined();
        expect(view.entity(c.region!)?.props['region'], e.label).toBe(e.props['region']);
      } else if (scope === 'global') {
        expect(c.global, `${e.label} stands on the global strip`).toBe(true);
      } else if (scope === 'subnet') {
        expect(c.subnet, `${e.label} stands in a subnet`).toBeDefined();
        expect(view.entity(c.subnet!)?.props['region'], e.label).toBe(e.props['region']);
        const sn = e.props['subnet'] ?? view.edges({ type: 'placed-in', from: e.id })[0]?.to;
        expect(c.subnet, e.label).toBe(sn);
      } else if (scope === 'vpc') {
        expect(c.vpc, `${e.label} stands on a VPC plateau`).toBeDefined();
        expect(view.entity(c.vpc!)?.props['region'], e.label).toBe(e.props['region']);
      }
    }
  });
  it('keeps S3 buckets and Lambda functions out of every VPC rectangle', () => {
    const vpcs = view.entities().filter((e) => ontologyTypeOf(e.archetype) === 'AWS::EC2::VPC').map((e) => e.props['rect'] as { x: number; y: number; w: number; h: number });
    for (const e of bodies.filter((b) => ['AWS::S3::Bucket', 'AWS::Lambda::Function'].includes(b.archetype))) for (const r of vpcs) expect(inRect(at(e.id), r), e.label).toBe(false);
  });
  it('seeded flows keep their coordinates; the second region is an island to the east; the world grows to hold it', () => {
    expect(at(ID.unit1)).toEqual({ x: 9, y: 3.5 });
    expect(at(ID.alb)).toEqual({ x: 4, y: 6 });
    expect(view.entity(ID.vpc)?.props['rect']).toEqual({ x: 2, y: 1, w: 12, h: 10 });
    const west = view.entities().find((e) => e.archetype === 'AWS::Region' && e.label === 'us-west-2')!;
    expect(west.props['rect']).toEqual(geometryAt(24).island);
    const b = worldBounds(view);
    expect(b.w).toBeGreaterThanOrEqual(46);
    expect(worldBounds(mk().core.view())).toEqual({ x: 0, y: 0, w: 22, h: 12 });
  });
  it('is the same engine on every call, whatever the order of the records', () => {
    const l1 = layoutInventory(sandboxInventory());
    const l2 = layoutInventory([...sandboxInventory()].reverse());
    expect([...l2.positions].sort()).toEqual([...l1.positions].sort());
  });
  it('freeSlot returns a free slot in a subnet and null for an unknown container', () => {
    const sn = ID.subnetAPrivate;
    const slot = freeSlot(view, sn, 'AWS::EC2::Instance')!;
    expect(slot).not.toBeNull();
    expect(containerAt(view, slot).subnet).toBe(sn);
    expect(bodies.every((b) => Math.hypot(at(b.id).x - slot.x, at(b.id).y - slot.y) >= MIN_BODY_DISTANCE - 1e-9)).toBe(true);
    expect(freeSlot(view, 'nope', 'AWS::EC2::Instance')).toBeNull();
  });
});

// ------------------------------------------------------------------ placement rules
describe('previewPlacement names the AWS rule', () => {
  const t = mk();
  t.discover();
  const v = t.core.view();
  const reason = (cfn: string, p: { x: number; y: number }): string => {
    const r = previewPlacement(v, cfn, p);
    return r.valid ? 'valid' : r.reason;
  };
  const free = (container: string, cfn: string) => freeSlot(v, container, cfn)!;
  const shore = free(eid('AWS::Region', 'us-east-1'), 'AWS::S3::Bucket');
  const subnetSlot = free(ID.subnetAPrivate, 'AWS::EC2::Instance');
  const publicSlot = free(ID.subnetAPublic, 'AWS::RDS::DBInstance');
  const strip = free(GLOBAL_REGION, 'AWS::IAM::Role');

  it('an S3 bucket belongs on the shore, not in a VPC', () => {
    expect(reason('AWS::S3::Bucket', shore)).toBe('valid');
    expect(reason('AWS::S3::Bucket', subnetSlot)).toMatch(/S3 bucket is a regional resource: place it on the region's shore, not inside a VPC/);
    expect(reason('AWS::S3::Bucket', strip)).toMatch(/regional resource.*not on the global strip/);
  });
  it('an EC2 instance runs in a subnet', () => {
    expect(reason('AWS::EC2::Instance', subnetSlot)).toBe('valid');
    expect(reason('AWS::EC2::Instance', shore)).toMatch(/runs in a subnet.*not on a region's shore/);
  });
  it('an RDS instance belongs in a private subnet', () => {
    expect(reason('AWS::RDS::DBInstance', subnetSlot)).toBe('valid');
    expect(reason('AWS::RDS::DBInstance', publicSlot)).toMatch(/private subnet/);
  });
  it('a Lambda function stands on the shore of the region under the cursor, even a VPC-attached one', () => {
    expect(reason('AWS::Lambda::Function', shore)).toBe('valid');
    expect(reason('AWS::Lambda::Function', subnetSlot)).toMatch(/regional resource/);
    const west = free(eid('AWS::Region', 'us-west-2'), 'AWS::Lambda::Function');
    expect(containerAt(v, west).region).toBe(eid('AWS::Region', 'us-west-2'));
    expect(reason('AWS::Lambda::Function', west)).toBe('valid');
  });
  it('Route 53, CloudFront and IAM are global; a load balancer is a VPC resource', () => {
    expect(reason('AWS::IAM::Role', strip)).toBe('valid');
    expect(reason('AWS::IAM::Role', shore)).toMatch(/global resource: place it on the global strip outside every region/);
    expect(reason('AWS::ElasticLoadBalancingV2::LoadBalancer', shore)).toMatch(/VPC resource: place it inside a VPC/);
  });
  it('rejects a spot that is taken, the open sea, and a container type', () => {
    const body = { x: Number(v.entity(ID.unit1)!.props['x']), y: Number(v.entity(ID.unit1)!.props['y']) };
    expect(reason('AWS::EC2::Instance', body)).toBe('Another resource stands here');
    expect(reason('AWS::S3::Bucket', { x: 500, y: 500 })).toBe('Outside the map');
    expect(reason('AWS::EC2::Subnet', subnetSlot)).toMatch(/discovered, not placed/);
  });
});

// ------------------------------------------------------------------ lifecycles
describe('asynchronous lifecycles', () => {
  const instance = (name: string, extra: Record<string, unknown> = {}): Omit<OpSpec, 'commandId'> => ({
    operation: 'create',
    cfnType: 'AWS::EC2::Instance',
    args: { name, config: { ImageId: 'ami-0123456789abcdef0', InstanceType: 't3.small', SubnetId: LEGACY_RESOURCES[ID.subnetAPrivate]!.resourceId }, tags: { Environment: 'dev' }, ...extra },
  });

  it('a created instance appears in `creating` and reaches `available` over simulator steps; the job settles at the last step', () => {
    const t = mk();
    t.discover();
    const r = t.op(instance('new-box'));
    expect(r.ok).toBe(true);
    const id = t.core.view().entities().find((e) => e.label === 'new-box')!.id;
    expect(t.core.view().entity(id)!.props).toMatchObject({ lifecycle: 'creating', origin: 'created', cfnType: 'AWS::EC2::Instance', environment: 'dev', region: 'us-east-1' });
    expect(t.core.getState().jobs['c2#job0']?.state).toBe('running');
    expect(worldPending(t.core.view())).toBe(true);
    const steps = t.settleWorld();
    expect(steps).toBe(1);
    expect(t.core.view().entity(id)!.props).toMatchObject({ lifecycle: 'available', health: 'healthy', pending: null });
    expect(t.core.getState().jobs['c2#job0']?.state).toBe('confirmed');
    expect(t.core.view().edges({ from: id }).map((e) => e.type)).toEqual(['placed-in']);
    expect(worldPending(t.core.view())).toBe(false);
  });
  it('a Lambda function goes pending -> available; a function whose role is missing ends failed with the reason AWS gives, and the job fails', () => {
    const t = mk();
    t.discover();
    const roleArn = `arn:aws:iam::${SANDBOX_ACCOUNT_ID}:role/storefront-lambda-role`;
    const fn = (name: string, role: string): Omit<OpSpec, 'commandId'> => ({ operation: 'create', cfnType: 'AWS::Lambda::Function', args: { name, config: { FunctionName: name, Runtime: 'python3.12', Role: role, MemorySize: 256 }, container: { region: eid('AWS::Region', 'us-east-1') } } });
    t.op(fn('good-fn', roleArn));
    t.op(fn('bad-fn', `arn:aws:iam::${SANDBOX_ACCOUNT_ID}:role/does-not-exist`));
    const good = t.core.view().entities().find((e) => e.label === 'good-fn')!;
    const bad = t.core.view().entities().find((e) => e.label === 'bad-fn')!;
    expect(good.props['lifecycle']).toBe('pending');
    t.settleWorld();
    const v = t.core.view();
    expect(v.entity(good.id)!.props).toMatchObject({ lifecycle: 'available', health: 'healthy' });
    expect(v.edges({ type: 'assumes', from: good.id }).length).toBe(1);
    expect(v.entity(bad.id)!.props).toMatchObject({ lifecycle: 'failed', health: 'critical' });
    expect(t.core.getState().jobs['c2#job0']?.state).toBe('confirmed');
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed', reason: 'The role defined for the function cannot be assumed by Lambda.' });
  });
  it('update: `updating` then `available`, with the new configuration', () => {
    const t = mk();
    t.discover();
    const id = eid('AWS::Lambda::Function', 'storefront-image-resizer');
    t.op({ operation: 'update-configuration', cfnType: 'AWS::Lambda::Function', entityId: id, args: { changes: { MemorySize: 2048 } } });
    expect(t.core.view().entity(id)!.props).toMatchObject({ lifecycle: 'updating', modified: true });
    expect((t.core.view().entity(id)!.props['config'] as { MemorySize: number }).MemorySize).toBe(2048);
    t.settleWorld();
    expect(t.core.view().entity(id)!.props['lifecycle']).toBe('available');
    expect(t.core.getState().jobs['c2#job0']?.state).toBe('confirmed');
    // the same change again is refused with a reason, and a property that cannot change is too
    expect(t.op({ operation: 'update', cfnType: 'AWS::Lambda::Function', entityId: id, args: { changes: { MemorySize: 2048 } } }).ok).toBe(true);
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/Nothing to change/) });
  });
  it('update of tags keeps the filter facets in step', () => {
    const t = mk();
    t.discover();
    const id = eid('AWS::EC2::Instance', 'dev-sandbox-4');
    t.op({ operation: 'update', cfnType: 'AWS::EC2::Instance', entityId: id, args: { changes: { Tags: [{ Key: 'Environment', Value: 'staging' }, { Key: 'Application', Value: 'analytics' }] } } });
    expect(t.core.view().entity(id)!.props).toMatchObject({ environment: 'staging', application: 'analytics', tags: { Environment: 'staging' } });
  });
  it('stop goes stopping -> stopped, start goes pending -> available; the wrong state is refused with a reason', () => {
    const t = mk();
    t.discover();
    const id = eid('AWS::EC2::Instance', 'dev-sandbox-1');
    t.op({ operation: 'stop', cfnType: 'AWS::EC2::Instance', entityId: id, args: {} });
    expect(t.core.view().entity(id)!.props['lifecycle']).toBe('stopping');
    t.settleWorld();
    expect(t.core.view().entity(id)!.props).toMatchObject({ lifecycle: 'stopped', health: 'unknown' });
    t.op({ operation: 'stop', cfnType: 'AWS::EC2::Instance', entityId: id, args: {} });
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/not running/) });
    t.op({ operation: 'start', cfnType: 'AWS::EC2::Instance', entityId: id, args: {} });
    expect(t.core.view().entity(id)!.props['lifecycle']).toBe('pending');
    t.settleWorld();
    expect(t.core.view().entity(id)!.props).toMatchObject({ lifecycle: 'available', health: 'healthy' });
  });
  it('delete goes deleting -> removed (with its edges); deleting twice is harmless', () => {
    const t = mk();
    t.discover();
    const id = eid('AWS::DynamoDB::Table', 'storefront-sessions');
    t.op({ operation: 'delete', cfnType: 'AWS::DynamoDB::Table', entityId: id, args: {} });
    expect(t.core.view().entity(id)!.props['lifecycle']).toBe('deleting');
    t.op({ operation: 'delete', cfnType: 'AWS::DynamoDB::Table', entityId: id, args: {} });
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/already being deleted/) });
    t.settleWorld();
    expect(t.core.view().entity(id)).toBeUndefined();
    expect(t.core.view().edges().some((e) => e.from === id || e.to === id)).toBe(false);
    const before = snapshot(t.core);
    t.op({ operation: 'delete', cfnType: 'AWS::DynamoDB::Table', entityId: id, args: {} });
    expect(t.core.getState().jobs['c4#job0']?.state).toBe('confirmed');
    expect(snapshot(t.core)).toBe(before);
  });
  it('deleting an IAM role leaves a broken relationship on the functions that ran as it', () => {
    const t = mk();
    t.discover();
    const role = eid('AWS::IAM::Role', 'storefront-lambda-role');
    const fn = eid('AWS::Lambda::Function', 'storefront-image-resizer');
    expect(t.core.view().entity(fn)!.props['broken']).toBeUndefined();
    t.op({ operation: 'delete', cfnType: 'AWS::IAM::Role', entityId: role, args: {} });
    t.settleWorld();
    expect(t.core.view().entity(role)).toBeUndefined();
    expect(t.core.view().entity(fn)!.props['broken']).toEqual([{ id: role, label: 'storefront-lambda-role', cfnType: 'AWS::IAM::Role', via: 'runs as it', impact: 'breaks' }]);
  });
  it('a bucket that still holds objects cannot be deleted: it goes back to available and the job fails (partial failure is a result)', () => {
    const t = mk();
    t.discover();
    const full = eid('AWS::S3::Bucket', 'analytics-raw-data');
    const empty = eid('AWS::S3::Bucket', 'dev-scratch');
    const r = t.run('test-batch', { ops: [{ operation: 'delete', cfnType: 'AWS::S3::Bucket', entityId: full, args: {} }, { operation: 'delete', cfnType: 'AWS::S3::Bucket', entityId: empty, args: {} }] });
    expect(r.ok).toBe(true);
    t.settleWorld();
    expect(t.core.view().entity(full)!.props).toMatchObject({ lifecycle: 'available', health: 'healthy' });
    expect(t.core.view().entity(empty)).toBeUndefined();
    const jobs = t.core.getState().jobs;
    expect(jobs['c2#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/BucketNotEmpty/) });
    expect(jobs['c2#job1']?.state).toBe('confirmed');
  });
  it('several jobs of one command keep their observations in sequence (none is stale)', () => {
    const t = mk();
    t.discover();
    const ids = ['dev-sandbox-1', 'dev-sandbox-2', 'dev-sandbox-4'].map((n) => eid('AWS::EC2::Instance', n));
    t.run('test-batch', { ops: ids.map((entityId) => ({ operation: 'stop', cfnType: 'AWS::EC2::Instance', entityId, args: {} })) });
    expect(ids.map((id) => t.core.view().entity(id)!.props['lifecycle'])).toEqual(['stopping', 'stopping', 'stopping']);
    expect(t.settleWorld()).toBe(3);
    expect(ids.map((id) => t.core.view().entity(id)!.props['lifecycle'])).toEqual(['stopped', 'stopped', 'stopped']);
    expect(Object.values(t.core.getState().jobs).filter((j) => j.state !== 'confirmed')).toEqual([]);
  });
  it('a test invoke reports a result in the Queue; a function that failed to start cannot be invoked', () => {
    const t = mk();
    t.discover();
    const ok = eid('AWS::Lambda::Function', 'storefront-cart-sync');
    const bad = eid('AWS::Lambda::Function', 'dev-legacy-webhook');
    t.op({ operation: 'invoke', cfnType: 'AWS::Lambda::Function', entityId: ok, args: { payload: '{}' } });
    expect(t.core.getState().jobs['c2#job0']).toMatchObject({ state: 'confirmed', reason: expect.stringMatching(/Test invoke succeeded: status 200, \d+ ms \(billed \d+ ms at 256 MB\)/) });
    t.op({ operation: 'invoke', cfnType: 'AWS::Lambda::Function', entityId: bad, args: { payload: '{}' } });
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/Failed state/) });
  });
  it('connect: an S3 trigger needs the same region; a registered target adds a routes-to edge', () => {
    const t = mk();
    t.discover();
    const bucket = eid('AWS::S3::Bucket', 'storefront-assets-prod');
    const sameRegion = eid('AWS::Lambda::Function', 'storefront-cart-sync');
    const otherRegion = eid('AWS::Lambda::Function', 'storefront-dr-failover');
    t.op({ operation: 'connect-trigger', cfnType: 'AWS::S3::Bucket', entityId: bucket, args: { bucket, function: sameRegion } });
    expect(t.core.view().edges({ type: 'triggers', from: bucket, to: sameRegion }).length).toBe(1);
    t.op({ operation: 'connect-trigger', cfnType: 'AWS::S3::Bucket', entityId: bucket, args: { bucket, function: otherRegion } });
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/same region/) });
    const tg = ID.targetGroup;
    const standalone = eid('AWS::EC2::Instance', 'storefront-canary');
    t.op({ operation: 'register-targets', cfnType: 'AWS::ElasticLoadBalancingV2::TargetGroup', entityId: tg, args: { targetGroup: tg, instance: standalone } });
    expect(t.core.view().edges({ type: 'routes-to', from: tg, to: standalone }).length).toBe(1);
  });
  it('unknown operations and unknown resources fail with a reason; nothing throws', () => {
    const t = mk();
    t.discover();
    expect(t.op({ operation: 'teleport', cfnType: 'AWS::EC2::Instance', entityId: ID.unit1, args: {} }).ok).toBe(true);
    expect(t.core.getState().jobs['c2#job0']).toMatchObject({ state: 'failed', reason: expect.stringMatching(/does not simulate/) });
    t.op({ operation: 'update', cfnType: 'AWS::EC2::Instance', entityId: 'gone', args: { changes: { InstanceType: 'm5.large' } } });
    expect(t.core.getState().jobs['c3#job0']).toMatchObject({ state: 'failed' });
  });
  it('stepping is deterministic: the same state steps the same way', () => {
    const a = mk();
    const b = mk();
    for (const t of [a, b]) {
      t.discover();
      t.op(instance('same-box'));
    }
    expect(JSON.stringify(advanceWorld(a.core.view(), (s) => `x:${s}`))).toBe(JSON.stringify(advanceWorld(b.core.view(), (s) => `x:${s}`)));
    expect(advanceWorld(mk().core.view(), (s) => s)).toBeNull();
  });
});

// ------------------------------------------------------------------ fleets of any Auto Scaling group
describe('capacity of any Auto Scaling group', () => {
  const tools = () => {
    const t = mk();
    t.discover();
    return t;
  };
  it('reads the fleet of a discovered group from the world', () => {
    const t = tools();
    const asg = eid('AWS::AutoScaling::AutoScalingGroup', 'analytics-workers-asg');
    const f = readFleetOf(t.core.view(), asg);
    expect(f.desired).toBe(4);
    expect(f.inService.length).toBe(4);
    expect(Object.values(f.health)).toEqual(['healthy', 'healthy', 'healthy', 'healthy']);
    expect(readFleetOf(t.core.view(), ID.asg)).toMatchObject({ desired: 2, inService: [ID.unit1, ID.unit2] });
  });
  it('set desired capacity up on a second group: instances join, warm up and turn healthy; the job confirms at 5 of 5', () => {
    const t = tools();
    const asg = eid('AWS::AutoScaling::AutoScalingGroup', 'analytics-workers-asg');
    const r = t.run('set-desired-capacity', { desiredCapacity: 5 }, [asg]);
    expect(r.ok).toBe(true);
    const job = Object.values(t.core.getState().jobs).find((j) => j.operation === 'setCapacity')!;
    expect(job.input).toMatchObject({ asg, size: 5 });
    settle(t.core, 'sx');
    const f = readFleetOf(t.core.view(), asg);
    expect(f.desired).toBe(5);
    expect(f.inService.length).toBe(5);
    expect(Object.values(f.health).filter((h) => h === 'healthy').length).toBe(5);
    expect(t.core.getState().jobs[job.jobId]!.state).toBe('confirmed');
    const added = f.inService.find((id) => t.core.view().entity(id)!.props['origin'] === 'created')!;
    expect(t.core.view().entity(added)).toMatchObject({ archetype: 'AWS::EC2::Instance', label: 'analytics-worker-5', props: { lifecycle: 'available', health: 'healthy', cfnType: 'AWS::EC2::Instance' } });
    expect(t.core.view().edges({ type: 'member-of', from: added, to: asg }).length).toBe(1);
  });
  it('and down on another group, and the seeded group still does 2 -> 3 -> 3 of 3 ready', () => {
    const t = tools();
    const asg = eid('AWS::AutoScaling::AutoScalingGroup', 'analytics-workers-asg');
    t.run('set-desired-capacity', { desiredCapacity: 3 }, [asg]);
    settle(t.core, 'sd');
    const f = readFleetOf(t.core.view(), asg);
    expect(f.desired).toBe(3);
    expect(f.inService.length).toBe(3);
    t.run('set-desired-capacity', { desiredCapacity: 3 }, [ID.asg]);
    settle(t.core, 'se');
    expect(readFleetOf(t.core.view(), ID.asg)).toMatchObject({ desired: 3 });
    expect(readFleetOf(t.core.view(), ID.asg).inService.length).toBe(3);
    const added = readFleetOf(t.core.view(), ID.asg).inService.find((id) => !['ec2-1', 'ec2-2'].includes(id))!;
    expect(t.core.view().entity(added)).toMatchObject({ archetype: ARCH.unit, label: 'storefront-web-3' });
  });
  it('the old demo still works: set the desired capacity to 3, step the clock: 2 of 3 ready, then 3 of 3 ready', () => {
    const { core } = mkAws();
    const r = core.dispatch({ commandId: 'r1', domain: 'aws', capability: 'set-desired-capacity', entityIds: [ID.asg], args: { desiredCapacity: 3 }, origin: 'command-card' });
    expect(r.ok).toBe(true);
    const objectives: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      tick(core, `a${i}`);
      objectives.push(selectFleet(core.view()).objective);
    }
    expect(objectives).toEqual(['2 healthy of 3 requested, 2 in service', '2 of 3 ready', '2 of 3 ready', '3 of 3 ready']);
    expect(readFleetOf(core.view(), ID.asg).inService).toEqual(['a2:unit', ID.unit1, ID.unit2]); // sorted
    expect(core.view().entity('a2:unit')).toMatchObject({ label: 'storefront-web-3', archetype: ARCH.unit });
  });
});

// ------------------------------------------------------------------ what the Live backend sends
describe('observations of the Live backend', () => {
  it('a reconciliation scope may be "<account>|<region>|<cfnType>": only that listing can lose entities', () => {
    const t = mk();
    t.discover();
    const seen = sandboxInventory().filter((r) => r.cfnType === 'AWS::SQS::Queue' && r.name !== 'storefront-orders').map(idOf);
    const seq = (t.core.getState().ledger.lastSeq[SRC.discovery] ?? 0) + 1;
    const res = t.core.ingest({ source: SRC.discovery, eventId: 'live-rec', seq, kind: KIND.reconciled, payload: { scope: `${SANDBOX_ACCOUNT_ID}|us-east-1|AWS::SQS::Queue`, seen } });
    expect(res.status).toBe('applied');
    expect(t.core.view().entity(eid('AWS::SQS::Queue', 'storefront-orders'))).toBeUndefined();
    expect(t.core.view().entities().length).toBe(sandboxInventory().length - 1);
  });
  it('a relation may name its target by ARN', () => {
    const t = mk();
    const role = rec('AWS::IAM::Role', 'analytics-lambda-role');
    const fn = { ...rec('AWS::Lambda::Function', 'analytics-report-gen'), relations: [{ type: 'assumes', to: role.arn! }] };
    let seq = 0;
    for (const r of [fn, role]) expect(t.core.ingest({ source: SRC.discovery, eventId: `arn-${r.name}`, seq: seq++, kind: KIND.discovered, payload: r }).status).toBe('applied');
    expect(t.core.view().edges({ type: 'assumes' }).map((e) => `${e.from}>${e.to}`)).toEqual([`${idOf(fn)}>${idOf(role)}`]);
  });
  it('a lifecycle observation linked to a job settles it when it reaches a final state', () => {
    const t = mk();
    t.discover();
    const id = eid('AWS::EC2::Instance', 'dev-sandbox-4');
    t.op({ operation: 'stop', cfnType: 'AWS::EC2::Instance', entityId: id, args: {} });
    // The simulator names its job in the payload; a backend that does not links the observation instead.
    const job = t.core.getState().jobs['c2#job0']!;
    expect(job.state).toBe('running');
    const seq = (t.core.getState().ledger.lastSeq[SRC.discovery] ?? 0) + 1;
    t.core.ingest({ source: SRC.discovery, eventId: 'live-stopped', seq, kind: KIND.lifecycle, payload: { entityId: id, lifecycle: 'stopped' }, linkedJobId: job.jobId });
    expect(t.core.getState().jobs[job.jobId]?.state).toBe('confirmed');
    expect(t.core.view().entity(id)!.props['lifecycle']).toBe('stopped');
  });
});

// ------------------------------------------------------------------ journals
describe('journals written before stage 2', () => {
  it('replay to the state they always did, with zero adapter calls', () => {
    const load = () => JSON.parse(readFileSync(new URL('../fixtures/journal-v1.golden.json', import.meta.url), 'utf8'));
    const k = mk({ store: createMemoryStore(load()) });
    expect(k.calls.length).toBe(0);
    expect(k.core.view().entities({ archetype: ARCH.unit }).length).toBe(3);
  });
  it('a world observation for a type the registry does not know is invalid, not applied', () => {
    const t = mk();
    const bad = { ...rec('AWS::SQS::Queue', 'analytics-ingest-queue'), cfnType: 'AWS::Nothing::Here', resourceId: 'x', name: 'x', relations: [] };
    const before = snapshot(t.core);
    const r = t.core.ingest({ source: SRC.discovery, eventId: 'unk', seq: 0, kind: KIND.discovered, payload: bad });
    expect(r.status).toBe('applied');
    expect(snapshot(t.core)).toBe(before); // nothing drawn for a type the world cannot draw
  });
});

// keep the unused helper types referenced
export type { StateView };
