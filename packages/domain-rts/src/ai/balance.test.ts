import { describe, expect, it, vi } from 'vitest';
import type { RulesetId } from '../ruleset';
import { FACTIONS, newAiGame, runGame } from './testkit';

vi.setConfig({ testTimeout: 600_000 });

/**
 * Faction balance (G-RTS-130, G-RTS-131). Equal Hard AIs play each matchup in mirrored seats: seeds 1 to 4, and in each seed
 * both seat assignments, so 8 games per ruleset. A game that reaches the tick cap is a draw. The bar: neither faction wins
 * more than 70 percent of the games and neither wins none. Everything is deterministic, so the numbers below are what the data
 * gives; a change to unit or building numbers that breaks the bar shows up here. Measured over seeds 1 to 12 (24 games) the
 * split was highmark 12, thornveil 12, no draw, and halcyon 14, hollow 5, 5 draws.
 */

const CAP = 24_000;
const SEEDS = [1, 2, 3, 4];

describe('equal hard AIs, mirrored seats: no faction wins more than 70 percent and none wins zero', () => {
  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    it(`${rs}: ${FACTIONS[rs][0]} against ${FACTIONS[rs][1]}, ${SEEDS.length * 2} games`, () => {
      const [a, b] = FACTIONS[rs];
      const wins: Record<string, number> = { [a]: 0, [b]: 0 };
      let draws = 0;
      const lines: string[] = [];
      for (const seed of SEEDS)
        for (const flip of [false, true]) {
          const seats = flip ? [b, a] : [a, b];
          const r = runGame(newAiGame(rs, seed, seats.map((faction) => ({ faction, ai: { difficulty: 'hard' as const } }))), CAP);
          const winner = r.winners ? (seats[r.winners[0] as number] as string) : null;
          if (winner) wins[winner]!++;
          else draws++;
          lines.push(`seed ${seed}${flip ? ' (swapped)' : ''}: ${winner ?? 'draw'} at ${r.ticks}`);
        }
      const games = SEEDS.length * 2;
      console.log(`balance ${rs}: ${a} ${wins[a]}, ${b} ${wins[b]}, draws ${draws}\n  ${lines.join('\n  ')}`);
      for (const f of [a, b]) {
        expect(wins[f], `${f} wins none`).toBeGreaterThan(0);
        expect((wins[f] as number) * 100, `${f} wins more than 70 percent`).toBeLessThanOrEqual(games * 70);
      }
    });
});
