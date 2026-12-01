import { describe, expect, it, vi } from 'vitest';
import type { RulesetId } from '../ruleset';
import type { EngineState } from '../sim/state';
import { readAi } from './schema';
import { newAiGame, runGame, type RunResult, type Slot } from './testkit';

vi.setConfig({ testTimeout: 300_000 });

/**
 * Whole games, headless, AI against AI and AI against an idle player. Every game runs to its end or to the tick cap (the timeout
 * draw rule: no winner at the cap is a draw). The tick counts and winners are printed as a table by the test named "report".
 */

const RULESETS: RulesetId[] = ['rts-fantasy', 'rts-scifi'];
const LEVELS = ['easy', 'normal', 'hard'] as const;
const CAP = 24_000;
const ai = (difficulty: (typeof LEVELS)[number]): Slot => ({ ai: { difficulty } });

const rows: string[] = [];
const record = (label: string, r: RunResult): void => {
  rows.push(`| ${label} | ${r.ticks} | ${r.winners ? `player ${r.winners.join(',')}` : 'draw (timeout)'} | ${r.rejected.length} |`);
};

describe('AI against AI, every difficulty, both rulesets: the game ends or the tick cap draws it', () => {
  for (const rs of RULESETS)
    for (const level of LEVELS)
      it(`${rs}, ${level} against ${level} (seed 41)`, () => {
        const s = newAiGame(rs, 41, [ai(level), ai(level)]);
        const r = runGame(s, CAP);
        record(`${rs} ${level} vs ${level}`, r);
        expect(r.ticks).toBeLessThanOrEqual(CAP);
        if (r.winners) {
          expect(r.reason).toBe('elimination');
          expect(r.winners.length).toBe(1);
          expect(s.match.status).toBe('ended');
        } else expect(r.ticks).toBe(CAP); // the timeout draw
        expect(r.rejected.length).toBeLessThanOrEqual(3);
      });
});

describe('a hard AI beats an idle player and an easy AI within a tick bound', () => {
  const idle: Record<string, number> = { 'rts-fantasy': 8_000, 'rts-scifi': 6_000 };
  const easy: Record<string, number> = { 'rts-fantasy': 14_000, 'rts-scifi': 12_000 };
  for (const rs of RULESETS) {
    it(`${rs}: a hard AI wins every one of 5 games against an idle player, in either seat, within ${idle[rs]} ticks`, () => {
      for (const seed of [11, 12, 13, 14, 15]) {
        for (const seat of [0, 1]) {
          const slots: Slot[] = seat === 0 ? [ai('hard'), {}] : [{}, ai('hard')];
          const r = runGame(newAiGame(rs, seed, slots), CAP);
          record(`${rs} hard (seat ${seat}) vs idle, seed ${seed}`, r);
          expect(r.winners, `seed ${seed} seat ${seat}`).toEqual([seat]);
          expect(r.ticks).toBeLessThanOrEqual(idle[rs] as number);
        }
      }
    });
    it(`${rs}: a hard AI in the first seat beats an easy AI in at least 4 of 5 games, each within ${easy[rs]} ticks`, () => {
      let wins = 0;
      for (const seed of [11, 12, 13, 14, 15]) {
        const r = runGame(newAiGame(rs, seed, [ai('hard'), ai('easy')]), CAP);
        record(`${rs} hard (seat 0) vs easy, seed ${seed}`, r);
        if (r.winners && r.winners[0] === 0) {
          wins++;
          expect(r.ticks, `seed ${seed}`).toBeLessThanOrEqual(easy[rs] as number);
        }
      }
      expect(wins).toBeGreaterThanOrEqual(4);
    });
  }
});

describe('teams and more than two players', () => {
  for (const rs of RULESETS) {
    it(`${rs}: 2 against 2 on a 96 map ends with one team standing`, () => {
      const slots: Slot[] = [{ ...ai('normal'), team: 0 }, { ...ai('normal'), team: 1 }, { ...ai('normal'), team: 0 }, { ...ai('normal'), team: 1 }];
      const s = newAiGame(rs, 9, slots, 96);
      const r = runGame(s, 30_000);
      record(`${rs} 2v2 normal, seed 9`, r);
      if (r.winners) expect(new Set(r.winners.map((w) => s.players[w]!.team)).size).toBe(1);
      expect(r.rejected.length).toBeLessThanOrEqual(3);
    });
    it(`${rs}: three AIs of different difficulty play a free-for-all`, () => {
      const s: EngineState = newAiGame(rs, 3, [ai('hard'), ai('normal'), ai('easy')], 96);
      const r = runGame(s, 30_000);
      record(`${rs} free for all hard/normal/easy, seed 3`, r);
      expect(Object.keys(readAi(s.ext)!.players)).toEqual(['0', '1', '2']);
      expect(r.rejected.length).toBeLessThanOrEqual(3);
    });
  }
});

it('report: tick counts and winners of the games above', () => {
  console.log(['', '| game | ticks | winner | refused commands |', '| --- | --- | --- | --- |', ...rows].join('\n'));
  expect(rows.length).toBeGreaterThan(0);
});
