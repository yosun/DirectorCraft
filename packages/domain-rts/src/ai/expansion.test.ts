import { describe, expect, it, vi } from 'vitest';
import type { RulesetId } from '../ruleset';
import { dist2 } from '../sim/fixed';
import type { Entity } from '../sim/state';
import { newAiGame, runGame } from './testkit';

vi.setConfig({ testTimeout: 120_000 });

/**
 * Expansion. A Normal or Hard AI takes a second resource site: a new town hall on an unclaimed mine, when its economy allows.
 * Each game is the AI against an idle player, with the AI's own attack waves switched off so the game is still running when the
 * hall goes up. The stated times are ticks (10 per second): a second town hall stands, under construction or finished, by tick
 * 6,000 (10 minutes) and is finished by tick 7,500, within 11 tiles of a mine more than 14 tiles from the main hall. Measured over 5 seeds the placement came at 2,900 to 5,700 and the finish at
 * 4,200 to 6,900.
 */

const NO_WAVES = { waveBase: 100_000, waveStep: 0, waveMax: 100_000, harass: 0 };
const PLACED_BY = 6_000;
const FINISHED_BY = 7_500;

describe('a Normal or Hard AI expands to a second mine', () => {
  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    for (const level of ['normal', 'hard'] as const)
      it(`${rs}, ${level}: a second town hall stands by tick ${PLACED_BY} on a mine the first one does not serve, finished by ${FINISHED_BY} (5 seeds)`, () => {
        for (const seed of [1, 2, 3, 4, 5]) {
          const s = newAiGame(rs, seed, [{ ai: { difficulty: level, tune: NO_WAVES } }, {}]);
          let placed = -1;
          let finished = -1;
          runGame(s, FINISHED_BY, (st) => {
            if (st.tick % 10 !== 0 || finished >= 0) return;
            const halls = Object.values(st.entities).filter((e: Entity) => e.owner === 0 && e.kind === 'building' && e.role === 'town-hall' && e.hp > 0);
            if (halls.length >= 2 && placed < 0) placed = st.tick;
            if (halls.filter((h) => h.construction === null).length >= 2) finished = st.tick;
          });
          expect(placed, `seed ${seed}: placed`).toBeGreaterThanOrEqual(0);
          expect(placed, `seed ${seed}: placed`).toBeLessThanOrEqual(PLACED_BY);
          expect(finished, `seed ${seed}: finished`).toBeGreaterThanOrEqual(0);
          // the new hall stands within 10 tiles of a mine that lies more than 14 tiles from the main hall: a site the main hall does not serve
          const halls = Object.values(s.entities).filter((e) => e.owner === 0 && e.kind === 'building' && e.role === 'town-hall' && e.hp > 0);
          expect(halls.length, `seed ${seed}: halls`).toBe(2);
          const [main, second] = halls as [Entity, Entity];
          const mines = Object.values(s.entities).filter((e) => e.kind === 'resource' && e.role === 'node-mined');
          const site = mines.filter((n) => dist2(main.x, main.y, n.x, n.y) > 14 * 14 * 1000 * 1000 && dist2(second.x, second.y, n.x, n.y) <= 11 * 11 * 1000 * 1000);
          expect(site.length, `seed ${seed}: an unclaimed mine near the new hall`).toBeGreaterThan(0);
        }
      });

  it('an Easy AI does not expand (one base is part of its difficulty)', () => {
    const s = newAiGame('rts-fantasy', 1, [{ ai: { difficulty: 'easy', tune: NO_WAVES } }, {}]);
    runGame(s, 7_500);
    expect(Object.values(s.entities).filter((e) => e.owner === 0 && e.kind === 'building' && e.role === 'town-hall').length).toBe(1);
  });
});
