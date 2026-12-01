import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { HOME, MAX_ZOOM, applyView, centerOn, mapView, panBy, viewFor, zoomAt } from './camera';
import { MAX_X, MAX_Y, MIN_X, MIN_Y, fitCamera, project } from './iso';
import { minimapGeom } from './minimap';

const base = fitCamera(1000, 600);

describe('AWS map camera (view state only)', () => {
  it('home is the fitted camera', () => {
    expect(applyView(base, HOME)).toEqual(base);
  });

  it('zoom about a point keeps the map point under it where it was', () => {
    fc.assert(
      fc.property(fc.double({ min: 50, max: 950, noNaN: true }), fc.double({ min: 50, max: 550, noNaN: true }), fc.double({ min: 1.05, max: 3, noNaN: true }), (mx, my, f) => {
        const v0 = zoomAt(base, HOME, 1.5, 500, 300); // already zoomed a little
        const c0 = applyView(base, v0);
        const v1 = zoomAt(base, v0, f, mx, my);
        const c1 = applyView(base, v1);
        if (v1.zoom <= v0.zoom || c1.ox !== c1.ox) return;
        // The tile under the pointer before and after must be the same unless the pan clamp had to pull the map back.
        const tile = (c: typeof c0, px: number, py: number) => ({ x: (px - c.ox) / c.scale, y: (py - c.oy) / c.scale });
        const a = tile(c0, mx, my);
        const b = tile(c1, mx, my);
        const unclamped = viewFor(base, v1.zoom, mx - (mx - c0.ox) * (v1.zoom / v0.zoom), my - (my - c0.oy) * (v1.zoom / v0.zoom));
        if (Math.abs(unclamped.px - v1.px) < 1e-6 && Math.abs(unclamped.py - v1.py) < 1e-6) {
          expect(Math.abs(a.x - b.x)).toBeLessThan(1e-6);
          expect(Math.abs(a.y - b.y)).toBeLessThan(1e-6);
        }
      }),
    );
  });

  it('zoom stays within 1..MAX and the map never leaves the viewport', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.double({ min: 0.3, max: 3, noNaN: true }), fc.double({ min: -3000, max: 3000, noNaN: true }), fc.double({ min: -3000, max: 3000, noNaN: true })), { maxLength: 8 }), (steps) => {
        let v = HOME;
        for (const [f, dx, dy] of steps) v = panBy(zoomAt(base, v, f, 500, 300), dx, dy);
        const c = applyView(base, v);
        expect(v.zoom).toBeGreaterThanOrEqual(1);
        expect(v.zoom).toBeLessThanOrEqual(MAX_ZOOM);
        // at least a quarter of the viewport stays covered by land, in both directions
        expect(c.ox + MIN_X * c.scale).toBeLessThanOrEqual(base.w * 0.75 + 1e-6);
        expect(c.ox + MAX_X * c.scale).toBeGreaterThanOrEqual(base.w * 0.25 - 1e-6);
        expect(c.oy + MIN_Y * c.scale).toBeLessThanOrEqual(base.h * 0.75 + 1e-6);
        expect(c.oy + MAX_Y * c.scale).toBeGreaterThanOrEqual(base.h * 0.25 - 1e-6);
      }),
    );
  });

  it('centerOn puts the tile at the centre of the viewport (when the clamp allows it)', () => {
    const v = zoomAt(base, HOME, 3, 500, 300);
    const c = applyView(base, centerOn(base, v, 12, 3.5));
    const p = project(c, 12, 3.5);
    expect(Math.abs(p.x - 500)).toBeLessThan(1);
    expect(Math.abs(p.y - 300)).toBeLessThan(1);
  });

  it('the shared store clamps and notifies', () => {
    mapView.publish(base, applyView(base, HOME));
    let n = 0;
    const off = mapView.subscribe(() => n++);
    mapView.commit(panBy(HOME, 1e6, 1e6));
    expect(n).toBe(1);
    expect(Math.abs(mapView.get().px)).toBeLessThan(1e5); // normalised, not the raw 1e6
    mapView.reset();
    expect(mapView.get()).toEqual(HOME);
    off();
    mapView.unpublish();
  });
});

describe('minimap geometry', () => {
  it('tile -> canvas -> tile round-trips', () => {
    const g = minimapGeom(160, 120);
    fc.assert(
      fc.property(fc.double({ min: 0, max: 22, noNaN: true }), fc.double({ min: 0, max: 12, noNaN: true }), (tx, ty) => {
        const [x, y] = g.P(tx, ty);
        const t = g.tileAt(x, y);
        expect(Math.abs(t.x - tx)).toBeLessThan(1e-6);
        expect(Math.abs(t.y - ty)).toBeLessThan(1e-6);
      }),
    );
  });
});
