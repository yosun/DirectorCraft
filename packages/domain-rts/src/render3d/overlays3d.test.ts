import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { themeTokens } from '../render/themeFixture';
import { createTestWorld } from '../render/testWorld';
import { entityKey, type EngineEvent } from '../sim/state';
import { makePose } from './camera3d';
import { createHeightHolder, type Frame3d, type Layer3dContext } from './frame';
import { Interpolator } from '../render/interp';
import { createOverlayLayer, poseOf, setOverlaySource, type OverlayLayer } from './overlays3d';
import {
  Batch,
  DECAL_LIFT,
  EffectPool,
  FxKind,
  MAX_EFFECTS,
  ProjectileTracker,
  barPlan,
  barQuad,
  billboard,
  dashedRibbon,
  discFan,
  hash01,
  hpClass,
  overlayPalette,
  pingAge,
  pingRadius,
  projectileClass,
  rectFill,
  rectOutline,
  ringRibbon,
  ringSegments,
  segmentRibbon,
  softDiscPixels,
  srgbToLinear,
  type BarPlan,
} from './overlays3d-geom';
import { orderColourSlot, orderPoint } from './overlays3d-orders';

/** A slope rising to the east and a bump: enough relief to see whether a decal follows the ground. */
const hill = (x: number, z: number): number => 0.35 * x + 0.8 * Math.exp(-((x - 10) ** 2 + (z - 6) ** 2) / 6);

describe('batch bookkeeping', () => {
  it('counts vertices and indices, resets, and refuses a push that does not fit', () => {
    const b = new Batch(8, 12);
    expect(b.room(4, 6)).toBe(true);
    b.tint([0.1, 0.2, 0.3]);
    const p = b.v(1, 2, 3, 0.5, 0.25, 0.75);
    b.v(2, 2, 3, 0.5);
    b.v(2, 3, 3, 0.5);
    b.tri(p, p + 1, p + 2);
    expect(b.vCount).toBe(3);
    expect(b.iCount).toBe(3);
    expect([...b.pos.slice(0, 3)]).toEqual([1, 2, 3]);
    expect(b.col[3]).toBeCloseTo(0.5);
    expect(b.col[0]).toBeCloseTo(0.1);
    expect(b.uv[0]).toBeCloseTo(0.25);
    expect(b.room(6, 3)).toBe(false);
    expect(b.dropped).toBe(1);
    b.reset();
    expect(b.vCount).toBe(0);
    expect(b.iCount).toBe(0);
    expect(b.dropped).toBe(0);
  });

  it('a full batch drops whole shapes, never half of one', () => {
    const b = new Batch(30);
    let drawn = 0;
    for (let i = 0; i < 10; i++) if (ringRibbon(b, () => 0, 5, 5, 1, 1, 0.1, 1)) drawn++;
    expect(drawn).toBeLessThan(10);
    expect(b.vCount % 2).toBe(0);
    for (let i = 0; i < b.iCount; i++) expect(b.idx[i]).toBeLessThan(b.vCount);
    expect(b.dropped).toBeGreaterThan(0);
  });
});

describe('decals follow the terrain', () => {
  it('every vertex of a ring sits on the ground height under it, plus the lift', () => {
    const b = new Batch(2000);
    expect(ringRibbon(b, hill, 10, 6, 1.5, 1.5, 0.12, 1)).toBe(true);
    const segs = ringSegments(1.5);
    expect(b.vCount).toBe((segs + 1) * 2);
    expect(b.iCount).toBe(segs * 6);
    for (let i = 0; i < b.vCount; i++) {
      const x = b.pos[i * 3] as number;
      const y = b.pos[i * 3 + 1] as number;
      const z = b.pos[i * 3 + 2] as number;
      expect(y).toBeCloseTo(hill(x, z) + DECAL_LIFT, 4);
    }
  });

  it('a ring is the right size and closes on itself', () => {
    const b = new Batch(2000);
    ringRibbon(b, () => 0, 4, 7, 1, 2, 0.2, 1);
    const n = b.vCount;
    // first and last pair are the same points
    for (let k = 0; k < 6; k++) expect(b.pos[k]).toBeCloseTo(b.pos[(n - 2) * 3 + k] as number, 4);
    for (let i = 0; i < n; i += 2) {
      const dx = (b.pos[i * 3] as number) - 4;
      const dz = (b.pos[i * 3 + 2] as number) - 7;
      expect(Math.hypot(dx, dz / 2)).toBeGreaterThan(1.0);
      expect(Math.hypot(dx, dz / 2)).toBeLessThan(1.2);
    }
  });

  it('larger rings get more segments, within bounds', () => {
    expect(ringSegments(0.3)).toBe(20);
    expect(ringSegments(1.5)).toBeGreaterThan(ringSegments(0.5) - 1);
    expect(ringSegments(100)).toBe(72);
  });

  it('a long strip is subdivided so it bends with a hill', () => {
    const b = new Batch(2000);
    segmentRibbon(b, hill, 6, 6, 14, 6, 0.1, 1, 1, DECAL_LIFT, 0.5);
    expect(b.vCount).toBe((16 + 1) * 2);
    for (let i = 0; i < b.vCount; i++) expect(b.pos[i * 3 + 1]).toBeCloseTo(hill(b.pos[i * 3] as number, b.pos[i * 3 + 2] as number) + DECAL_LIFT, 4);
  });

  it('alpha runs along a strip from the first to the last value', () => {
    const b = new Batch(100);
    segmentRibbon(b, () => 0, 0, 0, 2, 0, 0.1, 0, 1, 0, 0.5);
    expect(b.col[3]).toBe(0);
    expect(b.col[(b.vCount - 1) * 4 + 3]).toBe(1);
  });

  it('a flat strip ignores the ground', () => {
    const b = new Batch(100);
    segmentRibbon(b, hill, 0, 0, 3, 0, 0.1, 1, 1, 7, 0.5, 0, true);
    for (let i = 0; i < b.vCount; i++) expect(b.pos[i * 3 + 1]).toBe(7);
  });

  it('a dashed line has gaps', () => {
    const b = new Batch(2000);
    dashedRibbon(b, () => 0, 0, 0, 3, 0, 0.1, 1, 0.3, 0.2);
    const xs: number[] = [];
    for (let i = 0; i < b.vCount; i += 2) xs.push(b.pos[i * 3] as number);
    let gaps = 0;
    for (let i = 2; i < xs.length; i += 2) if ((xs[i] as number) - (xs[i - 1] as number) > 0.15) gaps++;
    expect(gaps).toBeGreaterThanOrEqual(4);
  });

  it('an outline closes its corners and a fill covers its rectangle', () => {
    const b = new Batch(5000);
    expect(rectOutline(b, () => 0, 2, 3, 5, 6, 0.1, 1)).toBe(true);
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < b.vCount; i++) {
      minX = Math.min(minX, b.pos[i * 3] as number);
      maxX = Math.max(maxX, b.pos[i * 3] as number);
    }
    expect(minX).toBeCloseTo(2 - 0.05, 4);
    expect(maxX).toBeCloseTo(5 + 0.05, 4);
    const f = new Batch(100);
    rectFill(f, hill, 4, 4, 6, 7, 0.4, 3);
    expect(f.vCount).toBe(16);
    expect(f.iCount).toBe(3 * 3 * 6);
    for (let i = 0; i < f.vCount; i++) expect(f.pos[i * 3 + 1]).toBeCloseTo(hill(f.pos[i * 3] as number, f.pos[i * 3 + 2] as number) + DECAL_LIFT, 4);
  });

  it('a soft disc is brightest in the middle, centre of the texture is opaque', () => {
    const f = new Batch(100);
    discFan(f, () => 0, 0, 0, 1, 1, 0.8, 0, 0, 12);
    expect(f.col[3]).toBeCloseTo(0.8);
    expect(f.col[7]).toBe(0);
    const px = softDiscPixels(32);
    const at = (x: number, y: number): number => px[(y * 32 + x) * 4 + 3] as number;
    expect(at(16, 16)).toBe(255);
    expect(at(0, 0)).toBe(0);
    expect(at(16, 2)).toBeLessThan(at(16, 10));
    expect(at(16, 10)).toBeLessThanOrEqual(255);
  });

  it('billboards and bars span the vectors they are given', () => {
    const b = new Batch(100);
    billboard(b, 5, 2, 5, 0.5, 0.25, 1, 0, 0, 0, 1, 0, 1, true);
    expect(b.pos[0]).toBeCloseTo(4.5);
    expect(b.pos[1]).toBeCloseTo(1.75);
    expect(b.pos[3 * 2]).toBeCloseTo(5.5);
    expect(b.pos[3 * 2 + 1]).toBeCloseTo(2.25);
    expect(b.uv[0]).toBe(0);
    const bars = new Batch(100);
    barQuad(bars, 1, 2, 3, -1, 1, 0, 0.2, 1, 0, 0, 0, 1, 0, 1);
    expect(bars.uv[0]).toBe(0.5);
    expect([...bars.pos.slice(0, 3)]).toEqual([0, 2, 3]);
    expect(bars.pos[3 * 2 + 1]).toBeCloseTo(2.2);
  });
});

describe('colour', () => {
  it('converts sRGB to linear', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(255)).toBeCloseTo(1, 5);
    expect(srgbToLinear(128)).toBeCloseTo(0.2158, 3);
  });

  it('the palette derives from the theme tokens and changes with them', () => {
    const a = overlayPalette(themeTokens('skeleton-crew'));
    const b = overlayPalette(themeTokens('neutral'));
    expect(a.key).not.toBe(b.key);
    expect(a.own).not.toEqual(a.enemy);
    for (const c of [a.own, a.ally, a.enemy, a.neutral, a.ok, a.bad, a.team[0], a.team[3], a.projectile[2]]) for (const v of c) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThanOrEqual(1);
  });
});

describe('pings', () => {
  it('live for 900 ms and grow, unless motion is reduced', () => {
    expect(pingAge(1000, 1000)).toBe(0);
    expect(pingAge(1450, 1000)).toBeCloseTo(0.5);
    expect(pingAge(1900, 1000)).toBe(1);
    expect(pingRadius('move', 0.5, false)).toBeGreaterThan(pingRadius('move', 0, false));
    expect(pingRadius('move', 0.1, true)).toBe(pingRadius('move', 0.9, true));
    expect(pingRadius('alert', 0.5, false)).toBeGreaterThan(pingRadius('move', 0.5, false));
  });
});

describe('effect pool', () => {
  const col = [1, 0.5, 0.25] as const;
  it('adds, ages and expires effects, keeping the order of the rest', () => {
    const p = new EffectPool();
    p.add(FxKind.Pulse, 1, 1, 1, col, 0);
    p.add(FxKind.Hit, 2, 2, 1, col, 100);
    p.add(FxKind.Puff, 3, 3, 1, col, 200);
    expect(p.count).toBe(3);
    expect(p.age(0, 350)).toBeCloseTo(0.5);
    p.expire(500); // pulse (700 ms) alive, hit (380 ms) born 100 -> gone at 480
    expect(p.count).toBe(2);
    expect([p.x[0], p.x[1]]).toEqual([1, 3]);
    expect(p.rgb[3]).toBeCloseTo(1);
    expect(p.rgb[5]).toBeCloseTo(0.25);
    p.expire(10000);
    expect(p.count).toBe(0);
  });

  it('a full pool drops the oldest, not the newest', () => {
    const p = new EffectPool();
    for (let i = 0; i < MAX_EFFECTS + 5; i++) p.add(FxKind.Pulse, i, 0, 1, col, i);
    expect(p.count).toBe(MAX_EFFECTS);
    expect(p.x[0]).toBe(5);
    expect(p.x[MAX_EFFECTS - 1]).toBe(MAX_EFFECTS + 4);
  });

  it('spark directions are stable', () => {
    expect(hash01(5, 2)).toBe(hash01(5, 2));
    expect(hash01(5, 2)).not.toBe(hash01(5, 3));
    expect(hash01(1, 1)).toBeGreaterThanOrEqual(0);
    expect(hash01(1, 1)).toBeLessThanOrEqual(1);
  });
});

describe('projectile tracker', () => {
  const run = (t: ProjectileTracker, seen: number[], gone: (id: number) => boolean): Array<[number, number]> => {
    const hits: Array<[number, number]> = [];
    t.begin();
    for (const id of seen) t.see(id, id * 2, id * 3, 0, 1);
    t.end(gone, (x, y) => hits.push([x, y]));
    return hits;
  };

  it('reports an impact at the last target when the shot is gone from the engine', () => {
    const t = new ProjectileTracker();
    expect(run(t, [1, 2], () => false)).toEqual([]);
    expect(t.size).toBe(2);
    expect(run(t, [2], () => true)).toEqual([[2, 3]]);
    expect(t.size).toBe(1);
  });

  it('a shot that only left the picture (fog) is no impact', () => {
    const t = new ProjectileTracker();
    run(t, [7], () => false);
    expect(run(t, [], () => false)).toEqual([]);
    expect(t.size).toBe(0);
  });

  it('reuses slots and survives more shots than it can track', () => {
    const t = new ProjectileTracker();
    for (let round = 0; round < 5; round++) {
      run(t, Array.from({ length: 300 }, (_, i) => i + 1 + round * 1000), () => true);
    }
    expect(t.size).toBeLessThanOrEqual(256);
  });

  it('colour classes are stable and in range', () => {
    expect(projectileClass('pierce')).toBe(projectileClass('pierce'));
    for (const d of ['pierce', 'edge', 'fire', 'magic', '']) expect(projectileClass(d)).toBeLessThan(4);
  });
});

describe('bars', () => {
  const base = { kind: 'unit', hp: 100, maxHp: 100, shield: 0, maxShield: 0, energy: 0, maxEnergy: 0, construction: null, node: null };
  const plan = (e: Record<string, unknown>, sel = false, hov = false): BarPlan => barPlan({ ...base, ...e } as never, sel, hov, { hp: 0, shield: 0, energy: 0, build: 0, node: 0 });

  it('a full-health stranger has no bar, a hurt one, a selected one and a hovered one do', () => {
    expect(plan({}).hp).toBe(-1);
    expect(plan({ hp: 40 }).hp).toBeCloseTo(0.4);
    expect(plan({}, true).hp).toBe(1);
    expect(plan({}, false, true).hp).toBe(1);
  });

  it('shows shield always with the health bar, energy only when selected', () => {
    const e = { hp: 50, maxShield: 20, shield: 10, maxEnergy: 100, energy: 25 };
    expect(plan(e).shield).toBeCloseTo(0.5);
    expect(plan(e).energy).toBe(-1);
    expect(plan(e, true).energy).toBeCloseTo(0.25);
  });

  it('a building under construction shows progress only; corpses, shots and unselected nodes show nothing', () => {
    const p = plan({ kind: 'building', construction: { progress: 250, total: 1000, builders: [] }, hp: 10 }, true);
    expect(p.build).toBeCloseTo(0.25);
    expect(p.hp).toBe(-1);
    expect(plan({ kind: 'corpse' as never, hp: 1 }).hp).toBe(-1);
    expect(plan({ kind: 'projectile' as never, hp: 1 }, true).hp).toBe(-1);
    const node = { kind: 'resource' as const, maxHp: 0, hp: 0, node: { resource: 'gold', amount: 300, max: 1000 } };
    expect(plan(node).node).toBe(-1);
    expect(plan(node, true).node).toBeCloseTo(0.3);
  });

  it('health colour classes use the 2D thresholds', () => {
    expect([hpClass(1), hpClass(0.61), hpClass(0.6), hpClass(0.31), hpClass(0.3), hpClass(0)]).toEqual([0, 0, 1, 1, 2, 2]);
  });
});

describe('order targets', () => {
  const entities = { 5: { x: 7000, y: 8000 } } as never;
  const out = { x: 0, y: 0 };
  it('maps positions and entity targets to tiles and ignores orders without a place', () => {
    expect(orderPoint({ type: 'move', x: 1500, y: 2500 } as never, { entities }, out)).toBe(true);
    expect(out).toEqual({ x: 1.5, y: 2.5 });
    expect(orderPoint({ type: 'attack', target: 5 } as never, { entities }, out)).toBe(true);
    expect(out).toEqual({ x: 7, y: 8 });
    expect(orderPoint({ type: 'attack', target: 9 } as never, { entities }, out)).toBe(false);
    expect(orderPoint({ type: 'stop' } as never, { entities }, out)).toBe(false);
    expect(orderColourSlot('attack')).toBe('bad');
    expect(orderColourSlot('move')).toBe('ok');
  });
});

// ---------------------------------------------------------------------------------------------------- the layer

function rig(opts: { reduced?: boolean; height?: (x: number, z: number) => number } = {}) {
  const world = createTestWorld({ size: { w: 800, h: 600 } });
  const events: Array<(e: EngineEvent) => void> = [];
  let unsubscribed = 0;
  const engine = {
    ...world.view,
    state: world.view.state,
    subscribeEvents(l: (e: EngineEvent) => void) {
      events.push(l);
      return () => void unsubscribed++;
    },
  } as typeof world.view;
  const scene = new THREE.Scene();
  const height = createHeightHolder();
  if (opts.height) height.install(opts.height);
  const interp = new Interpolator();
  const tk = themeTokens('skeleton-crew');
  const ctx: Layer3dContext = { engine, scene, tokens: () => tk, reduced: () => opts.reduced ?? false, createCanvas: world.canvases.create, height, interp };
  const layer = createOverlayLayer(ctx) as OverlayLayer;
  const camera = new THREE.PerspectiveCamera(32, 800 / 600, 0.1, 500);
  const frame = (ui: Partial<Frame3d['ui']> = {}, extra: { now?: number; pings?: unknown } = {}): Frame3d => {
    const cam = { x: 12, y: 12, zoom: 1 };
    const pose = makePose(cam, { w: 800, h: 600 }, 0);
    camera.position.set(pose.cx, pose.cy, pose.cz);
    camera.lookAt(pose.tx, pose.ty, pose.tz);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    interp.update(engine.state());
    return { now: extra.now ?? 1000, alpha: 1, tick: engine.state().tick, ui: { selection: [], hover: null, ...ui }, camera: cam, viewport: { w: 800, h: 600 }, threeCamera: camera, dt: 0.016, ...(extra.pings ? { pings: extra.pings } : {}) } as Frame3d;
  };
  return { world, layer, scene, events, frame, unsubscribed: () => unsubscribed, camera };
}

describe('overlay layer', () => {
  it('adds one group to the scene and removes it, and the event listener, on dispose', () => {
    const r = rig();
    expect(r.scene.children.length).toBe(1);
    expect(r.events.length).toBe(1);
    r.layer.update(r.frame());
    r.layer.dispose();
    expect(r.scene.children.length).toBe(0);
    expect(r.unsubscribed()).toBe(1);
  });

  it('draws nothing for an idle map and a ring plus a health bar for a hurt selected unit', () => {
    const r = rig();
    const u = r.world.spawnUnit('serf', 0, 12, 12);
    r.layer.update(r.frame());
    expect(r.layer.stats.decalVerts + r.layer.stats.fxVerts + r.layer.stats.hudVerts).toBe(0);
    r.layer.update(r.frame({ selection: [entityKey(u)] }));
    expect(r.layer.stats.decalVerts).toBeGreaterThan(40);
    expect(r.layer.stats.hudVerts).toBe(8); // a back and a fill quad
    u.hp = Math.floor(u.maxHp / 2);
    r.layer.update(r.frame({ hover: entityKey(u) }));
    expect(r.layer.stats.hudVerts).toBe(8);
    expect(r.layer.stats.dropped).toBe(0);
    r.layer.dispose();
  });

  it('a full-health unit nobody selected gets no bar, a hurt one does', () => {
    const r = rig();
    const u = r.world.spawnUnit('serf', 0, 12, 12);
    r.layer.update(r.frame());
    expect(r.layer.stats.hudVerts).toBe(0);
    u.hp = 1;
    r.layer.update(r.frame());
    expect(r.layer.stats.hudVerts).toBe(8);
    r.layer.dispose();
  });

  it('rings of selected things on a hill stay on the hill', () => {
    const r = rig({ height: hill });
    const u = r.world.spawnUnit('serf', 0, 12, 12);
    r.layer.update(r.frame({ selection: [entityKey(u)] }));
    const geom = (r.scene.children[0] as THREE.Group).children[0] as THREE.Mesh;
    const pos = geom.geometry.getAttribute('position') as THREE.BufferAttribute;
    const used = r.layer.stats.decalVerts;
    expect(used).toBeGreaterThan(0);
    for (let i = 0; i < used; i++) expect(pos.getY(i)).toBeCloseTo(hill(pos.getX(i), pos.getZ(i)) + DECAL_LIFT, 1);
    r.layer.dispose();
  });

  it('shows a building outline for a selected building, and a rally flag with a line', () => {
    const r = rig();
    const b = r.world.spawnBuilding('crown-hall', 0, 10, 10);
    r.layer.update(r.frame({ selection: [entityKey(b)] }));
    const outline = r.layer.stats.decalVerts;
    expect(outline).toBeGreaterThan(40);
    b.rally = { x: 14000, y: 13000, target: 0 };
    r.layer.update(r.frame({ selection: [entityKey(b)] }));
    expect(r.layer.stats.decalVerts).toBeGreaterThan(outline);
    expect(r.layer.stats.fxVerts).toBeGreaterThan(0);
    r.layer.dispose();
  });

  it('draws pings from the frame, fading out, still when motion is reduced', () => {
    for (const reduced of [false, true]) {
      const r = rig({ reduced });
      r.layer.update(r.frame({}, { now: 1100, pings: [{ x: 12, y: 12, kind: 'move', born: 1000 }] }));
      expect(r.layer.stats.decalVerts).toBeGreaterThan(40);
      r.layer.update(r.frame({}, { now: 2200, pings: [{ x: 12, y: 12, kind: 'move', born: 1000 }] }));
      expect(r.layer.stats.decalVerts).toBe(0);
      r.layer.dispose();
    }
  });

  it('keeps its own pings from engine alerts when the frame has none', () => {
    const r = rig();
    r.layer.update(r.frame());
    r.events[0]!({ type: 'alert', tick: 1, owner: 0, alert: 'attack', x: 12000, y: 12000 } as EngineEvent);
    r.layer.update(r.frame({}, { now: 1100 }));
    expect(r.layer.stats.decalVerts).toBeGreaterThan(40);
    r.layer.dispose();
  });

  it('an effect from an event lives its life and goes; motion reduced drops the sparks', () => {
    const counts: number[] = [];
    for (const reduced of [false, true]) {
      const r = rig({ reduced });
      const b = r.world.spawnBuilding('crown-hall', 0, 10, 10);
      r.layer.update(r.frame());
      r.events[0]!({ type: 'complete', tick: 2, id: b.id, defId: b.defId, owner: 0 } as EngineEvent);
      r.layer.update(r.frame({}, { now: 1200 }));
      expect(r.layer.stats.effects).toBe(1);
      counts.push(r.layer.stats.fxVerts);
      r.layer.update(r.frame({}, { now: 2500 }));
      expect(r.layer.stats.effects).toBe(0);
      r.layer.dispose();
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(0);
  });

  it('smoke where a corpse spawns in sight, not in the fog', () => {
    const r = rig();
    r.world.spawnUnit('serf', 0, 12, 12);
    r.world.view.step(1);
    r.layer.update(r.frame());
    r.events[0]!({ type: 'spawn', tick: 3, id: 99, kind: 'corpse', defId: 'serf', owner: -1, x: 12500, y: 12500 } as EngineEvent);
    r.layer.update(r.frame({}, { now: 1100 }));
    expect(r.layer.stats.effects).toBe(1);
    expect(r.layer.stats.fxVerts).toBeGreaterThan(0);
    r.events[0]!({ type: 'spawn', tick: 4, id: 100, kind: 'corpse', defId: 'serf', owner: -1, x: 50500, y: 50500 } as EngineEvent);
    r.layer.update(r.frame({}, { now: 1100 }));
    expect(r.layer.stats.effects).toBe(1);
    r.layer.dispose();
  });

  it('the armed tile highlight and the placement ghost draw on the ground, ghost red when the preview says so', () => {
    const r = rig();
    r.layer.update(r.frame({ armed: { pick: 'unit' }, cursor: { x: 400, y: 300 } }));
    expect(r.layer.stats.decalVerts).toBeGreaterThan(20);
    const def = r.world.view.ruleset.buildings.find((b) => b.placeOn === 'open-ground') ?? r.world.view.ruleset.buildings[0]!;
    const archetypeId = `${r.world.view.ruleset.id}/${def.id}`;
    r.layer.update(r.frame({ placement: { archetypeId, point: { x: 400, y: 300 }, preview: { valid: true } } }));
    const ok = r.layer.stats.decalVerts;
    expect(ok).toBeGreaterThan(40);
    const ghost = (r.scene.children[0] as THREE.Group).children[3] as THREE.Mesh;
    expect(ghost.visible).toBe(true);
    const colours = ((r.scene.children[0] as THREE.Group).children[0] as THREE.Mesh).geometry.getAttribute('color') as THREE.BufferAttribute;
    const first = [colours.getX(0), colours.getY(0), colours.getZ(0)];
    r.layer.update(r.frame({ placement: { archetypeId, point: { x: 400, y: 300 }, preview: { valid: false, reason: 'no' } } }));
    const second = [colours.getX(0), colours.getY(0), colours.getZ(0)];
    expect(second).not.toEqual(first);
    r.layer.update(r.frame());
    expect(ghost.visible).toBe(false);
    r.layer.dispose();
  });

  it('setOverlaySource ignores other layers and gives bars the real body height', () => {
    setOverlaySource({ update() {}, dispose() {} }, null);
    const r = rig();
    const u = r.world.spawnUnit('serf', 0, 12, 12);
    u.hp = 1;
    const key = entityKey(u);
    r.layer.update(r.frame());
    const top = (): number => {
      const hud = ((r.scene.children[0] as THREE.Group).children[2] as THREE.Mesh).geometry.getAttribute('position') as THREE.BufferAttribute;
      let m = -Infinity;
      for (let i = 0; i < r.layer.stats.hudVerts; i++) m = Math.max(m, hud.getY(i));
      return m;
    };
    const guess = top();
    setOverlaySource(r.layer, { pickables: () => [{ key, kind: 'unit', wx: 12, wy: 12, lift: 0, w: 1, h: 3, fw: 0, fh: 0 }] });
    r.layer.update(r.frame());
    expect(top()).toBeGreaterThan(guess + 1);
    r.layer.dispose();
  });

  it('poseOf reads the pose back from the camera', () => {
    const r = rig();
    const f = r.frame();
    const p = poseOf(f);
    const q = makePose(f.camera, f.viewport, 0);
    expect(p.dist).toBeCloseTo(q.dist, 3);
    expect(p.ty).toBeCloseTo(0, 3);
    expect(p.focal).toBeCloseTo(q.focal, 3);
    r.layer.dispose();
  });
});
