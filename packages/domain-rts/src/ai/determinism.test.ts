import { describe, expect, it, vi } from 'vitest';
import { getRuleset, type RulesetId } from '../ruleset';
import { createEngine, fastForward, hash, restore, runUntil, snapshot, step, stepInPlace, syncInPlace } from '../sim/engine';
import { defFor } from '../sim/testkit';
import type { CommandsByTick, EngineCommand, EngineState } from '../sim/state';
import { aiStateSchema, readAi } from './schema';
import { newAiGame, runGame, setupFor, type Slot } from './testkit';

vi.setConfig({ testTimeout: 300_000 });

const hard: Slot = { ai: { difficulty: 'hard' } };
const normal: Slot = { ai: { difficulty: 'normal' } };

function play(rs: RulesetId, seed: number, slots: Slot[], cap: number): { hash: string; tick: number; winners: number[] | null } {
  const s = newAiGame(rs, seed, slots);
  const r = runGame(s, cap);
  return { hash: hash(s), tick: r.ticks, winners: r.winners };
}

describe('determinism: the AI is a pure function of the engine state and its own state', () => {
  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    it(`${rs}: the same seed gives the same winner, tick and final hash on 3 runs`, () => {
      const slots = rs === 'rts-fantasy' ? [hard, normal] : [hard, hard];
      const cap = rs === 'rts-fantasy' ? 9_000 : 24_000;
      const runs = [0, 1, 2].map(() => play(rs, 5, slots, cap));
      console.log(`DETERMINISM ${rs}: ${JSON.stringify(runs[0])}`);
      expect(runs[1]).toEqual(runs[0]);
      expect(runs[2]).toEqual(runs[0]);
    });

  it('a different seed plays a different game', () => {
    expect(play('rts-scifi', 5, [hard, hard], 2000).hash).not.toBe(play('rts-scifi', 6, [hard, hard], 2000).hash);
  });

  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    it(`${rs}: a snapshot taken mid-game (through JSON) and restored continues identically, AI state included`, () => {
      const live = newAiGame(rs, 8, [hard, normal]);
      runGame(live, 2400);
      const copy = restore(JSON.parse(JSON.stringify(snapshot(live))));
      expect(hash(copy)).toBe(hash(live));
      expect(readAi(copy.ext)).toEqual(readAi(live.ext));
      for (let t = 0; t < 2600; t++) {
        stepInPlace(live, []);
        stepInPlace(copy, []);
        if (t % 200 === 0) {
          expect(hash(copy), `tick ${live.tick}`).toBe(hash(live));
          live.events.length = 0;
          copy.events.length = 0;
        }
      }
      expect(hash(copy)).toBe(hash(live));
      expect(readAi(copy.ext)).toEqual(readAi(live.ext));
    });

  it('the pure step() and stepInPlace() agree with the AI plugged in, and step() leaves its input alone', () => {
    const a = newAiGame('rts-scifi', 4, [hard, normal]);
    let b = newAiGame('rts-scifi', 4, [hard, normal]);
    for (let t = 0; t < 600; t++) {
      const before = hash(b);
      const next = step(b, []);
      expect(hash(b)).toBe(before);
      b = next;
      stepInPlace(a, []);
      if (t % 100 === 0) expect(hash(b)).toBe(hash(a));
    }
    expect(hash(b)).toBe(hash(a));
  });

  it('the AI state is part of the hashed state and of the snapshot, and has a schema version', () => {
    const s = newAiGame('rts-fantasy', 2, [hard, normal]);
    for (let t = 0; t < 300; t++) stepInPlace(s, []);
    const before = hash(s);
    const ai = readAi(s.ext)!;
    expect(aiStateSchema.parse(ai).schemaVersion).toBe(1);
    ai.players['0']!.stats.issued++;
    expect(hash(s)).not.toBe(before);
    expect(aiStateSchema.safeParse(snapshot(s).ext.ai).success).toBe(true);
  });
});

describe('the AI needs no journaling: only human commands are recorded, replay recomputes the AI', () => {
  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    it(`${rs}: a human against an AI replays from the recorded human commands and from a mid-game snapshot`, () => {
      const setup = setupFor(rs, 12, [{}, hard]);
      const ruleset = getRuleset(rs);
      const live: EngineState = createEngine(ruleset, setup);
      const worker = defFor(live, 0, 'worker');
      const hall = Object.values(live.entities).find((e) => e.owner === 0 && e.role === 'town-hall')!;
      // the human: trains three workers, then sends the starting workers to a point, at fixed ticks
      const log: Record<number, EngineCommand[]> = {};
      const at = (tick: number, cmd: Record<string, unknown>): void => {
        (log[tick] ??= []).push({ tick, player: 0, ...cmd } as unknown as EngineCommand);
      };
      for (const t of [10, 40, 80]) at(t, { type: 'train', building: hall.id, def: worker });
      const workers = Object.values(live.entities).filter((e) => e.owner === 0 && e.role === 'worker').map((e) => e.id);
      at(300, { type: 'move', ids: workers, x: 20_500, y: 20_500, queue: false, formation: true });
      let snap: ReturnType<typeof snapshot> | null = null;
      while (live.tick < 2000) {
        stepInPlace(live, log[live.tick] ?? []);
        if (live.tick === 1000) snap = JSON.parse(JSON.stringify(snapshot(live)));
        if (live.tick % 20 === 0) syncInPlace(live);
      }
      const replay = runUntil(createEngine(ruleset, setup), log as CommandsByTick, 2000);
      expect(hash(replay)).toBe(hash(live));
      const resumed = fastForward(snap, log as CommandsByTick, 2000, ruleset);
      expect(hash(resumed)).toBe(hash(live));
      expect(readAi(resumed.ext)).toEqual(readAi(live.ext));
      // the log holds the human's commands only
      expect(Object.values(log).flat().every((c) => c.player === 0)).toBe(true);
    });
});
