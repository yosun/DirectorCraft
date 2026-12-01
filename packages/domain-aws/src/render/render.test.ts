import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { ID } from '../ids';
import { registerAws } from '../index';
import { createEngine, makeContract, place } from './engine';
import { fitCamera, project, unprojectAt } from './iso';
import { ART_KEYS, awsArt } from './svgArt';
import { buildScene } from './scene';
import { screenToTile } from './map';

const mk = () => createCore({ registrations: [registerAws()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });

describe('iso projection', () => {
  it('unproject(project(t)) returns the tile, at ground and on the VPC plateau', () => {
    const cam = fitCamera(1100, 560);
    for (const [x, y, z] of [[3.2, 4.1, 0], [9.5, 3.5, 10], [18.5, 6.5, 0]] as const) {
      const p = project(cam, x, y, z);
      const t = unprojectAt(cam, p.x, p.y, z);
      expect(t.x).toBeCloseTo(x, 6);
      expect(t.y).toBeCloseTo(y, 6);
    }
    const p = project(cam, 9.5, 3.5, 10);
    expect(screenToTile(cam, p.x, p.y).x).toBeCloseTo(9.5, 6);
  });
});

describe('renderer contract (headless, no DOM)', () => {
  const core = mk();
  const view = core.view();
  const eng = createEngine(() => 0);
  eng.cam = fitCamera(1100, 560);
  const c = makeContract(eng);
  const scene = buildScene(view);
  const at = (id: string) => place(eng, scene.byId.get(id)!, Number.POSITIVE_INFINITY);

  it('draws bodies for the facilities and units, but not for subnets or zones', () => {
    const ids = scene.drawables.map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining([ID.unit1, ID.unit2, ID.asg, ID.alb, ID.rds, ID.alias, ID.targetGroup, ID.listener, ID.launchTemplate, ID.region]));
    expect(ids).not.toContain(ID.subnetAPrivate);
  });
  it('edges are copied from the typed edges in state, none invented', () => {
    const typed = new Set(view.edges().map((e) => e.id));
    expect(scene.edges.length).toBeGreaterThan(5);
    expect(scene.edges.every((e) => typed.has(e.id))).toBe(true);
  });
  it('hitTest picks the body under the point and null on open ground', () => {
    const u = at(ID.unit1);
    expect(c.hitTest({ x: u.anchor.x, y: u.anchor.y - 20 }, view)).toBe(ID.unit1);
    expect(c.hitTest({ x: 5, y: 5 }, view)).toBeNull();
  });
  it('entitiesInRect box-selects exactly the two original EC2 units', () => {
    const a = at(ID.unit1);
    const b = at(ID.unit2);
    const rect = { x: Math.min(a.anchor.x, b.anchor.x) - 40, y: Math.min(a.anchor.y, b.anchor.y) - 38, w: Math.abs(a.anchor.x - b.anchor.x) + 80, h: Math.abs(a.anchor.y - b.anchor.y) + 44 };
    expect(c.entitiesInRect(rect, view).sort()).toEqual([ID.unit1, ID.unit2]);
  });
  it('pick returns tile coordinates and the entity under the point', () => {
    const u = at(ID.unit2);
    expect(c.pick('tile', { x: u.anchor.x, y: u.anchor.y - 20 }, view)).toMatchObject({ type: 'tile', entityId: ID.unit2 });
    expect(c.pick('tile', { x: -500, y: -500 }, view)).toBeNull();
  });
});

describe('artwork and licence guard', () => {
  it('every archetype art key resolves to local data URIs (no CDN)', () => {
    expect(ART_KEYS.length).toBeGreaterThanOrEqual(13);
    for (const k of ART_KEYS) {
      const a = awsArt[k]!;
      for (const ref of [a.world, a.portrait, a.inspector]) expect(ref.startsWith('data:image/svg+xml')).toBe(true);
      expect(decodeURIComponent(a.inspector)).not.toMatch(/href=|url\(|@import/);
    }
  });
  it('the inspector art names the parent service for resources that share a badge', () => {
    expect(decodeURIComponent(awsArt['listener']!.inspector)).toContain('Elastic Load Balancing');
    expect(decodeURIComponent(awsArt['launch-template']!.inspector)).toContain('Amazon EC2');
  });
  it('no AWS icon file is bundled (assets/official holds only its README until terms allow it)', () => {
    const dir = fileURLToPath(new URL('../../assets/official/', import.meta.url));
    expect(readdirSync(dir).filter((f) => /\.(svg|png|jpg|webp)$/i.test(f))).toEqual([]);
  });
});
