import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { removeEntity, spawnBuilding, spawnNode, spawnUnit } from './entities';
import { hash, rulesetOf, stepInPlace } from './engine';
import { FLAG_EXPLORED, FLAG_VISIBLE, cloneState, type EngineState } from './state';
import { applyCircle, circleOffsets, isEntityExploredBy, isEntityVisibleTo, isTileExplored, isTileVisible, rebuildVision, tileFlags, updateFog } from './fog';
import { indexRuleset } from './rules';
import { Rng } from './rng';
import { emptyField, newGame, randomCommands, spawnArmy } from './testkit';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

const rxOf = (s: EngineState) => indexRuleset(rulesetOf(s));
const at = (s: EngineState, def: string, tx: number, ty: number, owner = 0) => spawnUnit(s, rxOf(s), def, owner, tx * 1000 + 500, ty * 1000 + 500);
const exploredCount = (s: EngineState, p: number): number => s.tiles.flags[p]!.reduce((n, f) => n + (f & FLAG_EXPLORED ? 1 : 0), 0);

describe('vision circle', () => {
  it('is a blocking-free, symmetric disc', () => {
    for (let r = 1; r <= 12; r++) {
      const offs = circleOffsets(r);
      const set = new Set<string>();
      for (let i = 0; i < offs.length; i += 2) set.add(`${offs[i]},${offs[i + 1]}`);
      expect(set.has('0,0')).toBe(true);
      expect(set.has(`${r},0`)).toBe(true);
      expect(set.has(`${r + 1},0`)).toBe(false);
      for (const k of set) {
        const [x, y] = k.split(',').map(Number) as [number, number];
        for (const m of [`${-x},${y}`, `${x},${-y}`, `${y},${x}`]) expect(set.has(m)).toBe(true);
        expect(x * x + y * y).toBeLessThanOrEqual(r * r + r);
      }
    }
  });

  it('a unit sees its sight radius and nothing beyond; the rest stays dark', () => {
    const s = emptyField('rts-fantasy');
    const u = at(s, 'shieldsman', 30, 30); // sight 4
    updateFog(s);
    expect(u.vis).toEqual({ x: 30, y: 30, r: 4 });
    expect(isTileVisible(s, 0, 30, 30)).toBe(true);
    expect(isTileVisible(s, 0, 34, 30)).toBe(true);
    expect(isTileVisible(s, 0, 35, 30)).toBe(false);
    expect(isTileVisible(s, 0, 34, 33)).toBe(false); // 16+9 = 25 > 4*4+4
    expect(isTileVisible(s, 0, 33, 33)).toBe(true); // 9+9 = 18 <= 20
    expect(isTileVisible(s, 0, 32, 32)).toBe(true);
    expect(isTileVisible(s, 1, 30, 30)).toBe(false); // the other player sees nothing
    expect(isTileVisible(s, 0, -1, 30)).toBe(false);
    expect(tileFlags(s, 0, 999, 999)).toBe(0);
  });
});

describe('incremental update', () => {
  it('explored never shrinks, visible implies explored, and exploring grows, over a long random game', () => {
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      const s = newGame(id, 5, 64, 2);
      spawnArmy(s, 0, 30);
      spawnArmy(s, 1, 30);
      const rng = new Rng(3);
      let prev = [s.tiles.flags[0]!.slice(), s.tiles.flags[1]!.slice()];
      const first = [exploredCount(s, 0), exploredCount(s, 1)];
      let shrank = 0;
      let visibleUnexplored = 0;
      for (let t = 0; t < 300; t++) {
        stepInPlace(s, t % 10 === 0 ? randomCommands(s, rng, 3) : []);
        for (let p = 0; p < 2; p++) {
          const f = s.tiles.flags[p]!;
          for (let i = 0; i < f.length; i++) {
            if (prev[p]![i]! & FLAG_EXPLORED && !(f[i]! & FLAG_EXPLORED)) shrank++;
            if (f[i]! & FLAG_VISIBLE && !(f[i]! & FLAG_EXPLORED)) visibleUnexplored++;
          }
        }
        prev = [s.tiles.flags[0]!.slice(), s.tiles.flags[1]!.slice()];
      }
      expect(shrank).toBe(0);
      expect(visibleUnexplored).toBe(0);
      expect(exploredCount(s, 0)).toBeGreaterThan(first[0]!);
      expect(exploredCount(s, 1)).toBeGreaterThan(first[1]!);
    }
  });

  it('incremental counters equal a full rebuild from the entities at every step', () => {
    const s = newGame('rts-fantasy', 9, 64, 2);
    spawnArmy(s, 0, 40);
    spawnArmy(s, 1, 40);
    const rng = new Rng(11);
    for (let t = 0; t < 300; t++) {
      stepInPlace(s, t % 8 === 0 ? randomCommands(s, rng, 3) : []);
      if (t % 20 === 0) {
        const oracle = cloneState(s);
        rebuildVision(oracle);
        for (let p = 0; p < 2; p++) {
          expect(Array.from(s.tiles.vision[p]!)).toEqual(Array.from(oracle.tiles.vision[p]!));
          expect(Array.from(s.tiles.flags[p]!)).toEqual(Array.from(oracle.tiles.flags[p]!));
        }
      }
    }
  });

  it('property: any sequence of add/remove circles leaves counters equal to the sum, and visible = counter above 0', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ x: fc.integer({ min: -3, max: 24 }), y: fc.integer({ min: -3, max: 24 }), r: fc.integer({ min: 1, max: 6 }) }), { maxLength: 12 }), (circles) => {
        const s = emptyField('rts-fantasy');
        for (const c of circles) applyCircle(s, 0, c.x, c.y, c.r, 1);
        const sum = new Uint16Array(s.tiles.w * s.tiles.h);
        for (const c of circles) {
          const offs = circleOffsets(c.r);
          for (let k = 0; k < offs.length; k += 2) {
            const x = c.x + offs[k]!;
            const y = c.y + offs[k + 1]!;
            if (x >= 0 && y >= 0 && x < s.tiles.w && y < s.tiles.h) sum[y * s.tiles.w + x]!++;
          }
        }
        expect(Array.from(s.tiles.vision[0]!)).toEqual(Array.from(sum));
        for (let i = 0; i < sum.length; i++) expect((s.tiles.flags[0]![i]! & FLAG_VISIBLE) !== 0).toBe(sum[i]! > 0);
        const explored = exploredCount(s, 0);
        for (const c of circles) applyCircle(s, 0, c.x, c.y, c.r, -1);
        expect(s.tiles.vision[0]!.every((v) => v === 0)).toBe(true);
        expect(s.tiles.flags[0]!.every((f) => (f & FLAG_VISIBLE) === 0)).toBe(true);
        expect(exploredCount(s, 0)).toBe(explored); // explored stays
      }),
      { numRuns: 60 },
    );
  });

  it('removing an entity subtracts its vision but keeps the ground explored', () => {
    const s = emptyField('rts-fantasy');
    const u = at(s, 'shieldsman', 20, 20);
    updateFog(s);
    expect(isTileVisible(s, 0, 22, 20)).toBe(true);
    removeEntity(s, u.id);
    expect(isTileVisible(s, 0, 22, 20)).toBe(false);
    expect(isTileExplored(s, 0, 22, 20)).toBe(true);
    expect(s.tiles.vision[0]!.every((v) => v === 0)).toBe(true);
  });

  it('a changed sight radius (upgrade) is picked up on the next update', () => {
    const s = emptyField('rts-fantasy');
    const u = at(s, 'bowman', 20, 20); // sight 5
    updateFog(s);
    expect(isTileVisible(s, 0, 26, 20)).toBe(false);
    u.sight = 6;
    updateFog(s);
    expect(isTileVisible(s, 0, 26, 20)).toBe(true);
  });
});

describe('visibility queries', () => {
  it('own and allied entities are always visible, enemies only inside vision, buildings by any footprint tile', () => {
    const s = emptyField('rts-fantasy', 64, 3);
    s.players[1]!.team = 0; // players 0 and 1 are allies, 2 is the enemy
    s.players[2]!.team = 1;
    const rx = rxOf(s);
    const watcher = at(s, 'shieldsman', 20, 20); // sight 4
    const ally = at(s, 'shieldsman', 50, 50, 1);
    const near = at(s, 'shieldsman', 23, 20, 2);
    const far = at(s, 'shieldsman', 40, 20, 2);
    const hall = spawnBuilding(s, rx, 'granary', 2, 24, 19, true); // 2x2 at tiles 24..25 x 19..20
    const hidden = spawnBuilding(s, rx, 'granary', 2, 40, 40, true);
    updateFog(s);
    expect(isEntityVisibleTo(s, 0, watcher)).toBe(true);
    expect(isEntityVisibleTo(s, 0, ally)).toBe(true);
    expect(isEntityVisibleTo(s, 0, near)).toBe(true);
    expect(isEntityVisibleTo(s, 0, far)).toBe(false);
    expect(isEntityVisibleTo(s, 0, hall)).toBe(true); // tile (24,20) is 4 away
    expect(isEntityVisibleTo(s, 0, hidden)).toBe(false);
    expect(isEntityVisibleTo(s, 2, ally)).toBe(false);
    expect(isEntityVisibleTo(s, 2, near)).toBe(true);
    // team vision: the ally's circle also lights the map for player 0
    expect(isTileVisible(s, 0, 50, 50)).toBe(true);
    expect(isTileVisible(s, 2, 50, 50)).toBe(false);
    // buildings and nodes stay known once explored
    expect(isEntityExploredBy(s, 0, hall)).toBe(true);
    expect(isEntityExploredBy(s, 0, hidden)).toBe(false);
    watcher.x = 60500;
    updateFog(s);
    expect(isEntityVisibleTo(s, 0, hall)).toBe(false);
    expect(isEntityExploredBy(s, 0, hall)).toBe(true);
  });

  it('neutral nodes are visible only through vision and are known once explored', () => {
    const s = emptyField('rts-fantasy');
    const node = spawnNode(s, { resource: 'gold', role: 'node-mined', tx: 24, ty: 20, w: 3, h: 3, amount: 100, corner: 0, site: 'main' });
    at(s, 'shieldsman', 22, 21);
    updateFog(s);
    expect(isEntityVisibleTo(s, 0, node)).toBe(true);
    expect(node.vis.r).toBe(0);
  });

  it('fog bits take part in the state hash', () => {
    const a = emptyField('rts-fantasy');
    const b = emptyField('rts-fantasy');
    at(a, 'shieldsman', 10, 10);
    at(b, 'shieldsman', 10, 10);
    updateFog(a);
    updateFog(b);
    expect(hash(a)).toBe(hash(b));
    b.tiles.flags[0]![5] = FLAG_EXPLORED;
    expect(hash(a)).not.toBe(hash(b));
  });
});
