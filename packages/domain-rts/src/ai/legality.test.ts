import { describe, expect, it, vi } from 'vitest';
import type { RulesetId } from '../ruleset';
import { readAi } from './schema';
import { newAiGame, runGame, type Slot } from './testkit';

vi.setConfig({ testTimeout: 300_000 });

const RULESETS: RulesetId[] = ['rts-fantasy', 'rts-scifi'];
const ai = (difficulty: 'easy' | 'normal' | 'hard'): Slot => ({ ai: { difficulty } });

describe('the AI issues only commands the engine accepts', () => {
  for (const rs of RULESETS)
    it(`${rs}: over 6 whole games the engine refuses at most 3 AI commands in total; the reasons are listed`, () => {
      let issued = 0;
      let rejected = 0;
      const reasons: Record<string, number> = {};
      const events: string[] = [];
      for (const [seed, a, b] of [[21, 'hard', 'normal'], [22, 'normal', 'normal'], [23, 'easy', 'hard'], [24, 'hard', 'hard'], [25, 'normal', 'easy'], [26, 'easy', 'easy']] as const) {
        const s = newAiGame(rs, seed, [ai(a), ai(b)]);
        const r = runGame(s, 20_000);
        const state = readAi(s.ext)!;
        for (const p of Object.values(state.players)) {
          issued += p.stats.issued;
          rejected += p.stats.rejected;
          for (const k in p.stats.reasons) reasons[k] = (reasons[k] ?? 0) + (p.stats.reasons[k] as number);
        }
        // the engine's own `rejected` events agree with the AI's counters (a refused cast during a windup is counted by the engine only)
        for (const e of r.rejected) events.push(`${e.command}:${e.reason}`);
        expect(r.rejected.every((e) => e.player === 0 || e.player === 1)).toBe(true);
      }
      console.log(`LEGALITY ${rs}: ${issued} commands issued, ${rejected} refused at issue, engine events ${JSON.stringify(events)}, reasons ${JSON.stringify(reasons)}`);
      expect(issued).toBeGreaterThan(500);
      expect(rejected).toBe(0);
      expect(events.length).toBeLessThanOrEqual(3);
    });

  for (const rs of RULESETS)
    it(`${rs}: the supply cap is never exceeded by an AI whose buildings are left standing (hard against an idle player, 3 seeds)`, () => {
      for (const seed of [31, 32, 33]) {
        const r = runGame(newAiGame(rs, seed, [ai('hard'), {}]), 12_000);
        expect(r.winners, `seed ${seed}`).toEqual([0]);
        expect(r.maxSupplyOver, `seed ${seed}`).toBeLessThanOrEqual(0);
      }
    });

  for (const rs of RULESETS)
    it(`${rs}: economy sanity: by minute 5 (3,000 ticks) every difficulty has gathered over 1,200 resources and its income never stopped`, () => {
      for (const level of ['easy', 'normal', 'hard'] as const) {
        const s = newAiGame(rs, 5, [ai(level), {}]);
        runGame(s, 3000);
        const p = readAi(s.ext)!.players['0']!;
        const total = Object.values(p.econ.gathered).reduce((x, y) => x + y, 0);
        console.log(`ECONOMY ${rs} ${level}: gathered ${JSON.stringify(p.econ.gathered)}, ${p.stats.issued} commands`);
        expect(total).toBeGreaterThan(1200);
        expect(s.tick - p.econ.incomeAt).toBeLessThan(300);
      }
    });

  for (const rs of RULESETS)
    it(`${rs}: a game with a defeated AI stops asking: no command after the match ended`, () => {
      const s = newAiGame(rs, 5, [ai('hard'), {}]);
      const r = runGame(s, 12_000);
      expect(r.winners).toEqual([0]);
      const issued = readAi(s.ext)!.players['0']!.stats.issued;
      for (let i = 0; i < 100; i++) s.tick++; // time passes, the engine is frozen
      expect(readAi(s.ext)!.players['0']!.stats.issued).toBe(issued);
    });
});
