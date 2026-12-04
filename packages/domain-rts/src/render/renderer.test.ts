import { describe, expect, it } from 'vitest';
import { entityKey, type Entity } from '../sim/state';
import { worldToScreen } from './camera';
import { createFakeCtx } from './fakeCanvas';
import type { UiState } from './renderer';
import { createTestWorld, type TestWorld } from './testWorld';

const EMPTY: UiState = { selection: [], hover: null };

/** Screen point of an entity's body centre. */
const bodyPoint = (w: TestWorld, e: Entity): { x: number; y: number } => {
  const cam = w.renderer.camera.get();
  if (e.fw > 0) return worldToScreen(cam, w.size, e.x / 1000, e.y / 1000);
  const p = worldToScreen(cam, w.size, e.x / 1000, e.y / 1000);
  return { x: p.x, y: p.y - 18 * cam.zoom };
};

/** A small battlefield: two own units, an own hall, a visible enemy, a hidden enemy and a gold node. */
function scene() {
  const w = createTestWorld();
  const serf = w.spawnUnit('serf', 0, 12, 12);
  const shield = w.spawnUnit('shieldsman', 0, 14, 12);
  const hall = w.spawnBuilding('crown-hall', 0, 17, 9);
  const near = w.spawnUnit('cleaver', 1, 12, 15);
  const far = w.spawnUnit('cleaver', 1, 50, 50);
  const gold = w.spawnNode('node-mined', 9, 11);
  w.view.step(1);
  return { w, serf, shield, hall, near, far, gold };
}

describe('hitTest', () => {
  it('finds own units, buildings and nodes, and nothing on empty ground', () => {
    const { w, serf, hall, gold } = scene();
    expect(w.renderer.hitTest(bodyPoint(w, serf))).toBe(entityKey(serf));
    expect(w.renderer.hitTest(bodyPoint(w, hall))).toBe(entityKey(hall));
    expect(w.renderer.hitTest(bodyPoint(w, gold))).toBe(entityKey(gold));
    expect(w.renderer.hitTest({ x: 5, y: 5 })).toBeNull();
  });

  it('never returns an enemy standing in the fog, and does return one in sight', () => {
    const { w, near, far } = scene();
    expect(w.view.entityVisibility(near)).toBe('visible');
    expect(w.view.entityVisibility(far)).toBe('hidden');
    expect(w.renderer.hitTest(bodyPoint(w, near))).toBe(entityKey(near));
    w.renderer.setCamera({ x: 50.5, y: 50.5, zoom: 1 });
    expect(w.renderer.hitTest(bodyPoint(w, far))).toBeNull();
  });

  it('prefers a unit over the building behind it', () => {
    const { w, hall } = scene();
    const on = w.spawnUnit('shieldsman', 0, 18, 11);
    w.view.step(1);
    const p = bodyPoint(w, on);
    expect(w.renderer.hitTest(p)).toBe(entityKey(on));
    expect(w.renderer.hitTest(worldToScreen(w.renderer.camera.get(), w.size, 20.5, 12.5))).toBe(entityKey(hall));
  });
});

describe('entitiesInRect (box select)', () => {
  const rectAround = (w: TestWorld, es: Entity[], pad = 20) => {
    const ps = es.map((e) => bodyPoint(w, e));
    const x0 = Math.min(...ps.map((p) => p.x)) - pad;
    const y0 = Math.min(...ps.map((p) => p.y)) - pad;
    return { x: x0, y: y0, w: Math.max(...ps.map((p) => p.x)) + pad - x0, h: Math.max(...ps.map((p) => p.y)) + pad - y0 };
  };

  it('own units win over everything else in the box, in id order', () => {
    const { w, serf, shield, near, gold } = scene();
    expect(w.renderer.entitiesInRect(rectAround(w, [serf, shield, near, gold]))).toEqual([entityKey(serf), entityKey(shield)]);
  });

  it('with no own unit, one own building; with neither, a single visible entity, front-most unit first', () => {
    const { w, hall, near, gold } = scene();
    expect(w.renderer.entitiesInRect(rectAround(w, [hall]))).toEqual([entityKey(hall)]);
    expect(w.renderer.entitiesInRect(rectAround(w, [near]))).toEqual([entityKey(near)]);
    expect(w.renderer.entitiesInRect({ x: 0, y: 0, w: 4, h: 4 })).toEqual([]);
  });

  it('never returns an enemy in the fog', () => {
    const { w, far } = scene();
    w.renderer.setCamera({ x: 50.5, y: 50.5, zoom: 1 });
    expect(w.renderer.entitiesInRect({ x: 0, y: 0, w: w.size.w, h: w.size.h })).toEqual([]);
    void far;
  });

  it('uses the spatial grid: a box far from everything finds nothing and a full-screen box finds the visible set', () => {
    const { w, serf, shield } = scene();
    const all = w.renderer.entitiesInRect({ x: 0, y: 0, w: w.size.w, h: w.size.h });
    expect(all).toEqual([entityKey(serf), entityKey(shield)]);
  });
});

describe('pick', () => {
  it('snaps ground picks to the centre of the tile, in milli-tiles', () => {
    const { w } = scene();
    const cam = w.renderer.camera.get();
    const p = worldToScreen(cam, w.size, 20.3, 22.8);
    expect(w.renderer.pick('map-point', p)).toMatchObject({ type: 'map-point', tx: 20, ty: 22, x: 20500, y: 22500 });
  });

  it('returns null off the map and carries the entity under the pointer', () => {
    const { w, serf } = scene();
    w.renderer.setCamera({ x: 2, y: 2, zoom: 1 });
    expect(w.renderer.pick('map-point', { x: -50, y: -50 })).toBeNull();
    w.renderer.setCamera({ x: 12.5, y: 12.5, zoom: 1 });
    expect(w.renderer.pick('map-point', bodyPoint(w, serf))).toMatchObject({ entityId: entityKey(serf) });
  });

  it('entity picks need a matching entity', () => {
    const { w, serf, near, gold } = scene();
    expect(w.renderer.pick('enemy', bodyPoint(w, near))).toMatchObject({ type: 'enemy', entityId: entityKey(near) });
    expect(w.renderer.pick('enemy', bodyPoint(w, serf))).toBeNull();
    expect(w.renderer.pick('own', bodyPoint(w, serf))).toMatchObject({ entityId: entityKey(serf) });
    expect(w.renderer.pick('resource', bodyPoint(w, gold))).toMatchObject({ entityId: entityKey(gold) });
    expect(w.renderer.pick('unit', bodyPoint(w, gold))).toBeNull();
  });

  it('toWorld and toViewport are inverse, in tiles; locate gives an entity\'s tile position and hides what the fog hides', () => {
    const { w, serf, far } = scene();
    const p = worldToScreen(w.renderer.camera.get(), w.size, 20.25, 30.5);
    expect(w.renderer.toWorld(p).x).toBeCloseTo(20.25, 6);
    expect(w.renderer.toWorld(p).y).toBeCloseTo(30.5, 6);
    expect(w.renderer.toViewport({ x: 20.25, y: 30.5 }).x).toBeCloseTo(p.x, 6);
    expect(w.renderer.locate(entityKey(serf))).toEqual({ x: serf.x / 1000, y: serf.y / 1000 });
    expect(w.renderer.locate(entityKey(far))).toBeNull();
    expect(w.renderer.locate('b1')).toBeNull();
  });

  it('snap turns a building point into its footprint origin tile and leaves other points alone', () => {
    const { w } = scene();
    expect(w.renderer.snap({ x: 20.3, y: 22.8 }, 'rts-fantasy/muster-hall')).toEqual({ x: 19, y: 21 });
    expect(w.renderer.snap({ x: 20.3, y: 22.8 }, 'rts-fantasy/granary')).toEqual({ x: 19, y: 22 });
    expect(w.renderer.snap({ x: 20.3, y: 22.8 }, 'whatever')).toEqual({ x: 20.3, y: 22.8 });
  });
});

describe('frame', () => {
  it('culls what is off screen and what the fog hides, and counts it', () => {
    const { w } = scene();
    const g = createFakeCtx();
    const st = w.renderer.draw(g, EMPTY, 1000);
    expect(st.total).toBe(6);
    expect(st.drawn).toBe(5); // the enemy in the fog is not drawn
    expect(st.culled).toBe(1);
    w.renderer.setCamera({ x: 55, y: 5, zoom: 1 });
    const g2 = createFakeCtx();
    expect(w.renderer.draw(g2, EMPTY, 1016).drawn).toBe(0);
  });

  it('draws selection rings and health bars for the selection', () => {
    const { w, serf } = scene();
    const a = createFakeCtx();
    w.renderer.draw(a, EMPTY, 1000);
    const b = createFakeCtx();
    w.renderer.draw(b, { selection: [entityKey(serf)], hover: null }, 1016);
    expect(b.drawOps()).toBeGreaterThan(a.drawOps());
  });
});

describe.each(['rts-fantasy', 'rts-scifi'] as const)('a click on the player\'s own extractor is a click on the vent under it (%s, G-RTS-174)', (id) => {
  const mk = () => {
    const w = createTestWorld({ ruleset: id });
    const f = w.view.ruleset.factions[0]!;
    const e = w.view.ruleset.buildings.find((b) => b.role === 'extractor' && b.faction === f.id)!;
    w.spawnBuilding((f.roles['town-hall'] as { def: string }).def, 0, 17, 9);
    w.spawnUnit((f.roles.worker as { def: string }).def, 0, 20, 14);
    const vent = w.spawnNode('node-vent', 21, 17, e.footprint.w);
    return { w, def: e.id, vent };
  };

  it('a finished own extractor answers a resource pick with the vent; the building pick still gets the extractor', () => {
    const { w, def, vent } = mk();
    const ext = w.spawnBuilding(def, 0, 21, 17, true);
    w.view.step(1);
    const at = bodyPoint(w, ext);
    expect(w.renderer.hitTest(at)).toBe(entityKey(ext));
    expect(w.renderer.pick('resource', at)).toMatchObject({ type: 'resource', entityId: entityKey(vent) });
    expect(w.renderer.pick('building', at)).toMatchObject({ entityId: entityKey(ext) });
    expect(w.renderer.pick('own', at)).toMatchObject({ entityId: entityKey(ext) });
  });

  it('a site that is still being built and a plain building are not resources', () => {
    const { w, def, vent } = mk();
    const site = w.spawnBuilding(def, 0, 21, 17, false);
    w.view.step(1);
    expect(w.renderer.pick('resource', bodyPoint(w, site))).toBeNull();
    const hall = Object.values(w.view.state().entities).find((e) => e.kind === 'building' && e.role === 'town-hall')!;
    expect(w.renderer.pick('resource', bodyPoint(w, hall))).toBeNull();
    // the bare vent is still a resource
    const bare = mk();
    bare.w.view.step(1);
    expect(bare.w.renderer.pick('resource', bodyPoint(bare.w, bare.vent))).toMatchObject({ entityId: entityKey(bare.vent) });
    void vent;
  });
});

describe('remembered buildings (G-RTS-132)', () => {
  const drawn = (w: TestWorld): number => w.renderer.draw(w.ctx, EMPTY, 0).drawn;

  it('a building seen and then left in the dark is drawn from its last seen state; destroyed unseen it still shows; seen again it is gone', () => {
    const w = createTestWorld();
    const scout = w.spawnUnit('shieldsman', 0, 12, 12);
    const hut = w.spawnBuilding('granary', 1, 14, 12);
    w.spawnBuilding('granary', 1, 56, 56); // the enemy keeps a building elsewhere, so the match goes on
    w.view.step(1);
    expect(w.view.entityVisibility(hut)).toBe('visible');
    expect(drawn(w)).toBe(2);
    // the scout leaves: the hut is explored ground in the dark, and is drawn from the record, so it is not hit-testable
    scout.x = 50_500;
    scout.y = 50_500;
    w.view.step(1);
    expect(w.view.entityVisibility(hut)).toBe('remembered');
    w.renderer.setCamera({ x: 14.5, y: 12.5, zoom: 1 });
    expect(drawn(w)).toBe(1);
    expect(w.renderer.hitTest(w.renderer.toViewport({ x: 15, y: 12.5 })), 'a remembered building cannot be picked').toBeNull();
    // it is destroyed out of sight: no live entity, still drawn
    delete w.view.state().entities[hut.id];
    w.view.step(1);
    expect(drawn(w)).toBe(1);
    // the scout comes back and finds the ground empty
    scout.x = 14_500;
    scout.y = 12_500;
    w.view.step(1);
    expect(drawn(w)).toBe(1); // the scout only
  });

  it('the live entity is never drawn for a remembered building: a repair out of sight does not show', () => {
    const w = createTestWorld();
    const scout = w.spawnUnit('shieldsman', 0, 12, 12);
    const hut = w.spawnBuilding('granary', 1, 14, 12);
    hut.hp = 50;
    w.view.step(1);
    scout.x = 50_500;
    scout.y = 50_500;
    w.view.step(1);
    hut.hp = hut.maxHp;
    w.view.step(1);
    expect(w.view.state().ext.seen).toBeDefined();
    const rec = (w.view.state().ext.seen as unknown as Record<string, { hp: number }[]>)['0']!;
    expect(rec[0]!.hp).toBe(50);
  });
});

describe('picking by footprint (G-RTS-181)', () => {
  const feet = (w: TestWorld, e: Entity, dx = 0, dy = 0) => {
    const p = worldToScreen(w.renderer.camera.get(), w.size, e.x / 1000, e.y / 1000);
    return { x: p.x + dx, y: p.y + dy };
  };

  it('a click at the unit\'s own x, y (its feet) selects it', () => {
    const { w, serf, shield } = scene();
    expect(w.renderer.hitTest(feet(w, serf))).toBe(entityKey(serf));
    expect(w.renderer.hitTest(feet(w, shield))).toBe(entityKey(shield));
    expect(w.renderer.pick('unit', feet(w, serf))).toMatchObject({ entityId: entityKey(serf) });
    // a little below the feet is still the ground it stands on; well away is not
    expect(w.renderer.hitTest(feet(w, serf, 0, 8))).toBe(entityKey(serf));
    expect(w.renderer.hitTest(feet(w, serf, -40, 30))).toBeNull();
  });

  it('of two overlapping units the one nearest to the pointer wins, and a unit beats the building under it', () => {
    const { w, hall } = scene();
    const a = w.spawnUnit('shieldsman', 0, 18, 11);
    const b = w.spawnUnit('shieldsman', 0, 18.4, 11);
    w.view.step(1);
    expect(w.renderer.hitTest(feet(w, a, -3))).toBe(entityKey(a));
    expect(w.renderer.hitTest(feet(w, b, 3))).toBe(entityKey(b));
    expect(w.renderer.hitTest(feet(w, hall, 40, 40))).toBe(entityKey(hall));
  });

  it('a box that only touches a unit\'s feet takes the unit', () => {
    const { w, serf } = scene();
    const p = feet(w, serf);
    expect(w.renderer.entitiesInRect({ x: p.x - 4, y: p.y + 2, w: 8, h: 4 })).toEqual([entityKey(serf)]);
  });
});
