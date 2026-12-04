import { describe, expect, it } from 'vitest';
import { FACTION_ROLES, NODE_ROLES, ROLES, ROLE_TABLE, UNIT_ROLES, BUILDING_ROLES } from './roles';
import { RULESET_IDS, getRuleset, parseRuleset } from './rulesets';
import { RulesetSchema, damagePercent, type RulesetInput } from './schema';
import { rtsFantasy } from './data/rts-fantasy';
import { rtsScifi } from './data/rts-scifi';

const INPUTS: Record<string, RulesetInput> = { 'rts-fantasy': rtsFantasy, 'rts-scifi': rtsScifi };
/** Names that belong to someone else's games. Display names must never contain these. */
const BANNED = [
  'warcraft', 'starcraft', 'blizzard', 'orc', 'grunt', 'peon', 'peasant', 'footman', 'knight', 'ogre', 'troll', 'gryphon', 'griffon', 'paladin', 'dwarf',
  'zerg', 'protoss', 'terran', 'marine', 'zealot', 'probe', 'scv', 'hydralisk', 'zergling', 'overlord', 'pylon', 'nexus', 'gateway', 'hatchery',
  'command center', 'supply depot', 'barracks', 'refinery', 'assimilator', 'ghost', 'firebat', 'marauder', 'siege tank', 'battlecruiser', 'carrier', 'mutalisk',
];

const strings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
};
const clone = (id: string): any => structuredClone(INPUTS[id]);
const issues = (input: unknown): string[] => {
  const r = RulesetSchema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('role table', () => {
  it('lists every role once, each with a table row', () => {
    expect(new Set(ROLES).size).toBe(ROLES.length);
    expect(ROLES.length).toBe(UNIT_ROLES.length + BUILDING_ROLES.length + NODE_ROLES.length);
    for (const r of ROLES) expect(ROLE_TABLE[r].id).toBe(r);
    expect(FACTION_ROLES).toEqual([...UNIT_ROLES, ...BUILDING_ROLES]);
  });
});

describe.each(RULESET_IDS)('ruleset %s', (id) => {
  const input = INPUTS[id]!;

  it('validates against the schema', () => {
    expect(issues(input)).toEqual([]);
    expect(getRuleset(id).id).toBe(id);
    expect(getRuleset(id)).toBe(getRuleset(id));
  });

  it('has two factions with original names (no borrowed terms)', () => {
    expect(getRuleset(id).factions).toHaveLength(2);
    const text = strings(input).join('\n').toLowerCase();
    for (const term of BANNED) expect(text, `contains "${term}"`).not.toMatch(new RegExp(`(^|[^a-z])${term}([^a-z]|$)`));
  });

  it('maps or explicitly marks unused every unit and building role, in every faction', () => {
    const r = getRuleset(id);
    for (const f of r.factions) {
      expect(Object.keys(f.roles).sort()).toEqual([...FACTION_ROLES].sort());
      for (const role of FACTION_ROLES) {
        const m = f.roles[role];
        expect('def' in m || ('unused' in m && m.unused.length > 0), `${f.id}.${role}`).toBe(true);
      }
    }
  });

  it('uses or explicitly marks unused every node role, never both', () => {
    const r = getRuleset(id);
    const used = r.resources.map((x) => x.nodeRole);
    const unused = r.unusedNodeRoles.map((x) => x.role);
    expect([...used, ...unused].sort()).toEqual([...NODE_ROLES].sort());
  });

  it('defines every unit and building exactly once as its faction role', () => {
    const r = getRuleset(id);
    for (const f of r.factions) {
      const mapped = FACTION_ROLES.flatMap((role) => ('def' in f.roles[role] ? [(f.roles[role] as { def: string }).def] : []));
      // a tier reached by `upgradesTo` shares the roster slot of the building it grows from
      const tiers = new Set(r.buildings.flatMap((b) => (b.upgradesTo ? [b.upgradesTo] : [])));
      const defined = [...r.units, ...r.buildings].filter((d) => d.faction === f.id && !tiers.has(d.id)).map((d) => d.id);
      expect(defined.sort()).toEqual(mapped.sort());
    }
  });

  it('has a complete damage matrix', () => {
    const r = getRuleset(id);
    for (const d of r.damageTypes) for (const a of r.armourTypes) expect(damagePercent(r, d, a)).toBeGreaterThan(0);
  });
});

describe('ruleset content', () => {
  it('rts-fantasy: gold, lumber, oil, a food cap, naval play, no mechanic hooks', () => {
    const r = getRuleset('rts-fantasy');
    expect(r.resources.map((x) => x.id)).toEqual(['gold', 'lumber', 'oil']);
    expect(r.supply).toMatchObject({ id: 'food', name: 'Food' });
    expect(r.units.some((u) => u.layer === 'naval' && u.role === 'naval')).toBe(true);
    expect(r.terrain.some((t) => t.passable.naval)).toBe(true);
    expect(r.hooks).toEqual([]);
    expect(r.unusedNodeRoles).toEqual([]);
  });

  it('rts-scifi: minerals, gas, supply, no naval, and the three mechanic hooks', () => {
    const r = getRuleset('rts-scifi');
    expect(r.resources.map((x) => x.id)).toEqual(['minerals', 'gas']);
    expect(r.supply).toMatchObject({ id: 'supply', name: 'Supply' });
    expect(r.units.some((u) => u.layer === 'naval')).toBe(false);
    expect(r.hooks.map((h) => h.kind).sort()).toEqual(['larva-creep', 'liftoff', 'power-shields']);
    for (const f of r.factions) {
      expect(f.roles.naval).toHaveProperty('unused');
      expect(f.roles.shipyard).toHaveProperty('unused');
    }
  });
});

describe('schema rejects bad data', () => {
  it('rejects a role table that is not exhaustive', () => {
    const r = clone('rts-fantasy');
    delete r.factions[0].roles.siege;
    expect(issues(r).length).toBeGreaterThan(0);
  });
  it('rejects a mapped role whose definition has another role', () => {
    const r = clone('rts-fantasy');
    r.factions[0].roles.melee = { def: 'bowman' };
    expect(issues(r).join('\n')).toMatch(/factions\.0\.roles\.melee: "bowman" has role "ranged"/);
  });
  it('rejects a mapped role pointing at another faction or an unknown def', () => {
    const r = clone('rts-fantasy');
    r.factions[0].roles.melee = { def: 'cleaver' };
    r.factions[1].roles.melee = { def: 'nobody' };
    const out = issues(r).join('\n');
    expect(out).toMatch(/belongs to faction "thornveil"/);
    expect(out).toMatch(/unknown unit "nobody"/);
  });
  it('rejects a definition that no role map points at', () => {
    const r = clone('rts-fantasy');
    r.factions[0].roles.melee = { unused: 'dropped' };
    expect(issues(r).join('\n')).toMatch(/does not map role "melee" to "shieldsman"/);
  });
  it('rejects a hole in the damage matrix and an unknown damage type', () => {
    const r = clone('rts-fantasy');
    delete r.damageMatrix.crush.heavy;
    r.units[1].attack.damageType = 'laser';
    const out = issues(r).join('\n');
    expect(out).toMatch(/no value for "crush" against "heavy"/);
    expect(out).toMatch(/unknown damage type "laser"/);
  });
  it('rejects an unknown cost resource, a duplicate id and an unknown faction', () => {
    const r = clone('rts-scifi');
    r.units[0].cost = { crystals: 5 };
    r.buildings[0].id = r.units[0].id;
    r.units[1].faction = 'ghosts';
    const out = issues(r).join('\n');
    expect(out).toMatch(/unknown resource "crystals"/);
    expect(out).toMatch(/duplicate definition id/);
    expect(out).toMatch(/unknown faction "ghosts"/);
  });
  it('rejects bad ids, extra keys and a wrong schema version', () => {
    const r = clone('rts-fantasy');
    r.units[0].id = 'Serf Two';
    r.extra = 1;
    r.schemaVersion = 2;
    expect(issues(r).length).toBeGreaterThanOrEqual(3);
  });
  it('rejects a node role that is neither used nor marked unused, and one that is both', () => {
    const a = clone('rts-scifi');
    a.unusedNodeRoles = [];
    expect(issues(a).join('\n')).toMatch(/node role "node-timber" is neither used/);
    const b = clone('rts-scifi');
    b.unusedNodeRoles.push({ role: 'node-mined', reason: 'x' });
    expect(issues(b).join('\n')).toMatch(/used by a resource and also marked unused/);
  });
  it('rejects a hook that names a non-overlay terrain or a faction that does not own the building', () => {
    const a = clone('rts-scifi');
    a.hooks[0].creepTerrain = 'plating';
    expect(issues(a).join('\n')).toMatch(/must be an overlay/);
    const b = clone('rts-scifi');
    b.hooks[2].buildings = ['brood-nest'];
    expect(issues(b).join('\n')).toMatch(/does not opt in to liftoff/);
  });
  it('rejects a requires cycle', () => {
    const r = clone('rts-fantasy');
    r.buildings[0].requires = ['lore-hall'];
    expect(issues(r).join('\n')).toMatch(/requires cycle/);
  });
  it('rejects a worker that cannot build one of its faction buildings', () => {
    const r = clone('rts-fantasy');
    r.units[0].builds = r.units[0].builds.filter((b: string) => b !== 'watchspire');
    expect(issues(r).join('\n')).toMatch(/no worker of "highmark" can build "watchspire"/);
  });
  it('parseRuleset throws on garbage and returns typed data for good input', () => {
    expect(() => parseRuleset({})).toThrow();
    expect(() => parseRuleset(null)).toThrow();
    expect(parseRuleset(clone('rts-scifi')).factions).toHaveLength(2);
  });
});
