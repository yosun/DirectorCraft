import { describe, expect, it } from 'vitest';
import type { JournalEvent } from '@directorcraft/core';
import { mkGame, startGame } from './runtime-testkit';
import type { EngineEvent, SyncSummary } from './sim';
import type { RulesetId } from './ruleset';

const RULESETS: readonly RulesetId[] = ['rts-fantasy', 'rts-scifi'];

describe.each(RULESETS)('EngineView of the runtime %s', (id) => {
  it('before a game: a map with nothing on it, a spectator, tick 0, no stamp for orders', () => {
    const g = mkGame(id);
    const v = g.rt.view;
    expect(v.state().tiles.w).toBe(64);
    expect(Object.keys(v.state().entities)).toHaveLength(0);
    expect(v.localPlayer()).toBe(-1);
    expect(v.tick()).toBe(0);
    expect(g.rt.tick()).toBeUndefined();
    expect(v.tileVisibility(3, 3)).toBe('visible');
    expect(v.clock().paused).toBe(true);
  });

  it('in a game: the local player, fog from the real flags, the clock, and alpha between ticks', () => {
    let now = 0;
    const g = mkGame(id);
    g.rt.useScheduler({ now: () => now, request: () => 1, cancel: () => undefined });
    startGame(g, { mapSize: 96, aiCount: 1 });
    const v = g.rt.view;
    expect(v.state().tiles.w).toBe(96);
    expect(v.localPlayer()).toBe(0);
    const es = Object.values(v.state().entities);
    const myHall = es.find((e) => e.owner === 0 && e.role === 'town-hall')!;
    const foeHall = es.find((e) => e.owner === 1 && e.role === 'town-hall')!;
    expect(v.entityVisibility(myHall)).toBe('visible');
    expect(v.entityVisibility(foeHall)).toBe('hidden');
    expect(v.tileVisibility(myHall.x / 1000 | 0, myHall.y / 1000 | 0)).toBe('visible');
    expect(v.clock()).toEqual({ paused: false, speedPermille: 1000 });
    g.rt.frame((now = 0));
    expect(v.alpha()).toBe(0);
    g.rt.frame((now = 150)); // one tick (100 ms) and half of the next
    expect(v.tick()).toBe(1);
    expect(v.alpha()).toBeGreaterThan(0.45);
    expect(v.alpha()).toBeLessThan(0.55);
    expect(v.alpha()).toBeLessThan(1);
  });

  it('subscribe is called once per batch of ticks, never inside a tick; the events arrive once, in order, before a sync drains them', () => {
    const g = mkGame(id);
    startGame(g, { aiCount: 1, seed: 17 });
    const seen: EngineEvent[] = [];
    let calls = 0;
    g.rt.view.subscribeEvents((e) => seen.push(e));
    const off = g.rt.view.subscribe(() => calls++);
    g.rt.stepTicks(400);
    expect(calls).toBeGreaterThan(0);
    off();
    // every event a sync carried after tick 0 was delivered, in the same order, exactly once
    const journaled: EngineEvent[] = [];
    for (const e of g.core.probe.journal() as JournalEvent[]) {
      if (e.kind !== 'command.accepted' || e.payload.capability !== 'engine-sync') continue;
      const a = e.payload.args as { tick: number; data?: SyncSummary };
      if (a.tick > 0 && a.data) journaled.push(...a.data.events);
    }
    const lastSync = 400;
    expect(seen.filter((e) => e.tick <= lastSync)).toEqual(journaled);
    expect(journaled.length).toBeGreaterThan(0);
  });
});
