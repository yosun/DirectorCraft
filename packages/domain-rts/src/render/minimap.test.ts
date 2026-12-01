import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cameraFrame, minimapGeom, minimapJump, RtsMinimap } from './minimap';
import { createFakeCanvasFactory } from './fakeCanvas';
import { createTestWorld } from './testWorld';

describe('minimap geometry', () => {
  it('letterboxes the map in the canvas and maps tiles both ways (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 40, max: 400 }), fc.integer({ min: 40, max: 400 }), fc.integer({ min: 8, max: 128 }), fc.integer({ min: 8, max: 128 }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (cw, ch, mw, mh, u, v) => {
        const g = minimapGeom(cw, ch, { w: mw, h: mh });
        expect(g.ox).toBeGreaterThanOrEqual(-1e-9);
        expect(g.oy).toBeGreaterThanOrEqual(-1e-9);
        expect(g.ox + mw * g.u).toBeLessThanOrEqual(cw + 1e-9);
        expect(g.oy + mh * g.u).toBeLessThanOrEqual(ch + 1e-9);
        const tx = u * mw;
        const ty = v * mh;
        const p = g.toCanvas(tx, ty);
        const t = g.toTile(p.x, p.y);
        expect(t.x).toBeCloseTo(tx, 6);
        expect(t.y).toBeCloseTo(ty, 6);
      }),
    );
  });

  it('clamps a click outside the map to its edge', () => {
    const g = minimapGeom(160, 120, { w: 64, h: 64 });
    expect(g.toTile(-20, -20)).toEqual({ x: 0, y: 0 });
    expect(g.toTile(500, 500)).toEqual({ x: 64, y: 64 });
  });

  it('a click centres the camera on that tile and keeps the zoom', () => {
    const g = minimapGeom(160, 120, { w: 64, h: 64 });
    const c = g.toCanvas(32, 16);
    expect(minimapJump(g, { x: 5, y: 5, zoom: 1.5 }, c.x, c.y)).toEqual({ x: 32, y: 16, zoom: 1.5 });
  });

  it('the camera frame is the part of the map on screen, clipped to the map', () => {
    expect(cameraFrame({ x: 32, y: 32, zoom: 1 }, { w: 640, h: 320 }, { w: 64, h: 64 })).toEqual({ x0: 22, y0: 27, x1: 42, y1: 37 });
    const edge = cameraFrame({ x: 0, y: 0, zoom: 1 }, { w: 640, h: 320 }, { w: 64, h: 64 });
    expect(edge.x0).toBe(0);
    expect(edge.y0).toBe(0);
  });
});

describe('minimap painting', () => {
  it('draws terrain and fog once, then one batch per owner colour, the camera frame and pings', () => {
    const w = createTestWorld();
    w.spawnUnit('serf', 0, 12, 12);
    w.spawnUnit('shieldsman', 0, 13, 12);
    w.spawnUnit('cleaver', 1, 12, 15);
    w.spawnUnit('cleaver', 1, 50, 50); // in the fog: no dot
    w.spawnBuilding('crown-hall', 0, 17, 9);
    w.spawnNode('node-mined', 9, 11);
    w.view.step(1);
    const mm = new RtsMinimap(w.renderer, w.canvases.create);
    const target = createFakeCanvasFactory().create(160, 120) as ReturnType<ReturnType<typeof createFakeCanvasFactory>['create']> & { ctx: ReturnType<typeof import('./fakeCanvas').createFakeCtx> };
    w.renderer.addPing(12, 12, 'alert', 0);
    mm.render(target, [], 100);
    const calls = target.ctx.calls;
    expect(calls.get('drawImage')).toBe(1); // the terrain and fog image
    expect(calls.get('strokeRect')).toBe(1); // the camera frame
    // fills: background rect, the dot groups (node, hall, own units, enemy unit) and nothing for the hidden enemy
    expect(calls.get('fillRect')).toBe(1);
    expect(calls.get('fill')).toBe(4);
    expect(calls.get('arc')).toBe(1); // the ping
    // the hidden enemy is not in any batch: 3 visible units + 1 building + 1 node = 5 dots
    expect(calls.get('rect')).toBe(5);
  });

  it('marks the selection', () => {
    const w = createTestWorld();
    const serf = w.spawnUnit('serf', 0, 12, 12);
    w.view.step(1);
    const mm = new RtsMinimap(w.renderer, w.canvases.create);
    const a = w.canvases.create(160, 120) as unknown as { ctx: ReturnType<typeof import('./fakeCanvas').createFakeCtx> };
    mm.render(a as never, [], 0);
    const b = w.canvases.create(160, 120) as unknown as { ctx: ReturnType<typeof import('./fakeCanvas').createFakeCtx> };
    mm.render(b as never, [`u${serf.id}`], 0);
    expect(b.ctx.calls.get('stroke') ?? 0).toBeGreaterThan(a.ctx.calls.get('stroke') ?? 0);
  });
});
