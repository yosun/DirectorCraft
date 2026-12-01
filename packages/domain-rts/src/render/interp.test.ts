import { describe, expect, it } from 'vitest';
import { Interpolator, MAX_TWEEN_TILES } from './interp';

const state = (tick: number, ents: Array<[number, number, number]>) => ({
  tick,
  entities: Object.fromEntries(ents.map(([id, x, y]) => [id, { id, kind: 'unit', x, y }])) as never,
});
const at = (id: number, x: number, y: number) => ({ id, x, y });

describe('interpolation between ticks', () => {
  it('sits between the previous and the current position', () => {
    const it = new Interpolator();
    it.update(state(1, [[1, 5000, 5000]]));
    it.update(state(2, [[1, 6000, 5000]]));
    expect(it.pos(at(1, 6000, 5000), 0).x).toBeCloseTo(5, 6);
    expect(it.pos(at(1, 6000, 5000), 0.5).x).toBeCloseTo(5.5, 6);
    expect(it.pos(at(1, 6000, 5000), 1).x).toBeCloseTo(6, 6);
  });

  it('does not tween a spawn or a teleport', () => {
    const it = new Interpolator();
    it.update(state(1, [[1, 5000, 5000]]));
    it.update(state(2, [[1, 5000 + (MAX_TWEEN_TILES + 1) * 1000, 5000], [2, 9000, 9000]]));
    expect(it.pos(at(1, 5000 + (MAX_TWEEN_TILES + 1) * 1000, 5000), 0).x).toBeCloseTo(5 + MAX_TWEEN_TILES + 1, 6);
    expect(it.pos(at(2, 9000, 9000), 0).x).toBe(9);
  });

  it('reports a tick change once, and forgets on reset', () => {
    const it = new Interpolator();
    expect(it.update(state(3, []))).toBe(true);
    expect(it.update(state(3, []))).toBe(false);
    it.reset();
    expect(it.update(state(3, []))).toBe(true);
  });

  it('is monotone along a straight walk at 60 frames per tick pair', () => {
    const it = new Interpolator();
    it.update(state(1, [[1, 0, 0]]));
    it.update(state(2, [[1, 220, 0]]));
    let last = -1;
    for (let f = 0; f <= 6; f++) {
      const x = it.pos(at(1, 220, 0), f / 6).x;
      expect(x).toBeGreaterThanOrEqual(last);
      last = x;
    }
  });
});
