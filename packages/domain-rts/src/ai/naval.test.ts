import { describe, expect, it, vi } from 'vitest';
import { getRuleset, type RulesetId } from '../ruleset';
import { stepInPlace, syncInPlace } from '../sim/engine';
import { isShore } from '../sim/map';
import { indexRuleset } from '../sim/rules';
import type { EngineState, Entity } from '../sim/state';
import { readAi } from './schema';
import { newAiGame, paintSea, type Slot } from './testkit';
import { observe } from './view';

vi.setConfig({ testTimeout: 300_000 });

/**
 * Naval AI on a water map. The generated maps have lakes that mostly belong to one corner, so the tests paint a sea between the
 * two bases (`paintSea`) and play whole games headless. The land waves of the AI under test are switched off (`NO_WAVES`) where the
 * question is what the fleet does alone.
 */

const NO_WAVES = { waveBase: 100_000, waveStep: 0, waveMax: 100_000, harass: 0 };
const SHIPS = ['warbarque', 'wavecleaver'];
const RS: RulesetId = 'rts-fantasy';
const hard = (faction: string, tune: Record<string, number> = {}): Slot => ({ faction, ai: { difficulty: 'hard', tune } });

interface Log {
  tick: number;
  /** First tick a finished building of this definition stood, by `owner:def`. */
  built: Record<string, number>;
  /** Warships trained, by owner. */
  trained: number[];
  /** Warship deaths, by owner. */
  lost: number[];
  refused: string[];
  s: EngineState;
}

function play(slots: Slot[], seed: number, cap: number, sea = true): Log {
  const s = newAiGame(RS, seed, slots, 64);
  if (sea) paintSea(RS, s);
  const log: Log = { tick: 0, built: {}, trained: slots.map(() => 0), lost: slots.map(() => 0), refused: [], s };
  while (s.tick < cap && s.match.status === 'running') {
    stepInPlace(s, []);
    if (s.tick % 20 !== 0) continue;
    for (const e of syncInPlace(s).events) {
      if (e.type === 'spawn' && SHIPS.includes(e.defId)) log.trained[e.owner]!++;
      if (e.type === 'death' && SHIPS.includes(e.defId)) log.lost[e.owner]!++;
      if (e.type === 'rejected') log.refused.push(`${e.tick} p${e.player} ${e.command} ${e.reason}`);
    }
    for (const k in s.entities) {
      const e = s.entities[k] as Entity;
      if (e.kind === 'building' && e.construction === null && e.hp > 0) log.built[`${e.owner}:${e.defId}`] ??= s.tick;
    }
  }
  log.tick = s.tick;
  return log;
}

const FACTIONS: Array<{ faction: string; yard: string; rig: string; ship: string; hall: string }> = [
  { faction: 'highmark', yard: 'dockyard', rig: 'tar-rig', ship: 'warbarque', hall: 'crown-hall' },
  { faction: 'thornveil', yard: 'slipway', rig: 'pitch-well', ship: 'wavecleaver', hall: 'moot-hall' },
];
const OTHER: Record<string, string> = { highmark: 'thornveil', thornveil: 'highmark' };

describe('naval AI on a map whose water reaches the enemy (hard, both factions)', () => {
  for (const f of FACTIONS) {
    it(`${f.faction}: builds a ${f.yard} on the shore by tick 6,000, a ${f.rig} for the oil, and trains at least 2 warships by tick 9,000`, () => {
      const log = play([hard(f.faction, NO_WAVES), { faction: OTHER[f.faction] as string }], 5, 9_000);
      const yardAt = log.built[`0:${f.yard}`];
      expect(yardAt, 'yard finished').toBeDefined();
      expect(yardAt as number).toBeLessThanOrEqual(6_000);
      expect(log.built[`0:${f.rig}`], 'extractor finished').toBeDefined();
      expect(log.trained[0]).toBeGreaterThanOrEqual(2);
      // the yard stands on the shore: a footprint tile touches deep water
      const rx = indexRuleset(getRuleset(RS));
      const yard = Object.values(log.s.entities).find((e) => e.owner === 0 && e.defId === f.yard) as Entity;
      let shore = false;
      for (let y = 0; y < yard.fh; y++) for (let x = 0; x < yard.fw; x++) if (isShore(rx, log.s.tiles, Math.trunc(yard.x / 1000 - yard.fw / 2) + x, Math.trunc(yard.y / 1000 - yard.fh / 2) + y)) shore = true;
      expect(shore).toBe(true);
      expect(log.refused.length).toBeLessThanOrEqual(3);
    });

    it(`${f.faction}: its ships alone, without any land wave, destroy the idle enemy's shore town hall by tick 14,000`, () => {
      const log = play([hard(f.faction, NO_WAVES), { faction: OTHER[f.faction] as string }], 5, 14_000);
      const enemyHall = FACTIONS.find((x) => x.faction === OTHER[f.faction])!.hall;
      expect(Object.values(log.s.entities).some((e) => e.owner === 1 && e.defId === enemyHall && e.hp > 0), 'enemy hall still stands').toBe(false);
      expect(log.trained[0]).toBeGreaterThanOrEqual(2);
      expect(log.refused.length).toBeLessThanOrEqual(3);
    });
  }

  for (const f of FACTIONS)
    it(`${f.faction}: trains a transport once two warships float, loads ground units at the yard and lands them beside the enemy's shore (load and unload orders)`, () => {
      const s = newAiGame(RS, 5, [hard(f.faction, NO_WAVES), { faction: OTHER[f.faction] as string }], 64);
      paintSea(RS, s);
      const boat = f.ship === 'warbarque' ? 'cargo-hulk' : 'tideferry';
      let carried = 0;
      let landed = 0;
      const enemy = s.map.starts[1]!;
      while (s.tick < 14_000 && s.match.status === 'running') {
        stepInPlace(s, []);
        if (s.tick % 20 !== 0) continue;
        syncInPlace(s);
        for (const k in s.entities) {
          const e = s.entities[k] as Entity;
          if (e.owner === 0 && e.defId === boat && Array.isArray(e.data.cargo)) carried = Math.max(carried, e.data.cargo.length);
          // a land unit of the AI standing within 14 tiles of the enemy start, with no land wave in the game, came by boat
          if (e.owner === 0 && e.kind === 'unit' && e.layer === 'ground' && e.role !== 'worker' && Math.max(Math.abs(e.x / 1000 - enemy.x), Math.abs(e.y / 1000 - enemy.y)) <= 14) landed++;
        }
      }
      expect(carried, 'passengers aboard at some tick').toBeGreaterThanOrEqual(2);
      expect(landed, 'ground units seen beside the enemy base').toBeGreaterThan(0);
    });

  it('two hard AIs on the same sea both build yards and fleets, and their ships fight (warships are sunk on at least one side)', () => {
    const log = play([hard('highmark'), hard('thornveil')], 5, 12_000);
    expect(log.built['0:dockyard']).toBeDefined();
    expect(log.built['1:slipway']).toBeDefined();
    expect(log.trained[0]).toBeGreaterThanOrEqual(1);
    expect(log.trained[1]).toBeGreaterThanOrEqual(1);
    expect(log.lost[0]! + log.lost[1]!).toBeGreaterThanOrEqual(1);
    expect(log.refused.length).toBeLessThanOrEqual(6);
  });

  it('no sea, no ships: on generated maps where the water does not reach the enemy neither side builds a yard (6 seeds)', () => {
    for (const seed of [1, 2, 4, 6, 7, 8]) {
      const log = play([hard('highmark'), hard('thornveil')], seed, 8_000, false);
      expect(Object.keys(log.built).filter((k) => /dockyard|slipway|tar-rig|pitch-well/.test(k)), `seed ${seed}`).toEqual([]);
      expect(log.trained).toEqual([0, 0]);
    }
  });

  it('easy never plays naval, even on the sea map', () => {
    const log = play([{ faction: 'highmark', ai: { difficulty: 'easy' } }, { faction: 'thornveil' }], 5, 8_000);
    expect(Object.keys(log.built).filter((k) => k.startsWith('0:') && /dockyard|tar-rig/.test(k))).toEqual([]);
    expect(log.trained[0]).toBe(0);
  });

  it('the ships are kept apart from the land army: the AI view lists them as ships, never as army', () => {
    const log = play([hard('highmark', NO_WAVES), { faction: 'thornveil' }], 5, 9_000);
    const rx = indexRuleset(getRuleset(RS));
    const view = observe(log.s, rx, readAi(log.s.ext)!.players['0']!);
    expect(view.ships.length).toBeGreaterThan(0);
    expect(view.ships.every((u) => u.layer === 'naval')).toBe(true);
    expect(view.army.some((u) => u.layer === 'naval')).toBe(false);
  });
});
