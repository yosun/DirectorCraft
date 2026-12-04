import { describe, expect, it } from 'vitest';
import { createTestWorld } from '../render/testWorld';
import { CombatWatcher } from './overlays3d-combat';
import { GhostSprites, ghostCorners, tintOf } from './overlays3d-ghost';
import { EffectPool, FxKind } from './overlays3d-geom';
import { createFakeCanvasFactory } from '../render/fakeCanvas';
import { themeTokens } from '../render/themeFixture';
import { getRuleset } from '../ruleset';

describe('combat watcher', () => {
  it('reports an instant attack when its cooldown is freshly set, once, and a cast when a spell cooldown starts', () => {
    const w = createTestWorld();
    const rs = w.view.ruleset;
    const rifle = rs.units.find((u) => (u as { attack?: { projectileSpeed: number } | null }).attack?.projectileSpeed === 0)!;
    const caster = rs.units.find((u) => u.spells.length > 0)!;
    const a = w.spawnUnit(rifle.id, 0, 12, 12);
    const foe = w.spawnUnit(rs.units.find((u) => u.id !== rifle.id && u.id !== caster.id)!.id, 1, 13, 12);
    const c = w.spawnUnit(caster.id, 0, 10, 10);
    const state = w.view.state();
    const watcher = new CombatWatcher();
    const hits: number[][] = [];
    const casts: number[][] = [];
    const run = (): void => watcher.scan(state, rs, (x, y, cls) => hits.push([x, y, cls]), (h) => casts.push([h.fromX, h.fromY, h.toX, h.toY, h.spellIndex]));
    run();
    expect(hits.length + casts.length).toBe(0);
    const cool = (rifle as unknown as { attack: { cooldownTicks: number } }).attack.cooldownTicks;
    a.orders = [{ type: 'attack', target: foe.id } as never];
    state.tick += 1;
    a.cooldowns.attack = state.tick + cool;
    run();
    expect(hits).toHaveLength(1);
    expect(hits[0]?.slice(0, 2)).toEqual([foe.x / 1000, foe.y / 1000]);
    state.tick += 1;
    run();
    expect(hits).toHaveLength(1);
    const spell = rs.spells.find((s) => s.id === caster.spells[0])!;
    c.orders = [{ type: 'cast', spell: spell.id, target: foe.id, x: 0, y: 0 } as never];
    state.tick += 1;
    run();
    c.cooldowns[spell.id] = state.tick + spell.cooldownTicks;
    c.orders = [];
    state.tick += 1;
    run();
    expect(casts).toHaveLength(1);
    expect(casts[0]?.slice(0, 2)).toEqual([c.x / 1000, c.y / 1000]);
    if (spell.target !== 'self') expect(casts[0]?.slice(2, 4)).toEqual([foe.x / 1000, foe.y / 1000]);
    state.tick += 1;
    run();
    expect(casts).toHaveLength(1);
  });
});

describe('effect pool with a second point', () => {
  it('keeps the beam end through expiry and overflow', () => {
    const p = new EffectPool();
    p.add(FxKind.Beam, 1, 2, 1, [1, 1, 1], 0, undefined, 5, 6);
    p.add(FxKind.Pulse, 3, 3, 1, [1, 1, 1], 100);
    expect([p.x2[0], p.z2[0]]).toEqual([5, 6]);
    expect([p.x2[1], p.z2[1]]).toEqual([3, 3]);
    p.expire(400);
    expect(p.count).toBe(1);
    expect(p.kind[0]).toBe(FxKind.Pulse);
    expect(p.x2[0]).toBe(3);
  });
});

describe('ghost building', () => {
  it('stands on the footprint, leaning back, wide as the footprint', () => {
    const out = new Float32Array(12);
    ghostCorners(10, 20, 3, 2, 0.5, (52 * Math.PI) / 180, out);
    expect(out[0]).toBeCloseTo(10, 5);
    expect((out[3] as number) - (out[0] as number)).toBeCloseTo(3);
    expect(out[1]).toBeCloseTo(0.5);
    expect(out[7]).toBeGreaterThan(1.2);
    expect(out[8] as number).toBeLessThan(out[2] as number);
    expect(out[2]).toBeGreaterThan(20.5);
    expect(out[2]).toBeLessThanOrEqual(22);
  });

  it('tints towards a colour by a fraction', () => {
    expect(tintOf([0.2, 1, 0.4], 0)).toEqual([1, 1, 1]);
    const t = tintOf([0.2, 1, 0.4], 1);
    expect([t[0], t[1], t[2]].map((v) => Math.round(v * 1000) / 1000)).toEqual([0.2, 1, 0.4]);
  });

  it('paints a building once per role, footprint, owner and theme', () => {
    const rs = getRuleset('rts-fantasy');
    const canvases = createFakeCanvasFactory();
    const g = new GhostSprites(rs, canvases.create);
    const tk = themeTokens('skeleton-crew');
    const b = rs.buildings[0]!;
    const t1 = g.texture(b.role, b.footprint.w, b.footprint.h, 0, tk);
    const t2 = g.texture(b.role, b.footprint.w, b.footprint.h, 0, tk);
    expect(t1).not.toBeNull();
    expect(t2).toBe(t1);
    expect(g.texture(b.role, b.footprint.w, b.footprint.h, 1, tk)).not.toBe(t1);
    g.texture(b.role, b.footprint.w, b.footprint.h, 0, themeTokens('neutral'));
    g.clear();
  });
});
