import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluate, pinnedReasons } from './engine';
import { parse } from './query';
import { searchEntities } from './text';
import { edge, makeWorld, world } from './testWorld';
import { and, facet, not, or, related, text, NO_FILTER, type Filter } from './types';

const none = { selection: [], pinned: [] as string[] };
const ids = (w: ReturnType<typeof makeWorld>, f: Filter, ctx = none, v: string = 'match') => {
  const r = evaluate(w.view(), f, ctx);
  return w.entities.filter((e) => r.decide(e.id).visibility === v).map((e) => e.id);
};

describe('evaluate', () => {
  const w = makeWorld(40);

  it('lets everything through when there is no filter', () => {
    const r = evaluate(w.view(), NO_FILTER, none);
    expect(r.active).toBe(false);
    expect(r.ghosted).toBe(0);
    expect(w.entities.every((e) => r.decide(e.id).visibility === 'match')).toBe(true);
  });

  it('matches by facet, marks containers as context, ghosts the rest', () => {
    const f = and(facet('region', 'eq', 'us-west-2'), facet('cfnType', 'contains', 'lambda'));
    const r = evaluate(w.view(), f, none);
    const matched = w.entities.filter((e) => r.decide(e.id).visibility === 'match');
    expect(matched.length).toBeGreaterThan(0);
    for (const e of matched) {
      expect(e.props['region']).toBe('us-west-2');
      expect(String(e.props['cfnType'])).toContain('Lambda');
    }
    expect(r.active).toBe(true);
    expect(r.decide('region-us-west-2').visibility).toBe('context');
    expect(r.decide('vpc-us-west-2').visibility).toBe('context');
    expect(r.ghosted).toBeGreaterThan(0);
    // East resources that are not matches and not always visible are ghosts.
    const eastPlain = w.entities.find((e) => e.id.startsWith('res-') && e.props['region'] === 'us-east-1' && e.props['health'] === 'healthy' && !e.props['operationId'] && !e.props['agent'] && e.props['lifecycle'] === 'available')!;
    expect(r.decide(eastPlain.id).visibility).toBe('ghost');
  });

  it('compares numbers and treats a missing fact as unknown', () => {
    expect(ids(w, facet('monthlyCostUsd', 'gt', 300)).every((id) => Number(w.entities.find((e) => e.id === id)!.props['monthlyCostUsd']) > 300)).toBe(true);
    const unknownCost = ids(w, facet('monthlyCostUsd', 'eq', 'unknown'));
    expect(unknownCost).toContain('region-us-east-1'); // containers carry no cost
    expect(ids(w, facet('monthlyCostUsd', 'lt', 10))).not.toContain('region-us-east-1');
  });

  it('reads an entity without WorldProps as unknown and never throws', () => {
    const legacy = { id: 'ec2-1', archetype: 'ec2-unit', domain: 'aws', label: 'EC2 unit 1', props: { service: 'Amazon EC2', resourceType: 'Instance' } };
    const view = { entities: () => [legacy], edges: () => [] };
    for (const f of [facet('region', 'eq', 'us-east-1'), facet('region', 'eq', 'unknown'), facet('monthlyCostUsd', 'gt', 1), facet('tag:Owner', 'exists'), not(facet('health', 'eq', 'critical')), text('instance'), related('x'), facet('nonsense', 'eq', 1)]) {
      expect(() => evaluate(view, f, none)).not.toThrow();
    }
    expect(evaluate(view, facet('region', 'eq', 'unknown'), none).decide('ec2-1').visibility).toBe('match');
    expect(evaluate(view, facet('region', 'eq', 'us-east-1'), none).decide('ec2-1').visibility).toBe('ghost');
    expect(evaluate(view, text('instance'), none).decide('ec2-1').visibility).toBe('match');
  });

  it('keeps selected, pinned, critical, operating and agent resources at full strength', () => {
    const f = facet('region', 'eq', 'nowhere');
    const all = ids(w, f, none, 'ghost');
    const critical = w.entities.find((e) => e.props['health'] === 'critical')!;
    const operating = w.entities.find((e) => e.props['operationId'] && e.props['health'] !== 'critical')!;
    const agent = w.entities.find((e) => e.props['agent'] && e.props['health'] !== 'critical' && !e.props['operationId'])!;
    const plain = w.entities.find((e) => e.id.startsWith('res-') && e.props['health'] === 'healthy' && !e.props['operationId'] && !e.props['agent'] && e.props['lifecycle'] === 'available')!;
    const r = evaluate(w.view(), f, { selection: [plain.id], pinned: [] });
    expect(r.decide(plain.id)).toEqual({ visibility: 'context', pinnedBy: ['selected'] });
    expect(r.decide(critical.id).pinnedBy).toContain('critical');
    expect(r.decide(operating.id).pinnedBy).toContain('operation');
    expect(r.decide(agent.id).pinnedBy).toContain('agent');
    for (const id of [plain.id, critical.id, operating.id, agent.id]) expect(r.decide(id).visibility).not.toBe('ghost');
    expect(all).toContain(plain.id);
    const p = evaluate(w.view(), f, { selection: [], pinned: new Set([plain.id]) });
    expect(p.decide(plain.id).pinnedBy).toEqual(['pinned']);
  });

  it('counts a creating resource as an active operation', () => {
    const e = world('x', 'x', { cfnType: 'AWS::EC2::Instance', lifecycle: 'creating' });
    expect(pinnedReasons(e, new Set(), new Set())).toEqual(['operation']);
  });

  it('keeps the container chain of an always-visible resource readable', () => {
    const pin = w.entities.find((e) => e.id === 'res-1')!;
    const r = evaluate(w.view(), facet('region', 'eq', 'nowhere'), { selection: [pin.id], pinned: [] });
    expect(r.decide('subnet-us-east-1-a').visibility).toBe('context');
    expect(r.decide('vpc-us-east-1').visibility).toBe('context');
    expect(r.decide('region-us-east-1').visibility).toBe('context');
  });

  it('answers depends: over typed edges and keeps the target as context', () => {
    // res-k reads-from res-(k-1): res-5 depends on res-4, res-6 depends on res-5.
    const direct = ids(w, related('res-4', 'in', 1));
    expect(direct).toEqual(['res-5']);
    expect(ids(w, related('res-4', 'in', 3)).sort()).toEqual(['res-5', 'res-6', 'res-7']);
    expect(ids(w, related('res-4', 'out', 2)).filter((i) => i.startsWith('res-')).sort()).toEqual(['res-2', 'res-3']);
    const r = evaluate(w.view(), related('res-4', 'in', 1), none);
    expect(r.decide('res-4').visibility).toBe('context');
    expect(ids(w, related('res-4', 'in', 5, 'placed-in'))).toEqual([]);
    expect(ids(w, related('subnet-us-east-1-a', 'in', 1, 'placed-in')).length).toBeGreaterThan(0);
  });

  it('finds a relation target by name', () => {
    const named = w.entities.find((e) => e.label === 'api-1')!;
    expect(ids(w, related('API-1', 'in', 1))).toEqual(ids(w, related(named.id, 'in', 1)));
  });

  it('does not match anything for an unregistered custom predicate', () => {
    expect(ids(w, { kind: 'custom', name: 'not-registered' })).toEqual([]);
  });

  it('works for the plain-language examples', () => {
    const r = parse('env:prod health:critical OR cost>350');
    expect(r.ok).toBe(true);
    if (r.ok) expect(ids(w, r.filter).length).toBeGreaterThan(0);
  });

  it('is fast enough for 1000 entities', () => {
    const big = makeWorld(1000);
    const parsed = parse('env:prod OR (region:us-west-2 cost>100) not:stopped name:web depends:res-10 hops:3');
    if (!parsed.ok) throw new Error(parsed.error);
    const f = parsed.filter;
    const view = big.view();
    evaluate(view, f, none); // warm up
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      evaluate(view, f, { selection: ['res-3'], pinned: ['res-9'] });
      times.push(performance.now() - t);
    }
    // The target is well under 20 ms; the bound is generous so a loaded CI machine does not flake.
    expect(Math.min(...times)).toBeLessThan(100);
  });
});

describe('properties over random filters', () => {
  const w = makeWorld(60);
  const strVal = fc.constantFrom('prod', 'stage', 'dev', 'us-west-2', 'us-east-1', 'critical', 'stopped', 'ana', 'web', 'lambda', 'x');
  const leaf: fc.Arbitrary<Filter> = fc.oneof(
    strVal.chain((v) => fc.constantFrom('environment', 'region', 'health', 'lifecycle', 'service').map((n) => facet(n, 'eq', v))),
    fc.constantFrom('monthlyCostUsd', 'utilization', 'findings').chain((n) => fc.constantFrom('gt', 'lt', 'gte', 'lte', 'eq').chain((op) => fc.integer({ min: -1, max: 400 }).map((v) => facet(n, op, v)))),
    strVal.map((v) => text(v)),
    strVal.map((v) => facet('tag:Owner', 'eq', v)),
    fc.integer({ min: 0, max: 59 }).chain((i) => fc.integer({ min: 1, max: 4 }).map((h) => related(`res-${i}`, 'both', h))),
    fc.constantFrom('findings', 'agent', 'operation').map((n) => facet(n, 'exists')),
  );
  const filterArb = fc.letrec<{ f: Filter }>((rec) => ({
    f: fc.oneof({ depthSize: 'small', maxDepth: 3 }, leaf, fc.array(rec('f'), { minLength: 1, maxLength: 3 }).map((a) => and(...a)), fc.array(rec('f'), { minLength: 1, maxLength: 3 }).map((a) => or(...a)), rec('f').map((a) => not(a))),
  })).f;
  const ctxArb = fc.record({ selection: fc.subarray(w.entities.map((e) => e.id), { maxLength: 6 }), pinned: fc.subarray(w.entities.map((e) => e.id), { maxLength: 6 }) });

  it('never ghosts a selected, pinned, critical, operating or agent resource, and counts ghosts exactly', () => {
    fc.assert(
      fc.property(filterArb, ctxArb, (f, ctx) => {
        const r = evaluate(w.view(), f, ctx);
        let ghosts = 0;
        for (const e of w.entities) {
          const d = r.decide(e.id);
          if (d.visibility === 'ghost') {
            ghosts++;
            expect(d.pinnedBy).toEqual([]);
            expect(ctx.selection).not.toContain(e.id);
            expect(ctx.pinned).not.toContain(e.id);
            expect(e.props['health']).not.toBe('critical');
            expect(e.props['operationId']).toBeUndefined();
            expect(e.props['agent']).toBeUndefined();
            expect(['creating', 'updating', 'deleting', 'stopping']).not.toContain(e.props['lifecycle']);
          }
          if (ctx.selection.includes(e.id)) expect(d.pinnedBy).toContain('selected');
        }
        expect(r.ghosted).toBe(ghosts);
      }),
      { numRuns: 200 },
    );
  });

  it('keeps the container chain of every match and of every always-visible resource', () => {
    const parent = new Map(w.edges.filter((e) => ['in', 'part-of', 'placed-in'].includes(e.type)).map((e) => [e.from, e.to] as const));
    fc.assert(
      fc.property(filterArb, ctxArb, (f, ctx) => {
        const r = evaluate(w.view(), f, ctx);
        for (const e of w.entities) {
          const d = r.decide(e.id);
          if (d.visibility === 'ghost') continue;
          for (let p = parent.get(e.id); p; p = parent.get(p)) expect(r.decide(p).visibility).not.toBe('ghost');
        }
      }),
      { numRuns: 150 },
    );
  });

  it('only returns decisions: it never changes an entity or an edge', () => {
    const before = JSON.stringify([w.entities, w.edges]);
    const positions = w.entities.map((e) => [e.id, e.props['x'], e.props['y']]);
    fc.assert(
      fc.property(filterArb, ctxArb, (f, ctx) => {
        evaluate(w.view(), f, ctx);
      }),
      { numRuns: 80 },
    );
    expect(JSON.stringify([w.entities, w.edges])).toBe(before);
    expect(w.entities.map((e) => [e.id, e.props['x'], e.props['y']])).toEqual(positions);
  });

  it('is deterministic: the same inputs give the same decisions', () => {
    fc.assert(
      fc.property(filterArb, ctxArb, (f, ctx) => {
        const a = evaluate(w.view(), f, ctx);
        const b = evaluate(w.view(), f, ctx);
        for (const e of w.entities) expect(b.decide(e.id)).toEqual(a.decide(e.id));
      }),
      { numRuns: 60 },
    );
  });

  it('not() flips the matches of a leaf (with always-visible resources aside)', () => {
    const f = facet('health', 'eq', 'warning');
    const direct = new Set(w.entities.filter((e) => evaluate(w.view(), f, none).decide(e.id).visibility === 'match').map((e) => e.id));
    const negated = new Set(w.entities.filter((e) => evaluate(w.view(), not(f), none).decide(e.id).visibility === 'match').map((e) => e.id));
    for (const e of w.entities) expect(direct.has(e.id)).not.toBe(negated.has(e.id));
  });
});

describe('text search', () => {
  const entities = [
    world('i-0abc', 'web', { cfnType: 'AWS::EC2::Instance', arn: 'arn:aws:ec2:us-east-1:111111111111:instance/i-0abc', tags: { Owner: 'webmaster' } }),
    world('i-0def', 'webserver-2', { cfnType: 'AWS::EC2::Instance' }),
    world('i-0ghi', 'prod-web-1', { cfnType: 'AWS::EC2::Instance' }),
    world('i-0jkl', 'cobweb', { cfnType: 'AWS::EC2::Instance' }),
    world('fn-1', 'Report Builder', { cfnType: 'AWS::Lambda::Function', tags: { Team: 'Data Platform' } }),
  ];

  it('ranks exact above prefix above word start above substring', () => {
    expect(searchEntities(entities, 'web').map((h) => h.id)).toEqual(['i-0abc', 'i-0def', 'i-0ghi', 'i-0jkl']);
  });

  it('matches case-insensitively, by id, arn and tag value', () => {
    expect(searchEntities(entities, 'WEB')[0]!.id).toBe('i-0abc');
    expect(searchEntities(entities, 'i-0def').map((h) => h.id)).toEqual(['i-0def']);
    expect(searchEntities(entities, 'instance/i-0abc').map((h) => h.id)).toEqual(['i-0abc']);
    expect(searchEntities(entities, 'data platform').map((h) => h.id)).toEqual(['fn-1']);
  });

  it('needs every word, in any field', () => {
    expect(searchEntities(entities, 'builder report').map((h) => h.id)).toEqual(['fn-1']);
    expect(searchEntities(entities, 'builder zzz')).toEqual([]);
  });

  it('is stable for equal scores', () => {
    const two = [world('b', 'same', { cfnType: 'x::y::z' }), world('a', 'same', { cfnType: 'x::y::z' })];
    expect(searchEntities(two, 'same').map((h) => h.id)).toEqual(['a', 'b']);
  });

  it('finds entities by edge-free text through the filter engine', () => {
    const r = evaluate({ entities: () => entities, edges: () => [edge('in', 'i-0abc', 'fn-1')] }, text('webmaster'), none);
    expect(r.decide('i-0abc').visibility).toBe('match');
    expect(r.decide('i-0def').visibility).toBe('ghost');
    expect(r.decide('fn-1').visibility).toBe('context'); // the container of the match
  });
});
