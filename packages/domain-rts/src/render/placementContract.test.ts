// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createFakeEngineView } from './fakeEngineView';
import { createRtsRenderer } from './RtsView';
import { buildingDefFor, evaluatePlacement } from './placement';
import { worldToScreen } from './camera';

/**
 * The surface judges a placement in three steps (DirectorSurface `worldAt` and `judge`): `contract.toWorld(viewport px)` gives world
 * tiles, `contract.snap(world)` gives the footprint ORIGIN tile, and `contract.previewPlacement(origin)` is asked about that origin.
 * The renderer used to treat the origin as viewport px again, so every hover judged a tile near the camera's corner
 * ("off the map", "not explored") whatever was under the pointer (H2-R4-1). These tests go through the contract the way the surface does.
 */
describe.each(['rts-fantasy', 'rts-scifi'] as const)('placement through the surface contract (%s)', (id) => {
  const setup = () => {
    const engine = createFakeEngineView({ ruleset: id, seed: 5 });
    engine.step(2);
    const kit = createRtsRenderer({ engine });
    kit.renderer.setViewport({ w: 800, h: 600 }, 1);
    const start = engine.state().map.starts[0]!;
    kit.renderer.camera.set({ x: start.x, y: start.y, zoom: 1 });
    const def = engine.ruleset.buildings.find((b) => b.placeOn === 'open-ground') ?? engine.ruleset.buildings[0]!;
    const archetypeId = `${id}/${def.id}`;
    /** What the surface does with a pointer position. */
    const surface = (px: { x: number; y: number }) => {
      const world = kit.contract.toWorld!(px, {} as never);
      const origin = kit.contract.snap!(world, { archetypeId, params: {}, view: {} as never });
      return { origin, verdict: kit.contract.previewPlacement!(origin, archetypeId, {}, {} as never) };
    };
    return { engine, kit, start, def, archetypeId, surface };
  };

  it('judges the tile under the pointer: the engine verdict for the origin the surface snapped to', () => {
    const { engine, kit, start, def, archetypeId, surface } = setup();
    let valid = 0;
    let invalid = 0;
    for (let dy = -8; dy <= 8; dy += 2) {
      for (let dx = -8; dx <= 8; dx += 2) {
        const px = worldToScreen(kit.renderer.camera.get(), { w: 800, h: 600 }, start.x + dx + 0.5, start.y + dy + 0.5);
        const { origin, verdict } = surface(px);
        const ev = evaluatePlacement(engine.state(), engine.ruleset, engine.localPlayer(), buildingDefFor(engine.ruleset, archetypeId)!, origin.x, origin.y);
        expect(verdict, `pointer at ${dx},${dy} judged origin ${origin.x},${origin.y}`).toEqual(ev.valid ? { valid: true } : { valid: false, reason: ev.reason });
        if (ev.valid) valid++;
        else invalid++;
        // never the old wrong answer for ground that is on the map and was seen at the start
        if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) expect(verdict).not.toMatchObject({ reason: 'That spot is off the map.' });
      }
    }
    expect(valid).toBeGreaterThan(0);
    expect(invalid).toBeGreaterThan(0);
    void def;
  });

  it('says the town hall is in the way over the town hall, and "not explored" far away from every unit', () => {
    const { engine, start, surface, kit } = setup();
    const here = worldToScreen(kit.renderer.camera.get(), { w: 800, h: 600 }, start.x + 0.5, start.y + 0.5);
    expect(surface(here).verdict).toMatchObject({ valid: false, reason: 'Something is already built there.' });
    kit.renderer.camera.set({ x: engine.state().tiles.w - 6, y: engine.state().tiles.h - 6, zoom: 1 });
    const far = worldToScreen(kit.renderer.camera.get(), { w: 800, h: 600 }, engine.state().tiles.w - 6, engine.state().tiles.h - 6);
    expect(surface(far).verdict).toMatchObject({ valid: false, reason: 'You have not explored that ground yet.' });
  });
});
