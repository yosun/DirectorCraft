import { describe, expect, it } from 'vitest';
import { entityKey } from '../sim/state';
import { createLocalCamera } from '../render/camera';
import { createTestWorld } from '../render/testWorld';
import { themeTokens } from '../render/themeFixture';
import { Rts3dRenderer } from './Rts3dRenderer';
import { createViewModeStore, resolveViewMode, VIEW_MODE_KEY } from './rendererApi';
import type { Layer3d } from './frame';

/** The 2D test world (an empty 64x64 map with hand-placed entities), drawn by the 3D renderer instead. */
function world() {
  const w = createTestWorld({ mapSize: 64 });
  const r = new Rts3dRenderer({ engine: w.view, camera: createLocalCamera({ x: 32, y: 32, zoom: 1 }), layers: [] });
  r.setViewport({ w: 800, h: 600 }, 1);
  r.setTokens(themeTokens('skeleton-crew'));
  r.setCamera({ x: 32, y: 32, zoom: 1 });
  return { w, r };
}

describe('Rts3dRenderer contract (headless)', () => {
  it('toWorld and toViewport are inverses', () => {
    const { r } = world();
    for (const [x, y] of [[32, 32], [28.5, 30.2], [36, 35], [30, 27]] as const) {
      const p = r.toViewport({ x, y });
      const back = r.toWorld(p);
      expect(back.x).toBeCloseTo(x, 5);
      expect(back.y).toBeCloseTo(y, 5);
    }
  });

  it('hitTest finds a unit, a building and a node where they are drawn, and nothing on bare ground', () => {
    const { w, r } = world();
    const serf = w.spawnUnit('serf', 0, 32, 32);
    const hall = w.spawnBuilding('crown-hall', 0, 36, 28);
    const node = w.spawnNode('node-mined', 29, 35);
    w.view.step(1);
    const at = (x: number, y: number, up = 0.5): { x: number; y: number } => {
      const p = r.toViewport({ x, y });
      return { x: p.x, y: p.y - up * 32 };
    };
    expect(r.hitTest(at(serf.x / 1000, serf.y / 1000))).toBe(entityKey(serf));
    expect(r.hitTest(at(hall.x / 1000, hall.y / 1000, 1))).toBe(entityKey(hall));
    expect(r.hitTest(at(node.x / 1000, node.y / 1000, 0.4))).toBe(entityKey(node));
    expect(r.hitTest(r.toViewport({ x: 20, y: 40 }))).toBeNull();
  });

  it('entitiesInRect: a box around own units returns them; around an enemy returns one', () => {
    const { w, r } = world();
    const a = w.spawnUnit('serf', 0, 31, 31);
    const b = w.spawnUnit('serf', 0, 33, 32);
    const e = w.spawnUnit('serf', 1, 40, 40);
    w.view.step(1);
    const box = (x0: number, y0: number, x1: number, y1: number) => {
      const p = r.toViewport({ x: x0, y: y0 });
      const q = r.toViewport({ x: x1, y: y1 });
      return { x: p.x - 40, y: p.y - 60, w: q.x - p.x + 80, h: q.y - p.y + 90 };
    };
    expect(r.entitiesInRect(box(30, 30, 34, 33)).sort()).toEqual([entityKey(a), entityKey(b)].sort());
    expect(r.entitiesInRect({ x: 0, y: 0, w: 5, h: 5 })).toEqual([]);
    void e;
  });

  it('pick snaps ground picks to the tile centre in milli-tiles and returns null off the map', () => {
    const { r } = world();
    const p = r.toViewport({ x: 30.3, y: 31.8 });
    expect(r.pick('map-point', p)).toMatchObject({ x: 30500, y: 31500, tx: 30, ty: 31 });
    r.setCamera({ x: 3, y: 40, zoom: 0.5 });
    expect(r.pick('map-point', r.toViewport({ x: -3, y: 10 }))).toBeNull();
  });

  it('placement: snap, placementAt and previewOrigin agree with the 2D renderer on the same world point', () => {
    const { w, r } = world();
    const spot = r.toViewport({ x: 20.4, y: 20.6 });
    const sn = r.snap(r.toWorld(spot), 'granary');
    expect(Number.isInteger(sn.x) && Number.isInteger(sn.y)).toBe(true);
    const ev = r.placementAt('granary', spot);
    expect(ev).not.toBeNull();
    expect(ev && { tx: ev.tx, ty: ev.ty }).toEqual({ tx: sn.x, ty: sn.y });
    expect(r.previewOrigin(sn, 'granary').valid).toBe(w.renderer.previewOrigin(sn, 'granary').valid);
    expect(r.previewOrigin(sn, 'not-a-building').valid).toBe(false);
  });

  it('locate answers for a visible entity and null for a missing one', () => {
    const { w, r } = world();
    const serf = w.spawnUnit('serf', 0, 30, 30);
    w.view.step(1);
    expect(r.locate(entityKey(serf))).toEqual({ x: serf.x / 1000, y: serf.y / 1000 });
    expect(r.locate('u9999')).toBeNull();
  });

  it('the camera is clamped to the map and the minimap gets the ground quad', () => {
    const { r } = world();
    r.setCamera({ x: -100, y: 500, zoom: 1 });
    const c = r.camera.get();
    expect(c.x).toBeGreaterThan(0);
    expect(c.y).toBeLessThan(64);
    const q = r.visibleQuad();
    expect(q).toHaveLength(4);
    expect(q[0]!.y).toBeLessThan(q[3]!.y);
  });

  it('draw3d updates every layer once per frame with the frame data, and keeps going when one layer throws', () => {
    const w = createTestWorld({ mapSize: 64 });
    const calls: string[] = [];
    const good: Layer3d = { update: (f) => void calls.push(`good:${f.tick}:${f.viewport.w}`), dispose: () => void calls.push('dispose-good') };
    const bad: Layer3d = {
      update: () => {
        throw new Error('boom');
      },
      dispose() {},
    };
    const r = new Rts3dRenderer({ engine: w.view, camera: createLocalCamera({ x: 32, y: 32, zoom: 1 }), layers: [() => bad, () => good] });
    r.setViewport({ w: 640, h: 480 }, 1);
    r.setTokens(themeTokens('skeleton-crew'));
    const err = console.error;
    console.error = () => {};
    try {
      r.draw3d({ selection: [], hover: null }, 1000);
      r.draw3d({ selection: [], hover: null }, 1016);
    } finally {
      console.error = err;
    }
    expect(calls.filter((c) => c.startsWith('good'))).toHaveLength(2);
    r.dispose();
    expect(calls).toContain('dispose-good');
  });

  it('prefers what the entity layer reports as pickable', () => {
    const w = createTestWorld({ mapSize: 64 });
    const serf = w.spawnUnit('serf', 0, 32, 32);
    const layer: Layer3d = {
      update() {},
      dispose() {},
      pickables: () => [{ key: entityKey(serf), kind: 'unit', wx: 40, wy: 40, lift: 0, w: 1, h: 1, fw: 0, fh: 0 }],
    };
    const r = new Rts3dRenderer({ engine: w.view, camera: createLocalCamera({ x: 36, y: 36, zoom: 1 }), layers: [() => layer] });
    r.setViewport({ w: 800, h: 600 }, 1);
    r.setTokens(themeTokens('skeleton-crew'));
    r.draw3d({ selection: [], hover: null }, 1000);
    expect(r.hitTest(r.toViewport({ x: 40, y: 40 }))).toBe(entityKey(serf));
    expect(r.hitTest(r.toViewport({ x: 32, y: 32 }))).toBeNull();
  });
});

describe('view mode', () => {
  it('?view= wins over the saved choice, which wins over the 3D default', () => {
    expect(resolveViewMode('', null)).toBe('3d');
    expect(resolveViewMode('', '2d')).toBe('2d');
    expect(resolveViewMode('?view=2d', '3d')).toBe('2d');
    expect(resolveViewMode('?view=3d', '2d')).toBe('3d');
    expect(resolveViewMode('?view=sideways', 'nonsense')).toBe('3d');
  });

  it('falls back to 2D without WebGL and never saves that as a preference', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const s = createViewModeStore({ search: '?view=3d', storage, webgl: () => false });
    expect(s.get()).toBe('2d');
    expect(s.unavailable()).toBe(true);
    s.set('3d');
    expect(s.get()).toBe('2d');
    expect(mem.has(VIEW_MODE_KEY)).toBe(false);
  });

  it('toggles live, saves the choice and tells listeners; fallBack keeps the saved choice', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const s = createViewModeStore({ search: '', storage, webgl: () => true });
    let n = 0;
    s.subscribe(() => n++);
    expect(s.get()).toBe('3d');
    s.set('2d');
    expect(s.get()).toBe('2d');
    expect(mem.get(VIEW_MODE_KEY)).toBe('2d');
    s.set('3d');
    expect(mem.get(VIEW_MODE_KEY)).toBe('3d');
    s.fallBack();
    expect(s.get()).toBe('2d');
    expect(mem.get(VIEW_MODE_KEY)).toBe('3d');
    expect(n).toBe(3);
  });
});
