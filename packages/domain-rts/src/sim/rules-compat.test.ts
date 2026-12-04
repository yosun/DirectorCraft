import { describe, expect, it, vi } from 'vitest';
import { constructionSystem, repairSystem } from './build';
import { combatSystem } from './combat';
import { deathsSystem } from './combat-deaths';
import { economySystem } from './economy';
import { hash, registerSystem, stepInPlace, unregisterSystem } from './engine';
import { hooksSystem } from './hooks';
import { liftSystem } from './hooks-liftoff';
import { productionSystem } from './production';
import { projectilesSystem } from './projectiles';
import { Rng } from './rng';
import { spellsSystem } from './spells';
import { victorySystem } from './victory';
import { newGame, randomCommands, spawnArmy } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

/**
 * R1's golden hashes (see engine.test.ts) were pinned before the rules systems existed. With every R2 system unplugged the
 * engine must still reproduce them, which shows the R2 changes to state.ts, engine.ts, commands.ts and entities.ts are additive.
 * The pinned values in engine.test.ts were then re-pinned with the rules systems running (energy regeneration alone moves them).
 */
const R2: Array<[string, number, Parameters<typeof registerSystem>[2]]> = [
  ['hooks', 250, hooksSystem],
  ['economy', 300, economySystem],
  ['construction', 380, constructionSystem],
  ['repair', 390, repairSystem],
  ['production', 400, productionSystem],
  ['combat', 500, combatSystem],
  ['spells', 620, spellsSystem],
  ['liftoff', 650, liftSystem],
  ['projectiles', 750, projectilesSystem],
  ['deaths', 800, deathsSystem],
  ['victory', 850, victorySystem],
];

describe('R1 compatibility', () => {
  it('without the rules systems the R1 golden hashes still hold', () => {
    // Re-pinned by the path-smoothing change: units walk straight lines, so index 1 moves; the initial states do not.
    const golden = { 'rts-fantasy': ['1f2f57e888faca16', '5e9e09c2c71effe9'], 'rts-scifi': ['c947806a658dd981', '9bafd2f98d7de0a1'] } as const;
    for (const [n] of R2) unregisterSystem(n);
    try {
      for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
        const s = newGame(id, 1, 64, 2);
        expect(hash(s)).toBe(golden[id][0]);
        spawnArmy(s, 0, 20);
        spawnArmy(s, 1, 20);
        const rng = new Rng(5);
        for (let t = 0; t < 600; t++) stepInPlace(s, t % 12 === 0 ? randomCommands(s, rng, 2) : []);
        expect(hash(s)).toBe(golden[id][1]);
      }
    } finally {
      for (const [n, o, fn] of R2) registerSystem(n, o, fn);
    }
  });
});
