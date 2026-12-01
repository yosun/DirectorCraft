import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  addOutline, applyPalette, chromaKey, contentBox, countColors, crop, estimateKeyColor, extractTeamMask, featherAlpha, fitGroupToCell, fitToCell, labDist, mirrorHorizontal, mirrorMask, packAtlas, packStrip, paletteFromImage, quantize,
  recolourTeam, resizeBox, resizeNearest, rgbToLab, splitGrid, teamPixelTest, thresholdAlpha, trimToContent,
} from './postprocess';
import { KEY_RGB, makeSprite } from './testkit';
import { makeImage, type Image } from './types';

const arbImage = (max = 10): fc.Arbitrary<Image> =>
  fc.tuple(fc.integer({ min: 1, max }), fc.integer({ min: 1, max })).chain(([w, h]) => fc.uint8Array({ minLength: w * h * 4, maxLength: w * h * 4 }).map((d) => ({ data: new Uint8ClampedArray(d), width: w, height: h })));
const px = (img: Image, x: number, y: number): number[] => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
const alphaOf = (img: Image): number[] => Array.from({ length: img.width * img.height }, (_, i) => img.data[i * 4 + 3]!);
const same = (a: Image, b: Image): boolean => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);

describe('chroma key', () => {
  it('removes a flat green background, keeps the subject, and finds the real key from the border', () => {
    const s = makeSprite({ size: 64 });
    const { image, key } = chromaKey(s);
    expect(key).toEqual(KEY_RGB);
    expect(px(image, 0, 0)[3]).toBe(0);
    expect(px(image, 32, 32)[3]).toBe(255);
    expect(contentBox(image)).not.toBeNull();
  });

  it('estimates a drifted key colour from the border median', () => {
    const img = makeImage(8, 8, [3, 250, 6, 255]);
    img.data.set([200, 10, 10, 255], (4 * 8 + 4) * 4);
    expect(estimateKeyColor(img)).toEqual([3, 250, 6]);
    const { image } = chromaKey(img);
    expect(px(image, 0, 0)[3]).toBe(0);
    expect(px(image, 4, 4)[3]).toBe(255);
  });

  it('despills green from edge pixels only', () => {
    const img = makeImage(7, 5, [0, 255, 0, 255]);
    for (let y = 1; y <= 3; y++) for (let x = 2; x <= 4; x++) img.data.set([100, 190, 100, 255], (y * 7 + x) * 4);
    const out = chromaKey(img, { key: KEY_RGB, low: 5, high: 20 }).image;
    expect(px(out, 2, 1)[1]).toBeLessThan(190); // edge: pulled toward the average of red and blue
    expect(px(out, 2, 1)[1]).toBeGreaterThanOrEqual(100);
    expect(px(out, 3, 2)).toEqual([100, 190, 100, 255]); // interior untouched
    expect(px(chromaKey(img, { key: KEY_RGB, low: 5, high: 20, despill: 0 }).image, 2, 1)[1]).toBe(190);
  });

  it('edge softness follows the thresholds: a wider gap gives more semi-transparent pixels', () => {
    const img = makeImage(16, 1, [0, 255, 0, 255]);
    for (let x = 0; x < 16; x++) img.data.set([x * 12, 255 - x * 4, 0, 255], x * 4);
    const hard = alphaOf(chromaKey(img, { key: KEY_RGB, low: 20, high: 21 }).image).filter((a) => a > 0 && a < 255).length;
    const soft = alphaOf(chromaKey(img, { key: KEY_RGB, low: 5, high: 90 }).image).filter((a) => a > 0 && a < 255).length;
    expect(soft).toBeGreaterThan(hard);
  });

  it('property: a pure key image becomes fully transparent and alpha never increases', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }), (w, h) => {
      expect(alphaOf(chromaKey(makeImage(w, h, [0, 255, 0, 255]), { key: KEY_RGB }).image).every((a) => a === 0)).toBe(true);
    }));
    fc.assert(fc.property(arbImage(), (img) => {
      const out = chromaKey(img, { key: KEY_RGB }).image;
      expect(alphaOf(out).every((a, i) => a <= img.data[i * 4 + 3]!)).toBe(true);
    }));
  });

  it('property: pixels far from the key keep their alpha and colour (away from edges despill)', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 255 }), (w, h, a) => {
      const img = makeImage(w, h, [200, 40, 40, a]);
      expect(same(chromaKey(img, { key: KEY_RGB }).image, img)).toBe(true);
    }));
  });
});

describe('geometry', () => {
  it('property: the content box contains every pixel with alpha and trimming keeps them', () => {
    fc.assert(fc.property(arbImage(), (img) => {
      const box = contentBox(img);
      const visible = alphaOf(img).map((a, i) => [a, i] as const).filter(([a]) => a >= 1).map(([, i]) => [i % img.width, Math.floor(i / img.width)] as const);
      if (!box) {
        expect(visible).toHaveLength(0);
        return;
      }
      for (const [x, y] of visible) expect(x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h).toBe(true);
      const t = trimToContent(img).image;
      expect(alphaOf(t).filter((a) => a >= 1).length).toBe(visible.length);
    }));
  });

  it('property: trimmed content touches all four edges of the trimmed image', () => {
    fc.assert(fc.property(arbImage(), (img) => {
      const { image, box } = trimToContent(img);
      if (!box) return;
      const col = (x: number): boolean => Array.from({ length: image.height }, (_, y) => px(image, x, y)[3]!).some((a) => a >= 1);
      const row = (y: number): boolean => Array.from({ length: image.width }, (_, x) => px(image, x, y)[3]!).some((a) => a >= 1);
      expect([col(0), col(image.width - 1), row(0), row(image.height - 1)]).toEqual([true, true, true, true]);
    }));
  });

  it('property: mirroring twice gives the original and mirroring keeps the pixel multiset', () => {
    fc.assert(fc.property(arbImage(), (img) => {
      expect(same(mirrorHorizontal(mirrorHorizontal(img)), img)).toBe(true);
      expect([...mirrorHorizontal(img).data].sort()).toEqual([...img.data].sort());
    }));
    fc.assert(fc.property(fc.integer({ min: 1, max: 7 }), fc.integer({ min: 1, max: 7 }), (w, h) => {
      const m = new Uint8Array(w * h).map((_, i) => i % 4);
      expect([...mirrorMask(mirrorMask(m, w, h), w, h)]).toEqual([...m]);
    }));
  });

  it('property: nearest resize returns the asked size and only source colours', () => {
    fc.assert(fc.property(arbImage(), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 12 }), (img, w, h) => {
      const out = resizeNearest(img, w, h);
      expect([out.width, out.height, out.data.length]).toEqual([w, h, w * h * 4]);
      const src = new Set(Array.from({ length: img.width * img.height }, (_, i) => [...img.data.subarray(i * 4, i * 4 + 4)].join()));
      for (let i = 0; i < w * h; i++) expect(src.has([...out.data.subarray(i * 4, i * 4 + 4)].join())).toBe(true);
    }));
  });

  it('property: area resize of a flat colour stays that colour and alpha, at any size', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 255 }), (sw, sh, w, h, a) => {
      const out = resizeBox(makeImage(sw, sh, [90, 120, 200, a]), w, h);
      for (let i = 0; i < w * h; i++) expect([...out.data.subarray(i * 4, i * 4 + 4)]).toEqual([90, 120, 200, a]);
    }));
  });

  it('area resize halves a checkerboard to its mean and keeps transparent pixels from bleeding colour', () => {
    const img = makeImage(2, 2);
    img.data.set([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
    expect(px(resizeBox(img, 1, 1), 0, 0)).toEqual([128, 128, 128, 255]);
    const edge = makeImage(2, 1);
    edge.data.set([200, 0, 0, 255, 0, 255, 0, 0]);
    expect(px(resizeBox(edge, 1, 1), 0, 0)).toEqual([200, 0, 0, 128]);
  });

  it('splitGrid cuts equal cells in row-major order', () => {
    const img = makeImage(4, 2);
    for (let x = 0; x < 4; x++) for (let y = 0; y < 2; y++) img.data.set([x * 10, y, 0, 255], (y * 4 + x) * 4);
    const cells = splitGrid(img, 2, 1);
    expect(cells).toHaveLength(2);
    expect(px(cells[1]!, 0, 0)).toEqual([20, 0, 0, 255]);
    expect(splitGrid(img, 2, 2).map((c) => [c.width, c.height])).toEqual([[2, 1], [2, 1], [2, 1], [2, 1]]);
    expect(crop(img, { x: 3, y: 1, w: 1, h: 1 }).data.slice(0, 2)).toEqual(new Uint8ClampedArray([30, 1]));
  });
});

describe('snap into a cell', () => {
  const opaque = (img: Image) => alphaOf(img).map((a, i) => [a, i] as const).filter(([a]) => a > 0).map(([, i]) => [i % img.width, Math.floor(i / img.width)] as const);

  it('property: output is exactly the cell size, content stays inside the margin, feet at or above the foot line', () => {
    fc.assert(fc.property(arbImage(14), fc.integer({ min: 12, max: 40 }), fc.integer({ min: 12, max: 40 }), (img, w, h) => {
      const out = fitToCell(img, { w, h }, { mode: 'foot', footY: 0.9, margin: 2, boxAlphaMin: 1 });
      expect([out.width, out.height]).toEqual([w, h]);
      for (const [x, y] of opaque(out)) {
        expect(x).toBeGreaterThanOrEqual(2);
        expect(x).toBeLessThan(w - 2 + 1);
        expect(y).toBeLessThanOrEqual(Math.round(0.9 * h) - 1);
      }
      expect(alphaOf(out).every((a) => a === 0 || a === 255)).toBe(true);
    }));
  });

  it('property: it is deterministic', () => {
    fc.assert(fc.property(arbImage(12), (img) => {
      expect(same(fitToCell(img, { w: 24, h: 24 }), fitToCell(img, { w: 24, h: 24 }))).toBe(true);
    }));
  });

  it('puts the feet on the foot line, centred, and scales a big sprite down to fit', () => {
    const out = fitToCell(makeSprite({ size: 256 }).data.length ? chromaKey(makeSprite({ size: 256 })).image : makeSprite(), { w: 48, h: 48 }, { footY: 0.9 });
    const box = contentBox(out)!;
    expect(box.y + box.h).toBe(Math.round(0.9 * 48));
    expect(Math.abs(box.x + box.w / 2 - 24)).toBeLessThanOrEqual(1);
    expect(box.h).toBeLessThanOrEqual(Math.round(0.9 * 48) - 2);
  });

  it('shares one crop window and scale across frames so size and motion survive', () => {
    const a = makeImage(20, 20);
    const b = makeImage(20, 20);
    for (let y = 4; y < 16; y++) for (let x = 4; x < 10; x++) a.data.set([200, 0, 0, 255], (y * 20 + x) * 4);
    for (let y = 4; y < 16; y++) for (let x = 10; x < 16; x++) b.data.set([200, 0, 0, 255], (y * 20 + x) * 4);
    const r = fitGroupToCell([a, b], { w: 10, h: 10 }, { mode: 'center', margin: 1 });
    expect(r.scale).toBeLessThan(1);
    const [ba, bb] = r.frames.map((f) => contentBox(f)!);
    expect(ba!.w).toBe(bb!.w);
    expect(bb!.x).toBeGreaterThan(ba!.x); // the second frame is still to the right of the first
  });

  it('does not enlarge small art unless asked, and an empty group gives empty cells', () => {
    const small = makeImage(4, 4, [1, 2, 3, 255]);
    expect(contentBox(fitToCell(small, { w: 32, h: 32 }, { mode: 'center' }))).toMatchObject({ w: 4, h: 4 });
    expect(contentBox(fitToCell(small, { w: 32, h: 32 }, { mode: 'center', allowUpscale: true }))!.w).toBeGreaterThan(4);
    const empty = fitGroupToCell([makeImage(5, 5)], { w: 8, h: 8 });
    expect(empty.box).toBeNull();
    expect(empty.frames[0]!.width).toBe(8);
  });

  it('stretch mode (terrain) fills the cell exactly', () => {
    const out = fitToCell(makeImage(64, 64, [10, 20, 30, 255]), { w: 32, h: 32 }, { mode: 'stretch', alphaCutoff: null });
    expect(contentBox(out)).toMatchObject({ w: 32, h: 32 });
  });
});

describe('palette quantisation', () => {
  it('property: at most N colours, every opaque pixel lands on a palette colour, alpha untouched, deterministic', () => {
    fc.assert(fc.property(arbImage(12), fc.integer({ min: 1, max: 10 }), (img, n) => {
      const { image, palette } = quantize(img, n);
      expect(palette.length).toBeLessThanOrEqual(n);
      const set = new Set(palette.map((c) => c.join()));
      for (let i = 0; i < image.data.length; i += 4) {
        expect(image.data[i + 3]).toBe(img.data[i + 3]);
        if (img.data[i + 3]! >= 128) expect(set.has([...image.data.subarray(i, i + 3)].join())).toBe(true);
        else expect([...image.data.subarray(i, i + 3)]).toEqual([...img.data.subarray(i, i + 3)]);
      }
      expect(same(quantize(img, n).image, image)).toBe(true);
      expect(countColors(image)).toBeLessThanOrEqual(n);
    }));
  });

  it('keeps pixels the skip filter protects (the team ramp) and does not spend palette slots on them', () => {
    const img = makeImage(4, 1);
    img.data.set([255, 0, 255, 255, 127, 0, 127, 255, 10, 10, 10, 255, 240, 240, 240, 255]);
    const skip = teamPixelTest();
    const { image, palette } = quantize(img, 2, skip);
    expect(px(image, 0, 0)).toEqual([255, 0, 255, 255]);
    expect(px(image, 1, 0)).toEqual([127, 0, 127, 255]);
    expect(palette).toHaveLength(2);
  });

  it('applies one shared palette to many assets (the consistency lever)', () => {
    const pal = paletteFromImage(makeSprite({ size: 32 }), 6);
    const out = applyPalette(makeSprite({ size: 32, flat: true }), pal);
    expect(countColors(out)).toBeLessThanOrEqual(6);
    expect(labDist(rgbToLab(0, 0, 0), rgbToLab(255, 255, 255))).toBeGreaterThan(90);
  });
});

describe('outline', () => {
  it('property: adds only transparent pixels next to the shape, never touches the shape, and is a superset', () => {
    fc.assert(fc.property(arbImage(10), (src) => {
      const img = thresholdAlpha(src);
      const out = addOutline(img, { color: [1, 2, 3] });
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const before = px(img, x, y);
          const after = px(out, x, y);
          if (before[3] === 255) expect(after).toEqual(before);
          else if (after[3] === 255) {
            expect(after.slice(0, 3)).toEqual([1, 2, 3]);
            const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => (px(img, x + dx!, y + dy!)[3] ?? 0) === 255 && x + dx! >= 0 && y + dy! >= 0 && x + dx! < img.width && y + dy! < img.height);
            expect(nb).toBe(true);
          } else expect(after).toEqual(before);
        }
      }
    }));
  });

  it('draws a 1 px ring in a darker local colour around a square', () => {
    const img = makeImage(5, 5);
    img.data.set([200, 100, 50, 255], (2 * 5 + 2) * 4);
    const out = addOutline(img);
    expect(px(out, 1, 2)).toEqual([60, 30, 15, 255]);
    expect(px(out, 1, 1)[3]).toBe(0); // diagonals are not part of a 4-neighbour outline
  });
});

describe('team colour', () => {
  const ramp = [[127, 0, 127], [255, 0, 255], [255, 127, 255]] as const;
  it('maps the three magenta tones to mask values 1, 2 and 3 and ignores everything else', () => {
    const img = makeImage(5, 1);
    img.data.set([...ramp[0], 255, ...ramp[1], 255, ...ramp[2], 255, 40, 200, 60, 255, 255, 0, 255, 0]);
    const { mask, count } = extractTeamMask(img);
    expect([...mask]).toEqual([1, 2, 3, 0, 0]);
    expect(count).toBe(3);
  });

  it('recolours only masked pixels and keeps alpha', () => {
    const img = makeImage(4, 1);
    img.data.set([...ramp[0], 255, ...ramp[1], 255, 9, 9, 9, 255, ...ramp[2], 255]);
    const { mask } = extractTeamMask(img);
    const team = [[0, 30, 90], [0, 90, 255], [120, 180, 255]] as const;
    const out = recolourTeam(img, mask, team);
    expect([px(out, 0, 0), px(out, 1, 0), px(out, 2, 0), px(out, 3, 0)]).toEqual([[0, 30, 90, 255], [0, 90, 255, 255], [9, 9, 9, 255], [120, 180, 255, 255]]);
  });

  it('property: recolouring never changes unmasked pixels or any alpha', () => {
    fc.assert(fc.property(arbImage(8), (img) => {
      const { mask } = extractTeamMask(img);
      const out = recolourTeam(img, mask, [[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
      for (let p = 0; p < mask.length; p++) {
        expect(out.data[p * 4 + 3]).toBe(img.data[p * 4 + 3]);
        if (!mask[p]) expect([...out.data.subarray(p * 4, p * 4 + 3)]).toEqual([...img.data.subarray(p * 4, p * 4 + 3)]);
      }
    }));
  });

  it('can be pointed at another hue (cyan teams)', () => {
    const img = makeImage(2, 1);
    img.data.set([0, 255, 255, 255, 255, 0, 255, 255]);
    expect([...extractTeamMask(img, { hue: 180 }).mask]).toEqual([2, 0]);
  });

  it('the mask survives a mirror', () => {
    const img = makeImage(3, 1);
    img.data.set([...ramp[0], 255, 0, 0, 0, 255, ...ramp[1], 255]);
    expect([...extractTeamMask(mirrorHorizontal(img)).mask]).toEqual([...mirrorMask(extractTeamMask(img).mask, 3, 1)]);
  });
});

describe('sheets', () => {
  const frame = (w: number, h: number, c: number): Image => makeImage(w, h, [c, c, c, 255]);

  it('packs a strip with exact frame rects', () => {
    const { image, frames } = packStrip([frame(4, 3, 10), frame(4, 3, 20), frame(4, 3, 30)]);
    expect([image.width, image.height]).toEqual([12, 3]);
    expect(frames).toEqual([{ x: 0, y: 0, w: 4, h: 3 }, { x: 4, y: 0, w: 4, h: 3 }, { x: 8, y: 0, w: 4, h: 3 }]);
    expect(px(image, 9, 2)[0]).toBe(30);
  });

  it('property: atlas rectangles stay inside the sheet, never overlap, and carry the frame pixels', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 12 })), { minLength: 1, maxLength: 8 }), fc.integer({ min: 20, max: 80 }), (specs, maxWidth) => {
      const entries = specs.map(([n, w, h], i) => ({ key: `slot-${i}`, frames: Array.from({ length: n }, (_, k) => frame(w, h, 1 + ((i * 7 + k) % 250))) }));
      const { image, manifest } = packAtlas(entries, { maxWidth: Math.max(maxWidth, 12), padding: 1 });
      const rects = Object.values(manifest.entries).flatMap((e) => e.frames);
      expect(rects).toHaveLength(entries.reduce((s, e) => s + e.frames.length, 0));
      for (const r of rects) expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= image.width && r.y + r.h <= image.height).toBe(true);
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
      }
      for (const e of entries) e.frames.forEach((fr, k) => {
        const r = manifest.entries[e.key]!.frames[k]!;
        expect(px(image, r.x, r.y)).toEqual(px(fr, 0, 0));
      });
    }));
  });

  it('is deterministic and sorted by key', () => {
    const entries = [{ key: 'b', frames: [frame(3, 3, 5)] }, { key: 'a', frames: [frame(3, 3, 9)] }];
    const one = packAtlas(entries);
    const two = packAtlas([...entries].reverse());
    expect(one.manifest).toEqual(two.manifest);
    expect(Object.keys(one.manifest.entries)).toEqual(['a', 'b']);
  });

  it('featherAlpha with radius 0 changes nothing and larger radii never leave the original alpha range', () => {
    fc.assert(fc.property(arbImage(9), fc.integer({ min: 0, max: 3 }), (img, r) => {
      const out = featherAlpha(img, r);
      if (r === 0) expect(same(out, img)).toBe(true);
      const lo = Math.min(...alphaOf(img));
      const hi = Math.max(...alphaOf(img));
      for (const a of alphaOf(out)) expect(a >= lo - 1 && a <= hi + 1).toBe(true);
    }));
  });
});
