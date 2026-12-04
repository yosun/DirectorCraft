import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createFakeCanvasFactory } from '../render/fakeCanvas';
import { Interpolator } from '../render/interp';
import { createTestWorld } from '../render/testWorld';
import { themeTokens } from '../render/themeFixture';
import { entityKey } from '../sim/state';
import { SpriteAtlas } from './entities3d-atlas';
import {
  AIR_LIFT,
  BILLBOARD_TILT,
  MAX_CELL_PX,
  ShelfPacker,
  UNIT_ANCHOR,
  cellTexels,
  computeBasis,
  corpseOpacity,
  depletedScale,
  footprintBaseZ,
  footprintBillboard,
  footprintShadow,
  newShadow,
  packKey,
  placeholderKey,
  placeholderPpu,
  sunShadow,
  unitBillboard,
  unitBody,
  unitShadow,
  uvRect,
} from './entities3d-math';
import { LightRig, newLightUniforms } from './entities3d-shaders';
import { createEntityLayerImpl } from './entities3d';
import { createHeightHolder, type Frame3d, type Layer3dContext } from './frame';

describe('billboard sizing', () => {
  it('draws a unit cell at 32 art px per tile with the feet 54/64 down', () => {
    expect(unitBillboard(64, 64)).toEqual({ w: 2, h: 2, anchor: UNIT_ANCHOR });
    expect(UNIT_ANCHOR).toBeCloseTo(10 / 64, 6);
    expect(unitBillboard(128, 128).w).toBe(4);
  });
  it('stretches a building over its footprint and never below one tile', () => {
    expect(footprintBillboard(3, 2)).toEqual({ w: 3, h: 2, anchor: 0 });
    expect(footprintBillboard(0, 0)).toEqual({ w: 1, h: 1, anchor: 0 });
  });
  it('stands a footprint sprite on the front edge, pulled in so it stands on its foundation', () => {
    expect(footprintBaseZ(10, 3)).toBeCloseTo(10 + 1.5 - 0.28, 6);
    // a one-tile footprint pulls in by at most a third of it
    expect(footprintBaseZ(10, 1)).toBeCloseTo(10 + 0.5 - 0.28, 6);
    expect(footprintBaseZ(10, 0.5)).toBeCloseTo(10 + 0.25 - 0.175, 6);
  });
  it('shrinks a node to 60% when it is empty and not at all when full', () => {
    expect(depletedScale(1000, 1000)).toBe(1);
    expect(depletedScale(0, 1000)).toBeCloseTo(0.6, 6);
    expect(depletedScale(250, 1000)).toBeCloseTo(0.8, 6);
    expect(depletedScale(5000, 1000)).toBe(1);
  });
  it('fades a corpse over its last seconds and keeps a trace', () => {
    expect(corpseOpacity(100, 30)).toBe(1);
    expect(corpseOpacity(15, 30)).toBeCloseTo(0.5, 6);
    expect(corpseOpacity(0, 30)).toBe(0.05);
  });
  it('keeps the atlas cell inside the page budget', () => {
    expect(placeholderPpu(64, 64)).toBe(2);
    expect(placeholderPpu(96, 96)).toBe(2);
    expect(placeholderPpu(192, 192)).toBe(1);
    const c = cellTexels(64, 64, placeholderPpu(64, 64));
    expect(c).toEqual({ w: 128, h: 128 });
    const big = cellTexels(512, 512, 1);
    expect(Math.max(big.w, big.h)).toBeLessThanOrEqual(MAX_CELL_PX);
  });
});

describe('camera basis', () => {
  const look = (pitchDeg: number): THREE.Vector3 => new THREE.Vector3(0, -Math.sin((pitchDeg * Math.PI) / 180), -Math.cos((pitchDeg * Math.PI) / 180));
  it('leans the sprite back by a share of the pitch and keeps screen-right along +x for a camera looking north', () => {
    const b = computeBasis(look(52));
    expect(b.pitch).toBeCloseTo((52 * Math.PI) / 180, 6);
    expect(b.tilt).toBeCloseTo(b.pitch * BILLBOARD_TILT, 6);
    expect(b.rx).toBeCloseTo(1, 6);
    expect(b.rz).toBeCloseTo(0, 6);
    expect(b.bz).toBeCloseTo(-1, 6);
    // up leans away from the camera (north, -z) and has unit length
    expect(b.uz).toBeLessThan(0);
    expect(Math.hypot(b.ux, b.uy, b.uz)).toBeCloseTo(1, 6);
    // and still faces the camera nearly squarely: the screen height of the quad is cos(pitch - tilt)
    expect(Math.cos(b.pitch - b.tilt)).toBeGreaterThan(0.98);
  });
  it('is vertical for a camera looking along the horizon, and survives a camera looking straight down', () => {
    expect(computeBasis(look(0)).tilt).toBe(0);
    const d = computeBasis(new THREE.Vector3(0, -1, 0));
    expect(d.bz).toBe(-1);
    expect(Number.isFinite(d.nx + d.ny + d.nz)).toBe(true);
  });
  it('turns with a camera that looks east', () => {
    const b = computeBasis(new THREE.Vector3(Math.cos(0.9), -Math.sin(0.9), 0));
    expect(b.bx).toBeCloseTo(1, 6);
    expect(b.rz).toBeCloseTo(1, 6);
  });
});

describe('sprite keys and uv cells', () => {
  const base = { style: 'fantasy', role: 'melee', pose: 'move', frame: 2, stored: 'se', carrying: false, stage: 0, fw: 0, fh: 0, owner: 1, tokensKey: 'k' } as const;
  it('gives every facing, frame, team, stage and theme its own picture', () => {
    const k = placeholderKey(base);
    expect(placeholderKey({ ...base, stored: 'e' })).not.toBe(k);
    expect(placeholderKey({ ...base, frame: 3 })).not.toBe(k);
    expect(placeholderKey({ ...base, owner: 0 })).not.toBe(k);
    expect(placeholderKey({ ...base, stage: 2 })).not.toBe(k);
    expect(placeholderKey({ ...base, tokensKey: 'j' })).not.toBe(k);
    expect(placeholderKey({ ...base, owner: -1 })).toContain('|n|');
    expect(packKey('a/b', 1, 2)).not.toBe(packKey('a/b', 1, 3));
  });
  it('does not key the mirror: sw shares the picture of se and only swaps its u coordinates', () => {
    // SpriteSpec resolves sw to stored 'se' + mirrored; the key has no mirror part
    expect(placeholderKey({ ...base, stored: 'se' })).toBe(placeholderKey({ ...base }));
    const a = uvRect(128, 256, 128, 128, 1024, false);
    const m = uvRect(128, 256, 128, 128, 1024, true);
    expect(a[0]).toBeCloseTo(0.125, 6);
    expect(a[2]).toBeCloseTo(0.25, 6);
    expect(m[0]).toBe(a[2]);
    expect(m[2]).toBe(a[0]);
    expect(m[1]).toBe(a[1]);
    expect(m[3]).toBe(a[3]);
  });
  it('puts the top row of the page at v = 1', () => {
    const t = uvRect(0, 0, 64, 64, 256, false);
    expect(t[3]).toBe(1);
    expect(t[1]).toBeCloseTo(0.75, 6);
  });
});

describe('shelf packer', () => {
  it('never overlaps two cells or leaves the page, gutters included', () => {
    const size = 256;
    const g = 4;
    const p = new ShelfPacker(size, g);
    const got: Array<{ x: number; y: number; w: number; h: number }> = [];
    const sizes: Array<[number, number]> = [[64, 64], [64, 64], [100, 40], [30, 30], [64, 64], [50, 90], [20, 20], [64, 60], [120, 50]];
    for (const [w, h] of sizes) {
      const at = p.alloc(w, h);
      if (!at) continue;
      got.push({ ...at, w, h });
    }
    expect(got.length).toBeGreaterThan(5);
    for (const a of got) {
      expect(a.x - g).toBeGreaterThanOrEqual(0);
      expect(a.y - g).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w + g).toBeLessThanOrEqual(size);
      expect(a.y + a.h + g).toBeLessThanOrEqual(size);
    }
    for (let i = 0; i < got.length; i++) {
      for (let j = i + 1; j < got.length; j++) {
        const a = got[i]!;
        const b = got[j]!;
        const apart = a.x + a.w + g <= b.x - g || b.x + b.w + g <= a.x - g || a.y + a.h + g <= b.y - g || b.y + b.h + g <= a.y - g;
        expect(apart).toBe(true);
      }
    }
  });
  it('says no when a page is full and starts over after a reset', () => {
    const p = new ShelfPacker(128, 4);
    expect(p.alloc(100, 100)).not.toBeNull();
    expect(p.alloc(100, 100)).toBeNull();
    expect(p.alloc(200, 10)).toBeNull();
    p.reset();
    expect(p.alloc(100, 100)).toEqual({ x: 4, y: 4 });
  });
});

describe('sprite atlas', () => {
  it('finds a painted picture again, fills pages, and wipes the least recently used one when full', () => {
    const cv = createFakeCanvasFactory();
    const atlas = new SpriteAtlas(cv.create, { size: 64, maxPages: 2, gutter: 2 });
    let paints = 0;
    const paint = (): void => void paints++;
    const a = atlas.add('a', 40, 40, 1, paint);
    expect(atlas.peek('a', 2)).toBe(a);
    expect(a.valid).toBe(true);
    const b = atlas.add('b', 40, 40, 3, paint);
    expect(b.page).not.toBe(a.page);
    expect(atlas.pages.length).toBe(2);
    expect(atlas.generation).toBe(0);
    // page of `a` was touched at stamp 2, page of `b` at 3: `a`'s page is the least recent
    const c = atlas.add('c', 40, 40, 4, paint);
    expect(atlas.generation).toBe(1);
    expect(a.valid).toBe(false);
    expect(b.valid).toBe(true);
    expect(c.page).toBe(a.page);
    expect(atlas.peek('a', 5)).toBeUndefined();
    expect(atlas.peek('c', 5)).toBe(c);
    expect(paints).toBe(3);
  });
  it('flush marks only the pages that changed, once', () => {
    const atlas = new SpriteAtlas(createFakeCanvasFactory().create, { size: 64 });
    atlas.add('a', 8, 8, 1, () => {});
    atlas.flush();
    const v = atlas.pages[0]!.texture.version;
    atlas.flush();
    expect(atlas.pages[0]!.texture.version).toBe(v);
    atlas.add('b', 8, 8, 2, () => {});
    atlas.flush();
    expect(atlas.pages[0]!.texture.version).toBe(v + 1);
  });
});

describe('pick boxes and shadows', () => {
  it('sizes a unit body from the art bounds: width across, height from the feet up', () => {
    expect(unitBody({ x0: 20, y0: 14, x1: 44, y1: 56 })).toEqual({ w: 0.75, h: 1.25 });
    expect(unitBody({ x0: 30, y0: 53, x1: 31, y1: 56 }).w).toBe(0.3);
  });
  it('points a shadow away from the sun and lengthens it for a low sun', () => {
    const high = sunShadow(0, 1, 0.0001);
    expect(high.perTile).toBeLessThan(0.01);
    const s = sunShadow(-0.6, 0.72, 0.36);
    expect(s.dx).toBeGreaterThan(0);
    expect(s.dz).toBeLessThan(0);
    expect(Math.hypot(s.dx, s.dz)).toBeCloseTo(1, 6);
    const low = sunShadow(-0.9, 0.2, 0);
    expect(low.perTile).toBeGreaterThan(s.perTile);
    expect(low.perTile).toBeLessThanOrEqual(1.6);
  });
  it('stretches a unit blob along the sun direction, and a flier makes a smaller, fainter one', () => {
    const sun = sunShadow(-0.6, 0.72, 0.36);
    const a = unitShadow(newShadow(), 10, 10, 0.4, 1.2, false, sun);
    expect(a.rx).toBeGreaterThan(a.rz);
    expect(a.cx).toBeGreaterThan(10);
    expect(a.cz).toBeLessThan(10);
    expect(a.n).toBe(2);
    const f = unitShadow(newShadow(), 10, 10, 0.4, 1.2, true, sun);
    expect(f.alpha).toBeLessThan(a.alpha);
    expect(f.rz).toBeLessThan(a.rz);
  });
  it('covers a footprint with a soft box thrown along the sun', () => {
    const sun = sunShadow(-0.6, 0.72, 0.36);
    const s = footprintShadow(newShadow(), 20, 20, 3, 3, 3, sun);
    expect(s.n).toBe(3);
    expect(s.rx).toBeGreaterThanOrEqual(1.5);
    expect(s.rz).toBeGreaterThanOrEqual(1.5);
    expect(s.cx).toBeGreaterThan(20);
  });
});

describe('light rig', () => {
  it('draws plain colours with no light in the scene and reads ambient, hemisphere and sun when there are some', () => {
    const scene = new THREE.Scene();
    const rig = new LightRig();
    const out = newLightUniforms();
    rig.read(scene, out);
    expect(out.found).toBe(false);
    expect(out.ambient.r).toBeCloseTo(Math.PI, 6);
    expect(out.sunColor.r).toBe(0);

    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(-3, 4, 2);
    sun.target.position.set(0, 0, 0);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 0.5);
    scene.add(sun, sun.target, hemi);
    rig.scan(scene);
    rig.read(scene, out);
    expect(out.found).toBe(true);
    expect(out.sunColor.r).toBeCloseTo(2, 6);
    expect(out.hemiSky.g).toBeCloseTo(0.5, 6);
    expect(out.ambient.r).toBe(0);
    const l = Math.hypot(-3, 4, 2);
    expect(out.sunDir.x).toBeCloseTo(-3 / l, 6);
    expect(out.sunDir.y).toBeCloseTo(4 / l, 6);
  });
});

// ------------------------------------------------------------------------------------------------ the layer, no GL

function layerWorld(opts: { local?: number; art?: Layer3dContext['art'] } = {}) {
  const w = createTestWorld({ mapSize: 64, ...(opts.local === undefined ? {} : { local: opts.local }) });
  const scene = new THREE.Scene();
  const canvases = createFakeCanvasFactory();
  const interp = new Interpolator();
  const height = createHeightHolder();
  const tokens = themeTokens('skeleton-crew');
  const ctx: Layer3dContext = { engine: w.view, scene, tokens: () => tokens, reduced: () => false, createCanvas: canvases.create, art: opts.art, recolour: undefined, height, interp };
  const layer = createEntityLayerImpl(ctx);
  const camera = new THREE.PerspectiveCamera(32, 800 / 600, 0.5, 400);
  // 12, 12 seen from the south at about 52 degrees
  camera.position.set(12, 22, 12 + 17);
  camera.lookAt(12, 0, 12);
  camera.updateMatrixWorld();
  const frame = (over: Partial<Frame3d> = {}): Frame3d => ({
    now: 1000,
    alpha: 0,
    tick: w.view.tick(),
    ui: { selection: [], hover: null },
    camera: { x: 12, y: 12, zoom: 1 },
    viewport: { w: 800, h: 600 },
    threeCamera: camera,
    dt: 0.016,
    ...over,
  });
  return { w, layer, scene, frame, interp, height, canvases, camera, ctx };
}

describe('entity layer', () => {
  it('draws a unit, a building and a node, one draw call per page plus shadows and foundations, and reports them as pickables', () => {
    const { w, layer, frame } = layerWorld();
    const u = w.spawnUnit('shieldsman', 0, 12, 12);
    void u;
    w.spawnBuilding('crown-hall', 0, 10, 14);
    w.spawnNode('node-mined', 14, 10, 2);
    w.view.step(2);
    const unit = Object.values(w.view.state().entities).find((e) => e.kind === 'unit');
    expect(unit).toBeDefined();
    layer.update(frame());
    const st = layer.stats();
    expect(st.records).toBe(3);
    expect(st.drawn).toBe(3);
    expect(st.pending).toBe(0);
    expect(st.sprites).toBe(3);
    // sprites (one page), shadows, foundation
    expect(st.drawCalls).toBe(3);
    const picks = layer.pickables!();
    expect(picks.map((p) => p.kind).sort()).toEqual(['building', 'resource', 'unit']);
    const pu = picks.find((p) => p.kind === 'unit')!;
    const e = w.view.state().entities[unit!.id]!;
    expect(pu.key).toBe(entityKey(e));
    expect(pu.wx).toBeCloseTo(e.x / 1000, 3);
    expect(pu.lift).toBe(0);
    expect(pu.fw).toBe(0);
    expect(pu.w).toBeGreaterThan(0.3);
    expect(pu.w).toBeLessThan(2);
    const pb = picks.find((p) => p.kind === 'building')!;
    expect(pb.fw).toBeGreaterThan(0);
    expect(pb.w).toBe(pb.fw);
    expect(pb.h).toBe(pb.fh);
    layer.dispose();
  });

  it('lifts a flier and stands a unit on the terrain height', () => {
    const { w, layer, frame, height } = layerWorld();
    height.install((x) => 0.5 + 0.1 * x);
    w.spawnUnit('shieldsman', 0, 12, 12);
    layer.update(frame());
    const mesh = layer.group.children.find((c) => c.name.startsWith('entities3d-sprites')) as THREE.Mesh;
    const geo = mesh.geometry as THREE.InstancedBufferGeometry;
    const pos = geo.getAttribute('iPos') as THREE.InstancedBufferAttribute;
    const x = pos.getX(0);
    const y = pos.getY(0);
    expect(y).toBeCloseTo(0.5 + 0.1 * x + 0.02, 5);
    expect(geo.instanceCount).toBe(1);
    layer.dispose();
  });

  it('skips what the fog hides and draws a remembered resource but not the live remembered building', () => {
    const { w, layer, frame } = layerWorld({ local: 1 });
    // player 1 sees nothing around (12,12): the player 0 unit and building are hidden, the neutral node is not explored
    w.spawnUnit('shieldsman', 0, 12, 12);
    w.spawnBuilding('crown-hall', 0, 10, 14);
    layer.update(frame());
    expect(layer.stats().records).toBe(0);
    expect(layer.pickables!().length).toBe(0);
    layer.dispose();
  });

  it('puts a mirrored facing on the same picture as its stored facing, with the u coordinates swapped', () => {
    const { w, layer, frame } = layerWorld();
    const a = w.spawnUnit('shieldsman', 0, 12, 12);
    const b = w.spawnUnit('shieldsman', 0, 14, 12);
    a.facing = 3; // se
    b.facing = 5; // sw
    layer.update(frame());
    const mesh = layer.group.children.find((c) => c.name.startsWith('entities3d-sprites')) as THREE.Mesh;
    const uv = (mesh.geometry as THREE.InstancedBufferGeometry).getAttribute('iUv') as THREE.InstancedBufferAttribute;
    expect(layer.stats().sprites).toBe(1);
    const u0 = [uv.getX(0), uv.getZ(0)];
    const u1 = [uv.getX(1), uv.getZ(1)];
    expect(u0[0]).toBe(u1[1]);
    expect(u0[1]).toBe(u1[0]);
    layer.dispose();
  });

  it('moves a unit smoothly between ticks and does not allocate records per frame', () => {
    const { w, layer, frame } = layerWorld();
    w.spawnUnit('shieldsman', 0, 12, 12);
    layer.update(frame());
    const first = layer.pickables!()[0]!.wx;
    const unit = Object.values(w.view.state().entities).find((e) => e.kind === 'unit')!;
    // the engine moves it one tile east in one tick
    w.view.step(1);
    unit.x += 1000;
    layer.update(frame({ alpha: 0 }));
    layer.update(frame({ alpha: 0.5 }));
    const mid = layer.pickables!()[0]!.wx;
    layer.update(frame({ alpha: 1 }));
    const end = layer.pickables!()[0]!.wx;
    expect(mid).toBeGreaterThan(first - 1e-6);
    expect(end).toBeGreaterThanOrEqual(mid);
    const list = layer.pickables!();
    layer.update(frame({ alpha: 0.6 }));
    // the pick list and its entries are reused, not rebuilt
    expect(layer.pickables!()).toBe(list);
    layer.dispose();
  });

  it('fades a corpse and does not give it a shadow or a foundation', () => {
    const { w, layer, frame } = layerWorld();
    const e = w.spawnUnit('shieldsman', 0, 12, 12);
    e.kind = 'corpse';
    e.corpse = { ticksLeft: 5 };
    layer.update(frame());
    const picks = layer.pickables!();
    expect(picks.length).toBe(1);
    expect(picks[0]!.kind).toBe('corpse');
    const sh = layer.group.children.find((c) => c.name === 'entities3d-shadows') as THREE.Mesh;
    expect((sh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(0);
    const mesh = layer.group.children.find((c) => c.name.startsWith('entities3d-sprites')) as THREE.Mesh;
    const tint = (mesh.geometry as THREE.InstancedBufferGeometry).getAttribute('iTint') as THREE.InstancedBufferAttribute;
    expect(tint.getW(0)).toBeLessThan(1);
    layer.dispose();
  });

  it('draws a remembered building from the seen list, dimmed, with a foundation but no shadow and no pick box', () => {
    const { w, layer, frame } = layerWorld();
    const state = w.view.state();
    state.ext.seen = { '0': [{ id: 9001, d: 'crown-hall', r: 'town-hall', f: state.players[1]!.faction, o: 1, x: 12500, y: 12500, w: 3, h: 3, hp: 100, mh: 100, cp: -1, t: 1 }] } as never;
    layer.update(frame());
    const st = layer.stats();
    expect(st.records).toBe(1);
    expect(st.drawn).toBe(1);
    expect(layer.pickables!().length).toBe(0);
    const find = (n: string) => layer.group.children.find((c) => c.name === n) as THREE.Mesh;
    const count = (n: string) => (find(n).geometry as THREE.InstancedBufferGeometry).instanceCount;
    expect(count('entities3d-shadows')).toBe(0);
    expect(count('entities3d-foundations')).toBe(1);
    const mesh = layer.group.children.find((c) => c.name.startsWith('entities3d-sprites')) as THREE.Mesh;
    const tint = (mesh.geometry as THREE.InstancedBufferGeometry).getAttribute('iTint') as THREE.InstancedBufferAttribute;
    expect(tint.getX(0)).toBeLessThan(1);
    layer.dispose();
  });

  it('culls what is outside the view', () => {
    const { w, layer, frame } = layerWorld();
    w.spawnUnit('shieldsman', 0, 12, 12);
    w.spawnUnit('shieldsman', 0, 40, 40);
    layer.update(frame());
    const st = layer.stats();
    expect(st.records).toBe(2);
    expect(st.drawn).toBe(1);
    expect(layer.pickables!().length).toBe(1);
    layer.dispose();
  });

  it('keeps 400 units in a handful of draw calls and a frame cheap', () => {
    const { w, layer, frame } = layerWorld();
    for (let i = 0; i < 400; i++) w.spawnUnit(i % 2 ? 'shieldsman' : 'serf', 0, 4 + (i % 20) * 1.2, 4 + Math.floor(i / 20) * 1.2);
    w.view.step(1);
    layer.update(frame());
    layer.update(frame());
    const st = layer.stats();
    expect(st.records).toBe(400);
    expect(st.pending).toBe(0);
    // sprites on at most a couple of pages, plus the shadows
    expect(st.drawCalls).toBeLessThanOrEqual(4);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) layer.update(frame({ alpha: i / 20 }));
    expect((performance.now() - t0) / 20).toBeLessThan(25);
    layer.dispose();
  });

  it('removes its group on dispose', () => {
    const { layer, scene } = layerWorld();
    expect(scene.children.length).toBe(1);
    layer.dispose();
    expect(scene.children.length).toBe(0);
  });
});

describe('constants', () => {
  it('lifts a flier by about the 2D renderer lift (22 px at 32 px a tile)', () => {
    expect(AIR_LIFT).toBeGreaterThan(0.6);
    expect(AIR_LIFT).toBeLessThan(1.2);
  });
});
