/** Colour parsing for theme CSS-variable values (hex or rgb()). */
export type RGB = readonly [number, number, number];

export function parseColor(input: string, fallback: RGB = [128, 128, 128]): RGB {
  const s = input.trim();
  if (s.startsWith('#')) {
    const h = s.length === 4 ? s.slice(1).replace(/./g, (ch) => ch + ch) : s.slice(1, 7);
    const n = parseInt(h, 16);
    return Number.isNaN(n) ? fallback : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = /rgba?\(([^)]+)\)/.exec(s);
  if (m) {
    const [r, g, b] = m[1]!.split(/[,\s/]+/).filter(Boolean).map(Number);
    if ([r, g, b].every((v) => Number.isFinite(v))) return [r!, g!, b!];
  }
  return fallback;
}

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
export const rgb = (c: RGB, a = 1) => (a >= 1 ? `rgb(${clamp(c[0])},${clamp(c[1])},${clamp(c[2])})` : `rgba(${clamp(c[0])},${clamp(c[1])},${clamp(c[2])},${a})`);
export const scaleRgb = (c: RGB, f: number): RGB => [c[0] * f, c[1] * f, c[2] * f];
export const mixRgb = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Shade any CSS colour string (hex or rgb()) by a factor. */
export function shade(color: string, f: number): string {
  return rgb(scaleRgb(parseColor(color), f));
}

/** Deterministic 0..1 hash of a tile, for terrain variation (no Math.random). */
export function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
