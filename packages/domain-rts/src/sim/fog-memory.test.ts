import { describe, expect, it, vi } from 'vitest';
import { removeEntity, spawnBuilding, spawnUnit } from './entities';
import { hash, restore, rulesetOf, snapshot, stepInPlace } from './engine';
import { isBuildingRemembered, seenBuildings, updateFog } from './fog';
import { indexRuleset } from './rules';
import { emptyField } from './testkit';
import type { EngineState } from './state';

vi.setConfig({ testTimeout: 60_000 });

const rxOf = (s: EngineState) => indexRuleset(rulesetOf(s));

/** Player 0 has a scout at (10, 10); player 1 owns a hall 2x2 at tiles 20..21 (fantasy granary, 2x2). */
const scene = () => {
  const s = emptyField('rts-fantasy');
  const rx = rxOf(s);
  const scout = spawnUnit(s, rx, 'shieldsman', 0, 20_500, 20_500); // sees radius 4 around tile (20, 20)
  const hut = spawnBuilding(s, rx, 'granary', 1, 22, 20, true);
  updateFog(s);
  return { s, rx, scout, hut };
};

describe('fog memory (G-RTS-132)', () => {
  it('a building that was seen and is now in explored dark ground is remembered as it was last seen', () => {
    const { s, scout, hut } = scene();
    expect(seenBuildings(s, 0).map((b) => b.id)).toEqual([hut.id]);
    hut.hp -= 100; // damaged while in view: the record follows
    updateFog(s);
    const hpSeen = hut.hp;
    expect(seenBuildings(s, 0)[0]!.hp).toBe(hpSeen);
    // the scout walks away: the ground is explored but dark
    scout.x = 40_500;
    scout.y = 40_500;
    updateFog(s);
    expect(isBuildingRemembered(s, 0, hut.id)).toBe(true);
    // the hut is repaired out of sight: the memory keeps the old state
    hut.hp = hut.maxHp;
    updateFog(s);
    expect(seenBuildings(s, 0)[0]).toMatchObject({ d: hut.defId, o: 1, hp: hpSeen, mh: hut.maxHp, w: 2, h: 2 });
  });

  it('a building destroyed while unseen still shows until the player sees the spot again', () => {
    const { s, scout, hut } = scene();
    scout.x = 40_500;
    scout.y = 40_500;
    updateFog(s);
    removeEntity(s, hut.id);
    updateFog(s);
    expect(s.entities[hut.id]).toBeUndefined();
    expect(seenBuildings(s, 0).map((b) => b.id)).toEqual([hut.id]);
    for (let i = 0; i < 5; i++) stepInPlace(s, []);
    expect(seenBuildings(s, 0).map((b) => b.id), 'time passing does not clear it').toEqual([hut.id]);
  });

  it('seeing the spot again clears a destroyed building, and refreshes a standing one', () => {
    const { s, scout, hut } = scene();
    scout.x = 40_500;
    scout.y = 40_500;
    updateFog(s);
    removeEntity(s, hut.id);
    updateFog(s);
    scout.x = 20_500;
    scout.y = 20_500;
    updateFog(s);
    expect(seenBuildings(s, 0)).toEqual([]);
    expect('seen' in s.ext, 'an empty memory leaves no key behind').toBe(false);
  });

  it('a moved building leaves its old spot on the list until that spot is seen empty', () => {
    const { s, scout, hut } = scene();
    scout.x = 40_500;
    scout.y = 40_500;
    updateFog(s);
    hut.x = 50_000; // lifted off and landed elsewhere, out of sight
    hut.y = 50_000;
    updateFog(s);
    expect(seenBuildings(s, 0)[0]!.x).toBe(23_000);
    scout.x = 20_500;
    scout.y = 20_500;
    updateFog(s);
    expect(seenBuildings(s, 0)).toEqual([]);
  });

  it('own and allied buildings are never on the list; each player has their own memory', () => {
    const s = emptyField('rts-fantasy', 64, 3);
    const rx = rxOf(s);
    s.players[1]!.team = 0; // 0 and 1 are allies
    spawnUnit(s, rx, 'shieldsman', 0, 20_500, 20_500);
    spawnBuilding(s, rx, 'granary', 0, 22, 20, true);
    spawnBuilding(s, rx, 'granary', 1, 18, 20, true);
    const enemy = spawnBuilding(s, rx, 'granary', 2, 20, 22, true);
    updateFog(s);
    expect(seenBuildings(s, 0).map((b) => b.id)).toEqual([enemy.id]);
    expect(seenBuildings(s, 1).map((b) => b.id), 'an ally shares vision, so also remembers it').toEqual([enemy.id]);
    expect(seenBuildings(s, 2).map((b) => b.id), 'player 2 never lists its own hall, only the two it sees in range of it').toEqual([2, 3]);
  });

  it('is part of the hash and the snapshot, and survives restore', () => {
    const { s, scout, hut } = scene();
    const before = hash(s);
    scout.x = 40_500;
    scout.y = 40_500;
    updateFog(s);
    removeEntity(s, hut.id);
    updateFog(s);
    const h = hash(s);
    expect(h).not.toBe(before);
    const back = restore(JSON.parse(JSON.stringify(snapshot(s))));
    expect(seenBuildings(back, 0)).toEqual(seenBuildings(s, 0));
    expect(hash(back)).toBe(hash(s));
    stepInPlace(back, []);
    stepInPlace(s, []);
    expect(hash(back)).toBe(hash(s));
  });
});
