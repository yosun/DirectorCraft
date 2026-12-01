import { describe, expect, it } from 'vitest';
import { FOG_EXPLORED_ALPHA, FOG_UNEXPLORED_ALPHA, computeFogMask, maskAt, smoothMask } from './fog';
import { createTestWorld } from './testWorld';

describe('fog mask', () => {
  it('is clear where the player sees, dim where explored, black where never seen', () => {
    const w = createTestWorld();
    w.spawnUnit('serf', 0, 20, 20);
    w.view.step(1);
    const s = w.view.state();
    const out = new Uint8Array(s.tiles.w * s.tiles.h);
    computeFogMask(s, 0, out);
    expect(out[20 * s.tiles.w + 20]).toBe(0);
    expect(out[40 * s.tiles.w + 40]).toBe(FOG_UNEXPLORED_ALPHA);
    // the serf walks away: its old tiles stay explored but are no longer visible
    const u = Object.values(s.entities).find((e) => e.kind === 'unit')!;
    u.x = 40500;
    u.y = 40500;
    w.view.step(1);
    computeFogMask(s, 0, out);
    expect(out[20 * s.tiles.w + 20]).toBe(FOG_EXPLORED_ALPHA);
    expect(out[40 * s.tiles.w + 40]).toBe(0);
  });

  it('shows everything to a spectator and nothing extra to a player with no units', () => {
    const w = createTestWorld();
    w.view.step(1);
    const s = w.view.state();
    const out = new Uint8Array(s.tiles.w * s.tiles.h).fill(7);
    computeFogMask(s, -1, out);
    expect(out.every((v) => v === 0)).toBe(true);
    computeFogMask(s, 1, out);
    expect(out.every((v) => v === FOG_UNEXPLORED_ALPHA)).toBe(true);
  });

  it('shares vision with a teammate', () => {
    const w = createTestWorld();
    const s = w.view.state();
    s.players[1]!.team = s.players[0]!.team;
    w.spawnUnit('delver', 1, 30, 30);
    w.view.step(1);
    const out = new Uint8Array(s.tiles.w * s.tiles.h);
    computeFogMask(s, 0, out);
    expect(out[30 * s.tiles.w + 30]).toBe(0);
  });
});

describe('smooth edges', () => {
  it('moves toward the target by at most the step, and jumps when instant', () => {
    const cur = new Uint8Array([255, 0, 100]);
    const tgt = new Uint8Array([0, 140, 100]);
    expect(smoothMask(cur, tgt, 3, 20, false)).toBe(true);
    expect([...cur]).toEqual([235, 20, 100]);
    expect(smoothMask(cur, tgt, 3, 20, true)).toBe(true);
    expect([...cur]).toEqual([0, 140, 100]);
    expect(smoothMask(cur, tgt, 3, 20, false)).toBe(false);
  });

  it('blends between tiles, so an edge is a ramp and not a step', () => {
    const m = new Uint8Array([0, 0, 255, 255]);
    expect(maskAt(m, 4, 1, 0.5, 0.5)).toBe(0);
    expect(maskAt(m, 4, 1, 2, 0.5)).toBeCloseTo(127.5, 5);
    expect(maskAt(m, 4, 1, 3.5, 0.5)).toBe(255);
    const mid = [1.5, 1.75, 2, 2.25, 2.5].map((x) => maskAt(m, 4, 1, x, 0.5));
    expect(mid).toEqual([...mid].sort((a, b) => a - b));
  });
});
