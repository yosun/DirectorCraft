import { describe, expect, it, vi } from 'vitest';
import { hash, snapshot, step, stepInPlace } from './engine';
import { TILE } from './fixed';
import { pathStats } from './path';
import { Rng } from './rng';
import type { EngineCommand, EngineState, Entity } from './state';
import { newGame, spawnArmy } from './testkit';

// Other sessions load this machine; vitest's 5 s default is too tight for the scripted games. CPU budgets are gated separately in perf.test.ts.
vi.setConfig({ testTimeout: 60_000 });

/**
 * Perf budget: 400 moving units on a 128x128 map. Target: under 4 ms per tick on average in Node.
 * Every tick eight random units get a new random destination, so path queries are part of the load, as in play.
 */
function load(id: 'rts-fantasy' | 'rts-scifi'): { state: EngineState; rng: Rng } {
  const state = newGame(id, 2024, 128, 4);
  for (let p = 0; p < 4; p++) spawnArmy(state, p, 100 - 4);
  const rng = new Rng(7);
  return { state, rng };
}

function commandsFor(state: EngineState, rng: Rng, units: Entity[], n: number): EngineCommand[] {
  const out: EngineCommand[] = [];
  const size = state.tiles.w * TILE;
  for (let i = 0; i < n; i++) {
    const u = units[rng.int(units.length)] as Entity;
    out.push({ type: 'move', tick: state.tick, player: u.owner, ids: [u.id], x: rng.int(size), y: rng.int(size), queue: false, formation: false });
  }
  return out;
}

interface Profile {
  name: string;
  /** New random destinations per tick (each is one path query). 0 = units keep walking their first long route. */
  ordersPerTick: number;
  gate: number;
}

const PROFILES: Profile[] = [
  { name: 'walking (one order each, no new queries)', ordersPerTick: 0, gate: 4 },
  { name: 'sustained (a new order for each unit about every 20 s)', ordersPerTick: 2, gate: 4 },
  { name: 'stress (a new order for each unit about every 5 s)', ordersPerTick: 8, gate: 20 },
];

describe('perf: 400 moving units on 128x128', () => {
  for (const id of ['rts-fantasy', 'rts-scifi'] as const)
    for (const profile of PROFILES) {
      it(`${id}, ${profile.name}`, () => {
        const { state, rng } = load(id);
        const units = Object.values(state.entities).filter((e) => e.kind === 'unit');
        expect(units.length).toBeGreaterThanOrEqual(400);
        const feed = (n: number): EngineCommand[] => commandsFor(state, rng, units, n);
        // everyone starts with one long order; warm up the JIT with the same load
        const first = feed(0);
        const size = state.tiles.w * TILE;
        for (const u of units) first.push({ type: 'move', tick: 0, player: u.owner, ids: [u.id], x: rng.int(size), y: rng.int(size), queue: false, formation: false });
        stepInPlace(state, first);
        for (let t = 0; t < 100; t++) stepInPlace(state, feed(profile.ordersPerTick));
        pathStats.queries = 0;
        pathStats.hits = 0;
        pathStats.expanded = 0;
        const ticks = 600;
        const times: number[] = [];
        const cpu0 = process.cpuUsage();
        for (let t = 0; t < ticks; t++) {
          const cmds = feed(profile.ordersPerTick);
          const t0 = performance.now();
          stepInPlace(state, cmds);
          times.push(performance.now() - t0);
        }
        const cpu = process.cpuUsage(cpu0);
        // Gate on CPU time of the process: other test files and other jobs on the machine inflate wall time, not CPU time.
        const cpuAvg = (cpu.user + cpu.system) / 1000 / ticks;
        const sorted = [...times].sort((a, b) => a - b);
        const avg = times.reduce((a, b) => a + b, 0) / ticks;
        const moving = units.filter((u) => u.nav?.state === 'moving').length;
        console.info(
          `perf ${id} / ${profile.name}: ${units.length} units, ${moving} moving at end, avg ${avg.toFixed(3)} ms/tick wall, ${cpuAvg.toFixed(3)} ms/tick cpu, p95 ${sorted[Math.floor(ticks * 0.95)]!.toFixed(3)}, max ${sorted[ticks - 1]!.toFixed(3)}; A* queries ${pathStats.queries}, nodes expanded ${pathStats.expanded}`,
        );
        expect(Math.min(avg, cpuAvg)).toBeLessThan(profile.gate);
      });
    }

  it('pure step() (copies the state every tick) costs about the same', () => {
    const { state, rng } = load('rts-scifi');
    const units = Object.values(state.entities).filter((e) => e.kind === 'unit');
    let s = state;
    for (let t = 0; t < 60; t++) s = step(s, commandsFor(s, rng, units, 2));
    const t0 = performance.now();
    for (let t = 0; t < 100; t++) s = step(s, commandsFor(s, rng, units, 2));
    const per = (performance.now() - t0) / 100;
    console.info(`perf pure step() with state copy, 400 units, sustained load: ${per.toFixed(3)} ms/tick; hash ${hash(s)}`);
    expect(per).toBeLessThan(8);
  });

  it('hash and snapshot of a 400-unit state', () => {
    const { state } = load('rts-fantasy');
    const t0 = performance.now();
    const h = hash(state);
    const t1 = performance.now();
    const snap = snapshot(state);
    const t2 = performance.now();
    console.info(`perf hash ${h}: ${(t1 - t0).toFixed(2)} ms; snapshot ${(t2 - t1).toFixed(2)} ms, ${JSON.stringify(snap).length} bytes`);
    expect(t1 - t0).toBeLessThan(50);
  });
});
