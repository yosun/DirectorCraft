import { afterAll, describe, expect, it, vi } from 'vitest';
import type { RulesetId } from '../ruleset';
import { stepInPlace, registerSystem } from '../sim/engine';
import { TILE } from '../sim/fixed';
import { spawnArmy } from '../sim/testkit';
import { aiSystem, createAiSystem } from './system';
import { newAiGame } from './testkit';

vi.setConfig({ testTimeout: 180_000 });

/**
 * Cost of the AI system per tick with two AIs and 400 units on a 128x128 map. The system is wrapped in a meter that reads the
 * process CPU time around each call (wall time is not stable on a shared machine, gap G-RTS-82). Gate: under 1 ms on average.
 */
const WARM = 150;
const TICKS = 600;
const GATE_MS = 1;

afterAll(() => registerSystem('ai', 50, aiSystem));

function measure(ruleset: RulesetId, contact: boolean): { avg: number; p95: number; max: number; units: number; unitsAtEnd: number } {
  const s = newAiGame(ruleset, 21, [{ ai: { difficulty: 'hard' } }, { ai: { difficulty: 'hard' } }], 128);
  // 200 more units per player, all roles, standing around the start: the AI sees 400 units plus its workers
  for (const p of [0, 1]) spawnArmy(s, p, 200, ['melee', 'ranged', 'melee', 'caster', 'siege', 'air']);
  // hit points x200 so that all 400 units stay alive through the fight (as in the R2 combat perf test)
  for (const k in s.entities) {
    const e = s.entities[k]!;
    if (e.kind === 'unit') {
      e.hp *= 200;
      e.maxHp *= 200;
    }
  }
  if (contact) {
    // the second army stands in the first one's face: every decision sees 200 hostile units and a fight is on
    const p0 = s.players[0]!.startTile;
    let n = 0;
    for (const k in s.entities) {
      const e = s.entities[k]!;
      if (e.owner !== 1 || e.kind !== 'unit' || e.role === 'worker') continue;
      e.x = (p0.x + 6 + (n % 20)) * TILE + 500;
      e.y = (p0.y + 12 + Math.floor(n / 20)) * TILE + 500;
      n++;
    }
  }
  const unitsAtStart = Object.values(s.entities).filter((e) => e.kind === 'unit').length;
  const inner = createAiSystem();
  const times: number[] = [];
  registerSystem('ai', 50, (ctx) => {
    const a = process.cpuUsage();
    inner(ctx);
    const b = process.cpuUsage(a);
    times.push((b.user + b.system) / 1000);
  });
  for (let i = 0; i < WARM + TICKS; i++) {
    stepInPlace(s, []);
    if (s.tick % 20 === 0) s.events.length = 0;
  }
  registerSystem('ai', 50, aiSystem);
  const t = times.slice(WARM).sort((x, y) => x - y);
  const sum = t.reduce((a, c) => a + c, 0);
  const unitsAtEnd = Object.values(s.entities).filter((e) => e.kind === 'unit').length;
  return { avg: sum / t.length, p95: t[Math.floor(t.length * 0.95)] as number, max: t[t.length - 1] as number, units: unitsAtStart, unitsAtEnd };
}

describe('AI system cost, 2 AIs, 400 units, 128x128 (process CPU time)', () => {
  for (const rs of ['rts-fantasy', 'rts-scifi'] as RulesetId[])
    for (const contact of [false, true])
      it(`${rs}, ${contact ? 'armies in contact' : 'armies apart'}: under ${GATE_MS} ms per tick on average`, () => {
        const r = measure(rs, contact);
        console.log(`PERF ${rs} ${contact ? 'contact' : 'apart'}: avg ${r.avg.toFixed(3)} ms, p95 ${r.p95.toFixed(3)} ms, max ${r.max.toFixed(3)} ms per tick, ${r.units} units at the start, ${r.unitsAtEnd} at the end`);
        expect(r.units).toBeGreaterThanOrEqual(400);
        expect(r.avg).toBeLessThan(GATE_MS);
      });
});
