import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { clearPathCache, components, findPath, makeNavGrid, nearestTile, pathCacheSize, referenceCost, smoothPath, toWaypoints, type NavGrid } from './path';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

/** Random grid: `walls` percent blocked tiles, optional cost variation. */
const gridArb = (maxSide = 14) =>
  fc
    .record({
      w: fc.integer({ min: 3, max: maxSide }),
      h: fc.integer({ min: 3, max: maxSide }),
      walls: fc.integer({ min: 0, max: 45 }),
      seed: fc.integer({ min: 0, max: 2 ** 31 - 1 }),
      varied: fc.boolean(),
    })
    .map(({ w, h, walls, seed, varied }) => {
      let s = seed | 0;
      const rnd = (n: number): number => {
        s = (Math.imul(s, 1103515245) + 12345) | 0;
        return (s >>> 8) % n;
      };
      const pass = new Uint8Array(w * h);
      const cost = new Uint16Array(w * h);
      for (let i = 0; i < w * h; i++) {
        pass[i] = rnd(100) < walls ? 0 : 1;
        cost[i] = varied ? [100, 100, 75, 125, 200][rnd(5)]! : 100;
      }
      return makeNavGrid(w, h, pass, cost, '');
    });

function checkPath(g: NavGrid, tiles: Int32Array): void {
  for (const t of tiles) expect(g.pass[t]).toBe(1);
  for (let i = 1; i < tiles.length; i++) {
    const a = tiles[i - 1]!;
    const b = tiles[i]!;
    const dx = (b % g.w) - (a % g.w);
    const dy = Math.floor(b / g.w) - Math.floor(a / g.w);
    expect(Math.max(Math.abs(dx), Math.abs(dy))).toBe(1);
    if (dx !== 0 && dy !== 0) {
      // corner rule: both orthogonal neighbours must be open
      expect(g.pass[a + dx]).toBe(1);
      expect(g.pass[a + dy * g.w]).toBe(1);
    }
  }
}

describe('A*', () => {
  it('finds a least-cost path equal to Dijkstra on random grids, valid and never through blocked tiles', () => {
    let reachable = 0;
    let unreachable = 0;
    fc.assert(
      fc.property(gridArb(), fc.nat(), fc.nat(), (g, a, b) => {
        const open: number[] = [];
        g.pass.forEach((p, i) => p && open.push(i));
        if (open.length < 2) return;
        const s = open[a % open.length]!;
        const t = open[b % open.length]!;
        const r = findPath(g, s % g.w, Math.floor(s / g.w), t % g.w, Math.floor(t / g.w));
        const comp = components(g);
        if (comp[s] !== comp[t]) {
          unreachable++;
          // unreachable: partial path ends in the start's region
          expect(r).not.toBeNull();
          expect(r!.partial).toBe(true);
          expect(comp[r!.tiles[r!.tiles.length - 1]!]).toBe(comp[s]);
          checkPath(g, r!.tiles);
          return;
        }
        expect(r).not.toBeNull();
        expect(r!.partial).toBe(false);
        expect(r!.tiles[0]).toBe(s);
        expect(r!.tiles[r!.tiles.length - 1]).toBe(t);
        checkPath(g, r!.tiles);
        expect(r!.cost).toBe(referenceCost(g, s, t));
        reachable++;
      }),
      { numRuns: 300 },
    );
    expect(reachable).toBeGreaterThan(150);
    expect(unreachable).toBeGreaterThan(5);
  });

  it('breaks ties the same way every time and across cache states', () => {
    fc.assert(
      fc.property(gridArb(20), (g) => {
        const open: number[] = [];
        g.pass.forEach((p, i) => p && open.push(i));
        if (open.length < 2) return;
        const s = open[0]!;
        const t = open[open.length - 1]!;
        const q = (): number[] => Array.from(findPath(g, s % g.w, Math.floor(s / g.w), t % g.w, Math.floor(t / g.w))!.tiles);
        expect(q()).toEqual(q());
      }),
      { numRuns: 100 },
    );
  });

  it('cache hits equal misses', () => {
    clearPathCache();
    const g = makeNavGrid(6, 6, new Uint8Array(36).fill(1), new Uint16Array(36).fill(100), 'cache-test');
    const miss = findPath(g, 0, 0, 5, 5)!;
    expect(pathCacheSize()).toBe(1);
    const hit = findPath(g, 0, 0, 5, 5)!;
    expect(Array.from(hit.tiles)).toEqual(Array.from(miss.tiles));
    expect(hit.cost).toBe(miss.cost);
    // a different key (changed grid content) does not collide
    const g2 = makeNavGrid(6, 6, new Uint8Array(36).fill(1), new Uint16Array(36).fill(100), 'cache-test-2');
    g2.pass[14] = 0;
    findPath(g2, 0, 0, 5, 5);
    expect(pathCacheSize()).toBe(2);
    clearPathCache();
  });

  it('goes around walls and is optimal in a known maze', () => {
    // 5x5, wall column x=2 with a gap at y=4
    const pass = new Uint8Array(25).fill(1);
    for (let y = 0; y < 4; y++) pass[y * 5 + 2] = 0;
    const g = makeNavGrid(5, 5, pass, new Uint16Array(25).fill(100));
    const r = findPath(g, 0, 0, 4, 0)!;
    expect(r.partial).toBe(false);
    expect(Array.from(r.tiles).map((t) => [t % 5, Math.floor(t / 5)])).toContainEqual([2, 4]);
    expect(r.cost).toBe(referenceCost(g, 0, 4));
  });

  it('does not cut corners', () => {
    // two blocked tiles diagonal to each other: the diagonal step between the open tiles is not allowed
    const pass = new Uint8Array(9).fill(1);
    pass[1] = 0; // (1,0)
    pass[3] = 0; // (0,1)
    const g = makeNavGrid(3, 3, pass, new Uint16Array(9).fill(100));
    const r = findPath(g, 0, 0, 1, 1);
    expect(r!.partial).toBe(true); // (0,0) is walled in: it can only stay put
    expect(r!.tiles.length).toBe(1);
    pass[3] = 1;
    const g2 = makeNavGrid(3, 3, pass, new Uint16Array(9).fill(100));
    expect(findPath(g2, 0, 0, 1, 1)!.tiles.length).toBe(3); // around the open side, not through the corner
  });

  it('retargets a blocked or out-of-range goal to the nearest reachable tile', () => {
    const pass = new Uint8Array(25).fill(1);
    pass[12] = 0; // centre blocked
    const g = makeNavGrid(5, 5, pass, new Uint16Array(25).fill(100));
    const r = findPath(g, 0, 0, 2, 2)!;
    expect(r.partial).toBe(true);
    const end = r.tiles[r.tiles.length - 1]!;
    expect(g.pass[end]).toBe(1);
    expect(Math.max(Math.abs((end % 5) - 2), Math.abs(Math.floor(end / 5) - 2))).toBe(1);
    const off = findPath(g, 0, 0, 40, -3)!;
    expect(off.partial).toBe(true);
    expect(g.pass[off.tiles[off.tiles.length - 1]!]).toBe(1);
  });

  it('starts from the nearest open tile when the start is inside a wall; returns null on a grid with no open tile', () => {
    const pass = new Uint8Array(9).fill(1);
    pass[4] = 0;
    const g = makeNavGrid(3, 3, pass, new Uint16Array(9).fill(100));
    const r = findPath(g, 1, 1, 2, 2)!;
    expect(g.pass[r.tiles[0]!]).toBe(1);
    const none = makeNavGrid(3, 3, new Uint8Array(9), new Uint16Array(9).fill(100));
    expect(findPath(none, 0, 0, 2, 2)).toBeNull();
  });

  it('nearestTile prefers the smaller distance, then the lower index', () => {
    const pass = new Uint8Array(25);
    pass[0] = 1;
    pass[4] = 1;
    const g = makeNavGrid(5, 5, pass, new Uint16Array(25).fill(100));
    expect(nearestTile(g, 2, 0, 0)).toBe(0);
  });

  it('prefers cheap terrain (roads) over a shorter route through expensive terrain', () => {
    const w = 7;
    const pass = new Uint8Array(w * 3).fill(1);
    const cost = new Uint16Array(w * 3).fill(100);
    for (let x = 1; x < w - 1; x++) cost[1 * w + x] = 400; // middle row is swamp
    for (let x = 0; x < w; x++) cost[x] = 75; // top row is road
    const g = makeNavGrid(w, 3, pass, cost);
    const r = findPath(g, 0, 1, w - 1, 1)!;
    expect(Array.from(r.tiles).some((t) => Math.floor(t / w) === 0)).toBe(true);
    expect(r.cost).toBe(referenceCost(g, 1 * w, 1 * w + w - 1));
  });

  it('waypoint compression keeps corners only and ends on the goal tile centre', () => {
    const g = makeNavGrid(5, 5, new Uint8Array(25).fill(1), new Uint16Array(25).fill(100));
    const r = findPath(g, 0, 0, 4, 0)!;
    expect(toWaypoints(g, r.tiles)).toEqual([4500, 500]);
    const diag = findPath(g, 0, 0, 3, 3)!;
    expect(toWaypoints(g, diag.tiles)).toEqual([3500, 3500]);
    const bent = makeNavGrid(5, 5, new Uint8Array(25).fill(1), new Uint16Array(25).fill(100));
    bent.pass[2 * 5 + 2] = 0;
    const p = toWaypoints(bent, findPath(bent, 0, 2, 4, 2)!.tiles);
    expect(p.length % 2).toBe(0);
    expect(p.slice(-2)).toEqual([4500, 2500]);
  });
});

describe('smoothPath', () => {
  const open = (w: number, h: number): NavGrid => makeNavGrid(w, h, new Uint8Array(w * h).fill(1), new Uint16Array(w * h).fill(100), '');

  it('turns a dog-leg on open ground into one straight segment', () => {
    const g = open(20, 20);
    const r = findPath(g, 1, 2, 15, 7)!;
    expect(r.tiles.length).toBeGreaterThan(3);
    expect(Array.from(smoothPath(g, r.tiles))).toEqual([2 * 20 + 1, 7 * 20 + 15]);
  });

  it('keeps the corner behind a wall', () => {
    const g = open(12, 12);
    for (let y = 0; y < 9; y++) g.pass[y * 12 + 6] = 0;
    const r = findPath(g, 2, 2, 10, 2)!;
    const s = smoothPath(g, r.tiles);
    expect(s.length).toBeGreaterThanOrEqual(3);
    expect(s[0]).toBe(r.tiles[0]);
    expect(s[s.length - 1]).toBe(r.tiles[r.tiles.length - 1]);
  });

  it('never crosses a blocked tile or cuts a corner, and stays a subsequence of the A* path', () => {
    fc.assert(
      fc.property(gridArb(), fc.nat(), fc.nat(), (g, a, b) => {
        const open0 = Array.from({ length: g.w * g.h }, (_, i) => i).filter((i) => g.pass[i]);
        if (open0.length < 2) return;
        const s = open0[a % open0.length]!;
        const t = open0[b % open0.length]!;
        const r = findPath(g, s % g.w, Math.floor(s / g.w), t % g.w, Math.floor(t / g.w));
        if (!r) return;
        const sm = smoothPath(g, r.tiles);
        expect(sm[0]).toBe(r.tiles[0]);
        expect(sm[sm.length - 1]).toBe(r.tiles[r.tiles.length - 1]);
        let k = 0;
        for (const tile of sm) {
          while (k < r.tiles.length && r.tiles[k] !== tile) k++;
          expect(k).toBeLessThan(r.tiles.length);
        }
        // every smoothed segment is walkable cell by cell (sampled densely along the centre line)
        for (let i = 1; i < sm.length; i++) {
          const ax = (sm[i - 1]! % g.w) + 0.5;
          const ay = Math.floor(sm[i - 1]! / g.w) + 0.5;
          const bx = (sm[i]! % g.w) + 0.5;
          const by = Math.floor(sm[i]! / g.w) + 0.5;
          for (let q = 0; q <= 64; q++) {
            const x = Math.floor(ax + ((bx - ax) * q) / 64);
            const y = Math.floor(ay + ((by - ay) * q) / 64);
            expect(g.pass[y * g.w + x]).toBe(1);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});
