import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore } from '@directorcraft/core';
import { mountRts } from './runtime-browser';
import { registerRtsFantasy } from './register';

/** A window with only what the adapter touches: frames made by hand, a visibility state, listeners. */
function fakeWindow() {
  let now = 0;
  let next = 1;
  const frames = new Map<number, (t: number) => void>();
  const listeners = new Map<string, Set<() => void>>();
  const doc = {
    visibilityState: 'visible' as 'visible' | 'hidden',
    addEventListener: (n: string, f: () => void) => void (listeners.get(n) ?? listeners.set(n, new Set()).get(n)!).add(f),
    removeEventListener: (n: string, f: () => void) => void listeners.get(n)?.delete(f),
  };
  const win = {
    document: doc,
    performance: { now: () => now },
    requestAnimationFrame: (cb: (t: number) => void) => (frames.set(next, cb), next++),
    cancelAnimationFrame: (h: number) => void frames.delete(h),
  };
  return {
    win: win as unknown as Window,
    doc,
    frame(ms: number) {
      now += ms;
      const [h, cb] = [...frames].at(0) ?? [];
      if (h === undefined || !cb) return;
      frames.delete(h);
      cb(now);
    },
    pending: () => frames.size,
    listeners: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    hide: (hidden: boolean) => {
      doc.visibilityState = hidden ? 'hidden' : 'visible';
      listeners.get('visibilitychange')?.forEach((f) => f());
    },
  };
}

describe('browser adapter', () => {
  it('runs the game on frames, pauses while the tab is hidden, and stops cleanly', () => {
    const w = fakeWindow();
    const reg = registerRtsFantasy();
    const core = createCore({ registrations: [reg], clock: createManualClock(1), store: createMemoryStore() });
    const m = mountRts(reg, core, w.win);
    expect(w.pending()).toBe(1);
    expect(m.tick()).toBeUndefined();
    core.dispatch({ commandId: 's', domain: 'rts-fantasy', capability: 'start-skirmish', entityIds: [], args: { aiCount: 0 } });
    w.frame(0);
    for (let i = 0; i < 20; i++) w.frame(100);
    expect(m.tick()).toBe(20);
    w.hide(true);
    for (let i = 0; i < 20; i++) w.frame(100);
    expect(m.tick()).toBe(20);
    w.hide(false);
    w.frame(5000); // the first frame after the tab comes back is discarded, not caught up
    for (let i = 0; i < 5; i++) w.frame(100);
    expect(m.tick()).toBe(25);
    m.dispose();
    expect(w.pending()).toBe(0);
    expect(w.listeners()).toBe(0);
  });

  it('refuses a registration that is not an RTS domain', () => {
    const core = createCore({ registrations: [{ domain: 'x' }], clock: createManualClock(1), store: createMemoryStore() });
    expect(() => mountRts({ domain: 'x' }, core, fakeWindow().win)).toThrow(/not made by/);
  });
});
