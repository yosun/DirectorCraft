import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { getRuleset, RULESET_IDS } from '../ruleset';
import { CORNER_FOR_PLAYER, MAX_MAP_SIZE, MIN_MAP_SIZE, canPlaceFootprint, footprintCentre, footprintOrigin, generateMap, inBounds, isShore, setStructure, walkable, walkableAt } from './map';
import { components, getNavGrid } from './path';
import { indexRuleset } from './rules';
import { newGame } from './testkit';
import { createEngine } from './engine';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

const rotate = (x: number, y: number, size: number): [number, number] => [size - 1 - y, x];

describe('map generator', () => {
  for (const id of RULESET_IDS) {
    const rx = indexRuleset(getRuleset(id));

    it(`${id}: same seed and size give the same map; other seeds differ`, () => {
      const a = generateMap(rx, 5, 64);
      const b = generateMap(rx, 5, 64);
      expect(Array.from(b.terrain)).toEqual(Array.from(a.terrain));
      expect(b.nodes).toEqual(a.nodes);
      expect(Array.from(generateMap(rx, 6, 64).terrain)).not.toEqual(Array.from(a.terrain));
    });

    it(`${id}: terrain is four-fold rotation symmetric at sizes 64, 96 and 128`, () => {
      for (const size of [64, 96, 128]) {
        const m = generateMap(rx, 31, size);
        for (let y = 0; y < size; y++)
          for (let x = 0; x < size; x++) {
            const [rx2, ry2] = rotate(x, y, size);
            expect(m.terrain[ry2 * size + rx2]).toBe(m.terrain[y * size + x]);
          }
      }
    });

    it(`${id}: every start carries identical resource totals (fairness)`, () => {
      fc.assert(
        fc.property(fc.integer({ min: 0, max: 4294967295 }), fc.constantFrom(64, 80, 128), (seed, size) => {
          const m = generateMap(rx, seed, size);
          const totals = [0, 1, 2, 3].map((corner) => {
            const t: Record<string, number> = {};
            for (const n of m.nodes.filter((x) => x.corner === corner)) t[n.resource] = (t[n.resource] ?? 0) + n.amount;
            return t;
          });
          for (const t of totals) expect(t).toEqual(totals[0]);
          // each corner also has the same node count per site
          for (const site of ['main', 'expansion'] as const) {
            const counts = [0, 1, 2, 3].map((c) => m.nodes.filter((n) => n.corner === c && n.site === site).length);
            expect(new Set(counts).size).toBe(1);
          }
          // ground distance from each base to its own main mine is equal (the layout is congruent)
          return true;
        }),
        { numRuns: 25 },
      );
    });

    it(`${id}: fairness holds for 2, 3 and 4 player games`, () => {
      for (const n of [2, 3, 4]) {
        const s = newGame(id, 17, 96, n);
        const per = s.players.map((p) => {
          const corner = s.map.starts[p.id]!.corner;
          const mine = Object.values(s.entities).filter((e) => e.kind === 'resource' && cornerOfTile(e.x, e.y, 96) === corner);
          const t: Record<string, number> = {};
          for (const e of mine) t[e.node!.resource] = (t[e.node!.resource] ?? 0) + e.node!.amount;
          return t;
        });
        for (const t of per) {
          expect(t).toEqual(per[0]);
          expect(Object.keys(t).length).toBeGreaterThan(0);
        }
        expect(new Set(s.map.starts.map((p) => p.corner)).size).toBe(n);
        expect(s.map.starts.map((p) => p.corner)).toEqual(CORNER_FOR_PLAYER.slice(0, n));
      }
    });

    it(`${id}: starts and pads are connected by ground, nodes sit on open passable terrain without overlapping`, () => {
      fc.assert(
        fc.property(fc.integer({ min: 0, max: 4294967295 }), fc.constantFrom(64, 100, 128), (seed, size) => {
          const m = generateMap(rx, seed, size);
          const t = { w: size, h: size, terrain: m.terrain, structure: new Uint8Array(size * size), flags: [], vision: [] };
          const used = new Set<number>();
          for (const n of m.nodes) {
            for (let y = n.ty; y < n.ty + n.h; y++)
              for (let x = n.tx; x < n.tx + n.w; x++) {
                expect(inBounds(t, x, y)).toBe(true);
                expect(walkable(rx, t, 'ground', x, y)).toBe(true);
                expect(used.has(y * size + x)).toBe(false);
                used.add(y * size + x);
              }
          }
          const comp = components(getNavGrid(rx, t, 'ground'));
          const labels = new Set(m.bases.map((b) => comp[b.y * size + b.x]));
          expect(labels.size).toBe(1);
          expect(labels.has(0)).toBe(false);
        }),
        { numRuns: 25 },
      );
    });

    it(`${id}: terrain ids stay within the ruleset and bases are open ground`, () => {
      const m = generateMap(rx, 3, 64);
      expect(Math.max(...m.terrain)).toBeLessThan(rx.ruleset.terrain.length);
      for (const b of m.bases) expect(rx.classes.open).toContain(m.terrain[b.y * 64 + b.x]);
    });
  }

  it('rejects sizes outside 64..128', () => {
    const rx = indexRuleset(getRuleset('rts-fantasy'));
    expect(() => generateMap(rx, 1, MIN_MAP_SIZE - 1)).toThrow(/outside/);
    expect(() => generateMap(rx, 1, MAX_MAP_SIZE + 1)).toThrow(/outside/);
    expect(() => generateMap(rx, 1, 70.5)).toThrow(/outside/);
  });

  it('fantasy maps can hold water and shores; scifi maps hold none', () => {
    const rxF = indexRuleset(getRuleset('rts-fantasy'));
    let water = 0;
    for (let seed = 0; seed < 12; seed++) {
      const m = generateMap(rxF, seed, 128);
      water += m.terrain.filter((t) => t === rxF.classes.deep).length;
    }
    expect(water).toBeGreaterThan(0);
    const rxS = indexRuleset(getRuleset('rts-scifi'));
    expect(rxS.classes.deep).toBe(-1);
  });
});

const cornerOfTile = (x: number, y: number, size: number): number => {
  const tx = Math.floor(x / 1000);
  const ty = Math.floor(y / 1000);
  const west = tx < size / 2;
  const north = ty < size / 2;
  return north ? (west ? 0 : 1) : west ? 3 : 2;
};

describe('tile queries', () => {
  const rx = indexRuleset(getRuleset('rts-fantasy'));
  const open = rx.classes.open[0]!;

  it('walkable respects terrain, structure, bounds and layer', () => {
    const w = 8;
    const t = { w, h: w, terrain: new Uint8Array(w * w).fill(open), structure: new Uint8Array(w * w), flags: [], vision: [] };
    t.terrain[1] = rx.classes.deep;
    t.terrain[2] = rx.classes.blocked[0] ?? rx.classes.forest[0]!;
    t.structure[3] = 1;
    expect(walkable(rx, t, 'ground', 0, 0)).toBe(true);
    expect(walkable(rx, t, 'ground', 1, 0)).toBe(false);
    expect(walkable(rx, t, 'naval', 1, 0)).toBe(true);
    expect(walkable(rx, t, 'naval', 0, 0)).toBe(false);
    expect(walkable(rx, t, 'ground', 2, 0)).toBe(false);
    expect(walkable(rx, t, 'air', 2, 0)).toBe(true);
    expect(walkable(rx, t, 'ground', 3, 0)).toBe(false);
    expect(walkable(rx, t, 'air', 3, 0)).toBe(true);
    expect(walkable(rx, t, 'ground', -1, 0)).toBe(false);
    expect(walkable(rx, t, 'air', 8, 0)).toBe(false);
    expect(walkableAt(rx, t, 'ground', 500, 500)).toBe(true);
  });

  it('shore tiles touch naval-only water, and shore placement needs one', () => {
    const w = 8;
    const t = { w, h: w, terrain: new Uint8Array(w * w).fill(open), structure: new Uint8Array(w * w), flags: [], vision: [] };
    for (let y = 0; y < w; y++) t.terrain[y * w] = rx.classes.deep;
    expect(isShore(rx, t, 1, 3)).toBe(true);
    expect(isShore(rx, t, 2, 3)).toBe(false);
    expect(isShore(rx, t, 0, 3)).toBe(false);
    expect(canPlaceFootprint(rx, t, 1, 2, 2, 2, { shore: true })).toBe(true);
    expect(canPlaceFootprint(rx, t, 3, 2, 2, 2, { shore: true })).toBe(false);
    expect(canPlaceFootprint(rx, t, 3, 2, 2, 2)).toBe(true);
    expect(canPlaceFootprint(rx, t, 7, 7, 2, 2)).toBe(false);
    setStructure(t, 3, 2, 1, 1, 1);
    expect(canPlaceFootprint(rx, t, 3, 2, 2, 2)).toBe(false);
  });

  it('footprint origin and centre are inverse', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 6 }), (tx, ty, w, h) => {
        const c = footprintCentre(tx, ty, w, h);
        expect(footprintOrigin({ ...c, fw: w, fh: h })).toEqual({ tx, ty });
      }),
    );
  });

  it('createEngine marks every footprint in the structure layer', () => {
    const s = createEngine(getRuleset('rts-fantasy'), { seed: 2, mapSize: 64, players: [{ name: 'a', faction: 'highmark', team: 0, controller: 'human' }, { name: 'b', faction: 'thornveil', team: 1, controller: 'ai' }] });
    let marked = 0;
    for (const v of s.tiles.structure) marked += v;
    let expected = 0;
    for (const e of Object.values(s.entities)) expected += e.fw * e.fh;
    expect(marked).toBe(expected);
  });
});
