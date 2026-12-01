import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM, clampCamera, createLocalCamera, edgeScrollDirection, panByPixels, screenToWorld, visibleTiles, worldToScreen, zoomAtPixel, zoomIn, zoomOut } from './camera';

const size = fc.record({ w: fc.integer({ min: 200, max: 2400 }), h: fc.integer({ min: 200, max: 1400 }) });
const cam = fc.record({ x: fc.double({ min: 0, max: 128, noNaN: true }), y: fc.double({ min: 0, max: 128, noNaN: true }), zoom: fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }) });

describe('projection', () => {
  it('screen -> world -> screen is the identity (property)', () => {
    fc.assert(
      fc.property(cam, size, fc.double({ min: -50, max: 3000, noNaN: true }), fc.double({ min: -50, max: 2000, noNaN: true }), (c, s, px, py) => {
        const w = screenToWorld(c, s, px, py);
        const p = worldToScreen(c, s, w.x, w.y);
        expect(p.x).toBeCloseTo(px, 6);
        expect(p.y).toBeCloseTo(py, 6);
      }),
    );
  });

  it('world -> screen -> world is the identity (property)', () => {
    fc.assert(
      fc.property(cam, size, fc.double({ min: 0, max: 128, noNaN: true }), fc.double({ min: 0, max: 128, noNaN: true }), (c, s, wx, wy) => {
        const p = worldToScreen(c, s, wx, wy);
        const w = screenToWorld(c, s, p.x, p.y);
        expect(w.x).toBeCloseTo(wx, 6);
        expect(w.y).toBeCloseTo(wy, 6);
      }),
    );
  });

  it('the camera centre is the middle of the viewport', () => {
    expect(worldToScreen({ x: 10, y: 20, zoom: 1.5 }, { w: 800, h: 600 }, 10, 20)).toEqual({ x: 400, y: 300 });
  });

  it('one tile is 32 px at zoom 1 and scales with zoom', () => {
    const s = { w: 800, h: 600 };
    const a = worldToScreen({ x: 5, y: 5, zoom: 1 }, s, 6, 5);
    expect(a.x - 400).toBe(32);
    const b = worldToScreen({ x: 5, y: 5, zoom: 2 }, s, 6, 5);
    expect(b.x - 400).toBe(64);
  });
});

describe('zoom and pan', () => {
  it('zooming about a pixel keeps the world point under it fixed (property)', () => {
    fc.assert(
      fc.property(cam, size, fc.double({ min: 0.6, max: 1.6, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (c, s, f, u, v) => {
        const px = u * s.w;
        const py = v * s.h;
        const before = screenToWorld(c, s, px, py);
        const z = zoomAtPixel(c, s, f, px, py);
        const after = screenToWorld(z, s, px, py);
        // exact unless the zoom hit its limit, in which case the factor was partly ignored but the anchor still holds
        expect(after.x).toBeCloseTo(before.x, 6);
        expect(after.y).toBeCloseTo(before.y, 6);
      }),
    );
  });

  it('zoom is limited, in steps and by wheel', () => {
    let c = { x: 0, y: 0, zoom: 1 };
    for (let i = 0; i < 30; i++) c = zoomIn(c);
    expect(c.zoom).toBe(MAX_ZOOM);
    for (let i = 0; i < 60; i++) c = zoomOut(c);
    expect(c.zoom).toBe(MIN_ZOOM);
  });

  it('dragging the map moves the world with the pointer', () => {
    const c = panByPixels({ x: 10, y: 10, zoom: 1 }, 64, -32);
    expect(c.x).toBe(8);
    expect(c.y).toBe(11);
  });
});

describe('clamp', () => {
  const map = { w: 64, h: 64 };
  it('keeps the viewport inside the map and is idempotent (property)', () => {
    fc.assert(
      fc.property(fc.record({ x: fc.double({ min: -100, max: 200, noNaN: true }), y: fc.double({ min: -100, max: 200, noNaN: true }), zoom: fc.double({ min: 0.1, max: 6, noNaN: true }) }), size, (c, s) => {
        const k = clampCamera(c, s, map);
        const a = screenToWorld(k, s, 0, 0);
        const b = screenToWorld(k, s, s.w, s.h);
        if (b.x - a.x < map.w) {
          expect(a.x).toBeGreaterThanOrEqual(-1e-9);
          expect(b.x).toBeLessThanOrEqual(map.w + 1e-9);
        } else expect(k.x).toBe(map.w / 2);
        if (b.y - a.y < map.h) {
          expect(a.y).toBeGreaterThanOrEqual(-1e-9);
          expect(b.y).toBeLessThanOrEqual(map.h + 1e-9);
        } else expect(k.y).toBe(map.h / 2);
        expect(clampCamera(k, s, map)).toEqual(k);
      }),
    );
  });
});

describe('visible tiles and edge scroll', () => {
  it('lists the tiles under the viewport, clipped to the map', () => {
    const r = visibleTiles({ x: 32, y: 32, zoom: 1 }, { w: 640, h: 320 }, { w: 64, h: 64 });
    expect(r).toEqual({ x0: 22, y0: 27, x1: 42, y1: 37 });
    expect(visibleTiles({ x: 0, y: 0, zoom: 1 }, { w: 640, h: 320 }, { w: 64, h: 64 }).x0).toBe(0);
  });

  it('edge scroll points toward the edge the pointer rests on, and not outside the box', () => {
    const s = { w: 800, h: 600 };
    expect(edgeScrollDirection(2, 300, s)).toEqual({ x: -1, y: 0 });
    expect(edgeScrollDirection(799, 599, s)).toEqual({ x: 1, y: 1 });
    expect(edgeScrollDirection(400, 300, s)).toEqual({ x: 0, y: 0 });
    expect(edgeScrollDirection(-5, 300, s)).toEqual({ x: 0, y: 0 });
  });
});

describe('local camera store', () => {
  it('notifies once per change and not for a repeat', () => {
    const store = createLocalCamera({ x: 1, y: 1, zoom: 1 });
    let n = 0;
    const off = store.subscribe(() => n++);
    store.set({ x: 2, y: 1, zoom: 1 });
    store.set({ x: 2, y: 1, zoom: 1 });
    expect(n).toBe(1);
    off();
    store.set({ x: 3, y: 1, zoom: 1 });
    expect(n).toBe(1);
  });
});
