import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SpatialGrid } from './spatial';

describe('spatial grid', () => {
  it('returns each id once and only ids near the query', () => {
    const g = new SpatialGrid(64, 64, 2);
    g.insert(1, 3.2, 3.2, 3.8, 3.8);
    g.insert(2, 10, 10, 14, 14); // a footprint spanning several cells
    g.insert(3, 60, 60, 61, 61);
    expect(g.query(3, 3, 4, 4)).toEqual([1]);
    expect(g.query(11, 11, 12, 12)).toEqual([2]);
    expect(g.query(0, 0, 64, 64).sort()).toEqual([1, 2, 3]);
    expect(g.query(30, 30, 31, 31)).toEqual([]);
  });

  it('clear empties it', () => {
    const g = new SpatialGrid(16, 16);
    g.insert(1, 1, 1, 2, 2);
    g.clear();
    expect(g.size).toBe(0);
  });

  it('never misses an entry whose box intersects the query (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ x: fc.double({ min: 0, max: 60, noNaN: true }), y: fc.double({ min: 0, max: 60, noNaN: true }), w: fc.double({ min: 0.1, max: 4, noNaN: true }), h: fc.double({ min: 0.1, max: 4, noNaN: true }) }), { maxLength: 40 }),
        fc.record({ x: fc.double({ min: 0, max: 60, noNaN: true }), y: fc.double({ min: 0, max: 60, noNaN: true }), w: fc.double({ min: 0.1, max: 10, noNaN: true }), h: fc.double({ min: 0.1, max: 10, noNaN: true }) }),
        (boxes, q) => {
          const g = new SpatialGrid(64, 64, 2);
          boxes.forEach((b, i) => g.insert(i, b.x, b.y, b.x + b.w, b.y + b.h));
          const found = new Set(g.query(q.x, q.y, q.x + q.w, q.y + q.h));
          boxes.forEach((b, i) => {
            const hit = b.x <= q.x + q.w && b.x + b.w >= q.x && b.y <= q.y + q.h && b.y + b.h >= q.y;
            if (hit) expect(found.has(i)).toBe(true);
          });
        },
      ),
    );
  });
});
