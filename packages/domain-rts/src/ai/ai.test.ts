import { describe, expect, it, vi } from 'vitest';
import { getRuleset, RULESET_IDS, type RulesetId } from '../ruleset';
import { createEngine, hash, restore, snapshot, SnapshotError, stepInPlace, unregisterSystem, listSystems, registerSystem } from '../sim/engine';
import { EngineSetupSchema, type EngineSetupInput } from '../sim/state';
import { indexRuleset } from '../sim/rules';
import { DIFFICULTY, PARAM_KEYS, PERSONALITY, resolveParams } from './difficulty';
import { BUILD_ORDERS, buildOrderFor } from './buildorders';
import { aiStateSchema, AI_SCHEMA_VERSION, readAi } from './schema';
import { rolesOf } from './mind';
import { attachAi } from './setup';
import { aiSystem } from './system';
import { newAiGame, setupFor, FACTIONS } from './testkit';

vi.setConfig({ testTimeout: 120_000 });

const base = (): EngineSetupInput => ({
  seed: 7,
  mapSize: 64,
  startingWorkers: 4,
  players: [
    { name: 'You', faction: 'highmark', team: 0, controller: 'human', aiLevel: null },
    { name: 'Them', faction: 'thornveil', team: 1, controller: 'human', aiLevel: null },
  ],
});

describe('attachAi (the setup API R3 uses)', () => {
  it('turns a slot into an AI player and leaves the input setup untouched', () => {
    const input = base();
    const frozen = JSON.stringify(input);
    const out = attachAi(input, { playerId: 1, faction: 'thornveil', difficulty: 'hard', personality: 'rusher' });
    expect(JSON.stringify(input)).toBe(frozen);
    expect(out.players[1]).toMatchObject({ faction: 'thornveil', controller: 'ai', aiLevel: 'hard', team: 1, ai: { personality: 'rusher' } });
    expect(out.players[0]).toEqual(input.players[0]);
  });

  it('appends the slot after the last one, with its own team unless one is given', () => {
    const out = attachAi(base(), { playerId: 2, faction: 'highmark', difficulty: 'easy', team: 1, name: 'Computer 2' });
    expect(out.players).toHaveLength(3);
    expect(out.players[2]).toMatchObject({ name: 'Computer 2', controller: 'ai', aiLevel: 'easy', team: 1 });
    expect(attachAi(base(), { playerId: 2, faction: 'highmark', difficulty: 'easy' }).players[2]!.team).toBe(2);
  });

  it('the result is a valid engine setup; cheats are recorded only when asked for', () => {
    const plain = attachAi(base(), { playerId: 1, faction: 'thornveil', difficulty: 'normal' });
    expect(EngineSetupSchema.parse(plain).players[1]!.ai).toEqual({ personality: 'balanced' });
    const cheat = attachAi(base(), { playerId: 1, faction: 'thornveil', difficulty: 'normal', cheat: { fog: true, incomePct: 25 } });
    expect(EngineSetupSchema.parse(cheat).players[1]!.ai!.cheat).toEqual({ fog: true, incomePct: 25 });
  });

  it('refuses a slot that does not exist, a cheat out of range and an unknown parameter', () => {
    expect(() => attachAi(base(), { playerId: 5, faction: 'highmark', difficulty: 'easy' })).toThrow(/slot/);
    expect(() => attachAi(base(), { playerId: -1, faction: 'highmark', difficulty: 'easy' })).toThrow(/slot/);
    expect(() => attachAi(base(), { playerId: 1, faction: 'thornveil', difficulty: 'easy', cheat: { incomePct: 900 } })).toThrow();
    expect(() => attachAi(base(), { playerId: 1, faction: 'thornveil', difficulty: 'easy', tune: { nonsense: 1 } })).toThrow(/unknown difficulty parameter/);
  });

  it('createEngine builds the AI state for AI players only', () => {
    const s = createEngine(getRuleset('rts-fantasy'), attachAi(base(), { playerId: 1, faction: 'thornveil', difficulty: 'hard', personality: 'turtle' }));
    const ai = aiStateSchema.parse(readAi(s.ext));
    expect(Object.keys(ai.players)).toEqual(['1']);
    expect(ai.schemaVersion).toBe(AI_SCHEMA_VERSION);
    expect(ai.players['1']).toMatchObject({ player: 1, faction: 'thornveil', difficulty: 'hard', personality: 'turtle', cheat: { fog: false, incomePct: 0 }, contact: -1 });
    const humans = createEngine(getRuleset('rts-fantasy'), base());
    expect(readAi(humans.ext)).toBeNull();
  });
});

describe('the AI is unplugged for games without AI players', () => {
  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    it(`${rs}: players marked 'ai' without a difficulty get no AI, and the hash is the same with the AI system unregistered`, () => {
      const run = (withSystem: boolean): string => {
        if (!withSystem) unregisterSystem('ai');
        try {
          const setup = setupFor(rs, 3, [{}, {}]);
          setup.players = setup.players.map((p, i) => (i === 1 ? { ...p, controller: 'ai' as const, aiLevel: null } : p));
          const s = createEngine(getRuleset(rs), setup);
          for (let t = 0; t < 400; t++) stepInPlace(s, []);
          expect(readAi(s.ext)).toBeNull();
          expect('ai' in s.ext).toBe(false);
          return hash(s);
        } finally {
          if (!withSystem) registerSystem('ai', 50, aiSystem);
        }
      };
      expect(run(true)).toBe(run(false));
      expect(listSystems().map((x) => x.name)).toContain('ai');
    });

  it('the ai system runs in its lane, between the commands and the orders', () => {
    const names = listSystems().map((x) => x.name);
    expect(names.indexOf('commands')).toBeLessThan(names.indexOf('ai'));
    expect(names.indexOf('ai')).toBeLessThan(names.indexOf('orders'));
  });
});

describe('snapshots carry the AI state and refuse a damaged one', () => {
  it('restore validates ext.ai with the AI state schema', () => {
    const s = newAiGame('rts-scifi', 1, [{ ai: { difficulty: 'normal' } }, {}]);
    for (let t = 0; t < 100; t++) stepInPlace(s, []);
    const good = snapshot(s);
    expect(hash(restore(good))).toBe(hash(s));
    const bad = JSON.parse(JSON.stringify(good));
    bad.ext.ai.players['0'].difficulty = 'impossible';
    expect(() => restore(bad)).toThrow(SnapshotError);
    const old = JSON.parse(JSON.stringify(good));
    old.ext.ai.schemaVersion = 2;
    try {
      restore(old);
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(SnapshotError);
      expect((e as SnapshotError).code).toBe('schema');
    }
  });
});

describe('difficulty and personality are data', () => {
  it('easy is slower, smaller and more mistaken than normal, and normal than hard', () => {
    const [e, n, h] = [DIFFICULTY.easy, DIFFICULTY.normal, DIFFICULTY.hard];
    expect(e.interval).toBeGreaterThan(n.interval);
    expect(n.interval).toBeGreaterThan(h.interval);
    expect(e.commands).toBeLessThan(n.commands);
    expect(n.commands).toBeLessThan(h.commands);
    expect(e.mistakePct).toBeGreaterThan(n.mistakePct);
    expect(n.mistakePct).toBeGreaterThanOrEqual(h.mistakePct);
    expect(e.waveBase).toBeLessThan(n.waveBase);
    expect(e.planDelayPct).toBeGreaterThan(h.planDelayPct);
    expect([e.harass, n.harass, h.harass]).toEqual([0, 0, 1]);
    expect(e.maxBases).toBeLessThan(h.maxBases);
  });

  it('every parameter is an integer, so a setup can override it', () => {
    for (const level of Object.values(DIFFICULTY)) for (const k of PARAM_KEYS) expect(Number.isInteger((level as unknown as Record<string, number>)[k]), k).toBe(true);
  });

  it('personality and the setup overrides change the parameters, unknown keys are ignored', () => {
    const plain = resolveParams('normal', 'balanced', {});
    const rusher = resolveParams('normal', 'rusher', {});
    const turtle = resolveParams('normal', 'turtle', {});
    expect(rusher.waveBase).toBeLessThan(plain.waveBase);
    expect(turtle.waveBase).toBeGreaterThan(plain.waveBase);
    expect(turtle.towersPerBase).toBe(plain.towersPerBase + PERSONALITY.turtle.towers);
    expect(resolveParams('normal', 'balanced', { interval: 3, bogus: 9 }).interval).toBe(3);
    expect(resolveParams('normal', 'balanced', { bogus: 9 })).toEqual(plain);
  });
});

describe('build orders: original names from the rulesets, every definition real', () => {
  for (const id of RULESET_IDS) {
    const ruleset = getRuleset(id);
    const rx = indexRuleset(ruleset);
    for (const faction of ruleset.factions) {
      it(`${id} / ${faction.id}: a data table exists and every definition, role and upgrade it names exists in that faction`, () => {
        const order = BUILD_ORDERS.find((b) => b.ruleset === id && b.faction === faction.id);
        expect(order, 'no build order data').toBeDefined();
        const roles = rolesOf(ruleset, faction.id);
        for (const step of order!.steps) {
          if ('b' in step) {
            expect(rx.buildings.get(step.b)?.faction, step.b).toBe(faction.id);
            expect(step.n).toBeGreaterThan(0);
          }
        }
        for (const m of order!.mix) {
          const def = roles[m.role];
          expect(def, `${m.role} has no unit`).toBeDefined();
          expect(rx.units.get(def!)?.faction).toBe(faction.id);
        }
        for (const up of order!.upgrades) expect(ruleset.upgrades.find((u) => u.id === up)?.faction, up).toBe(faction.id);
        expect(roles['worker'] && roles['town-hall'] && roles['supply'] && roles['production']).toBeTruthy();
        // the worker of the faction can build every building the plan asks for
        const worker = rx.units.get(roles['worker']!)!;
        for (const step of order!.steps) if ('b' in step) expect(worker.builds, step.b).toContain(step.b);
        // a building that needs an earlier one finds it earlier in the plan (or is the faction's town hall)
        const seen = new Set<string>([roles['town-hall']!]);
        for (const step of order!.steps) {
          if (!('b' in step)) continue;
          for (const r of rx.buildings.get(step.b)!.requires) expect(seen.has(r) || r === roles['supply'], `${step.b} needs ${r}`).toBe(true);
          seen.add(step.b);
          if (step.b === roles['supply']) seen.add(step.b);
        }
      });
    }
  }

  it('a faction without data gets a plan derived from its roles', () => {
    const ruleset = getRuleset('rts-fantasy');
    const roles = rolesOf(ruleset, 'highmark');
    const derived = buildOrderFor('rts-fantasy', 'no-such-faction', roles);
    expect(derived.steps.length).toBeGreaterThan(2);
    expect(derived.mix.length).toBeGreaterThan(0);
  });

  it('both rulesets and every faction are covered by the shipped games', () => {
    expect(Object.keys(FACTIONS).sort()).toEqual([...RULESET_IDS].sort());
  });
});
