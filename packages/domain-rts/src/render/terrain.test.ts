import { describe, expect, it } from 'vitest';
import { paint } from '../sim/testkit';
import { buildPalette, buildingPalette } from './placeholderArt';
import { depletedBox, ghostEntity } from './renderer';
import { createTestWorld } from './testWorld';
import { themeTokens } from './themeFixture';
import { terrainLook } from './terrain';

const EMPTY = { selection: [], hover: null } as const;

describe('terrain chunks (fc-c visual pass)', () => {
  const lookIndex = (w: ReturnType<typeof createTestWorld>, look: string): number => w.view.ruleset.terrain.findIndex((t) => terrainLook(t) === look);

  it('forest tiles get trees, water gets a shore, raised ground gets a face: each is drawn into the chunk with plain path and rect calls', () => {
    const w = createTestWorld();
    const s = w.view.state();
    paint(s, 10, 10, 4, 4, lookIndex(w, 'forest'));
    paint(s, 16, 10, 3, 3, lookIndex(w, 'shallow'));
    paint(s, 20, 10, 3, 3, lookIndex(w, 'high'));
    w.renderer.setCamera({ x: 14, y: 12, zoom: 1 });
    w.renderer.draw(w.ctx, EMPTY, 0);
    const chunk = w.canvases.made.find((c) => c.width === 16 * 32 && c.ctx.calls.get('arc'));
    expect(chunk, 'a chunk with tree canopies (arc calls)').toBeDefined();
    // 16 trees tiles x 2 to 4 trees, three circles each
    expect(chunk!.ctx.calls.get('arc')!).toBeGreaterThanOrEqual(16 * 2 * 3);
    expect(chunk!.ctx.calls.get('fillRect')!).toBeGreaterThan(16 * 16);
  });

  it('a denser forest tile draws more trees than a lone one', () => {
    const count = (size: number): number => {
      const w = createTestWorld();
      paint(w.view.state(), 10, 10, size, size, lookIndex(w, 'forest'));
      w.renderer.setCamera({ x: 10, y: 10, zoom: 1 });
      w.renderer.draw(w.ctx, EMPTY, 0);
      return w.canvases.made.reduce((n, c) => n + (c.width === 16 * 32 ? (c.ctx.calls.get('arc') ?? 0) : 0), 0) / (size * size);
    };
    expect(count(6)).toBeGreaterThan(count(1));
  });
});

describe('placeholder art palette', () => {
  it('buildings are stone or steel, not the unit colour, and still carry the team colour', () => {
    const tk = themeTokens('skeleton-crew');
    for (const style of ['fantasy', 'scifi'] as const) {
      const u = buildPalette(tk, style, 1);
      const b = buildingPalette(tk, style, 1);
      expect(b.body).not.toBe(u.body);
      expect(b.team).toBe(u.team);
      expect(b.light).not.toBe(b.shade);
    }
  });
});

describe('resource node depletion look', () => {
  it('a full node is drawn at full size and an almost empty one at about 60%, standing on the same foot point', () => {
    const box = { x: 100, y: 50, w: 96, h: 96 };
    expect(depletedBox(box, 1500, 1500)).toEqual(box);
    const low = depletedBox(box, 0, 1500);
    expect(low.w).toBeCloseTo(57.6);
    expect(low.y + low.h).toBeCloseTo(box.y + box.h);
    expect(low.x + low.w / 2).toBeCloseTo(box.x + box.w / 2);
    const sizes = [1500, 1000, 500, 100].map((a) => depletedBox(box, a, 1500).w);
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
  });
});

describe('ghost of a remembered building', () => {
  it('carries what was seen, with construction as permille', () => {
    const g = ghostEntity({ id: 9, d: 'granary', r: 'supply', f: 'highmark', o: 1, x: 5000, y: 6000, w: 2, h: 2, hp: 100, mh: 400, cp: 250, t: 3 });
    expect(g).toMatchObject({ kind: 'building', defId: 'granary', role: 'supply', owner: 1, fw: 2, fh: 2, hp: 100, maxHp: 400 });
    expect(g.construction).toEqual({ progress: 250, total: 1000, builders: [] });
    expect(ghostEntity({ ...{ id: 9, d: 'g', r: 'supply', f: 'f', o: 1, x: 0, y: 0, w: 2, h: 2, hp: 1, mh: 1, t: 0 }, cp: -1 }).construction).toBeNull();
  });
});
