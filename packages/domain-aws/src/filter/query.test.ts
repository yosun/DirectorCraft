import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { registerFacet } from './facets';
import { registerPredicate } from './predicates';
import { parse, print } from './query';
import { and, custom, facet, not, or, related, text, type Filter } from './types';

const ok = (q: string): Filter => {
  const r = parse(q);
  if (!r.ok) throw new Error(`${q}: ${r.error}`);
  return r.filter;
};

describe('query language', () => {
  it('parses the documented example into the expected leaves', () => {
    const f = ok('env:prod region:us-west-2 health:critical cost>200 util<0.1 type:lambda tag:Owner=ana name:web not:stopped');
    expect(f).toEqual(
      and(
        facet('environment', 'eq', 'prod'),
        facet('region', 'eq', 'us-west-2'),
        facet('health', 'eq', 'critical'),
        facet('monthlyCostUsd', 'gt', 200),
        facet('utilization', 'lt', 0.1),
        facet('cfnType', 'contains', 'lambda'),
        facet('tag:Owner', 'eq', 'ana'),
        facet('name', 'contains', 'web'),
        not(facet('lifecycle', 'eq', 'stopped')),
      ),
    );
  });

  it('reads depends: with hops: as a relation filter', () => {
    expect(ok('depends:web hops:2')).toEqual(related('web', 'in', 2));
    expect(ok('uses:db')).toEqual(related('db', 'out', 1));
    expect(ok('near:"web server" hops:3 via:member-of')).toEqual(related('web server', 'both', 3, 'member-of'));
  });

  it('binds AND tighter than OR and honours parentheses and NOT', () => {
    expect(ok('a b OR c')).toEqual(or(and(text('a'), text('b')), text('c')));
    expect(ok('a (b OR c)')).toEqual(and(text('a'), or(text('b'), text('c'))));
    expect(ok('NOT (a OR b)')).toEqual(not(or(text('a'), text('b'))));
    expect(ok('not:(a b)')).toEqual(not(and(text('a'), text('b'))));
  });

  it('takes lists, quoted values and tags with colons in the key', () => {
    expect(ok('region:us-east-1,us-west-2')).toEqual(facet('region', 'in', ['us-east-1', 'us-west-2']));
    expect(ok('name:"web server"')).toEqual(facet('name', 'contains', 'web server'));
    expect(ok('tag:aws:cloudformation:stack-name=shop')).toEqual(facet('tag:aws:cloudformation:stack-name', 'eq', 'shop'));
    expect(ok('tag:Owner')).toEqual(facet('tag:Owner', 'exists'));
    expect(ok('has:findings')).toEqual(facet('findings', 'exists'));
    expect(ok('operation:true')).toEqual(facet('operation', 'eq', true));
  });

  it('treats a state word as shorthand and a quoted word as text', () => {
    expect(ok('stopped')).toEqual(facet('lifecycle', 'eq', 'stopped'));
    expect(ok('"stopped"')).toEqual(text('stopped'));
    expect(ok('arn:aws:lambda:us-east-1:1:function:f')).toEqual(facet('arn', 'contains', 'aws:lambda:us-east-1:1:function:f'));
  });

  it('accepts the empty query as no filter', () => {
    expect(ok('   ')).toEqual(and());
  });

  it('names the known facets when one is unknown', () => {
    const r = parse('colour:red');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.at).toBe(0);
      expect(r.error).toContain('"colour" is not a filter I know');
      for (const k of ['env', 'region', 'cost', 'health']) expect(r.error).toContain(k);
    }
  });

  it.each([
    ['cost>abc', 'is not a number'],
    ['region>3', 'Only numbers can be compared'],
    ['(a b', 'is not closed'],
    ['a )', 'without a matching ('],
    ['a OR', 'Add something'],
    ['name:"web', 'quote is not closed'],
    ['hops:2', 'goes right after'],
    ['is:nothing', 'no saved conditions'],
    ['depends:', 'needs a resource name'],
    ['hops:x depends:a', 'goes right after'],
  ])('rejects %s in plain language', (q, part) => {
    const r = parse(q);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(part);
  });

  it('reports where the error is', () => {
    const r = parse('env:prod colour:red');
    expect(!r.ok && r.at).toBe(9);
  });

  it('accepts a registered custom predicate and a registered facet', () => {
    const off = registerPredicate('has-owner', (e) => !!e.props['x']);
    const offFacet = registerFacet({ key: 'team', label: 'Team', type: 'string', defaultOp: 'eq', read: () => 'core' });
    expect(ok('is:has-owner')).toEqual(custom('has-owner'));
    expect(ok('team:core')).toEqual(facet('team', 'eq', 'core'));
    expect(print(facet('team', 'eq', 'core'))).toBe('team:core');
    off();
    offFacet();
    expect(parse('is:has-owner').ok).toBe(false);
    expect(parse('team:core').ok).toBe(false);
  });
});

// ------------------------------------------------------------------ round trip
describe('print/parse round trip', () => {
  it('prints the canonical spelling', () => {
    const q = 'env:prod region:us-west-2 cost>200 not:lifecycle:stopped name:web depends:db hops:2';
    expect(print(ok(q))).toBe(q);
    expect(print(ok('not:stopped'))).toBe('not:lifecycle:stopped');
    expect(print(ok('environment=prod'))).toBe('env:prod');
  });

  const word = fc.stringMatching(/^[a-z0-9 ,"():<>=~.\\-]{1,8}$/).filter((s) => s.trim() === s);
  const strVal = word;
  const leaf: fc.Arbitrary<Filter> = fc.oneof(
    fc.record({ v: strVal }).map(({ v }) => text(v)),
    fc.constantFrom('environment', 'region', 'account', 'lifecycle', 'health', 'service', 'agent', 'scope', 'family').chain((n) => strVal.map((v) => facet(n, 'eq', v))),
    fc.tuple(fc.constantFrom('region', 'environment', 'health'), fc.array(strVal, { minLength: 2, maxLength: 3 })).map(([n, vs]) => facet(n, 'in', vs)),
    fc.tuple(fc.constantFrom('name', 'cfnType', 'id', 'arn'), strVal).map(([n, v]) => facet(n, 'contains', v)),
    fc.tuple(fc.constantFrom('region', 'service'), strVal).map(([n, v]) => facet(n, 'contains', v)),
    fc.tuple(fc.constantFrom('monthlyCostUsd', 'utilization', 'findings'), fc.constantFrom('eq', 'gt', 'gte', 'lt', 'lte'), fc.integer({ min: -50, max: 500 })).map(([n, op, v]) => facet(n, op, v)),
    fc.constantFrom('findings', 'agent', 'operation', 'region').map((n) => facet(n, 'exists')),
    fc.tuple(strVal.filter((s) => s.length > 0), strVal).map(([k, v]) => facet(`tag:${k}`, 'eq', v)),
    strVal.map((k) => facet(`tag:${k}`, 'exists')),
    fc.tuple(strVal, fc.constantFrom('in', 'out', 'both') as fc.Arbitrary<'in' | 'out' | 'both'>, fc.integer({ min: 1, max: 5 }), fc.option(strVal, { nil: undefined })).map(([t, d, h, r]) => related(t, d, h, r)),
  );
  const tree = fc.letrec<{ f: Filter }>((rec) => ({
    f: fc.oneof(
      { depthSize: 'small', maxDepth: 3 },
      leaf,
      fc.array(rec('f'), { minLength: 2, maxLength: 3 }).map((a) => and(...a)),
      fc.array(rec('f'), { minLength: 2, maxLength: 3 }).map((a) => or(...a)),
      rec('f').map((a) => not(a)),
    ),
  })).f;

  it('parse(print(f)) gives back f', () => {
    fc.assert(
      fc.property(tree, (f) => {
        const t = print(f);
        const back = parse(t);
        expect(back.ok, `${t}`).toBe(true);
        if (back.ok) expect(back.filter, t).toEqual(f);
      }),
      { numRuns: 400 },
    );
  });

  it('print(parse(x)) is stable for hand-written text', () => {
    for (const q of ['a b', 'a OR b c', '(a OR b) c', 'NOT (a b) OR c', 'region:us-east-1,us-west-2 not:"x y"', 'cost>=10 cost<=20', 'tag:"Cost Center"=42']) {
      const once = print(ok(q));
      expect(print(ok(once))).toBe(once);
    }
  });
});
