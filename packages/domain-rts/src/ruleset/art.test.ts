import { describe, expect, it } from 'vitest';
import { ART_STATES, FACINGS_8, STORED_FACINGS, artSlotId, enumerateArtSlots, resolveFacing } from './art';
import { RULESET_IDS, getRuleset } from './rulesets';

const table = (id: (typeof RULESET_IDS)[number]) => enumerateArtSlots(getRuleset(id));

describe('facings', () => {
  it('draws 5 and mirrors the other 3 to show 8', () => {
    expect(STORED_FACINGS).toHaveLength(5);
    expect(FACINGS_8).toHaveLength(8);
    const resolved = FACINGS_8.map((f) => ({ f, ...resolveFacing(f) }));
    expect(resolved.filter((r) => !r.mirrored).map((r) => r.f)).toEqual([...STORED_FACINGS]);
    expect(resolved.filter((r) => r.mirrored).map((r) => `${r.f}<-${r.stored}`)).toEqual(['sw<-se', 'w<-e', 'nw<-ne']);
  });
});

describe('art slot table', () => {
  it('is deterministic: the same ruleset gives the same ordered slots, and input order does not matter', () => {
    const a = table('rts-fantasy').slots.map((s) => s.id);
    expect(table('rts-fantasy').slots.map((s) => s.id)).toEqual(a);
    const flipped = structuredClone(getRuleset('rts-fantasy'));
    flipped.factions.reverse();
    flipped.units.reverse();
    flipped.terrain.reverse();
    expect(enumerateArtSlots(flipped).slots.map((s) => s.id)).toEqual(a);
  });

  it('has unique ids that match their keys', () => {
    for (const id of RULESET_IDS) {
      const slots = table(id).slots;
      expect(new Set(slots.map((s) => s.id)).size).toBe(slots.length);
      for (const s of slots) {
        expect(artSlotId(s.key)).toBe(s.id);
        expect(s.key.ruleset).toBe(id);
        expect(ART_STATES).toContain(s.key.state);
      }
    }
  });

  it('has a stable slot count per ruleset', () => {
    expect(table('rts-fantasy').slots).toHaveLength(COUNT_FANTASY);
    expect(table('rts-scifi').slots).toHaveLength(COUNT_SCIFI);
  });

  it('stores only the 5 drawn facings, and only for unit states', () => {
    for (const id of RULESET_IDS) {
      for (const s of table(id).slots) {
        const directional = s.key.direction !== 'none';
        expect(directional).toBe(['idle', 'move', 'attack', 'harvest', 'die'].includes(s.key.state) && s.key.faction !== 'neutral' && isUnit(s.key.subject));
        if (directional) expect(STORED_FACINGS).toContain(s.key.direction);
      }
    }
  });

  it('gives no slots to roles a faction marks unused', () => {
    const subjects = new Set(table('rts-scifi').slots.map((s) => s.key.subject));
    expect(subjects.has('naval')).toBe(false);
    expect(subjects.has('shipyard')).toBe(false);
    expect(new Set(table('rts-fantasy').slots.map((s) => s.key.subject)).has('naval')).toBe(true);
  });

  it('covers construct stages, icon, portrait and terrain tiles; harvest only for workers; attack only for attackers', () => {
    const slots = table('rts-fantasy').slots.filter((s) => s.key.faction === 'highmark');
    const states = (subject: string) => [...new Set(slots.filter((s) => s.key.subject === subject).map((s) => s.key.state))];
    expect(states('worker')).toEqual(['idle', 'move', 'attack', 'harvest', 'die', 'icon', 'portrait']);
    expect(states('transport')).toEqual(['idle', 'move', 'die', 'icon', 'portrait']);
    expect(states('production')).toEqual(['idle', 'die', 'construct-1', 'construct-2', 'construct-3', 'icon', 'portrait']);
    expect(states('defence-tower')).toContain('attack');
    const terrain = table('rts-fantasy').slots.filter((s) => s.key.state === 'terrain-tile');
    expect(terrain).toHaveLength(getRuleset('rts-fantasy').terrain.length);
    expect(terrain.every((s) => s.key.faction === 'neutral' && s.key.subject.startsWith('terrain:') && s.key.direction === 'none')).toBe(true);
  });

  it('draws liftoff buildings in flight (a move state)', () => {
    const move = table('rts-scifi').slots.filter((s) => s.key.state === 'move' && s.key.subject === 'town-hall');
    expect(move.map((s) => s.key.faction)).toEqual(['halcyon']);
  });
});

const isUnit = (subject: string) => ['worker', 'melee', 'ranged', 'caster', 'siege', 'air', 'naval', 'transport'].includes(subject);
/** Per faction: 176 unit slots + 57 building slots = 233, x2 = 466; neutral: 3 nodes x 3 + 8 terrain = 17. */
const COUNT_FANTASY = 483;
/** Units 154 x 2 = 308; buildings 52 (liftoff adds a move state to 2) + 50; neutral 2 nodes x 3 + 7 terrain = 13. */
const COUNT_SCIFI = 423;
