import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createHeightHolder } from './frame';
import { createTerrainLayer } from './terrain3d';
import { getRuleset } from '../ruleset';
import { themeTokens } from '../render/themeFixture';
import { GRID, WATER_Y, TerrainField, changedChunks, chunkBuildOrder, chunkCountX, chunkRect, lookHeight, makeModel, sharpen, withNeighbours } from './terrain3d-field';
import { buildGroundChunk, buildWaterChunk, srgbToLinear } from './terrain3d-mesh';
import { scatterChunk } from './terrain3d-props';
import { DETAIL_SIZE, paintDetail, periodicNoise } from './terrain3d-detail';

const rs = getRuleset('rts-fantasy');
const tk = themeTokens('skeleton-crew');
const idx = (id: string): number => rs.terrain.findIndex((t) => t.id === id);
const GRASS = idx('grass');
const HIGH = idx('highland');
const CRAG = idx('crag');
const SHALLOW = idx('shallows');
const DEEP = idx('deep-water');
const WOOD = idx('woodland');
const ROAD = idx('road');

/** A map of `w` x `h` grass with a painter to put other terrain on it. */
function world(w: number, h: number, paint: (t: Uint8Array, x: number, y: number) => number | void = () => undefined) {
  const terrain = new Uint8Array(w * h).fill(GRASS);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) terrain[y * w + x] = (paint(terrain, x, y) as number | undefined) ?? GRASS;
  const tiles = { w, h, terrain };
  return { tiles, field: new TerrainField(makeModel(rs, tk, tiles)) };
}

describe('terrain heights', () => {
  it('raises plateaus and cliffs and sinks water and chasms', () => {
    expect(lookHeight('open', 0)).toBe(0);
    expect(lookHeight('high', 1)).toBeGreaterThan(0.3);
    expect(lookHeight('cliff', 2)).toBeGreaterThan(lookHeight('high', 1));
    expect(lookHeight('shallow', 0)).toBeLessThan(0);
    expect(lookHeight('deep', 0)).toBeLessThan(lookHeight('shallow', 0));
    expect(lookHeight('chasm', 0)).toBeLessThan(lookHeight('deep', 0));
  });

  it('samples a plateau high, a plain low and the transition in between (rolling hills ride on top)', () => {
    const { field } = world(40, 24, (_t, x) => (x >= 20 ? HIGH : GRASS));
    const avg = (xs: number[]): number => xs.reduce((a, b) => a + field.at(b + 0.5, 12.5), 0) / xs.length;
    const plain = avg([2, 5, 8, 11, 14]);
    const top = avg([24, 27, 30, 33, 36]);
    expect(top - plain).toBeGreaterThan(0.3);
    const mid = field.at(20, 12.5);
    expect(mid).toBeGreaterThan(plain - 0.5);
    expect(mid).toBeLessThan(top + 0.5);
  });

  it('rolls open ground by a few tenths of a tile, keeps the start area level, and leaves water flat', () => {
    const m = world(48, 48);
    const hills = new TerrainField(makeModel(rs, tk, m.tiles, [{ x: 10, y: 10 }]));
    let lo = 9;
    let hi = -9;
    for (let y = 20; y < 46; y += 0.5) for (let x = 20; x < 46; x += 0.5) { const h = hills.at(x, y); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    expect(hi - lo).toBeGreaterThan(0.25);
    expect(hi - lo).toBeLessThan(1.2);
    let near = 0;
    for (let k = 0; k < 8; k++) near = Math.max(near, Math.abs(hills.at(10.5 + Math.cos(k) * 2, 10.5 + Math.sin(k) * 2) - hills.at(10.5, 10.5)));
    expect(near).toBeLessThan(0.12);
    const sea = world(48, 48, () => DEEP).field;
    let span = 0;
    for (let x = 6; x < 40; x++) span = Math.max(span, Math.abs(sea.at(x, 20) - sea.at(6, 20)));
    expect(span).toBeLessThan(0.1);
  });

  it('is bilinear over the vertex grid: exact at vertices, linear between', () => {
    const { field } = world(16, 16, (_t, x, y) => (x > 6 && y > 6 ? CRAG : GRASS));
    for (const [i, j] of [[3, 5], [14, 14], [20, 9]] as const) expect(field.at(i / GRID, j / GRID)).toBeCloseTo(field.H[j * field.vw + i] as number, 5);
    const a = field.at(8, 8);
    const b = field.at(8.5, 8);
    expect(field.at(8.25, 8)).toBeCloseTo((a + b) / 2, 5);
  });

  it('is flat 0 outside the map and continuous at its edge', () => {
    const { field } = world(16, 16);
    expect(field.at(-3, 4)).toBe(0);
    expect(field.at(4, 99)).toBe(0);
    expect(Math.abs(field.at(0.01, 4) - field.at(-0.01, 4))).toBeLessThan(0.15);
  });

  it('serves the water surface to things standing on water, the ground elsewhere', () => {
    const { field } = world(24, 24, (_t, x) => (x >= 12 ? DEEP : GRASS));
    expect(field.at(20.5, 10.5)).toBeLessThan(WATER_Y - 0.4);
    expect(field.standAt(20.5, 10.5)).toBeCloseTo(WATER_Y, 5);
    expect(field.standAt(3.5, 10.5)).toBeCloseTo(field.at(3.5, 10.5), 5);
  });

  it('keeps the same noise for the same tile (deterministic)', () => {
    const a = world(20, 20, (_t, x) => (x > 9 ? HIGH : GRASS)).field;
    const b = world(20, 20, (_t, x) => (x > 9 ? HIGH : GRASS)).field;
    expect(Array.from(a.H.slice(0, 200))).toEqual(Array.from(b.H.slice(0, 200)));
  });

  it('recomputes only a region and reports whether a height changed', () => {
    const { field, tiles } = world(20, 20);
    expect(field.recomputeTiles(4, 4, 8, 8)).toBe(false);
    for (let y = 4; y < 8; y++) for (let x = 4; x < 8; x++) tiles.terrain[y * 20 + x] = CRAG;
    expect(field.recomputeTiles(4, 4, 8, 8)).toBe(true);
    expect(field.at(6, 6)).toBeGreaterThan(0.8);
  });

  it('sharpen makes a steeper but still monotone transition', () => {
    expect(sharpen(0.5, 1)).toBeCloseTo(0.5);
    expect(sharpen(0.3, 1.6)).toBeLessThan(sharpen(0.3, 1));
    let prev = -1;
    for (let f = 0; f <= 1.0001; f += 0.1) {
      const v = sharpen(f, 1.6);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe('vertex colours', () => {
  const colourOf = (f: TerrainField, i: number, j: number): number[] => {
    const o = [0, 0, 0];
    f.colourAt(i, j, o);
    return o;
  };
  const dist = (a: number[], b: number[]): number => Math.hypot((a[0] as number) - (b[0] as number), (a[1] as number) - (b[1] as number), (a[2] as number) - (b[2] as number));

  it('has no tile checker: neighbouring vertices inside one look differ only a little', () => {
    const { field } = world(32, 32);
    let worst = 0;
    for (let j = 8; j < 50; j++) for (let i = 8; i < 50; i++) worst = Math.max(worst, dist(colourOf(field, i, j), colourOf(field, i + 1, j)));
    expect(worst).toBeLessThan(40);
  });

  it('blends smoothly across a border between two looks (no step bigger than the whole difference)', () => {
    const { field } = world(32, 32, (_t, x) => (x >= 16 ? ROAD : GRASS));
    const far = dist(colourOf(field, 4 * GRID, 20), colourOf(field, 28 * GRID, 20));
    let step = 0;
    for (let i = 12 * GRID; i < 20 * GRID; i++) step = Math.max(step, dist(colourOf(field, i, 20), colourOf(field, i + 1, 20)));
    expect(far).toBeGreaterThan(10);
    expect(step).toBeLessThan(far * 0.6 + 12);
  });

  it('puts rock on steep ground and sand on the shore', () => {
    const cliffs = world(24, 24, (_t, x) => (x >= 12 ? CRAG : GRASS)).field;
    const rock = colourOf(cliffs, 12 * GRID, 24);
    const meadow = colourOf(cliffs, 2 * GRID, 24);
    // rock is less green than meadow
    expect((rock[1] as number) - (rock[0] as number)).toBeLessThan((meadow[1] as number) - (meadow[0] as number));
    const shore = world(24, 24, (_t, x) => (x >= 12 ? SHALLOW : GRASS)).field;
    expect(colourOf(shore, 12 * GRID - 1, 24)).not.toEqual(colourOf(shore, 3 * GRID, 24));
  });

  it('darkens the foot of a cliff (baked occlusion)', () => {
    const { field } = world(32, 32, (_t, x) => (x >= 16 ? CRAG : GRASS));
    expect(field.occlusionAt(15 * GRID + 1, 32)).toBeLessThan(field.occlusionAt(3 * GRID, 32));
    expect(field.occlusionAt(3 * GRID, 32)).toBeCloseTo(1, 1);
  });

  it('converts sRGB to linear', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(255)).toBeCloseTo(1, 5);
    expect(srgbToLinear(128)).toBeCloseTo(0.2158, 3);
  });
});

describe('chunk buffers', () => {
  it('builds a ground chunk whose vertices carry the field height and unit normals', () => {
    const { field } = world(40, 40, (_t, x) => (x >= 20 ? HIGH : GRASS));
    const b = buildGroundChunk(field, 1);
    const r = chunkRect(40, 40, 1);
    expect(b.vertexCount).toBe(((r.tx1 - r.tx0) * GRID + 1) * ((r.ty1 - r.ty0) * GRID + 1));
    expect(b.positions.length).toBe(b.vertexCount * 3);
    expect(b.indices.length).toBe((b.vertexCount ? ((r.tx1 - r.tx0) * GRID) * ((r.ty1 - r.ty0) * GRID) : 0) * 6);
    for (let v = 0; v < b.vertexCount; v += 17) {
      expect(Math.hypot(b.normals[v * 3] as number, b.normals[v * 3 + 1] as number, b.normals[v * 3 + 2] as number)).toBeCloseTo(1, 4);
      expect(b.normals[v * 3 + 1] as number).toBeGreaterThan(0);
    }
    for (const i of b.indices) expect(i).toBeLessThan(b.vertexCount);
  });

  it('winds triangles upward (counter-clockwise seen from above)', () => {
    const { field } = world(16, 16);
    const b = buildGroundChunk(field, 0);
    const p = (i: number): number[] => [b.positions[i * 3] as number, b.positions[i * 3 + 1] as number, b.positions[i * 3 + 2] as number];
    for (let t = 0; t < 30; t++) {
      const [a, c, d] = [p(b.indices[t * 3] as number), p(b.indices[t * 3 + 1] as number), p(b.indices[t * 3 + 2] as number)];
      const ux = (c[0] as number) - (a[0] as number);
      const uz = (c[2] as number) - (a[2] as number);
      const vx = (d[0] as number) - (a[0] as number);
      const vz = (d[2] as number) - (a[2] as number);
      expect(uz * vx - ux * vz).toBeGreaterThan(0);
    }
  });

  it('makes water only where the map has water, with a clear shoreline', () => {
    const { field } = world(40, 40, (_t, x) => (x >= 28 ? (x > 33 ? DEEP : SHALLOW) : GRASS));
    expect(buildWaterChunk(field, 0, field.model.pal.shallow, field.model.pal.deep)).toBeNull();
    const shore = buildWaterChunk(field, 1, field.model.pal.shallow, field.model.pal.deep);
    const open = buildWaterChunk(field, 2, field.model.pal.shallow, field.model.pal.deep);
    expect(shore).not.toBeNull();
    expect(open).not.toBeNull();
    expect(shore!.positions[1]).toBeCloseTo(WATER_Y, 5);
    let foam = 0;
    for (let v = 0; v < shore!.vertexCount; v++) if ((shore!.foam[v] as number) > 0.5) foam++;
    let solid = 0;
    for (let v = 0; v < open!.vertexCount; v++) if ((open!.colours[v * 4 + 3] as number) > 0.7) solid++;
    expect(foam).toBeGreaterThan(0);
    expect(solid).toBeGreaterThan(0);
  });
});

describe('props', () => {
  it('grows trees only on forest tiles, on the ground, deterministically', () => {
    const { field } = world(32, 32, (_t, x, y) => (x >= 4 && x < 10 && y >= 4 && y < 10 ? WOOD : GRASS));
    const a = scatterChunk(field, 0);
    const b = scatterChunk(field, 0);
    expect(a.trees.length).toBeGreaterThanOrEqual(36 * 2);
    expect(a.trees.length).toBeLessThanOrEqual(36 * 4);
    expect(a.trees.map((t) => [t.x, t.z])).toEqual(b.trees.map((t) => [t.x, t.z]));
    for (const t of a.trees) {
      expect(t.x).toBeGreaterThan(3.9);
      expect(t.x).toBeLessThan(10.1);
      expect(t.y).toBeCloseTo(field.at(t.x, t.z), 5);
    }
  });

  it('keeps props off water and cliffs and leaves chunks independent', () => {
    const { field } = world(32, 32, (_t, x) => (x < 8 ? SHALLOW : x < 12 ? CRAG : GRASS));
    const p = scatterChunk(field, 0);
    for (const q of [...p.tufts, ...p.flowers, ...p.rocks, ...p.trees]) expect(q.x).toBeGreaterThanOrEqual(8 + 0); // never on the water columns
    for (const q of p.tufts) expect(q.x).toBeGreaterThan(12);
    expect(p.tufts.length).toBeGreaterThan(0);
  });
});

describe('chunk bookkeeping', () => {
  it('finds exactly the chunks whose terrain bytes changed', () => {
    const { tiles } = world(40, 40);
    const sums = new Int32Array(chunkCountX(40) * chunkCountX(40));
    changedChunks(sums, tiles as never);
    expect(changedChunks(sums, tiles as never)).toEqual([]);
    tiles.terrain[20 * 40 + 18] = HIGH; // chunk (1,1)
    expect(changedChunks(sums, tiles as never)).toEqual([1 * 3 + 1]);
    expect(changedChunks(sums, tiles as never)).toEqual([]);
  });

  it('marks neighbours of a changed chunk and orders builds nearest first', () => {
    const set = withNeighbours([0], 48, 48);
    expect([...set].sort()).toEqual([0, 1, 3, 4]);
    expect(withNeighbours([4], 48, 48).size).toBe(9);
    expect(chunkBuildOrder([0, 4, 8], 48, 48, 40, 40)[0]).toBe(8);
    expect(chunkBuildOrder([0, 4, 8], 48, 48, 2, 2)[0]).toBe(0);
  });

  it('covers every tile exactly once with chunk rectangles', () => {
    const w = 37;
    const h = 21;
    const seen = new Uint8Array(w * h);
    for (let ci = 0; ci < chunkCountX(w) * Math.ceil(h / 16); ci++) {
      const r = chunkRect(w, h, ci);
      for (let y = r.ty0; y < r.ty1; y++) for (let x = r.tx0; x < r.tx1; x++) seen[y * w + x]!++;
    }
    expect(seen.every((v) => v === 1)).toBe(true);
  });
});

describe('terrain layer (no GL needed: scene graph only)', () => {
  const mk = (terrain: Uint8Array, w: number, h: number) => {
    const state = { tick: 1, tiles: { w, h, terrain } };
    const ctx = {
      engine: { ruleset: rs, state: () => state },
      scene: new THREE.Scene(),
      tokens: () => tk,
      reduced: () => false,
      createCanvas: () => { throw new Error('no canvas'); },
      height: createHeightHolder(),
      interp: undefined,
    } as unknown as Parameters<typeof createTerrainLayer>[0];
    const frame = { now: 1000, alpha: 0, tick: 1, camera: { x: 8, y: 8, zoom: 1 } } as unknown as Parameters<ReturnType<typeof createTerrainLayer>['update']>[0];
    return { state, ctx, frame };
  };

  it('installs the ground sampler in the factory, builds every chunk and rebuilds only changed ones', () => {
    const w = 40;
    const terrain = new Uint8Array(w * w).fill(GRASS);
    for (let y = 10; y < 20; y++) for (let x = 24; x < 36; x++) terrain[y * w + x] = y < 14 ? SHALLOW : WOOD;
    for (let y = 22; y < 30; y++) for (let x = 4; x < 12; x++) terrain[y * w + x] = CRAG;
    const { state, ctx, frame } = mk(terrain, w, w);
    const v0 = ctx.height.version;
    const layer = createTerrainLayer(ctx);
    expect(ctx.height.version).toBe(v0 + 1);
    expect(ctx.height.at(8, 26)).toBeGreaterThan(0.8);
    expect(ctx.height.at(30, 11)).toBeCloseTo(WATER_Y, 2);
    for (let k = 0; k < 60; k++) layer.update(frame);
    const root = ctx.scene.children[0] as THREE.Group;
    expect(root.children.length).toBe(10);
    const names = new Set<string>();
    root.traverse((o) => names.add(o.name));
    for (const n of ['terrain-ground', 'terrain-water', 'terrain-trees', 'terrain-tufts', 'terrain-rocks']) expect(names.has(n)).toBe(true);
    const before = new Set(root.children);
    // a tile in chunk (1,1) changes: that chunk and its neighbours rebuild, the far corner does not
    terrain[20 * w + 18] = HIGH;
    state.tick = 2;
    layer.update({ ...frame, tick: 2 });
    const fresh = root.children.filter((c) => !before.has(c));
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.length).toBeLessThanOrEqual(10);
    expect(ctx.height.at(18.5, 20.5)).toBeGreaterThan(0.1);
    layer.dispose();
    expect(ctx.scene.children.length).toBe(0);
  });
});

describe('apron', () => {
  it('extends the border outward, sinking and fading, with water carried on', async () => {
    const { buildApron } = await import('./terrain3d-mesh');
    const { field } = world(24, 24, (_t, x) => (x >= 18 ? DEEP : GRASS));
    const a = buildApron(field, field.model.pal.shallow, field.model.pal.deep);
    expect(a.ground.vertexCount).toBeGreaterThan(100);
    for (const i of a.ground.indices) expect(i).toBeLessThan(a.ground.vertexCount);
    let minY = 0;
    for (let v = 0; v < a.ground.vertexCount; v++) minY = Math.min(minY, a.ground.positions[v * 3 + 1] as number);
    expect(minY).toBeLessThan(-2);
    expect(a.water).not.toBeNull();
  });
});

describe('ground detail texture', () => {
  const data = paintDetail();
  it('is deterministic, full size, and uses the whole 0..255 range in every channel', () => {
    expect(data.length).toBe(DETAIL_SIZE * DETAIL_SIZE * 4);
    expect(Array.from(paintDetail(32))).toEqual(Array.from(paintDetail(32)));
    for (let c = 0; c < 4; c++) {
      let lo = 255;
      let hi = 0;
      for (let i = c; i < data.length; i += 4) {
        lo = Math.min(lo, data[i] as number);
        hi = Math.max(hi, data[i] as number);
      }
      expect(hi - lo).toBeGreaterThan(120);
    }
  });
  it('repeats without a seam: the step across the wrap is no bigger than a normal step', () => {
    for (const c of [0, 1, 3]) {
      let seam = 0;
      let inner = 0;
      for (let j = 0; j < DETAIL_SIZE; j++) {
        seam += Math.abs((data[(j * DETAIL_SIZE) * 4 + c] as number) - (data[(j * DETAIL_SIZE + DETAIL_SIZE - 1) * 4 + c] as number));
        inner += Math.abs((data[(j * DETAIL_SIZE + 100) * 4 + c] as number) - (data[(j * DETAIL_SIZE + 101) * 4 + c] as number));
      }
      expect(seam).toBeLessThan(inner * 1.6 + 200);
    }
  });
  it('periodic noise wraps exactly', () => {
    for (const v of [0.13, 0.5, 0.77]) expect(periodicNoise(0, v, 16, 3)).toBeCloseTo(periodicNoise(1, v, 16, 3), 6);
  });
});

describe('prop placement rules', () => {
  it('puts no rocks on plain open ground, but clusters them at cliff feet with contact shadows', () => {
    const plain = scatterChunk(world(32, 32).field, 0);
    expect(plain.rocks.length).toBe(0);
    const cliffy = scatterChunk(world(32, 32, (_t, x, y) => (x >= 10 && x < 14 && y >= 4 && y < 20 ? CRAG : GRASS)).field, 0);
    expect(cliffy.rocks.length).toBeGreaterThan(3);
    expect(cliffy.blobs.length).toBeGreaterThanOrEqual(cliffy.rocks.length);
    for (const r of cliffy.rocks) expect(r.x < 10 || r.x >= 14).toBe(true);
  });
  it('plants flowers in patches, not one by one', () => {
    const f = scatterChunk(world(64, 64).field, 0).flowers;
    const total = scatterChunk(world(64, 64).field, 0).tufts.length;
    expect(f.length).toBeLessThan(total / 2);
    if (f.length > 0) expect(f.length).toBeGreaterThanOrEqual(2);
  });
  it('gives sci-fi plating panels instead of grass', () => {
    const rsSci = getRuleset('rts-scifi');
    const t = new Uint8Array(32 * 32);
    const model = makeModel(rsSci, tk, { w: 32, h: 32, terrain: t });
    expect(model.pal.grassy).toBe(false);
  });
});
