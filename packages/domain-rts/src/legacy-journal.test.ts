import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMemoryStore, type JournalEvent } from '@directorcraft/core';
import { mkGame, reload } from './runtime-testkit';

/**
 * A game saved before units walked string-pulled paths (commit c78a8ce) no longer replays to its recorded hashes. It still loads and plays,
 * says so once, and journals a fresh snapshot at its first tick past the old marks, so the next reload agrees with the record.
 * The fixture is the golden journal of that older build (a practice game, 760 ticks, orders after the last snapshot).
 */
const fx = JSON.parse(readFileSync(new URL('./testing/legacy-pathing-rts-scifi.json', import.meta.url).pathname, 'utf8')) as { journal: JournalEvent[] };

describe('a saved game from an older build', () => {
  it('loads as diverged, plays on, and a reload after the first ticks no longer diverges', () => {
    let g = mkGame('rts-scifi', createMemoryStore(fx.journal.slice()));
    expect(g.rt.status()).toMatchObject({ kind: 'running', diverged: true });
    g.rt.stepTicks(3);
    const tick = g.rt.tick()!;
    const hash = g.rt.engineHash();
    g = reload(g);
    expect(g.rt.status()).toMatchObject({ kind: 'running', diverged: false });
    expect(g.core.engineHealth()[0]).toMatchObject({ status: 'ok', mismatches: [] });
    g.rt.stepTicks(tick - g.rt.tick()!);
    expect(g.rt.engineHash()).toBe(hash);
    g.rt.stepTicks(400);
    const t2 = g.rt.tick()!;
    const h2 = g.rt.engineHash();
    g = reload(g);
    expect(g.rt.status().diverged).toBe(false);
    g.rt.stepTicks(t2 - g.rt.tick()!);
    expect(g.rt.engineHash()).toBe(h2);
  });

  it('a paused diverged game journals nothing until it runs', () => {
    const store = createMemoryStore(fx.journal.slice());
    const before = store.load().length;
    const g = mkGame('rts-scifi', store);
    expect(g.rt.status().diverged).toBe(true);
    expect(store.load().length).toBe(before);
    expect(g.spy.calls).toBe(0);
  });
});
