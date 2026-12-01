import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPlacement } from '../sim/build';
import { registerSystem, stepInPlace } from '../sim/engine';
import { removeEntity } from '../sim/entities';
import { isEntityVisibleTo } from '../sim/fog';
import { built, defFor, rxOf } from '../sim/testkit';
import type { EngineCommandInput, EngineState } from '../sim/state';
import { defValue, observe } from './view';
import { readAi } from './schema';
import { cheatLabel } from './schema';
import { aiSystem, createAiSystem } from './system';
import { newAiGame, runGame, type Slot } from './testkit';

vi.setConfig({ testTimeout: 300_000 });

afterEach(() => registerSystem('ai', 50, aiSystem));

const hard = (extra: Slot['ai'] = { difficulty: 'hard' }): Slot => ({ ai: { ...extra, difficulty: 'hard' } });

interface Traced {
  tick: number;
  player: number;
  cmd: EngineCommandInput;
  reason: string | null;
  contact: number;
  targetSeen: boolean | null;
}

/** Runs a game with a recording AI system: every AI command, with what the AI could see at that moment. */
function traced(state: EngineState, cap: number): Traced[] {
  const out: Traced[] = [];
  registerSystem(
    'ai',
    50,
    createAiSystem({
      trace: (player, cmd, reason) => {
        const target = 'target' in cmd && typeof cmd.target === 'number' ? state.entities[cmd.target] : undefined;
        out.push({ tick: state.tick, player, cmd, reason, contact: readAi(state.ext)!.players[String(player)]!.contact, targetSeen: target ? isEntityVisibleTo(state, player, target) : null });
      },
    }),
  );
  runGame(state, cap);
  return out;
}

describe('fairness: the AI reads only what its owner can see through the fog', () => {
  it('only view.ts walks the entity table; the other AI sources look up their own ids at most', () => {
    const dir = new URL('.', import.meta.url).pathname;
    const walkers = /\bin\s+[\w.]*\bentities\b|Object\.(values|keys|entries)\(\s*[\w.]*\bentities\b/;
    const offenders: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.endsWith('.test.ts') && x !== 'testkit.ts' && x !== 'view.ts')) {
      readFileSync(join(dir, f), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (walkers.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('with scouting switched off the AI never finds the enemy and issues no attack orders at hidden enemies, though its army grows', () => {
    const s = newAiGame('rts-scifi', 5, [{ ai: { difficulty: 'hard', tune: { scout: 0 } } }, {}]);
    const trace = traced(s, 6000);
    const ai = readAi(s.ext)!.players['0']!;
    expect(ai.contact).toBe(-1);
    expect(ai.known).toEqual([]);
    const attacks = trace.filter((t) => t.cmd.type === 'attack' || t.cmd.type === 'attack-move');
    expect(attacks).toEqual([]);
    const army = Object.values(s.entities).filter((e) => e.owner === 0 && e.kind === 'unit' && e.role !== 'worker').length;
    expect(army).toBeGreaterThanOrEqual(8); // it could have attacked: it simply did not know where
    expect(s.match.status).toBe('running');
  });

  for (const rs of ['rts-fantasy', 'rts-scifi'] as const)
    it(`${rs}: in a whole game every attack order names a target the AI could see at that tick, and no attack-move comes before first contact`, () => {
      const s = newAiGame(rs, 14, [hard(), { ai: { difficulty: 'normal' } }]);
      const trace = traced(s, 9000);
      const attacks = trace.filter((t) => t.cmd.type === 'attack');
      const moves = trace.filter((t) => t.cmd.type === 'attack-move');
      console.log(`FAIRNESS ${rs}: ${trace.length} AI commands, ${attacks.length} attack, ${moves.length} attack-move`);
      expect(attacks.length + moves.length).toBeGreaterThan(0);
      for (const a of attacks) expect(a.targetSeen, `tick ${a.tick}`).toBe(true);
      for (const m of moves) expect(m.contact, `tick ${m.tick}`).toBeGreaterThanOrEqual(0);
      // the first attack-move of each AI player comes after it had seen something
      for (const p of [0, 1]) {
        const first = moves.find((m) => m.player === p);
        if (first) expect(first.contact).toBeLessThanOrEqual(first.tick);
      }
    });

  it('the view and the memory: a building in sight is remembered and forgotten when its ground is seen empty; one in the fog is never read', () => {
    const s = newAiGame('rts-fantasy', 5, [{ ai: { difficulty: 'normal' } }, {}]);
    const rx = rxOf(s);
    const ai = readAi(s.ext)!.players['0']!;
    const def = defFor(s, 1, 'supply');
    // an enemy supply building next to the AI's town hall (in sight) and one in the far corner (in the fog)
    const near = findPlacement(s, rx, 1, def, 14, 16, 10, { skipFog: true })!;
    const far = findPlacement(s, rx, 1, def, 40, 6, 10, { skipFog: true })!;
    const a = built(s, 1, def, near.tx, near.ty);
    const b = built(s, 1, def, far.tx, far.ty);
    stepInPlace(s, []);
    const view = observe(s, rx, ai);
    expect(view.seen.map((e) => e.id)).toContain(a.id);
    expect(view.seen.map((e) => e.id)).not.toContain(b.id);
    expect(ai.known.map((k) => k.id)).toEqual([a.id]);
    expect(ai.contact).toBeGreaterThanOrEqual(0);
    // the near building disappears while its ground is in sight: forgotten; the far one is still not known
    removeEntity(s, a.id);
    stepInPlace(s, []);
    observe(s, rx, ai);
    expect(ai.known).toEqual([]);
    removeEntity(s, b.id);
    stepInPlace(s, []);
    observe(s, rx, ai);
    expect(ai.known).toEqual([]);
  });
});

describe('the labelled cheats are off by default and do what they say', () => {
  it('a default AI has no cheats and a plain label; a cheating one says so', () => {
    const s = newAiGame('rts-scifi', 5, [hard(), { ai: { difficulty: 'hard', cheat: { fog: true, incomePct: 50 } } }]);
    const [a, b] = [readAi(s.ext)!.players['0']!, readAi(s.ext)!.players['1']!];
    expect(a.cheat).toEqual({ fog: false, incomePct: 0 });
    expect(cheatLabel(a)).toBe('hard AI');
    expect(cheatLabel(b)).toBe('hard AI (cheating: sees through the fog, +50% income)');
  });

  it('the fog cheat shows the enemy at once; without it the first sighting comes much later', () => {
    const find = (cheat: boolean): number => {
      const s = newAiGame('rts-fantasy', 5, [{ ai: { difficulty: 'hard', ...(cheat ? { cheat: { fog: true } } : {}) } }, {}]);
      runGame(s, 1500);
      return readAi(s.ext)!.players['0']!.contact;
    };
    const cheating = find(true);
    const honest = find(false);
    expect(cheating).toBeGreaterThanOrEqual(0);
    expect(cheating).toBeLessThan(20);
    expect(honest === -1 || honest > 300).toBe(true);
  });

  it('the income cheat makes the AI richer: more stock plus assets after the same time', () => {
    const worth = (pct: number): number => {
      const s = newAiGame('rts-scifi', 5, [{ ai: { difficulty: 'hard', ...(pct > 0 ? { cheat: { incomePct: pct } } : {}) } }, {}]);
      runGame(s, 2400);
      const rx = rxOf(s);
      let w = Object.values(s.players[0]!.resources).reduce((x, y) => x + y, 0);
      for (const e of Object.values(s.entities)) if (e.owner === 0 && e.hp > 0 && (e.kind === 'unit' || e.kind === 'building')) w += defValue(rx, e.defId);
      return w;
    };
    const plain = worth(0);
    const cheat = worth(100);
    console.log(`CHEAT income: worth ${plain} without, ${cheat} with +100%`);
    expect(cheat).toBeGreaterThan(plain * 1.25);
  });
});
