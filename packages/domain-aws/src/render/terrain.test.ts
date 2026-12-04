import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { registerAws } from '../index';
import { INTERNET_EDGE, SHORE, VPC_FOOTPRINT, WORLD } from '../layout';
import { RESOURCE_TYPES } from '../ontology';
import { acceptanceView } from './AcceptanceScene';
import { assetFor } from './assets';
import { bodyMetrics } from './art';
import { LEGACY_BOUNDS, MAX_X, MAX_Y, MIN_X, MIN_Y, fitCamera, isoBoundsOf } from './iso';
import { buildScene } from './scene';
import { buildWorld, containerRectFor, clampInto, inRect, isContainerType } from './world';

const legacyView = () => createCore({ registrations: [registerAws()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() }).view();

describe('terrain is drawn from the container entities', () => {
  it('the seeded single region is the island it always was, with its VPC, subnets and shore', () => {
    const w = buildWorld(legacyView());
    expect(w.islands).toHaveLength(1);
    // the region carries its island (the 22 x 12 map minus the west strip); the strip is the west edge for global services
    expect(w.islands[0]!.rect).toEqual({ x0: 2, y0: 0, x1: WORLD.x + WORLD.w, y1: WORLD.y + WORLD.h });
    expect(w.strip!.rect).toEqual({ x0: INTERNET_EDGE.x, y0: INTERNET_EDGE.y, x1: INTERNET_EDGE.x + INTERNET_EDGE.w, y1: INTERNET_EDGE.y + INTERNET_EDGE.h });
    expect(w.islands[0]!.shore).toEqual({ x0: SHORE.x, y0: SHORE.y, x1: SHORE.x + SHORE.w, y1: SHORE.y + SHORE.h });
    expect(w.vpcs).toHaveLength(1);
    expect(w.vpcs[0]!.rect).toEqual({ x0: VPC_FOOTPRINT.x, y0: VPC_FOOTPRINT.y, x1: VPC_FOOTPRINT.x + VPC_FOOTPRINT.w, y1: VPC_FOOTPRINT.y + VPC_FOOTPRINT.h });
    expect(w.vpcs[0]!.subnets).toHaveLength(4);
    expect(w.vpcs[0]!.azs).toHaveLength(2);
    expect(w.bounds).toEqual(LEGACY_BOUNDS);
    expect(w.heightAt(8, 6)).toBeGreaterThan(0);
    expect(w.heightAt(18, 6)).toBe(0);
  });

  it('bounds of the single region give exactly the frame the camera always had', () => {
    const iso = isoBoundsOf(buildWorld(legacyView()).bounds);
    expect([iso.minX, iso.maxX, iso.minY, iso.maxY]).toEqual([MIN_X, MAX_X, MIN_Y, MAX_Y]);
    expect(fitCamera(1000, 600, LEGACY_BOUNDS).scale).toBeCloseTo(fitCamera(1000, 600).scale, 10);
  });

  it('a second region is a second island to the east; the global strip stands outside every island', () => {
    const view = acceptanceView();
    const w = buildWorld(view);
    expect(w.islands.map((i) => i.name)).toEqual(['us-east-1', 'us-west-2']);
    const [east, west] = w.islands as [(typeof w.islands)[0], (typeof w.islands)[0]];
    expect(west.rect.x0).toBeGreaterThan(east.rect.x1);
    expect(w.strip).not.toBeNull();
    for (const i of w.islands) expect(w.strip!.rect.x1 <= i.rect.x0 || w.strip!.rect.x0 >= i.rect.x1).toBe(true);
    // bounds cover every island and the strip
    for (const r of [east.rect, west.rect, w.strip!.rect]) expect(w.bounds.x0 <= r.x0 && w.bounds.x1 >= r.x1 && w.bounds.y0 <= r.y0 && w.bounds.y1 >= r.y1).toBe(true);
    expect(w.vpcs).toHaveLength(2);
    expect(east.vpcs).toHaveLength(1);
    expect(west.vpcs).toHaveLength(1);
  });

  it('no false containment: S3 and Lambda stand on the shore outside every VPC, global services on the strip, instances in a subnet', () => {
    const view = acceptanceView();
    const w = buildWorld(view);
    const scene = buildScene(view);
    const at = (id: string) => scene.byId.get(id)!.tile;
    for (const id of ['bucket', 'fn', 'queue', 'ddb', 'wbucket', 'wfn']) {
      const t = at(id);
      expect(w.vpcs.some((v) => inRect(v.rect, t.x, t.y)), `${id} is not in a VPC`).toBe(false);
      expect(w.islands.some((i) => inRect(i.shore, t.x, t.y)), `${id} is on a shore`).toBe(true);
    }
    for (const id of ['www', 'cdn', 'fn-role']) expect(inRect(w.strip!.rect, at(id).x, at(id).y), `${id} is on the global strip`).toBe(true);
    for (const id of ['i1', 'i2', 'wi1', 'wi2']) expect(w.subnets.some((s) => inRect(s.rect, at(id).x, at(id).y)), `${id} is in a subnet`).toBe(true);
  });

  it('containers are terrain, not bodies', () => {
    const scene = buildScene(acceptanceView());
    expect(scene.drawables.every((d) => !isContainerType(d.cfnType))).toBe(true);
    expect(scene.drawables.length).toBeGreaterThan(20);
  });

  it('a body is arranged inside its own container: subnet bodies stay in their subnet, shore bodies on the shore', () => {
    const view = acceptanceView();
    const w = buildWorld(view);
    const scene = buildScene(view);
    const i1 = scene.byId.get('i1')!;
    const sub = containerRectFor(w, i1.tile, i1.spec.scope);
    expect(sub).toEqual(w.subnets.find((s) => inRect(s.rect, i1.tile.x, i1.tile.y))!.rect);
    const far = clampInto(sub, { x: -50, y: 99 });
    expect(inRect(sub, far.x, far.y)).toBe(true);
    const fn = scene.byId.get('fn')!;
    const shore = containerRectFor(w, fn.tile, fn.spec.scope);
    expect(shore).toEqual(w.islands[0]!.shore);
  });
});

describe('assetFor: the ontology and the registry decide how a type is drawn', () => {
  it('covers every ontology type, with a registry row or an explicit placeholder', () => {
    for (const t of RESOURCE_TYPES) {
      const a = assetFor(t.cfnType);
      expect(a.cfnType).toBe(t.cfnType);
      expect(['sprite', 'boundary', 'plate']).toContain(a.rep);
      expect(a.container).toBe(isContainerType(t.cfnType));
      if (a.placeholder) expect(a.rep).toBe('plate');
      else expect(a.assetId).toBe(t.assetId);
      expect(a.short.length).toBeGreaterThan(0);
      expect(bodyMetrics(a).box.r).toBeGreaterThan(bodyMetrics(a).box.l);
    }
  });
  it('a type nobody has art for is a neutral plate carrying its service short name', () => {
    const a = assetFor('AWS::Foo::Thing');
    expect(a).toMatchObject({ rep: 'plate', placeholder: true, assetId: null });
    expect(a.short).toBe('Foo');
  });
  it('the Auto Scaling group and the target group are boundaries; the listener and launch template are plates', () => {
    expect(assetFor('AWS::AutoScaling::AutoScalingGroup').rep).toBe('boundary');
    expect(assetFor('AWS::ElasticLoadBalancingV2::TargetGroup').rep).toBe('boundary');
    expect(assetFor('AWS::ElasticLoadBalancingV2::Listener').rep).toBe('plate');
    expect(assetFor('AWS::EC2::LaunchTemplate').rep).toBe('plate');
    expect(assetFor('AWS::EC2::Instance').rep).toBe('sprite');
  });
});

describe('source hygiene', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const sources = readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
  it('no fictional vocabulary in the renderer', () => {
    for (const f of sources) expect(readFileSync(dir + f, 'utf8'), f).not.toMatch(/barracks|storehouse|blueprint|warcraft|starcraft|\bcastle\b|turret|portcullis/i);
  });
  it('only sprites.ts reaches the artwork folder', () => {
    for (const f of sources) {
      if (f === 'sprites.ts') continue;
      expect(readFileSync(dir + f, 'utf8'), f).not.toMatch(/assets\/sprites\/|h2014-/);
    }
  });
});

describe('asset pack', () => {
  it('default production has industrial sprites and excludes both reference packs', async () => {
    vi.resetModules();
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_AWS_ART', '');
    try {
      const pack = await import('./pack');
      const sprites = await import('./sprites');
      expect(pack.HISTORICAL_BUILD).toBe(false);
      expect(pack.assetPack.get()).toBe('industrial');
      pack.assetPack.set('historical');
      expect(pack.assetPack.get()).toBe('industrial');
      pack.assetPack.set('classic-study');
      expect(pack.assetPack.get()).toBe('industrial');
      expect(sprites.spriteFileCount('historical')).toBe(0);
      expect(sprites.spriteFileCount('classic-study')).toBe(0);
      expect(sprites.spriteUrl('ec2:instance')).toContain('/industrial/ec2-instance.png');
      const { assetFor } = await import('./assets');
      expect(assetFor('AWS::EC2::Instance').rep).toBe('sprite');
      expect(assetFor('AWS::EC2::SecurityGroup').rep).toBe('sprite');
      pack.assetPack.set('original');
      expect(sprites.spriteUrl('ec2:instance')).toBeUndefined();
      expect(assetFor('AWS::EC2::SecurityGroup').rep).toBe('plate');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
  // The 2014-derived sprites are not published (assets/LICENSE-NOTE.md); a checkout without them skips this check.
  const historicalPngs = (() => {
    const d = fileURLToPath(new URL('../../assets/sprites', import.meta.url));
    return existsSync(d) && readdirSync(d).some((f) => f.endsWith('.png'));
  })();
  it.skipIf(!historicalPngs)('dev and e2e draw the historical pack, and it can be switched off', async () => {
    const pack = await import('./pack');
    const sprites = await import('./sprites');
    expect(pack.assetPack.get()).toBe('historical');
    expect(sprites.spriteFileCount('historical')).toBeGreaterThan(10);
    const { assetFor } = await import('./assets');
    expect(assetFor('AWS::EC2::SecurityGroup').rep).toBe('plate');
    pack.assetPack.set('classic-study');
    expect(sprites.activeSpriteOf('ec2:instance')?.file).toBe('ec2-instance.png');
    expect(assetFor('AWS::EC2::SecurityGroup').rep).toBe('sprite');
    expect(assetFor('AWS::ElasticLoadBalancingV2::Listener').rep).toBe('plate');
    expect(sprites.activeSpriteOf('elb:listener')?.file).toBe('elb-listener.png');
    pack.assetPack.set('industrial');
    expect(sprites.spriteUrl('elb:listener')).toContain('/industrial/elb-listener.png');
    expect(assetFor('AWS::EC2::LaunchTemplate').rep).toBe('plate');
    pack.assetPack.set('original');
    expect(sprites.activeSpriteOf('ec2:instance')).toBeUndefined();
    pack.assetPack.set('historical');
    expect(sprites.activeSpriteOf('ec2:instance')?.file).toMatch(/^h2014-/);
  });
});
