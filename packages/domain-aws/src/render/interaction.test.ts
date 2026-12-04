import fc from 'fast-check';
import '../index'; // the domain entry first: src/art.ts reads ./render, so loading a render file before the entry would enter that cycle from the middle
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LAYERS, type FilterView } from '../world/contract';
import { acceptanceView } from './AcceptanceScene';
import { createEngine, makeContract, place } from './engine';
import { NO_FILTER, setFilterOverride } from './filterBridge';
import { fitCamera } from './iso';
import { layoutStore } from './layoutStore';
import { buildScene } from './scene';
import { layerStore } from './viewStores';
import { buildWorld } from './world';

/** localStorage as a Map: the node environment has none, and a test must not touch a real one. */
const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() };
beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true });
  layoutStore.reload();
  layerStore.reload();
});
afterEach(() => setFilterOverride(null));

const engineFor = (n = 0) => {
  const view = acceptanceView(n);
  const eng = createEngine(() => 0);
  eng.world = buildWorld(view);
  eng.cam = fitCamera(1440, 800, eng.world.bounds);
  return { view, eng, scene: buildScene(view), contract: makeContract(eng) };
};
const ghosting = (ids: readonly string[]): FilterView => ({ ...NO_FILTER, active: true, ghosted: ids.length, decide: (id) => ({ visibility: ids.includes(id) ? 'ghost' : 'match', pinnedBy: [] }) });
const centre = (eng: ReturnType<typeof createEngine>, d: ReturnType<typeof buildScene>['drawables'][number]) => {
  const q = place(eng, d, Number.POSITIVE_INFINITY);
  return { x: q.anchor.x, y: q.anchor.y - 20 };
};

describe('the filter ghosts bodies without moving them', () => {
  it('a ghost cannot be hit; the same body is hit when it is not ghosted', () => {
    const { view, eng, scene, contract } = engineFor();
    const i1 = scene.byId.get('i1')!;
    const at = centre(eng, i1);
    expect(contract.hitTest(at, view)).toBe('i1');
    const before = place(eng, i1, Number.POSITIVE_INFINITY).anchor;
    setFilterOverride(ghosting(['i1']));
    expect(contract.hitTest(at, view)).not.toBe('i1');
    expect(place(eng, i1, Number.POSITIVE_INFINITY).anchor).toEqual(before);
  });
  it('box selection leaves ghosts out and keeps the rest', () => {
    const { view, eng, scene, contract } = engineFor();
    const box = { x: 0, y: 0, w: 1440, h: 800 };
    const all = contract.entitiesInRect(box, view);
    expect(all).toEqual(expect.arrayContaining(['i1', 'i2', 'asg']));
    setFilterOverride(ghosting(['i1', 'i2']));
    const some = contract.entitiesInRect(box, view);
    expect(some).not.toContain('i1');
    expect(some).not.toContain('i2');
    expect(some).toContain('asg');
    expect(all.length - some.length).toBe(2);
    void scene;
    void eng;
  });
  it('a right-click target never resolves to a ghost', () => {
    const { view, eng, scene, contract } = engineFor();
    setFilterOverride(ghosting(['i2']));
    const pick = contract.pick('tile', centre(eng, scene.byId.get('i2')!), view);
    expect(pick?.entityId).not.toBe('i2');
  });
});

describe('layout overrides (Arrange mode): view state only', () => {
  it('moves persist per account, survive a reload, and a reset clears them', () => {
    layoutStore.move('a', 'i1', { x: 8, y: 3 });
    layoutStore.move('b', 'i1', { x: 1, y: 1 });
    layoutStore.commit();
    layoutStore.reload();
    expect(layoutStore.get('a')).toEqual({ i1: { x: 8, y: 3 } });
    expect(layoutStore.get('b')).toEqual({ i1: { x: 1, y: 1 } });
    layoutStore.reset('a');
    layoutStore.reload();
    expect(layoutStore.get('a')).toEqual({});
    expect(layoutStore.get('b')).toEqual({ i1: { x: 1, y: 1 } });
  });
  it('an arranged position moves the body on screen and nothing else', () => {
    const { eng, scene } = engineFor();
    const i1 = scene.byId.get('i1')!;
    const home = place(eng, i1, Number.POSITIVE_INFINITY).anchor;
    eng.layout = { i1: { x: i1.tile.x + 1, y: i1.tile.y } };
    const moved = place(eng, i1, Number.POSITIVE_INFINITY).anchor;
    expect(moved).not.toEqual(home);
    expect(place(eng, scene.byId.get('i2')!, Number.POSITIVE_INFINITY).anchor).toEqual(place({ ...eng, layout: {} }, scene.byId.get('i2')!, Number.POSITIVE_INFINITY).anchor);
  });
  it('entities that vanish are pruned; the others stay', () => {
    layoutStore.move('a', 'i1', { x: 8, y: 3 });
    layoutStore.move('a', 'gone', { x: 9, y: 3 });
    expect(layoutStore.prune('a', new Set(['i1']))).toBe(1);
    expect(layoutStore.get('a')).toEqual({ i1: { x: 8, y: 3 } });
    expect(layoutStore.drop('a', ['i1', 'never-there'])).toBe(1);
    expect(layoutStore.count('a')).toBe(0);
  });
  it('corrupt or hostile storage reads as nothing arranged, and the next save recovers it', () => {
    for (const bad of ['{not json', '[]', '{"accounts":7}', '{"accounts":{"a":{"i1":{"x":"8","y":null},"__proto__":{"x":1,"y":1}}}}']) {
      store.set('dc:aws:layout', bad);
      layoutStore.reload();
      expect(Object.keys(layoutStore.get('a')).filter((k) => k !== '__proto__')).toEqual([]);
    }
    store.set('dc:aws:layout', '{not json');
    layoutStore.reload();
    expect(layoutStore.recovered()).toBe(true);
    layoutStore.move('a', 'i1', { x: 2, y: 2 });
    layoutStore.commit();
    layoutStore.reload();
    expect(layoutStore.get('a')).toEqual({ i1: { x: 2, y: 2 } });
    expect(layoutStore.recovered()).toBe(false);
  });
  it('non-finite positions are refused', () => {
    layoutStore.move('a', 'i1', { x: Number.NaN, y: 1 });
    expect(layoutStore.count('a')).toBe(0);
  });
});

describe('relationship layers', () => {
  it('only the layers that have edges are present; each edge is on one layer', () => {
    const { scene } = engineFor();
    expect([...scene.layersPresent].sort()).toEqual(['data', 'invocation', 'membership', 'security', 'traffic']);
    expect(scene.edges.every((e) => LAYERS.includes(e.layer))).toBe(true);
    expect(scene.edges.find((e) => e.type === 'triggers')!.layer).toBe('invocation');
    expect(scene.edges.find((e) => e.type === 'assumes')!.cross).toBe(true);
    expect(scene.edges.find((e) => e.type === 'member-of')!.cross).toBe(false);
  });
  it('switching any set of layers moves nothing (property)', () => {
    const { eng, scene } = engineFor();
    const snap = () => scene.drawables.map((d) => place(eng, d, Number.POSITIVE_INFINITY).anchor);
    const base = snap();
    fc.assert(
      fc.property(fc.subarray([...LAYERS]), (off) => {
        for (const l of LAYERS) layerStore.set(l, !off.includes(l));
        expect(snap()).toEqual(base);
      }),
      { numRuns: 60 },
    );
  });
  it('the switches persist in dc:aws:layers', () => {
    layerStore.set('traffic', false);
    expect(JSON.parse(store.get('dc:aws:layers')!).traffic).toBe(false);
    layerStore.reload();
    expect(layerStore.get().traffic).toBe(false);
    expect(layerStore.get().data).toBe(true);
  });
});

describe('performance budget: 400 bodies', () => {
  it('building the scene, placing, hit-testing and box-selecting 400 bodies stays far under a frame', () => {
    const view = acceptanceView(398); // a view no other test has built yet, so the scene and terrain are built cold here
    const t0 = performance.now();
    const scene = buildScene(view);
    const world = buildWorld(view);
    const tScene = performance.now() - t0;
    const eng = createEngine(() => 0);
    eng.world = world;
    eng.cam = fitCamera(1440, 800, world.bounds);
    const contract = makeContract(eng);
    expect(scene.drawables.length).toBeGreaterThanOrEqual(400);
    const N = 60;
    const t1 = performance.now();
    for (let i = 0; i < N; i++) {
      for (const d of scene.drawables) place(eng, d, 0);
      contract.hitTest({ x: 300 + i, y: 300 }, view);
      contract.entitiesInRect({ x: 100, y: 100, w: 800, h: 500 }, view);
    }
    const perFrame = (performance.now() - t1) / N;
    console.log(`PERF unit: scene build ${tScene.toFixed(1)} ms once; place+hitTest+boxSelect of ${scene.drawables.length} bodies ${perFrame.toFixed(2)} ms per iteration`);
    expect(tScene).toBeLessThan(500);
    expect(perFrame).toBeLessThan(16);
  });
});
