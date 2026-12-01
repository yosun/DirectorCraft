import type { Image } from '@directorcraft/addon-art';
import { describe, expect, it, vi } from 'vitest';
import { makeRecolour, type ArtImage } from './artPackAdapter';

// One row of four pixels: the three tones of the magenta ramp and a grey pixel (r, g, b, a).
const strip = (): Image => ({ width: 4, height: 1, data: new Uint8ClampedArray([127, 0, 127, 255, 255, 0, 255, 255, 255, 127, 255, 255, 90, 90, 90, 255]) });
const fake = (p: Image) => ({ width: p.width, height: p.height, p }) as unknown as ArtImage;
const pixelsOf = (a: ArtImage) => [...(a as unknown as { p: Image }).p.data];

describe('team recolour (G-RTS-140)', () => {
  it('replaces the magenta ramp with the player colour, tone by tone, and leaves other pixels alone', () => {
    const src = fake(strip());
    const rec = makeRecolour({ pixels: (i) => (i as unknown as { p: Image }).p, image: fake });
    const out = pixelsOf(rec(src, [200, 100, 0]));
    expect(out.slice(4, 8)).toEqual([200, 100, 0, 255]); // mid tone is the team colour
    expect(out[0]).toBeLessThan(200); // dark tone is darker
    expect(out[8]).toBeGreaterThan(200); // light tone is lighter
    expect(out.slice(12, 16)).toEqual([90, 90, 90, 255]);
  });
  it('reads the mask once per strip and paints once per team colour', () => {
    const src = fake(strip());
    const pixels = vi.fn((i: ArtImage) => (i as unknown as { p: Image }).p);
    const image = vi.fn(fake);
    const rec = makeRecolour({ pixels, image });
    const a = rec(src, [10, 20, 30]);
    expect(rec(src, [10, 20, 30])).toBe(a);
    expect(rec(src, [30, 20, 10])).not.toBe(a);
    expect(pixels).toHaveBeenCalledTimes(1);
    expect(image).toHaveBeenCalledTimes(2);
  });
  it('a strip with no team pixels is returned as it is', () => {
    const plain = fake({ width: 1, height: 1, data: new Uint8ClampedArray([10, 200, 10, 255]) });
    const rec = makeRecolour({ pixels: (i) => (i as unknown as { p: Image }).p, image: fake });
    expect(rec(plain, [1, 2, 3])).toBe(plain);
  });
});
