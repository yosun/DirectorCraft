import { z } from 'zod';
import type {
  Edge,
  EntityArchetypeRegistration,
  EntityInstanceRegistration,
  RelationshipRegistration,
  StateView,
} from '@directorcraft/core';
import { ARCH, FLEET_MAX, ID, UNIT_WEIGHT, edgeId } from './ids';
import { art } from './art';
import { SUBNET_RECTS, unitSlot } from './layout';


export const archetypes: readonly EntityArchetypeRegistration[] = [
  { id: ARCH.region, name: 'Region', keywords: ['region', 'account'], art: art('region') },
  { id: ARCH.vpc, name: 'VPC', keywords: ['vpc', 'network'], art: art('vpc') },
  { id: ARCH.zone, name: 'Availability Zone', keywords: ['az', 'zone'], art: art('availability-zone') },
  { id: ARCH.subnet, name: 'Subnet', keywords: ['subnet'], art: art('subnet') },
  { id: ARCH.alias, name: 'Route 53 Alias', keywords: ['route 53', 'dns', 'alias'], art: art('route53') },
  { id: ARCH.alb, name: 'Application Load Balancer', keywords: ['alb', 'gate', 'load balancer', 'elb'], art: art('alb') },
  { id: ARCH.listener, name: 'ALB Listener', keywords: ['listener', 'elb'], art: art('listener') },
  { id: ARCH.targetGroup, name: 'Target Group', keywords: ['target group', 'elb'], art: art('target-group') },
  { id: ARCH.unit, name: 'EC2 Instance', keywords: ['ec2', 'instance', 'unit', 'compute'], art: art('ec2') },
  { id: ARCH.asg, name: 'Auto Scaling Group', keywords: ['asg', 'barracks', 'auto scaling', 'fleet'], art: art('asg') },
  { id: ARCH.launchTemplate, name: 'Launch Template', keywords: ['launch template', 'blueprint', 'ec2'], art: art('launch-template') },
  // Global edge service. Seen only through a deployment manifest (deployment.ts); creation is not offered.
  { id: ARCH.distribution, name: 'CloudFront Distribution', keywords: ['cloudfront', 'cdn', 'distribution', 'static site', 'edge cache'], art: art('cloudfront') },
  // The S3 bucket and RDS instance archetypes (creation) are added in s3.ts and rds.ts with their placement contracts.
];

/**
 * Parent service of resources that share a badge (inspector metadata). e.g. listener, target group and ALB all wear the
 * Elastic Load Balancing badge; launch template and instance wear the EC2 badge.
 */
const P = (service: string, resourceType: string, parentService: string, x?: number, y?: number, extra: Record<string, unknown> = {}) => ({
  service,
  resourceType,
  parentService,
  ...(x !== undefined && y !== undefined ? { x, y } : {}),
  ...extra,
});

const unitProps = (subnet: string, k: number, az: string, launchedBy = 'seed') => ({
  ...P('Amazon EC2', 'Instance', 'Amazon EC2', unitSlot(subnet, k).x, unitSlot(subnet, k).y, { weight: UNIT_WEIGHT, az, subnet, launchTemplate: ID.launchTemplate, launchedBy }),
});

export const entities: readonly EntityInstanceRegistration[] = [
  { id: ID.region, archetype: ARCH.region, label: 'us-east-1', props: P('AWS Region', 'Region', 'AWS Cloud', 18.5, 0.6, { rect: { x: 15, y: 1, w: 7, h: 10 } }) },
  { id: ID.vpc, archetype: ARCH.vpc, label: 'Main VPC', props: P('Amazon VPC', 'VPC', 'Amazon VPC', 8, 1, { rect: { x: 2, y: 1, w: 12, h: 10 }, cidr: '10.0.0.0/16' }) },
  { id: ID.zoneA, archetype: ARCH.zone, label: 'AZ a', props: P('AWS Region', 'Availability Zone', 'AWS Cloud', undefined, undefined, { rect: { x: 2, y: 1, w: 12, h: 5 } }) },
  { id: ID.zoneB, archetype: ARCH.zone, label: 'AZ b', props: P('AWS Region', 'Availability Zone', 'AWS Cloud', undefined, undefined, { rect: { x: 2, y: 6, w: 12, h: 5 } }) },
  { id: ID.subnetAPublic, archetype: ARCH.subnet, label: 'Public subnet a', props: P('Amazon VPC', 'Subnet', 'Amazon VPC', undefined, undefined, { rect: SUBNET_RECTS[ID.subnetAPublic], tier: 'public', cidr: '10.0.0.0/24' }) },
  { id: ID.subnetAPrivate, archetype: ARCH.subnet, label: 'Private subnet a', props: P('Amazon VPC', 'Subnet', 'Amazon VPC', undefined, undefined, { rect: SUBNET_RECTS[ID.subnetAPrivate], tier: 'private', cidr: '10.0.10.0/24' }) },
  { id: ID.subnetBPublic, archetype: ARCH.subnet, label: 'Public subnet b', props: P('Amazon VPC', 'Subnet', 'Amazon VPC', undefined, undefined, { rect: SUBNET_RECTS[ID.subnetBPublic], tier: 'public', cidr: '10.0.1.0/24' }) },
  { id: ID.subnetBPrivate, archetype: ARCH.subnet, label: 'Private subnet b', props: P('Amazon VPC', 'Subnet', 'Amazon VPC', undefined, undefined, { rect: SUBNET_RECTS[ID.subnetBPrivate], tier: 'private', cidr: '10.0.11.0/24' }) },
  { id: ID.alias, archetype: ARCH.alias, label: 'www.example.test', props: P('Amazon Route 53', 'Alias record', 'Amazon Route 53', 1, 6) },
  { id: ID.alb, archetype: ARCH.alb, label: 'Gate (ALB)', props: P('Elastic Load Balancing', 'Application Load Balancer', 'Elastic Load Balancing', 4, 6) },
  { id: ID.listener, archetype: ARCH.listener, label: 'Listener :443', props: P('Elastic Load Balancing', 'Listener', 'Elastic Load Balancing', 5.2, 3.5, { port: 443, protocol: 'HTTPS' }) },
  { id: ID.targetGroup, archetype: ARCH.targetGroup, label: 'Target group', props: P('Elastic Load Balancing', 'Target group', 'Elastic Load Balancing', 6.3, 6, { protocol: 'HTTP', port: 8080 }) },
  { id: ID.unit1, archetype: ARCH.unit, label: 'EC2 unit 1', props: unitProps(ID.subnetAPrivate, 0, 'a') },
  { id: ID.unit2, archetype: ARCH.unit, label: 'EC2 unit 2', props: unitProps(ID.subnetBPrivate, 0, 'b') },
  { id: ID.rds, archetype: ARCH.rds, label: 'Storehouse (RDS)', props: P('Amazon RDS', 'DB instance', 'Amazon RDS', 12.5, 8.5, { engine: 'postgres', subnet: ID.subnetBPrivate }) },
  { id: ID.asg, archetype: ARCH.asg, label: 'Barracks (Auto Scaling)', props: P('Amazon EC2 Auto Scaling', 'Auto Scaling group', 'Amazon EC2', 12, 3.5, { min: 1, max: FLEET_MAX, unitWeight: UNIT_WEIGHT }) },
  { id: ID.launchTemplate, archetype: ARCH.launchTemplate, label: 'Unit blueprint (launch template)', props: P('Amazon EC2', 'Launch template', 'Amazon EC2', 12, 2, { instanceType: 't3.micro' }) },
];

// ------------------------------------------------------------------ relationships: first-class typed edges
export const e = (type: string, from: string, to: string): Edge => ({ id: edgeId(type, from, to), type, from, to });

const memberCount = (view: StateView, excludeId: string) => view.edges({ type: 'member-of', to: ID.asg }).filter((x) => x.id !== excludeId).length;

export const relationships: readonly RelationshipRegistration[] = [
  {
    type: 'in',
    label: 'is in',
    from: [ARCH.vpc, ARCH.bucket],
    to: [ARCH.region],
    validate: (edge, view) => {
      const dup = view.edges({ type: 'in', from: edge.from }).filter((x) => x.id !== edge.id);
      return dup.length ? 'a resource is in exactly one region' : true;
    },
    seed: [e('in', ID.vpc, ID.region)],
  },
  {
    type: 'part-of',
    label: 'is part of',
    from: [ARCH.subnet, ARCH.zone],
    to: [ARCH.vpc],
    seed: [ID.subnetAPublic, ID.subnetAPrivate, ID.subnetBPublic, ID.subnetBPrivate, ID.zoneA, ID.zoneB].map((s) => e('part-of', s, ID.vpc)),
  },
  {
    type: 'in-zone',
    label: 'lies in zone',
    from: [ARCH.subnet],
    to: [ARCH.zone],
    seed: [e('in-zone', ID.subnetAPublic, ID.zoneA), e('in-zone', ID.subnetAPrivate, ID.zoneA), e('in-zone', ID.subnetBPublic, ID.zoneB), e('in-zone', ID.subnetBPrivate, ID.zoneB)],
  },
  {
    type: 'placed-in',
    label: 'is placed in',
    // An S3 bucket has no subnet edge (R-j): ARCH.bucket is deliberately not a legal source.
    from: [ARCH.alb, ARCH.unit, ARCH.rds],
    to: [ARCH.subnet],
    validate: (edge, view) => {
      const sub = view.entity(edge.to);
      const src = view.entity(edge.from);
      if (src?.archetype !== ARCH.alb && sub?.props['tier'] !== 'private') return `${src?.archetype} belongs in a private subnet`;
      return true;
    },
    seed: [
      e('placed-in', ID.alb, ID.subnetAPublic),
      e('placed-in', ID.alb, ID.subnetBPublic),
      e('placed-in', ID.unit1, ID.subnetAPrivate),
      e('placed-in', ID.unit2, ID.subnetBPrivate),
      e('placed-in', ID.rds, ID.subnetBPrivate),
    ],
  },
  {
    type: 'alias-of',
    label: 'DNS alias of',
    from: [ARCH.alias],
    to: [ARCH.alb],
    validate: (edge, view) => (view.edges({ type: 'alias-of', from: edge.from }).some((x) => x.id !== edge.id) ? 'an alias points at exactly one load balancer' : true),
    seed: [e('alias-of', ID.alias, ID.alb)],
  },
  { type: 'has-listener', label: 'has listener', from: [ARCH.alb], to: [ARCH.listener], seed: [e('has-listener', ID.alb, ID.listener)] },
  {
    type: 'forwards-to',
    label: 'listener forwards to',
    from: [ARCH.listener],
    to: [ARCH.targetGroup],
    validate: (edge, view) => (view.edges({ type: 'forwards-to', from: edge.from }).some((x) => x.id !== edge.id) ? 'a listener has one default target group' : true),
    seed: [e('forwards-to', ID.listener, ID.targetGroup)],
  },
  {
    type: 'member-of',
    label: 'is in service in',
    from: [ARCH.unit],
    to: [ARCH.asg],
    validate: (edge, view) => (memberCount(view, edge.id) * UNIT_WEIGHT + UNIT_WEIGHT > FLEET_MAX ? `fleet maximum is ${FLEET_MAX} (unit weight ${UNIT_WEIGHT})` : true),
    seed: [e('member-of', ID.unit1, ID.asg), e('member-of', ID.unit2, ID.asg)],
  },
  {
    type: 'routes-to',
    label: 'routes traffic to',
    from: [ARCH.targetGroup],
    to: [ARCH.unit],
    // Routing uses fleet membership: only an in-service member can be a routing target.
    validate: (edge, view) => (view.edges({ type: 'member-of', from: edge.to, to: ID.asg }).length ? true : `${edge.to} is not in service in the fleet`),
    seed: [e('routes-to', ID.targetGroup, ID.unit1), e('routes-to', ID.targetGroup, ID.unit2)],
  },
  {
    type: 'queries',
    label: 'queries',
    from: [ARCH.unit],
    to: [ARCH.rds],
    seed: [e('queries', ID.unit1, ID.rds), e('queries', ID.unit2, ID.rds)],
  },
  { type: 'launched-from', label: 'launched from blueprint', from: [ARCH.asg], to: [ARCH.launchTemplate], seed: [e('launched-from', ID.asg, ID.launchTemplate)] },
  // A distribution serves content from an origin bucket. Derived from a deployment manifest reference, never drawn by hand.
  { type: 'serves', label: 'serves content from', from: [ARCH.distribution], to: [ARCH.bucket] },
];
