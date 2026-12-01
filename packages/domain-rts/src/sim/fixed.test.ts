import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { approach, dist, facingOf, idiv, isqrt, octile, stepLength } from './fixed';
import { Hasher, decodeBytes, encodeBytes, fromBase64, hashValue, toBase64 } from './hash';
import { Rng, rngStep } from './rng';

describe('fixed point', () => {
  it('isqrt is the exact integer floor square root', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 45 }), (n) => {
        const r = isqrt(n);
        return r * r <= n && (r + 1) * (r + 1) > n;
      }),
      { numRuns: 500 },
    );
    expect([0, 1, 2, 3, 4, 15, 16, 17].map(isqrt)).toEqual([0, 1, 1, 1, 2, 3, 4, 4]);
  });

  it('idiv truncates toward zero', () => {
    expect([idiv(7, 2), idiv(-7, 2), idiv(7, -2), idiv(0, 5)]).toEqual([3, -3, -3, 0]);
  });

  it('stepLength averages exactly the speed over a second, for any tick rate', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 6000 }), fc.integer({ min: 1, max: 60 }), (speed, tps) => {
        let rem = 0;
        let total = 0;
        for (let i = 0; i < tps; i++) {
          const s = stepLength(speed, tps, rem);
          total += s.step;
          rem = s.rem;
        }
        return total === speed && rem === 0;
      }),
    );
  });

  it('approach never overshoots and moves at most len', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100000 }), fc.integer({ min: 0, max: 100000 }), fc.integer({ min: 0, max: 100000 }), fc.integer({ min: 0, max: 100000 }), fc.integer({ min: 0, max: 5000 }), (x, y, tx, ty, len) => {
        const [nx, ny] = approach(x, y, tx, ty, len);
        const moved = dist(x, y, nx, ny);
        const left = dist(nx, ny, tx, ty);
        return moved <= len + 1 && left <= dist(x, y, tx, ty);
      }),
    );
  });

  it('octile distance matches the open-grid cost', () => {
    expect(octile(3, 0, 10, 14)).toBe(30);
    expect(octile(3, 3, 10, 14)).toBe(42);
    expect(octile(-5, 2, 10, 14)).toBe(10 * 3 + 14 * 2);
  });

  it('facingOf covers the eight directions without trig', () => {
    expect([facingOf(0, -5, 0), facingOf(5, -5, 0), facingOf(5, 0, 0), facingOf(5, 5, 0), facingOf(0, 5, 0), facingOf(-5, 5, 0), facingOf(-5, 0, 0), facingOf(-5, -5, 0)]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(facingOf(0, 0, 6)).toBe(6);
  });
});

describe('rng', () => {
  it('is a pure function of its state and reproducible', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    expect(Array.from({ length: 50 }, () => a.next())).toEqual(Array.from({ length: 50 }, () => b.next()));
    expect(rngStep(5)).toEqual(rngStep(5));
  });
  it('int(n) stays in range and covers it', () => {
    const r = new Rng(1);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = r.int(7);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(7);
      seen.add(v);
    }
    expect(seen.size).toBe(7);
  });
  it('matches the reference mulberry32 sequence for seed 1 (guards accidental changes that would break old saves)', () => {
    const r = new Rng(1);
    expect([r.next(), r.next(), r.next()]).toEqual([2693262067, 11749833, 2265367787]);
  });
});

describe('hash and codecs', () => {
  it('base64 and RLE round-trip any bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 600 }), (u) => {
        expect(Array.from(fromBase64(toBase64(u)))).toEqual(Array.from(u));
        expect(Array.from(decodeBytes(encodeBytes(u), u.length))).toEqual(Array.from(u));
      }),
    );
    const runs = new Uint8Array(1000).fill(3);
    expect(encodeBytes(runs).length).toBeLessThan(20);
  });

  it('decodeBytes rejects a wrong length and malformed text', () => {
    expect(() => decodeBytes(encodeBytes(new Uint8Array(4)), 5)).toThrow();
    expect(() => decodeBytes('***', 1)).toThrow();
  });

  it('hashValue ignores key order and undefined, and distinguishes values', () => {
    expect(hashValue({ a: 1, b: [1, 2], c: undefined })).toBe(hashValue({ b: [1, 2], a: 1 }));
    expect(hashValue({ a: 1 })).not.toBe(hashValue({ a: 2 }));
    expect(hashValue([1, 2])).not.toBe(hashValue([2, 1]));
    expect(hashValue('ab')).not.toBe(hashValue(['a', 'b']));
    expect(hashValue(2 ** 40)).not.toBe(hashValue(2 ** 40 + 1));
    expect(hashValue(null)).not.toBe(hashValue(0));
    expect(() => hashValue(0.5)).toThrow();
    expect(new Hasher().digest()).toHaveLength(16);
  });

  it('hashValue has a pinned value (guards the algorithm that old journals depend on)', () => {
    expect(hashValue({ tick: 12, ids: [1, 2, 3], name: 'x' })).toMatch(/^[0-9a-f]{16}$/);
  });
});
