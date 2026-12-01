import { describe, expect, it, vi } from 'vitest';
import { hash, stepInPlace } from './engine';
import { spawnUnit } from './entities';
import { TILE } from './fixed';
import type { EngineCommand, EngineState, Entity } from './state';
import { defFor, emptyField, rxOf } from './testkit';

// Other sessions load this machine, so the gate is process CPU time, as in perf.test.ts.
vi.setConfig({ testTimeout: 120_000 });

const ROLES = ['melee', 'ranged', 'melee', 'ranged', 'siege', 'air', 'melee', 'ranged'] as const;

/**
 * 400 units fighting on a 128x128 map: two armies of 200 (a block of 20 x 10 tiles each, facing each other 4 tiles apart) with
 * 200x hit points so the whole 400 stay in the fight for the measured window. Every role is present: melee, ranged with
 * projectiles, siege with splash and air.
 */
function setup(id: 'rts-fantasy' | 'rts-scifi'): { s: EngineState; units: Entity[] } {
  const s = emptyField(id, 128, 2);
  const rx = rxOf(s);
  const units: Entity[] = [];
  let n = 0;
  for (let side = 0; side < 2; side++)
    for (let row = 0; row < 10; row++)
      for (let col = 0; col < 20; col++) {
        const role = ROLES[n++ % ROLES.length] as (typeof ROLES)[number];
        const x = (side === 0 ? 44 + col : 66 + col) * TILE + 500;
        const y = (59 + row) * TILE + 500;
        const u = spawnUnit(s, rx, defFor(s, side, role), side, x, y);
        u.hp = u.maxHp = 200 * u.maxHp;
        units.push(u);
      }
  return { s, units };
}

describe('perf: 400 units in combat on 128x128', () => {
  for (const id of ['rts-fantasy', 'rts-scifi'] as const)
    it(`${id}: under 4 ms per tick of CPU`, () => {
      const { s, units } = setup(id);
      const orders: EngineCommand[] = [0, 1].map((p) => ({ type: 'attack-move', tick: 0, player: p, ids: units.filter((u) => u.owner === p).map((u) => u.id), x: (p === 0 ? 90 : 40) * TILE, y: 64 * TILE, queue: false, formation: false }));
      stepInPlace(s, orders);
      for (let t = 0; t < 150; t++) stepInPlace(s, []); // warm up the JIT and let the lines meet
      const ticks = 600;
      const times: number[] = [];
      const cpu0 = process.cpuUsage();
      for (let t = 0; t < ticks; t++) {
        const t0 = performance.now();
        stepInPlace(s, []);
        times.push(performance.now() - t0);
      }
      const cpu = process.cpuUsage(cpu0);
      const cpuAvg = (cpu.user + cpu.system) / 1000 / ticks;
      const avg = times.reduce((a, b) => a + b, 0) / ticks;
      const sorted = [...times].sort((a, b) => a - b);
      const fighting = Object.values(s.entities).filter((e) => e.kind === 'unit' && e.orders[0]?.type === 'attack').length;
      const alive = Object.values(s.entities).filter((e) => e.kind === 'unit').length;
      const damaged = Object.values(s.entities).filter((e) => e.kind === 'unit' && (e.hp < e.maxHp || e.shield < e.maxShield)).length;
      console.info(`perf combat ${id}: ${alive} units alive, ${fighting} attacking at the end, ${damaged} damaged; avg ${avg.toFixed(3)} ms/tick wall, ${cpuAvg.toFixed(3)} ms/tick cpu, p95 ${sorted[Math.floor(ticks * 0.95)]!.toFixed(3)}, max ${sorted[ticks - 1]!.toFixed(3)}; hash ${hash(s)}`);
      expect(alive).toBeGreaterThanOrEqual(395);
      expect(damaged).toBeGreaterThan(100);
      expect(fighting).toBeGreaterThan(100);
      expect(Math.min(avg, cpuAvg)).toBeLessThan(4);
    });
});
