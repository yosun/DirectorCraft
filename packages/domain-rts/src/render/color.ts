/**
 * Colour maths for the RTS renderer. Colours are never written as literals in renderer code: they are read from theme CSS
 * variables (`readTokens`) and every other colour (shades, team colours, fog) is derived from those with the helpers here.
 * Output is always a `#rrggbb` string built from numbers, so no colour literal exists in source (scripts/check-colors.mjs).
 */
export type RGB = readonly [number, number, number];

const clamp255 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
const hex2 = (v: number): string => clamp255(v).toString(16).padStart(2, '0');

/** Parses short and long hex text and the functional rgb forms. Anything else gives the fallback. */
export function parseColor(input: string, fallback: RGB = [128, 128, 128]): RGB {
  const s = input.trim();
  if (s.startsWith('#')) {
    const h = s.length === 4 ? s.slice(1).replace(/./g, (ch) => ch + ch) : s.slice(1, 7);
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return fallback;
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = /rgba?\(([^)]+)\)/.exec(s);
  if (m) {
    const [r, g, b] = (m[1] as string).split(/[,\s/]+/).filter(Boolean).map(Number);
    if ([r, g, b].every((v) => Number.isFinite(v))) return [r as number, g as number, b as number];
  }
  return fallback;
}

/** `#rrggbb` text of a colour. */
export const toCss = (c: RGB): string => `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;

export const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const scale = (c: RGB, f: number): RGB => [c[0] * f, c[1] * f, c[2] * f];
/** Lighten (t > 0) towards the brightest value or darken (t < 0) towards the darkest, by |t|. */
export const shade = (c: RGB, t: number): RGB => (t >= 0 ? mix(c, [255, 255, 255], t) : mix(c, [0, 0, 0], -t));

/** Relative luminance (WCAG). */
export function luminance(c: RGB): number {
  const f = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

/** WCAG contrast ratio, 1..21. */
export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Hue 0..360, saturation 0..1, lightness 0..1. */
export function toHsl(c: RGB): [number, number, number] {
  const r = c[0] / 255;
  const g = c[1] / 255;
  const b = c[2] / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export function fromHsl(h: number, s: number, l: number): RGB {
  const hh = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number): number => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    return u < 1 / 6 ? p + (q - p) * 6 * u : u < 1 / 2 ? q : u < 2 / 3 ? p + (q - p) * (2 / 3 - u) * 6 : p;
  };
  return [f(hh + 1 / 3) * 255, f(hh) * 255, f(hh - 1 / 3) * 255];
}

/** Rotates the hue and optionally pins saturation and lightness. */
export function rotateHue(c: RGB, deg: number, opts: { sat?: number; light?: number } = {}): RGB {
  const [h, s, l] = toHsl(c);
  return fromHsl(h + deg, opts.sat ?? s, opts.light ?? l);
}

/** Deterministic 0..1 hash of two integers (terrain variation, no Math.random). */
export function hash2(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Deterministic non-negative integer from a string (palette picks for damage types, status ids). */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
