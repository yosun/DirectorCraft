import { describe, expect, it } from 'vitest';
import { getRuleset } from '../ruleset';
import { artSlotId, enumerateArtSlots } from '../ruleset/art';
import { createFakeCtx } from './fakeCanvas';
import { fogDetail } from './fog';
import { constructionStage, slotOf, spriteSpec, unitPose } from './sprites';
import { createTestWorld } from './testWorld';
import type { ArtImage } from './canvasTypes';

const rs = getRuleset('rts-fantasy');
const cx = { ruleset: rs, tick: 10, reducedMotion: false };
const EMPTY = { selection: [], hover: null } as const;

describe('sprite specs', () => {
  it('asks for the art slot of the role, state and stored facing; mirrored facings reuse a stored one', () => {
    const w = createTestWorld();
    const u = w.spawnUnit('shieldsman', 0, 10, 10);
    u.facing = 2; // e
    expect(spriteSpec(u, cx)).toMatchObject({ slotId: 'rts-fantasy/highmark/melee/idle/e', stored: 'e', mirrored: false });
    u.facing = 6; // w
    expect(spriteSpec(u, cx)).toMatchObject({ slotId: 'rts-fantasy/highmark/melee/idle/e', stored: 'e', mirrored: true });
    u.facing = 5; // sw
    expect(spriteSpec(u, cx)).toMatchObject({ stored: 'se', mirrored: true });
    u.facing = 7; // nw
    expect(spriteSpec(u, cx)).toMatchObject({ stored: 'ne', mirrored: true });
    u.facing = 2;
    u.nav = { gx: 0, gy: 0, range: 0, state: 'moving', path: [], wp: 0, stuck: 0, best: 0, repaths: 0, speedCap: 0, rem: 0, pathTick: 0 };
    expect(spriteSpec(u, cx)).toMatchObject({ pose: 'move', state: 'move' });
    expect(spriteSpec(u, cx)!.slotId.endsWith('/melee/move/e')).toBe(true);
  });

  it('every slot id it asks for exists in the art slot table', () => {
    const w = createTestWorld();
    const table = new Set(enumerateArtSlots(rs).slots.map((s) => s.id));
    for (const f of rs.factions) {
      for (const m of Object.values(f.roles)) {
        if (!('def' in m)) continue;
        const unit = rs.units.find((u) => u.id === m.def);
        const owner = rs.factions.indexOf(f);
        const e = unit ? w.spawnUnit(unit.id, owner, 10, 10) : w.spawnBuilding(m.def, owner, 20, 20);
        for (let facing = 0; facing < 8; facing++) {
          e.facing = facing;
          const spec = spriteSpec(e, cx)!;
          expect(table.has(spec.slotId), spec.slotId).toBe(true);
          expect(table.has(spec.idleSlotId), spec.idleSlotId).toBe(true);
        }
      }
    }
  });

  it('chooses the pose from what the unit is doing', () => {
    const w = createTestWorld();
    const u = w.spawnUnit('serf', 0, 10, 10);
    expect(unitPose(u)).toBe('idle');
    u.orders.push({ type: 'attack', target: 5 });
    expect(unitPose(u)).toBe('attack');
    u.orders[0] = { type: 'gather', node: 5, phase: 'work', timer: 0 };
    expect(unitPose(u)).toBe('harvest');
    u.orders[0] = { type: 'build', def: 'granary', x: 0, y: 0, site: 0 };
    expect(unitPose(u)).toBe('harvest');
    u.orders[0] = { type: 'hold' };
    expect(unitPose(u)).toBe('idle');
  });

  it('walks through four frames, and freezes the cycle under reduced motion', () => {
    const w = createTestWorld();
    const u = w.spawnUnit('serf', 0, 10, 10);
    u.nav = { gx: 0, gy: 0, range: 0, state: 'moving', path: [], wp: 0, stuck: 0, best: 0, repaths: 0, speedCap: 0, rem: 0, pathTick: 0 };
    const frames = [0, 2, 4, 6, 8].map((tick) => spriteSpec(u, { ...cx, tick })!.frame);
    expect(new Set(frames).size).toBe(4);
    const still = [0, 2, 4, 6].map((tick) => spriteSpec(u, { ...cx, tick, reducedMotion: true })!.frame);
    expect(new Set(still).size).toBe(1);
  });

  it('shows construction stages and rubble, a corpse as the death strip, and nodes in the neutral faction', () => {
    const w = createTestWorld();
    const site = w.spawnBuilding('granary', 0, 10, 10, false);
    site.construction = { progress: 10, total: 100, builders: [] };
    expect(constructionStage(site)).toBe(1);
    expect(spriteSpec(site, cx)).toMatchObject({ state: 'construct-1', stage: 1 });
    site.construction.progress = 50;
    expect(spriteSpec(site, cx)).toMatchObject({ state: 'construct-2', stage: 2 });
    site.construction.progress = 90;
    expect(spriteSpec(site, cx)).toMatchObject({ state: 'construct-3', stage: 3 });
    site.construction = null;
    expect(spriteSpec(site, cx)).toMatchObject({ state: 'idle', stage: 0 });
    const gold = w.spawnNode('node-mined', 30, 30);
    expect(spriteSpec(gold, cx)!.slotId).toBe('rts-fantasy/neutral/node-mined/idle/none');
    const dead = w.spawnUnit('serf', 0, 12, 12);
    Object.assign(dead, { kind: 'corpse', corpse: { ticksLeft: 20 }, role: '', bornTick: 4 });
    expect(spriteSpec(dead, { ...cx, tick: 13 })).toMatchObject({ pose: 'die', frame: 3, role: 'worker' });
    expect(spriteSpec(dead, { ...cx, tick: 5 })).toMatchObject({ frame: 0 });
  });

  it('table lookups give frames and cell size', () => {
    expect(slotOf(rs, artSlotId({ ruleset: 'rts-fantasy', faction: 'highmark', subject: 'melee', state: 'move', direction: 'e' }))).toMatchObject({ frames: 4, cell: { w: 64, h: 64 } });
    expect(slotOf(rs, 'nope')).toBeUndefined();
  });
});

describe('art pack', () => {
  const strip = (frames: number): ArtImage => ({ width: 64 * frames, height: 64 }) as ArtImage;

  it('draws from the pack when it has the slot, one frame of the strip, and counts it', () => {
    const asked: string[] = [];
    const pack = (id: string) => {
      asked.push(id);
      return id.endsWith('/melee/idle/s') ? strip(1) : undefined;
    };
    const w = createTestWorld({ deps: { art: pack } });
    const u = w.spawnUnit('shieldsman', 0, 12, 12);
    w.view.step(1);
    const g = createFakeCtx({ record: ['drawImage'] });
    const st = w.renderer.draw(g, EMPTY, 0);
    expect(asked).toContain('rts-fantasy/highmark/melee/idle/s');
    expect(st.art.pack).toBe(1);
    expect(u.id).toBeGreaterThan(0);
    const call = g.log.find((l) => (l.args[0] as { width: number }).width === 64)!;
    expect(call.args.slice(1, 5)).toEqual([0, 0, 64, 64]); // source rect: frame 0 of a 64 px cell
    expect(call.args[7]).toBe(64); // dest width: the 64 art px cell at 32 px per tile and zoom 1
  });

  it('falls back to the idle strip, then to the placeholder, and the status says which', () => {
    const idleOnly = (id: string) => (id.includes('/highmark/') && (id.endsWith('/idle/s') || id.endsWith('/idle/e')) ? strip(1) : undefined);
    const w = createTestWorld({ deps: { art: idleOnly } });
    const u = w.spawnUnit('shieldsman', 0, 12, 12);
    u.nav = { gx: 0, gy: 0, range: 0, state: 'moving', path: [], wp: 0, stuck: 0, best: 0, repaths: 0, speedCap: 0, rem: 0, pathTick: 0 };
    w.spawnUnit('cleaver', 1, 12, 14);
    w.view.step(1);
    const st = w.renderer.draw(createFakeCtx(), EMPTY, 0);
    expect(st.art.pack).toBe(1); // the walking shieldsman uses its idle art
    expect(st.art.placeholder).toBe(1); // the cleaver has none
    const none = createTestWorld();
    none.spawnUnit('serf', 0, 12, 12);
    none.view.step(1);
    expect(none.renderer.draw(createFakeCtx(), EMPTY, 0).art).toEqual({ pack: 0, placeholder: 1 });
  });

  it('flips a mirrored facing instead of asking for sw, w or nw art', () => {
    const asked = new Set<string>();
    const w = createTestWorld({ deps: { art: (id) => (asked.add(id), strip(1)) } });
    const u = w.spawnUnit('shieldsman', 0, 12, 12);
    w.view.step(1);
    u.facing = 6;
    const g = createFakeCtx({ record: ['scale'] });
    w.renderer.draw(g, EMPTY, 0);
    expect([...asked].some((id) => /\/(sw|w|nw)$/.test(id))).toBe(false);
    expect(g.log.some((l) => l.args[0] === -1)).toBe(true);
  });

  it('hands the team colour to a recolour hook, once per draw', () => {
    const seen: number[][] = [];
    const w = createTestWorld({ deps: { art: () => strip(1), recolour: (img, team) => (seen.push([...team]), img) } });
    w.spawnUnit('shieldsman', 0, 12, 12);
    w.spawnUnit('cleaver', 1, 12, 14);
    w.view.step(1);
    w.renderer.draw(createFakeCtx(), EMPTY, 0);
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toEqual(seen[1]);
  });
});

describe('reduced motion and interpolation', () => {
  const dest = (w: ReturnType<typeof createTestWorld>, alpha: number): number => {
    w.view.setAlpha(alpha);
    const g = createFakeCtx({ record: ['drawImage'] });
    w.renderer.draw(g, EMPTY, 0);
    const call = g.log.find((l) => (l.args as number[]).length === 5 && Math.abs((l.args[3] as number) - 64) < 1 && (l.args[4] as number) < 70)!;
    return call.args[1] as number;
  };

  function walker(reduced: boolean) {
    const w = createTestWorld({ deps: { reducedMotion: () => reduced } });
    const u = w.spawnUnit('shieldsman', 0, 12, 12);
    w.view.step(1);
    w.renderer.draw(createFakeCtx(), EMPTY, 0); // the frame that sees the first tick
    u.x += 1000; // the next tick: one tile east
    w.view.step(1);
    return { w, u };
  }

  it('moves smoothly between ticks, and sits on the sim position when motion is reduced', () => {
    const smooth = walker(false);
    const x0 = dest(smooth.w, 0);
    const x1 = dest(smooth.w, 0.5);
    const x2 = dest(smooth.w, 1);
    expect(x0).toBeLessThan(x1);
    expect(x1).toBeLessThan(x2);
    expect(x1 - x0).toBeCloseTo(16, 0);
    const still = walker(true);
    expect(dest(still.w, 0)).toBe(dest(still.w, 1));
    expect(dest(still.w, 0)).toBeCloseTo(x2, 3);
  });

  it('fog fades over a few frames, and is instant under reduced motion', () => {
    const alphaAfterLosingSight = (reduced: boolean) => {
      const w = createTestWorld({ deps: { reducedMotion: () => reduced } });
      const u = w.spawnUnit('serf', 0, 20, 20);
      w.view.step(1);
      w.renderer.draw(createFakeCtx(), EMPTY, 0);
      u.x = 50500;
      u.y = 50500;
      w.view.step(1);
      w.renderer.draw(createFakeCtx(), EMPTY, 40);
      const fog = (w.canvases.made[0] as unknown as { ctx: { images: Array<{ data: Uint8ClampedArray }> } }).ctx.images[0]!;
      const ss = fogDetail({ w: 64, h: 64 });
      const px = 20 * ss + Math.floor(ss / 2);
      return fog.data[(px * 64 * ss + px) * 4 + 3] as number;
    };
    expect(alphaAfterLosingSight(true)).toBe(140); // explored, no longer visible: dim at once
    const smooth = alphaAfterLosingSight(false);
    expect(smooth).toBeGreaterThan(0);
    expect(smooth).toBeLessThan(140);
  });
});
