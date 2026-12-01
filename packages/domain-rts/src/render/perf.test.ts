import { describe, expect, it } from 'vitest';
import type { EngineCommand } from '../sim/state';
import { createFakeCtx } from './fakeCanvas';
import { createTestWorld, type TestWorld } from './testWorld';

const SIZE = { w: 1280, h: 720 };
const EMPTY = { selection: [], hover: null } as const;

/** 400 own units on a 25 x 16 block, all in sight. */
function crowd(): TestWorld {
  const w = createTestWorld({ mapSize: 128, size: SIZE });
  const roles = ['serf', 'shieldsman', 'bowman', 'lumen-adept', 'stonehurler', 'cloudlancer'];
  for (let i = 0; i < 400; i++) w.spawnUnit(roles[i % roles.length] as string, 0, 20 + (i % 25), 20 + Math.floor(i / 25));
  w.view.step(1);
  w.renderer.setCamera({ x: 32.5, y: 28, zoom: 1 });
  return w;
}

describe('400 units: draw-call budget with a counting 2D context', () => {
  it('draws every visible unit with one drawImage and the rest in a few batches', () => {
    const w = crowd();
    const g = createFakeCtx();
    w.renderer.draw(g, EMPTY, 0); // first frame builds the sprite and terrain caches
    g.resetCounts();
    const st = w.renderer.draw(g, EMPTY, 16);
    expect(st.drawn).toBe(400);
    expect(st.spritesBuilt).toBe(0);
    const images = g.calls.get('drawImage') as number;
    // 400 sprites + terrain chunks on screen (at most 6 x 4) + 1 fog image
    expect(images).toBeGreaterThanOrEqual(401);
    expect(images).toBeLessThanOrEqual(400 + 24 + 1);
    // everything that is not a sprite or a chunk is a handful of batched fills and strokes
    expect(g.drawOps() - images).toBeLessThanOrEqual(24);
    expect(g.drawOps()).toBeLessThanOrEqual(430);
  });

  it('culls: zoomed in on a quarter of the crowd, the frame costs under half', () => {
    const w = crowd();
    const all = createFakeCtx();
    w.renderer.draw(all, EMPTY, 0);
    all.resetCounts();
    w.renderer.draw(all, EMPTY, 16);
    w.renderer.setCamera({ x: 24.5, y: 22.5, zoom: 3 }); // about 13 x 7 tiles
    const some = createFakeCtx();
    w.renderer.draw(some, EMPTY, 32); // warm the caches at the new zoom
    some.resetCounts();
    const st = w.renderer.draw(some, EMPTY, 48);
    expect(st.drawn).toBeLessThan(200); // about 100 on screen plus the 3 tile margin
    expect(st.drawn).toBeGreaterThan(20);
    expect(some.drawOps()).toBeLessThan(all.drawOps() / 2);
    expect(st.culled).toBe(400 - st.drawn);
    // nothing on screen: only the terrain and the fog are drawn
    w.renderer.setCamera({ x: 100, y: 100, zoom: 1 });
    const none = createFakeCtx();
    w.renderer.draw(none, EMPTY, 64);
    none.resetCounts();
    const st0 = w.renderer.draw(none, EMPTY, 80);
    expect(st0.drawn).toBe(0);
    expect(none.drawOps()).toBeLessThanOrEqual(30);
  });

  it('walking units re-use the sprite cache: no new sprites once every pose has been seen', () => {
    const w = crowd();
    const ids = Object.values(w.view.state().entities).map((e) => e.id);
    const cmd = (s: { tick: number }): EngineCommand[] => (s.tick === 1 ? [{ type: 'move', tick: s.tick, player: 0, ids, x: 40000, y: 30000, queue: false, formation: true }] : []);
    let built = 0;
    const g = createFakeCtx();
    for (let tick = 0; tick < 24; tick++) {
      w.view.step(1, cmd);
      for (let f = 0; f < 6; f++) {
        w.view.setAlpha(f / 6);
        const st = w.renderer.draw(g, EMPTY, (tick * 6 + f) * 16);
        if (tick >= 12) built += st.spritesBuilt;
      }
    }
    expect(built).toBeLessThan(40);
  });

  it('worst case: all 400 selected, hurt and walking with orders, still a few dozen batches on top of the sprites', () => {
    const w = crowd();
    const ents = Object.values(w.view.state().entities).filter((e) => e.kind === 'unit');
    for (const e of ents) {
      e.hp = Math.max(1, Math.floor(e.maxHp / 2));
      e.nav = { gx: 0, gy: 0, range: 0, state: 'moving', path: [], wp: 0, stuck: 0, best: 0, repaths: 0, speedCap: 0, rem: 0, pathTick: 0 };
      e.orders.push({ type: 'move', x: (30 + (e.id % 10)) * 1000, y: 40000, speedCap: 0 });
    }
    const sel = { selection: ents.map((e) => `u${e.id}`), hover: null };
    const g = createFakeCtx();
    w.renderer.draw(g, sel, 0);
    g.resetCounts();
    const st = w.renderer.draw(g, sel, 16);
    expect(st.drawn).toBe(400);
    // 400 sprites + chunks + fog, plus rings, bars, order lines and markers in batches (not per unit)
    expect(g.drawOps()).toBeLessThanOrEqual(480);
    console.info(`[R4 perf] worst case (400 selected, hurt, walking with orders): ${g.drawOps()} draw ops, ${g.total()} context calls per frame`);
  });

  it('reports the measured JS time per frame (browser raster time is not measured here)', () => {
    const w = crowd();
    const g = createFakeCtx();
    for (let f = 0; f < 5; f++) w.renderer.draw(g, EMPTY, f * 16);
    const N = 120;
    const t0 = performance.now();
    for (let f = 0; f < N; f++) {
      w.view.setAlpha((f % 6) / 6);
      w.renderer.draw(g, EMPTY, (f + 5) * 16);
    }
    const perFrame = (performance.now() - t0) / N;
    console.info(`[R4 perf] steady frame: ${g.drawOps() / (N + 5)} draw ops and ${(g.total() / (N + 5)).toFixed(0)} context calls on average`);
    console.info(`[R4 perf] 400 visible units, fake 2D context: ${perFrame.toFixed(3)} ms of renderer JS per frame`);
    // generous: the 16.7 ms frame must hold this plus raster; wall-clock asserts are loose on a shared machine (G-RTS-82)
    expect(perFrame).toBeLessThan(12);
  });
});
