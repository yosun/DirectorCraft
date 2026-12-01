/**
 * Seeded PRNG (mulberry32). The whole state is one uint32 held in the engine state (`state.rng`), so snapshots carry it
 * and replays reproduce it. Functions take and return the state value; the engine wraps them in `nextRandom(state)`.
 *
 * shortcut: period 2^32, which is far above the draws one game makes (about 10^6). Switch to a 128-bit generator if a ruleset needs more.
 */

/** Advances `s` and returns [nextState, value] where value is a uint32. */
export function rngStep(s: number): [number, number] {
  const next = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(next ^ (next >>> 15), 1 | next);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [next, (t ^ (t >>> 14)) >>> 0];
}

/** A small stateful wrapper for code that builds something from a seed (the map generator). It owns its own state. */
export class Rng {
  constructor(public s: number) {
    this.s = s | 0;
  }
  next(): number {
    const [n, v] = rngStep(this.s);
    this.s = n;
    return v;
  }
  /** Uniform integer in [0, n) by rejection sampling, so there is no modulo bias. */
  int(n: number): number {
    if (n <= 1) return 0;
    const limit = 4294967296 - (4294967296 % n);
    for (;;) {
      const v = this.next();
      if (v < limit) return v % n;
    }
  }
  /** Uniform integer in [lo, hi]. */
  range(lo: number, hi: number): number {
    return lo + this.int(hi - lo + 1);
  }
  /** True with probability `pct` percent. */
  chance(pct: number): boolean {
    return this.int(100) < pct;
  }
}
