/** Injected time source. The core never reads wall-clock time itself. */
export interface Clock {
  now(): number;
}

/** Injected id source for caller-side ids (command ids). The core derives its own ids from command ids. */
export interface IdGenerator {
  next(prefix: string): string;
}

export interface ManualClock extends Clock {
  set(t: number): void;
  advance(dt: number): number;
}

export function createManualClock(start = 0): ManualClock {
  let t = start;
  return {
    now: () => t,
    set: (v) => {
      t = v;
    },
    advance: (dt) => (t += dt),
  };
}

export function createCounterIds(start = 1): IdGenerator {
  let n = start;
  return { next: (prefix) => `${prefix}-${n++}` };
}
