import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BASE_TILE_PX } from '../render/camera';
import {
  FOV_DEG,
  clampCamera3d,
  VIEW_MARGIN,
  groundDepths,
  minZoomFor,
  groundPoint,
  makePose,
  panByPixels3d,
  panGrab3d,
  pickAt,
  pickBoxes,
  project,
  screenToWorld3d,
  selectInRect,
  visibleQuad,
  worldToScreen3d,
  zoomAtPixel3d,
  type HeightFn,
  type PickItem,
} from './camera3d';

const SIZE = { w: 800, h: 600 };
const MAP = { w: 64, h: 64 };
/** A smooth hill and a ridge: relief the ray has to be solved against. */
const hills: HeightFn = (x, y) => 1.4 * Math.exp(-((x - 30) ** 2 + (y - 28) ** 2) / 40) + 0.35 * Math.sin(x / 3) * Math.cos(y / 4) + 0.35;

describe('3D camera: screen <-> world', () => {
  it('shows one tile about 32 CSS px wide at the centre, at every zoom', () => {
    for (const zoom of [0.5, 1, 2, 3]) {
      const cam = { x: 32, y: 32, zoom };
      const a = worldToScreen3d(cam, SIZE, 32, 32);
      const b = worldToScreen3d(cam, SIZE, 33, 32);
      expect(a.x).toBeCloseTo(400, 6);
      expect(a.y).toBeCloseTo(300, 6);
      expect(b.x - a.x).toBeCloseTo(BASE_TILE_PX * zoom, 4);
    }
  });

  it('round-trips world -> screen -> world on flat ground at several zooms and map positions', () => {
    for (const zoom of [0.5, 1, 1.7, 3]) {
      for (const [cx, cy] of [[10, 10], [32, 32], [55, 20], [20, 58]] as const) {
        for (const [dx, dy] of [[0, 0], [3, -2], [-5, 4], [8, 6]] as const) {
          const cam = { x: cx, y: cy, zoom };
          const w = { x: cx + dx / zoom, y: cy + dy / zoom };
          const px = worldToScreen3d(cam, SIZE, w.x, w.y);
          const back = screenToWorld3d(cam, SIZE, px.x, px.y);
          expect(back.x).toBeCloseTo(w.x, 6);
          expect(back.y).toBeCloseTo(w.y, 6);
        }
      }
    }
  });

  it('round-trips over relief too (the ray is solved against the height field)', () => {
    for (const zoom of [0.6, 1, 2.5]) {
      for (const [cx, cy] of [[30, 28], [20, 40], [44, 18]] as const) {
        const cam = { x: cx, y: cy, zoom };
        const focus = hills(cx, cy);
        for (const [dx, dy] of [[0, 0], [2, 1], [-4, 3], [5, -3]] as const) {
          const w = { x: cx + dx / zoom, y: cy + dy / zoom };
          const px = worldToScreen3d(cam, SIZE, w.x, w.y, focus, hills);
          const back = screenToWorld3d(cam, SIZE, px.x, px.y, focus, hills);
          expect(back.x).toBeCloseTo(w.x, 4);
          expect(back.y).toBeCloseTo(w.y, 4);
        }
      }
    }
  });

  it('solves a cliff face by bisection', () => {
    const cliff: HeightFn = (x) => (x > 30 ? 3 : 0);
    const cam = { x: 28, y: 30, zoom: 1.5 };
    const g = groundPoint(makePose(cam, SIZE, 0), 640, 250, cliff);
    expect(Math.abs(g.h - cliff(g.x, g.y))).toBeLessThan(1e-3);
    // the point it found projects back to the pixel it came from
    const p = project(makePose(cam, SIZE, 0), g.x, g.h, g.y);
    expect(p.x).toBeCloseTo(640, 1);
    expect(p.y).toBeCloseTo(250, 1);
  });

  it('agrees with the THREE.PerspectiveCamera the renderer builds from the same pose', () => {
    const cam = { x: 20, y: 25, zoom: 1.3 };
    const focus = 0.8;
    const p = makePose(cam, SIZE, focus);
    const c = new THREE.PerspectiveCamera(FOV_DEG, p.w / p.h, 0.3, 500);
    c.position.set(p.cx, p.cy, p.cz);
    c.lookAt(p.tx, p.ty, p.tz);
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
    for (const [x, h, z] of [[20, 0.8, 25], [23, 1.2, 22], [15, 0, 30], [26, 3, 19]] as const) {
      const ndc = new THREE.Vector3(x, h, z).project(c);
      const s = project(p, x, h, z);
      expect(s.x).toBeCloseTo(((ndc.x + 1) / 2) * SIZE.w, 3);
      expect(s.y).toBeCloseTo(((1 - ndc.y) / 2) * SIZE.h, 3);
    }
  });

  it('keeps north up: a tile further north is higher on screen, and the far rows are narrower on screen', () => {
    const cam = { x: 32, y: 32, zoom: 1 };
    const near = worldToScreen3d(cam, SIZE, 32, 36);
    const mid = worldToScreen3d(cam, SIZE, 32, 32);
    const far = worldToScreen3d(cam, SIZE, 32, 28);
    expect(far.y).toBeLessThan(mid.y);
    expect(mid.y).toBeLessThan(near.y);
    const wNear = worldToScreen3d(cam, SIZE, 33, 36).x - near.x;
    const wFar = worldToScreen3d(cam, SIZE, 33, 28).x - far.x;
    expect(wFar).toBeLessThan(wNear);
  });

  it('the visible quad is a trapezoid: wider at the far edge, and the screen centre is inside it', () => {
    const cam = { x: 32, y: 32, zoom: 1 };
    const [tl, tr, br, bl] = visibleQuad(cam, SIZE);
    expect(tr!.x - tl!.x).toBeGreaterThan(br!.x - bl!.x);
    expect(tl!.y).toBeLessThan(bl!.y);
    expect(screenToWorld3d(cam, SIZE, 400, 300).x).toBeCloseTo(32, 6);
  });
});

describe('3D camera: pan and zoom', () => {
  it('zooming at a pixel keeps the ground point under it', () => {
    const cam = { x: 30, y: 30, zoom: 1 };
    for (const [px, py] of [[400, 300], [100, 500], [700, 80]] as const) {
      const before = screenToWorld3d(cam, SIZE, px, py, 0.5, hills);
      const z = zoomAtPixel3d(cam, SIZE, 1.6, px, py, 0.5, hills);
      expect(z.zoom).toBeCloseTo(1.6, 6);
      const after = screenToWorld3d(z, SIZE, px, py, 0.5, hills);
      expect(after.x).toBeCloseTo(before.x, 4);
      expect(after.y).toBeCloseTo(before.y, 4);
    }
  });

  it('zoom stays within 0.5..3', () => {
    const cam = { x: 30, y: 30, zoom: 2.9 };
    expect(zoomAtPixel3d(cam, SIZE, 4, 400, 300).zoom).toBe(3);
    expect(zoomAtPixel3d({ ...cam, zoom: 0.6 }, SIZE, 0.1, 400, 300).zoom).toBe(0.5);
  });

  it('dragging keeps the grabbed ground under the pointer', () => {
    const cam = { x: 30, y: 30, zoom: 1.2 };
    const grab = screenToWorld3d(cam, SIZE, 300, 400);
    const moved = panGrab3d(cam, SIZE, grab, 380, 330);
    const now = screenToWorld3d(moved, SIZE, 380, 330);
    expect(now.x).toBeCloseTo(grab.x, 5);
    expect(now.y).toBeCloseTo(grab.y, 5);
    expect(moved.x).toBeLessThan(cam.x); // the map followed the pointer to the right
  });

  it('a button pan by N px moves the centre N px on screen, sideways and (foreshortened) up and down', () => {
    const cam = { x: 30, y: 30, zoom: 2 };
    const c2 = panByPixels3d(cam, 64, 0);
    expect(c2.x).toBeCloseTo(30 - 1, 6);
    const c3 = panByPixels3d(cam, 0, 64);
    expect(c3.y).toBeLessThan(30);
    const moved = worldToScreen3d(c3, SIZE, 30, 30);
    expect(Math.abs(moved.y - 300 - 64)).toBeLessThan(5); // perspective makes it a few px off away from the centre
  });
});

describe('3D camera: clamp', () => {
  const inside = (q: Array<{ x: number; y: number }>, map: { w: number; h: number }, tol = 1e-6): boolean =>
    q.every((p) => p.x >= -VIEW_MARGIN - tol && p.x <= map.w + VIEW_MARGIN + tol && p.y >= -VIEW_MARGIN - tol && p.y <= map.h + VIEW_MARGIN + tol);

  it('leaves a view that is already on the map alone, and is idempotent', () => {
    const cam = { x: 32, y: 32, zoom: 1.2 };
    expect(clampCamera3d(cam, SIZE, MAP)).toEqual(cam);
    const far = clampCamera3d({ x: -50, y: 200, zoom: 1.2 }, SIZE, MAP);
    expect(clampCamera3d(far, SIZE, MAP)).toEqual(far);
  });

  it('keeps the visible ground inside the map plus the margin north-south, and the bottom and centre rows east-west, at every zoom', () => {
    for (const size of [SIZE, { w: 1280, h: 570 }, { w: 1920, h: 900 }, { w: 390, h: 600 }]) {
      for (const map of [MAP, { w: 96, h: 96 }, { w: 128, h: 64 }]) {
        for (const zoom of [0.5, 0.8, 1, 2, 3]) {
          for (const [x, y] of [[-1000, -1000], [1000, 1000], [-1000, 1000], [1000, -1000], [map.w / 2, map.h / 2]] as const) {
            const c = clampCamera3d({ x, y, zoom }, size, map);
            const [tl, tr, br, bl] = visibleQuad(c, size);
            expect(c.zoom).toBeGreaterThanOrEqual(minZoomFor(size, map) - 1e-9);
            const d = groundDepths(c.zoom, size);
            const centred = (a: number, len: number): boolean => Math.abs(a - len / 2) < 1e-4;
            // north-south: unless the view is taller than the map (then it is centred)
            if (!centred(c.y, map.h)) {
              expect(tl!.y).toBeGreaterThanOrEqual(-VIEW_MARGIN - 1e-4);
              expect(bl!.y).toBeLessThanOrEqual(map.h + VIEW_MARGIN + 1e-4);
            }
            if (!centred(c.x, map.w)) {
              expect(Math.min(bl!.x, br!.x)).toBeGreaterThanOrEqual(-VIEW_MARGIN - 1e-4);
              expect(Math.max(bl!.x, br!.x)).toBeLessThanOrEqual(map.w + VIEW_MARGIN + 1e-4);
            }
            // the far corners overshoot only by how much wider the top row is than the bottom row
            expect(tl!.x).toBeGreaterThanOrEqual(-VIEW_MARGIN - (d.farHalf - d.nearHalf) - 1e-4);
            expect(tr!.x).toBeLessThanOrEqual(map.w + VIEW_MARGIN + (d.farHalf - d.nearHalf) + 1e-4);
          }
        }
      }
    }
  });

  it('raises the zoom instead of showing past the map: a 64-tile map in a wide window cannot be seen at 0.5', () => {
    const wide = { w: 1280, h: 570 };
    const z = minZoomFor(wide, MAP);
    expect(z).toBeGreaterThan(0.6);
    expect(z).toBeLessThanOrEqual(1);
    const c = clampCamera3d({ x: 32, y: 32, zoom: 0.5 }, wide, MAP);
    expect(c.zoom).toBeCloseTo(z, 6);
    expect(inside(visibleQuad(c, wide), MAP, 1e-4)).toBe(true);
    // a big map allows the full zoom range
    expect(minZoomFor(wide, { w: 128, h: 128 })).toBe(0.5);
  });

  it('reaches every corner of the map: the camera can go where a unit at the corner is on screen', () => {
    for (const [tx, ty] of [[0.5, 0.5], [63.5, 0.5], [0.5, 63.5], [63.5, 63.5]] as const) {
      const c = clampCamera3d({ x: tx, y: ty, zoom: 1 }, SIZE, MAP);
      const p = worldToScreen3d(c, SIZE, tx, ty);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(SIZE.w);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(SIZE.h);
    }
  });

  it('a small map is shown at the zoom where it fits, with the camera kept on it', () => {
    const tiny = { w: 12, h: 12 };
    const c = clampCamera3d({ x: -9, y: 99, zoom: 0.5 }, SIZE, tiny);
    expect(c.zoom).toBeCloseTo(minZoomFor(SIZE, tiny), 6);
    expect(c.zoom).toBeGreaterThan(1.5);
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.x).toBeLessThanOrEqual(12);
    expect(c.y).toBeGreaterThanOrEqual(0);
    expect(c.y).toBeLessThanOrEqual(12);
  });

  it('clamps zoom', () => {
    expect(clampCamera3d({ x: 32, y: 32, zoom: 9 }, SIZE, MAP).zoom).toBe(3);
  });

  it('the horizon never shows: the top row of the screen looks well below it', () => {
    const p = makePose({ x: 32, y: 32, zoom: 1 }, { w: 2400, h: 400 }, 0);
    expect(groundPoint(p, 0, 0).y).toBeLessThan(32); // a finite ground point, north of the target
    expect(Number.isFinite(groundPoint(p, 0, 0).x)).toBe(true);
  });
});

describe('3D picking', () => {
  const cam = { x: 32, y: 32, zoom: 1 };
  const pose = makePose(cam, SIZE, 0);
  const mk = (key: string, kind: 'unit' | 'building' | 'resource', wx: number, wy: number, over: Partial<{ lift: number; w: number; h: number; fw: number; fh: number; own: boolean; air: boolean }> = {}): PickItem => {
    const fw = over.fw ?? (kind === 'unit' ? 0 : 3);
    const shape = { wx, wy, lift: over.lift ?? 0, w: over.w ?? (kind === 'unit' ? 0.8 : fw), h: over.h ?? (kind === 'unit' ? 1.1 : 2.4), fw, fh: over.fh ?? fw };
    return { key, id: Number(key.slice(1)), rank: kind === 'unit' ? (over.air ? 4 : 3) : kind === 'building' ? 2 : 1, own: over.own ?? true, kind, boxes: pickBoxes(pose, shape) };
  };
  const at = (wx: number, wy: number, h = 0): { x: number; y: number } => {
    const p = project(pose, wx, h, wy);
    return { x: p.x, y: p.y };
  };

  it('hits a unit by its body and by the ground at its feet, and nothing in empty ground', () => {
    const u = mk('u1', 'unit', 32, 32);
    const body = at(32, 32, 0.6);
    expect(pickAt([u], body.x, body.y)?.key).toBe('u1');
    const foot = at(32.3, 32.15);
    expect(pickAt([u], foot.x, foot.y)?.key).toBe('u1');
    const away = at(36, 32);
    expect(pickAt([u], away.x, away.y)).toBeNull();
  });

  it('ranks air over ground units over buildings over resources, whatever the drawing order', () => {
    const items = [
      mk('r1', 'resource', 32, 32, { fw: 2, w: 2, h: 1.6 }),
      mk('b2', 'building', 32, 32),
      mk('u3', 'unit', 32, 32),
      mk('u4', 'unit', 32, 32, { air: true, lift: 1.2 }),
    ];
    const p = at(32.1, 32.05, 0.5); // on every body or foot
    expect(pickAt(items, p.x, p.y)?.key).toBe('u4');
    expect(pickAt(items.slice(0, 3), p.x, p.y)?.key).toBe('u3');
    expect(pickAt(items.slice(0, 2), p.x, p.y)?.key).toBe('b2');
    expect(pickAt(items.slice(0, 1), p.x, p.y)?.key).toBe('r1');
  });

  it('between two units of one rank the one nearest to the pointer wins (the nearer to the camera when drawn on top)', () => {
    const back = mk('u5', 'unit', 32, 30.9);
    const front = mk('u6', 'unit', 32, 31.6);
    const p = at(32, 31.6, 0.3); // on the front unit's body, which also overlaps the back unit's foot
    expect(pickAt([back, front], p.x, p.y)?.key).toBe('u6');
    expect(pickAt([front, back], p.x, p.y)?.key).toBe('u6');
  });

  it('hits a building on its footprint and on the body above it', () => {
    const b = mk('b7', 'building', 32, 32);
    const corner = at(33.2, 33.2);
    expect(pickAt([b], corner.x, corner.y)?.key).toBe('b7');
    const roof = at(32, 32, 2.2);
    expect(pickAt([b], roof.x, roof.y)?.key).toBe('b7');
  });

  it('box select: own units win, then one own building, then one other thing, front-most first', () => {
    const rect = { x: 0, y: 0, w: 800, h: 600 };
    const mine = mk('u1', 'unit', 30, 30);
    const mine2 = mk('u2', 'unit', 34, 33);
    const enemy = mk('u3', 'unit', 31, 31, { own: false });
    const bld = mk('b4', 'building', 32, 28);
    const own = (i: PickItem): 'own' | 'other' => (i.own ? 'own' : 'other');
    expect(selectInRect([enemy, bld, mine2, mine], rect, own)).toEqual(['u1', 'u2']);
    expect(selectInRect([enemy, bld], rect, own)).toEqual(['b4']); // an own building beats an enemy unit
    const enemyBld = mk('b8', 'building', 32, 28, { own: false });
    expect(selectInRect([enemyBld, enemy], rect, own)).toEqual(['u3']); // otherwise the unit outranks the building
    const far = mk('b5', 'building', 32, 26);
    const near = mk('b6', 'building', 32, 36);
    expect(selectInRect([far, near], rect, own)).toEqual(['b6']); // the building nearest the camera
    expect(selectInRect([], rect, own)).toEqual([]);
    const small = { x: 0, y: 0, w: 20, h: 20 };
    expect(selectInRect([mine], small, own)).toEqual([]);
  });
});
