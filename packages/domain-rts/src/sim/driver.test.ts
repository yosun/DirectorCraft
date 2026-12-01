import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { MAX_SPEED_PERMILLE, MIN_SPEED_PERMILLE, TICK_UNIT, advance, clampSpeed, createDriver, createDriverState, setHidden, setPaused, setSpeed, type DriverState } from './driver';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

const run = (d: DriverState, frames: number[]): { state: DriverState; ticks: number[] } => {
  const ticks: number[] = [];
  let s = d;
  for (const f of frames) {
    const r = advance(s, f);
    s = r.state;
    ticks.push(r.ticks);
  }
  return { state: s, ticks };
};

describe('fixed-step driver', () => {
  it('runs 10 ticks per second at 1x: 100 ms is one tick, with no drift over a minute of 16.67 ms frames', () => {
    const { ticks } = run(createDriverState(10), Array.from({ length: 3600 }, () => 1000 / 60));
    expect(ticks.reduce((a, b) => a + b, 0)).toBe(600);
    expect(Math.max(...ticks)).toBeLessThanOrEqual(1);
  });

  it('speed multiplies the tick rate exactly (0.5x to 4x)', () => {
    for (const [permille, expected] of [[500, 300], [1000, 600], [2000, 1200], [4000, 2400]] as const) {
      const d = setSpeed(createDriverState(10, { maxTicksPerAdvance: 50 }), permille);
      const { ticks } = run(d, Array.from({ length: 3600 }, () => 1000 / 60));
      expect(ticks.reduce((a, b) => a + b, 0)).toBe(expected);
    }
  });

  it('clamps the speed to 0.5x..4x and ignores nonsense', () => {
    expect([clampSpeed(1), clampSpeed(99999), clampSpeed(NaN), clampSpeed(1500.4)]).toEqual([MIN_SPEED_PERMILLE, MAX_SPEED_PERMILLE, 1000, 1500]);
  });

  it('pause yields no ticks and keeps no backlog; resuming starts clean', () => {
    let d = setPaused(createDriverState(10), true);
    expect(run(d, [100, 100, 5000]).ticks).toEqual([0, 0, 0]);
    d = setPaused(d, false);
    expect(advance(d, 100).ticks).toBe(1);
    // a pause in the middle of an accumulating tick does not lose the partial tick
    let e = advance(createDriverState(10), 60).state;
    e = setPaused(e, true);
    e = advance(e, 1000).state;
    e = setPaused(e, false);
    expect(advance(e, 40).ticks).toBe(1);
  });

  it('caps catch-up per call and drops the backlog instead of carrying it', () => {
    const d = createDriverState(10, { maxTicksPerAdvance: 3, maxFrameMs: 10_000 });
    const r = advance(d, 2000); // 20 ticks due
    expect(r.ticks).toBe(3);
    expect(r.state.dropped).toBe(17);
    expect(advance(r.state, 0).ticks).toBe(0); // nothing owed afterwards
    expect(r.state.acc).toBeLessThan(TICK_UNIT);
  });

  it('a long stall is clamped to maxFrameMs', () => {
    const d = createDriverState(10);
    expect(advance(d, 60_000).ticks).toBe(2); // 250 ms at 10 tps
  });

  it('a hidden tab pauses instead of catching up, and the first call after it is ignored', () => {
    let d = createDriverState(60, { maxTicksPerAdvance: 100, maxFrameMs: 100_000 });
    d = advance(d, 10).state;
    d = setHidden(d, true);
    expect(run(d, [1000, 1000, 30_000]).ticks).toEqual([0, 0, 0]);
    d = setHidden(d, false);
    const first = advance(d, 30_000); // the host's last timestamp is stale: this gap is not game time
    expect(first.ticks).toBe(0);
    expect(advance(first.state, 1000 / 60).ticks).toBe(1);
  });

  it('ignores negative, NaN and infinite elapsed times', () => {
    const d = createDriverState(10);
    expect(run(d, [-5, NaN, Infinity, -Infinity]).ticks).toEqual([0, 0, 0, 0]);
  });

  it('rejects bad configuration', () => {
    expect(() => createDriverState(0)).toThrow();
    expect(() => createDriverState(10.5)).toThrow();
    expect(() => createDriverState(10, { maxTicksPerAdvance: 0 })).toThrow();
  });

  it('wrapper object behaves like the functions', () => {
    const d = createDriver(10);
    expect(d.advance(100)).toBe(1);
    d.setSpeed(2000);
    expect(d.advance(100)).toBe(2);
    d.setPaused(true);
    expect(d.advance(100)).toBe(0);
    d.setPaused(false);
    d.setHidden(true);
    expect(d.advance(100)).toBe(0);
    expect(d.state.speedPermille).toBe(2000);
  });
});

describe('driver properties', () => {
  const frames = fc.array(fc.float({ min: 0, max: 400, noNaN: true }), { maxLength: 80 });
  const tps = fc.integer({ min: 1, max: 60 });
  const speed = fc.integer({ min: 500, max: 4000 });

  it('ticks per call never exceed the cap and are never negative; the accumulator stays below one tick', () => {
    fc.assert(
      fc.property(tps, speed, fc.integer({ min: 1, max: 12 }), frames, (t, sp, cap, fs) => {
        let d = setSpeed(createDriverState(t, { maxTicksPerAdvance: cap }), sp);
        for (const f of fs) {
          const r = advance(d, f);
          expect(r.ticks).toBeGreaterThanOrEqual(0);
          expect(r.ticks).toBeLessThanOrEqual(cap);
          expect(r.state.acc).toBeGreaterThanOrEqual(0);
          expect(r.state.acc).toBeLessThan(TICK_UNIT);
          d = r.state;
        }
      }),
    );
  });

  it('without a cap or clamp hit, total ticks equal floor(total time x rate), whatever the frame split', () => {
    fc.assert(
      fc.property(tps, speed, fc.array(fc.integer({ min: 0, max: 200 }), { maxLength: 60 }), (t, sp, fs) => {
        let d = setSpeed(createDriverState(t, { maxTicksPerAdvance: 1_000_000, maxFrameMs: 250 }), sp);
        let total = 0;
        let micro = 0;
        for (const f of fs) {
          const r = advance(d, f);
          d = r.state;
          total += r.ticks;
          micro += f * 1000;
        }
        expect(total).toBe(Math.floor((micro * t * sp) / TICK_UNIT));
      }),
    );
  });

  it('splitting a frame in two never changes the total by more than the rounding of one tick', () => {
    fc.assert(
      fc.property(tps, speed, fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 100 }), (t, sp, ms, cut) => {
        const base = setSpeed(createDriverState(t, { maxTicksPerAdvance: 1000 }), sp);
        const whole = advance(base, ms).ticks;
        const a = advance(base, Math.min(cut, ms));
        const split = a.ticks + advance(a.state, ms - Math.min(cut, ms)).ticks;
        expect(split).toBe(whole);
      }),
    );
  });

  it('pause and hidden never produce ticks and never change the accumulator', () => {
    fc.assert(
      fc.property(tps, speed, frames, fc.boolean(), (t, sp, fs, hidden) => {
        let d = setSpeed(createDriverState(t), sp);
        d = hidden ? setHidden(d, true) : setPaused(d, true);
        for (const f of fs) {
          const r = advance(d, f);
          expect(r.ticks).toBe(0);
          expect(r.state.acc).toBe(d.acc);
        }
      }),
    );
  });

  it('is deterministic: the same frame list gives the same tick list', () => {
    fc.assert(
      fc.property(tps, speed, frames, (t, sp, fs) => {
        const mk = (): number[] => run(setSpeed(createDriverState(t), sp), fs).ticks;
        expect(mk()).toEqual(mk());
      }),
    );
  });
});
