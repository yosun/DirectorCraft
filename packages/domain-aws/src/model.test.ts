import { describe, expect, it } from 'vitest';
import { ARCH, FLEET_MAX, ID, KIND, ORIGINAL_UNITS, SRC, UNIT_WEIGHT } from './ids';
import { mkAws } from './testkit';
import { relationships } from './model';

const types = (core: ReturnType<typeof mkAws>['core'], type: string) => core.view().edges({ type }).map((e) => `${e.from}>${e.to}`).sort();

describe('two-zone VPC seed as typed edges (T-142, T-143, T-023)', () => {
  const { core } = mkAws();
  it('Route 53 alias -> ALB -> listener -> target group -> EC2 instances -> RDS database', () => {
    expect(types(core, 'alias-of')).toEqual([`${ID.alias}>${ID.alb}`]);
    expect(types(core, 'has-listener')).toEqual([`${ID.alb}>${ID.listener}`]);
    expect(types(core, 'forwards-to')).toEqual([`${ID.listener}>${ID.targetGroup}`]);
    expect(types(core, 'routes-to')).toEqual([`${ID.targetGroup}>${ID.unit1}`, `${ID.targetGroup}>${ID.unit2}`]);
    expect(types(core, 'queries')).toEqual([`${ID.unit1}>${ID.rds}`, `${ID.unit2}>${ID.rds}`]);
  });
  it('the Auto Scaling group has fleet membership edges and a launch template', () => {
    expect(types(core, 'member-of')).toEqual([`${ID.unit1}>${ID.asg}`, `${ID.unit2}>${ID.asg}`]);
    expect(types(core, 'launched-from')).toEqual([`${ID.asg}>${ID.launchTemplate}`]);
    expect(core.registry.archetypes.get('aws/asg')!.keywords).toContain('auto scaling');
  });
  it('two zones, each with a public and a private subnet; instances sit in private subnets in different zones', () => {
    expect(core.view().entities({ archetype: ARCH.zone }).length).toBe(2);
    expect(core.view().entities({ archetype: ARCH.subnet }).length).toBe(4);
    expect(types(core, 'in-zone').length).toBe(4);
    expect(core.view().edges({ type: 'placed-in', from: ID.unit1 })[0]!.to).toBe(ID.subnetAPrivate);
    expect(core.view().edges({ type: 'placed-in', from: ID.unit2 })[0]!.to).toBe(ID.subnetBPrivate);
  });
  it('original instances have stable ids; instance weight 1, fleet maximum 4', () => {
    expect(ORIGINAL_UNITS).toEqual([ID.unit1, ID.unit2]);
    expect(UNIT_WEIGHT).toBe(1);
    expect(FLEET_MAX).toBe(4);
    expect(core.view().entity(ID.unit1)?.props['weight']).toBe(1);
  });
  it('resources sharing a badge identify the parent service in inspector metadata', () => {
    for (const id of [ID.alb, ID.listener, ID.targetGroup]) expect(core.view().entity(id)?.props['parentService']).toBe('Elastic Load Balancing');
    expect(core.view().entity(ID.launchTemplate)?.props['parentService']).toBe('Amazon EC2');
    expect(core.view().entity(ID.asg)?.props['parentService']).toBe('Amazon EC2');
    expect(core.view().entity(ID.asg)?.props['service']).toBe('Amazon EC2 Auto Scaling');
  });
  it('every archetype has art {world, portrait, inspector}', () => {
    for (const a of core.registry.archetypes.values()) expect(Object.keys(a.art).sort()).toEqual(['inspector', 'portrait', 'world']);
  });
});

describe('relationship validation (INV-005)', () => {
  const rel = (t: string) => relationships.find((r) => r.type === t)!;
  const { core } = mkAws();
  const v = core.view();
  const edge = (type: string, from: string, to: string) => ({ id: `${type}:${from}>${to}`, type, from, to });

  it('routing targets must be fleet members; a fifth unit cannot join the fleet', () => {
    expect(rel('routes-to').validate!(edge('routes-to', ID.targetGroup, ID.rds), v)).toMatch(/not in service/);
    expect(rel('routes-to').validate!(edge('routes-to', ID.targetGroup, ID.unit1), v)).toBe(true);
  });
  it('an alias has one load balancer; a listener has one target group', () => {
    expect(rel('alias-of').validate!(edge('alias-of', ID.alias, 'other-alb'), v)).toMatch(/exactly one/);
    expect(rel('forwards-to').validate!(edge('forwards-to', ID.listener, 'other-tg'), v)).toMatch(/one default/);
  });
  it('units and databases belong in private subnets; a bucket can never be placed in a subnet', () => {
    expect(rel('placed-in').validate!(edge('placed-in', ID.unit1, ID.subnetAPublic), v)).toMatch(/private subnet/);
    expect(rel('placed-in').validate!(edge('placed-in', ID.alb, ID.subnetAPublic), v)).toBe(true);
    expect(rel('placed-in').from).not.toContain(ARCH.bucket);
    expect(rel('in').from).toContain(ARCH.bucket);
  });
  it('a non-fleet entity cannot be a member, and a unit cannot be a listener target (endpoint archetypes)', () => {
    expect(rel('member-of').from).toEqual([ARCH.unit, 'AWS::EC2::Instance']);
    expect(rel('forwards-to').to).toEqual([ARCH.targetGroup, 'AWS::ElasticLoadBalancingV2::TargetGroup']);
  });
  it('malformed membership payloads are invalid, not applied', () => {
    const { core: c } = mkAws();
    const before = c.probe.hash();
    expect(c.ingest({ source: SRC.membership, eventId: 'bad', seq: 1, kind: KIND.membership, payload: { members: 'nope' } }).status).toBe('invalid');
    expect(c.probe.hash()).toBe(before);
  });
});
