import { describe, expect, it } from 'vitest';
import { dryRun } from './capabilities-orders';
import { getRuleset } from './ruleset';
import { defFor, newGame, ownedBy, run, setStock } from './sim/testkit';
import type { Entity } from './sim/state';

describe('dryRun: the card says when the next larva comes (F-04)', () => {
  it('"No larva is ready yet (next in N s)" with the count, and the plain sentence for other refusals', () => {
    const s = newGame('rts-scifi', 71);
    setStock(s, 1, { minerals: 9000, gas: 9000 });
    const nest = ownedBy(s, 1, 'town-hall')[0] as Entity;
    const worker = defFor(s, 1, 'worker');
    run(s, 2);
    s.players[1]!.supply.cap = 100;
    const rs = getRuleset('rts-scifi');
    const train = { player: 1, type: 'train', building: nest.id, def: worker, tick: s.tick } as never;
    expect(dryRun(s, rs, [train])).toBeNull(); // one larva is ready
    nest.data.lv = 0;
    nest.data.lt = 30;
    expect(dryRun(s, rs, [train])).toBe('No larva is ready yet (next in 8 s). The nest holds 0 of 3.');
  });
});
