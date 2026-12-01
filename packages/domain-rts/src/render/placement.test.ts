import { describe, expect, it } from 'vitest';
import { getRuleset } from '../ruleset';
import { worldToScreen } from './camera';
import { buildingDefFor, evaluatePlacement, snapFootprintOrigin } from './placement';
import { createTestWorld } from './testWorld';
import { createFakeCtx } from './fakeCanvas';
import { validatePlacement } from '../sim/build';
import { reasonText } from '../sim/reasons';
import type { RulesetId } from '../ruleset';

const fantasy = getRuleset('rts-fantasy');
const def = (id: string) => fantasy.buildings.find((b) => b.id === id)!;

/** An own serf at (20,20) so the ground around it is explored, then the tiles the test needs are painted. */
function world() {
  const w = createTestWorld();
  w.spawnUnit('serf', 0, 20, 20);
  w.view.step(1);
  return w;
}

describe('placement outline', () => {
  it('finds the building by archetype id with or without a prefix', () => {
    expect(buildingDefFor(fantasy, 'rts-fantasy/granary')?.id).toBe('granary');
    expect(buildingDefFor(fantasy, 'granary')?.id).toBe('granary');
    expect(buildingDefFor(fantasy, 'rts-fantasy:nope')).toBeUndefined();
  });

  it('centres the footprint under the pointer on the tile grid', () => {
    expect(snapFootprintOrigin(def('granary'), 10.4, 10.4)).toEqual({ tx: 9, ty: 9 });
    expect(snapFootprintOrigin(def('muster-hall'), 10.5, 10.5)).toEqual({ tx: 9, ty: 9 });
  });

  it('is valid on open explored ground', () => {
    const w = world();
    const s = w.view.state();
    const ev = evaluatePlacement(s, fantasy, 0, def('granary'), 22, 20);
    expect(ev.valid).toBe(true);
    expect(ev.cells).toHaveLength(4);
    expect(ev.cells.every((c) => c.ok)).toBe(true);
  });

  it('says what is in the way over a tree and over a mine, not "built" (F-11)', () => {
    const w = world();
    const s = w.view.state();
    const tree = w.spawnNode('node-timber', 21, 21);
    const mine = w.spawnNode('node-mined', 21, 19);
    w.view.step(1);
    const o = (e: { x: number; y: number }) => ({ x: Math.floor(e.x / 1000), y: Math.floor(e.y / 1000) });
    expect(evaluatePlacement(s, fantasy, 0, def('granary'), o(tree).x, o(tree).y).reason).toBe('A tree is in the way.');
    expect(evaluatePlacement(s, fantasy, 0, def('granary'), o(mine).x, o(mine).y).reason).toBe('A resource deposit is in the way.');
  });

  it('names each reason in plain words: off the map, unexplored, built on, blocked terrain, unit in the way', () => {
    const w = world();
    const s = w.view.state();
    expect(evaluatePlacement(s, fantasy, 0, def('granary'), -1, 5).reason).toBe('That spot is off the map.');
    expect(evaluatePlacement(s, fantasy, 0, def('granary'), 50, 50).reason).toBe('You have not explored that ground yet.');
    const hall = w.spawnBuilding('crown-hall', 0, 23, 20);
    w.view.step(1);
    expect(evaluatePlacement(s, fantasy, 0, def('granary'), hall.x / 1000 - 1, hall.y / 1000 - 1).reason).toBe('Something is already built there.');
    const water = fantasy.terrain.findIndex((t) => t.id === 'deep-water');
    s.tiles.terrain[20 * s.tiles.w + 18] = water;
    const ev = evaluatePlacement(s, fantasy, 0, def('granary'), 17, 20);
    expect(ev.reason).toBe('Deep water cannot be built on.');
    expect(ev.cells.filter((c) => !c.ok)).toHaveLength(1);
    const unit = w.spawnUnit('shieldsman', 0, 26, 24);
    w.view.step(1);
    expect(unit.x).toBeGreaterThan(0);
    expect(evaluatePlacement(s, fantasy, 0, def('granary'), 26, 24).reason).toBe('A unit is in the way. Wait for it to move.');
  });

  it('a shipyard needs the shore, an extractor needs a vent', () => {
    const w = world();
    const s = w.view.state();
    expect(evaluatePlacement(s, fantasy, 0, def('dockyard'), 22, 20).reason).toMatch(/must touch the shore/);
    expect(evaluatePlacement(s, fantasy, 0, def('tar-rig'), 22, 20).reason).toMatch(/only be built on a vent/);
    const vent = w.spawnNode('node-vent', 21, 17, 3);
    w.view.step(1);
    const ok = evaluatePlacement(s, fantasy, 0, def('tar-rig'), 21, 17);
    expect(ok.valid).toBe(true);
    expect(vent.fw).toBe(3);
  });

  it('the renderer draws the ghost with the surface preview reason when there is one', () => {
    const w = world();
    const p = worldToScreen(w.renderer.camera.get(), w.size, 22, 20);
    const ui = { selection: [], hover: null, placement: { archetypeId: 'rts-fantasy/granary', point: p, preview: { valid: false as const, reason: 'Not enough gold.' } } };
    const g = createFakeCtx();
    w.renderer.draw(g, ui, 100);
    expect(g.calls.get('fillText')).toBe(1);
    const good = createFakeCtx();
    w.renderer.draw(good, { ...ui, placement: { ...ui.placement, preview: { valid: true as const } } }, 116);
    expect(good.calls.get('fillText') ?? 0).toBe(0);
    expect(w.renderer.previewPlacement(p, 'rts-fantasy/granary')).toEqual({ valid: true });
    expect(w.renderer.previewPlacement(p, 'no-such')).toMatchObject({ valid: false });
  });
});

/** The ghost and the order are judged by one function (G-RTS-173): for every building of both rulesets, on every tile of a window, with and without power. */
describe.each(['rts-fantasy', 'rts-scifi'] as const satisfies readonly RulesetId[])('the ghost is the order\'s own verdict (%s)', (id) => {
  const rs = getRuleset(id);
  const power = rs.hooks?.find((h) => h.kind === 'power-shields') as { powerSource: string; needsPower: string[] } | undefined;
  const scan = (withPower: boolean) => {
    const w = createTestWorld({ ruleset: id });
    const f = rs.factions[0]!;
    const worker = (f.roles.worker as { def: string }).def;
    const hallDef = (f.roles['town-hall'] as { def: string }).def;
    w.spawnBuilding(hallDef, 0, 20, 20);
    w.spawnUnit(worker, 0, 24, 24);
    if (withPower && power) w.spawnBuilding(power.powerSource, 0, 26, 20);
    w.view.step(2);
    const state = w.view.state();
    const out = new Map<string, { valid: number; mismatches: string[] }>();
    for (const b of rs.buildings.filter((x) => x.faction === f.id)) {
      const row = { valid: 0, mismatches: [] as string[] };
      for (let ty = 8; ty <= 36; ty++)
        for (let tx = 8; tx <= 36; tx++) {
          const ev = evaluatePlacement(state, rs, 0, b, tx, ty);
          const code = validatePlacement(state, w.rx, 0, b, tx, ty);
          if (ev.valid !== (code === null)) row.mismatches.push(`${tx},${ty}: ghost ${ev.valid ? 'valid' : `"${ev.reason}"`}, order ${code ?? 'valid'}`);
          if (!ev.valid && code !== null && ev.reason === undefined) row.mismatches.push(`${tx},${ty}: invalid without a reason`);
          if (ev.valid) row.valid++;
          else if (code !== null && ev.reason !== reasonText(code) && !ev.reason) row.mismatches.push(`${tx},${ty}: no words`);
        }
      out.set(b.id, row);
    }
    return out;
  };

  it('every building: the ghost is valid exactly where the order is accepted, without a power source', () => {
    for (const [def, row] of scan(false)) expect(row.mismatches, def).toEqual([]);
  });

  it('every building: the same with a power source standing, and the powered ones can then be placed inside its field and nowhere outside', () => {
    const without = scan(false);
    const withPower = scan(true);
    for (const [def, row] of withPower) expect(row.mismatches, def).toEqual([]);
    for (const def of power?.needsPower ?? []) {
      expect(without.get(def)?.valid, `${def} has no valid spot without power`).toBe(0);
      expect(withPower.get(def)?.valid ?? 0, `${def} has valid spots inside the field`).toBeGreaterThan(0);
      expect(withPower.get(def)!.valid, `${def} is not valid everywhere: outside the field the ghost refuses`).toBeLessThan(29 * 29);
    }
  });

  it('a powered building outside the field says why, in the sentence the refused order shows', () => {
    if (!power) return;
    const w = createTestWorld({ ruleset: id });
    const f = rs.factions[0]!;
    w.spawnBuilding((f.roles['town-hall'] as { def: string }).def, 0, 20, 20);
    w.spawnUnit((f.roles.worker as { def: string }).def, 0, 24, 24);
    w.spawnBuilding(power.powerSource, 0, 26, 20);
    w.view.step(2);
    const b = rs.buildings.find((x) => x.id === power.needsPower[0])!;
    const state = w.view.state();
    let far: { tx: number; ty: number } | undefined;
    for (let ty = 8; ty <= 36 && !far; ty++) for (let tx = 8; tx <= 36 && !far; tx++) if (validatePlacement(state, w.rx, 0, b, tx, ty) === 'no-power-field') far = { tx, ty };
    expect(far, 'a spot refused for the power field').toBeDefined();
    expect(evaluatePlacement(state, rs, 0, b, far!.tx, far!.ty)).toMatchObject({ valid: false, reason: reasonText('no-power-field') });
  });
});
