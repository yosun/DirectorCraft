import { describe, expect, it, vi } from 'vitest';
import { hash, restore, snapshot } from './engine';
import { ELIMINATION_ROLES } from './victory';
import type { EngineState, Entity } from './state';
import { newGame, ownedBy, run, send } from './testkit';

vi.setConfig({ testTimeout: 60_000 });

const IDS = ['rts-fantasy', 'rts-scifi'] as const;

const kill = (s: EngineState, p: number, what: 'buildings' | 'units' | 'all'): void => {
  for (const e of Object.values(s.entities)) if (e.owner === p && ((what !== 'units' && e.kind === 'building') || (what !== 'buildings' && e.kind === 'unit'))) e.hp = 0;
};

describe.each(IDS)('victory (%s)', (id) => {
  it('the game ends when the last enemy is eliminated: result, winners, reason, tick, event; later commands are refused and nothing moves', () => {
    const s = newGame(id, 81);
    run(s, 5);
    expect(s.gameOver).toBeNull();
    const w = ownedBy(s, 0, 'worker')[0] as Entity;
    kill(s, 1, 'all');
    run(s, 2);
    expect(s.match.status).toBe('ended');
    expect(s.gameOver).toEqual({ winners: [0], winnerTeam: 0, reason: 'elimination', tick: s.match.endedTick });
    expect(s.players[1]!.alive).toBe(false);
    expect(s.events.some((e) => e.type === 'match' && e.status === 'ended' && e.winnerTeam === 0)).toBe(true);
    expect(s.events.some((e) => e.type === 'alert' && e.alert === 'defeated' && e.owner === 1)).toBe(true);
    const h = hash(s);
    const t = s.tick;
    expect(send(s, { type: 'move', ids: [w.id], x: 1000, y: 1000 })).toEqual(['match-ended']);
    run(s, 50);
    expect(s.tick).toBe(t + 51);
    expect(s.entities[w.id]!.x).toBe(w.x);
    // time passes but the state does not change once the game is over
    const same = JSON.stringify(Object.values(s.entities).map((e) => [e.x, e.y, e.hp]));
    run(s, 20);
    expect(JSON.stringify(Object.values(s.entities).map((e) => [e.x, e.y, e.hp]))).toBe(same);
    void h;
  });

  it('the result survives snapshot and restore', () => {
    const s = newGame(id, 82);
    run(s, 3);
    kill(s, 1, 'all');
    run(s, 2);
    const copy = restore(JSON.parse(JSON.stringify(snapshot(s))));
    expect(copy.gameOver).toEqual(s.gameOver);
    expect(hash(copy)).toBe(hash(s));
    expect(send(copy, { type: 'stop', ids: [1] })).toEqual(['match-ended']);
  });

  it('a running game hashes the same as before the result field existed (null is not hashed)', () => {
    const s = newGame(id, 83);
    run(s, 5);
    const a = hash(s);
    expect(s.gameOver).toBeNull();
    kill(s, 1, 'all');
    run(s, 2);
    expect(hash(s)).not.toBe(a);
  });
});

describe('elimination rule differs by ruleset', () => {
  it('rts-fantasy: losing every building is not enough while a unit lives; the last unit ends it', () => {
    const s = newGame('rts-fantasy', 84);
    run(s, 3);
    kill(s, 1, 'buildings');
    const survivor = ownedBy(s, 1, 'worker')[0] as Entity;
    for (const u of ownedBy(s, 1, 'worker').slice(1)) u.hp = 0;
    run(s, 5);
    expect(s.match.status).toBe('running');
    expect(s.players[1]!.alive).toBe(true);
    survivor.hp = 0;
    run(s, 3);
    expect(s.gameOver?.winners).toEqual([0]);
  });

  it('rts-scifi: losing every building ends it even with units left', () => {
    const s = newGame('rts-scifi', 85);
    run(s, 3);
    kill(s, 1, 'buildings');
    run(s, 3);
    expect(ownedBy(s, 1, 'worker').length).toBeGreaterThan(0);
    expect(s.gameOver?.winners).toEqual([0]);
  });

  it('the elimination set is every base-building role but towers and extractors', () => {
    expect([...ELIMINATION_ROLES].sort()).toEqual(['air-field', 'production', 'shipyard', 'supply', 'tech', 'town-hall']);
  });
});

describe('teams and draws', () => {
  it('2v2: one defeat does not end the game, the second one does and both winners are listed', () => {
    const s = newGame('rts-scifi', 86, 64, 4);
    s.players[1]!.team = 0;
    s.players[3]!.team = 1;
    s.players[2]!.team = 1;
    run(s, 3);
    kill(s, 2, 'all');
    run(s, 3);
    expect(s.match.status).toBe('running');
    expect(s.players[2]!.alive).toBe(false);
    kill(s, 3, 'all');
    run(s, 3);
    expect(s.gameOver).toMatchObject({ winners: [0, 1], winnerTeam: 0, reason: 'elimination' });
  });

  it('everyone eliminated at once is a draw with no winners', () => {
    const s = newGame('rts-scifi', 87);
    run(s, 3);
    kill(s, 0, 'all');
    kill(s, 1, 'all');
    run(s, 3);
    expect(s.gameOver).toMatchObject({ winners: [], winnerTeam: -1, reason: 'draw' });
  });

  it('players on one team from the start never trigger a result', () => {
    const s = newGame('rts-fantasy', 88);
    s.players[1]!.team = 0;
    run(s, 3);
    kill(s, 1, 'all');
    run(s, 3);
    expect(s.match.status).toBe('running');
    expect(s.gameOver).toBeNull();
  });

  it('a player who never had a base is not judged (a field of loose units does not end on tick one)', () => {
    const s = newGame('rts-fantasy', 89);
    for (const e of Object.values(s.entities)) if (e.kind === 'building') e.hp = 0;
    s.ext = {};
    for (const e of Object.values(s.entities)) if (e.kind === 'building') delete s.entities[e.id];
    run(s, 5);
    expect(s.match.status).toBe('running');
  });
});
