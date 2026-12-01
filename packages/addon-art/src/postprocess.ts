/**
 * Pure pixel functions over RGBA buffers. No DOM, no canvas, no network, no randomness: every function returns a new
 * Image and gives the same output for the same input. Quality checks live in quality.ts (they use these functions).
 *
 * Order the pipeline uses (art-models.md sections 3.2, 5, 6.2): chroma key at full size -> trim and fit one shared
 * crop window per slot group -> area downscale -> binary alpha -> team-colour mask -> palette quantise -> outline.
 */
import { makeImage, type Image, type Rgb, type Size } from './types';

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

// ------------------------------------------------------------------ colour maths

const LIN = new Float64Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

/** sRGB (0..255) to CIE Lab (D65). */
export function rgbToLab(r: number, g: number, b: number): readonly [number, number, number] {
  const lr = LIN[r & 255]!;
  const lg = LIN[g & 255]!;
  const lb = LIN[b & 255]!;
  const x = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const y = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const z = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export const labDist = (a: readonly [number, number, number], b: readonly [number, number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const smoothstep = (lo: number, hi: number, x: number): number => {
  if (x <= lo) return 0;
  if (x >= hi) return 1;
  const t = (x - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
};
const copy = (img: Image): Image => ({ data: new Uint8ClampedArray(img.data), width: img.width, height: img.height });

// ------------------------------------------------------------------ chroma key

/** Median colour of the opaque border pixels: the real key, not the nominal one (models drift by several RGB units). */
export function estimateKeyColor(img: Image): Rgb | undefined {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const take = (x: number, y: number): void => {
    const i = (y * img.width + x) * 4;
    if (img.data[i + 3]! < 128) return;
    rs.push(img.data[i]!);
    gs.push(img.data[i + 1]!);
    bs.push(img.data[i + 2]!);
  };
  for (let x = 0; x < img.width; x++) {
    take(x, 0);
    take(x, img.height - 1);
  }
  for (let y = 1; y < img.height - 1; y++) {
    take(0, y);
    take(img.width - 1, y);
  }
  if (!rs.length) return undefined;
  const med = (a: number[]): number => a.sort((p, q) => p - q)[a.length >> 1]!;
  return [med(rs), med(gs), med(bs)];
}

export interface KeyOptions {
  /** Key colour, or 'auto' (default) to take the median of the border. */
  readonly key?: Rgb | 'auto';
  /** Lab distance below which a pixel is fully background (default 12). */
  readonly low?: number;
  /** Lab distance above which a pixel is fully subject (default 40). A wider gap makes a softer edge. */
  readonly high?: number;
  /** 0 to 1: how much to pull the key channel down on edge pixels (default 1). */
  readonly despill?: number;
}

/** Key a flat background colour to alpha with Lab distance and a smoothstep, then despill the edge pixels. */
export function chromaKey(img: Image, o: KeyOptions = {}): { image: Image; key: Rgb } {
  const key = o.key === undefined || o.key === 'auto' ? (estimateKeyColor(img) ?? ([0, 255, 0] as Rgb)) : o.key;
  const low = o.low ?? 12;
  const high = Math.max(o.high ?? 40, low + 0.001);
  const keyLab = rgbToLab(key[0], key[1], key[2]);
  const out = copy(img);
  const d = out.data;
  const cache = new Map<number, number>();
  for (let i = 0; i < d.length; i += 4) {
    const packed = (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!;
    let a = cache.get(packed);
    if (a === undefined) {
      a = smoothstep(low, high, labDist(rgbToLab(d[i]!, d[i + 1]!, d[i + 2]!), keyLab));
      cache.set(packed, a);
    }
    d[i + 3] = Math.round(d[i + 3]! * a);
  }
  const strength = o.despill ?? 1;
  const sorted = [...key].sort((p, q) => q - p);
  const dom = key.indexOf(sorted[0]!);
  if (strength > 0 && sorted[0]! - sorted[1]! >= 60) {
    const [o1, o2] = [0, 1, 2].filter((c) => c !== dom) as [number, number];
    const alpha = (x: number, y: number): number => (x < 0 || y < 0 || x >= out.width || y >= out.height ? 0 : d[(y * out.width + x) * 4 + 3]!);
    for (let y = 0; y < out.height; y++) {
      for (let x = 0; x < out.width; x++) {
        const i = (y * out.width + x) * 4;
        const a = d[i + 3]!;
        if (a === 0) continue;
        const edge = a < 255 || alpha(x - 1, y) === 0 || alpha(x + 1, y) === 0 || alpha(x, y - 1) === 0 || alpha(x, y + 1) === 0;
        if (!edge) continue;
        const cap = (d[i + o1]! + d[i + o2]!) / 2;
        if (d[i + dom]! > cap) d[i + dom] = clamp8(d[i + dom]! - (d[i + dom]! - cap) * strength);
      }
    }
  }
  return { image: out, key };
}

/** Box-blur the alpha channel (radius in pixels) to soften or tighten edges; colour is untouched. */
export function featherAlpha(img: Image, radius: number): Image {
  const r = Math.max(0, Math.floor(radius));
  if (r === 0) return copy(img);
  const { width: w, height: h } = img;
  const tmp = new Float64Array(w * h);
  const out = copy(img);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += img.data[(y * w + Math.min(w - 1, Math.max(0, x + k))) * 4 + 3]!;
      tmp[y * w + x] = s / (2 * r + 1);
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]!;
      out.data[(y * w + x) * 4 + 3] = clamp8(s / (2 * r + 1));
    }
  }
  return out;
}

/** Binary alpha: pixels at or above `cutoff` become opaque, the rest transparent (pixel art wants hard edges). */
export function thresholdAlpha(img: Image, cutoff = 128): Image {
  const out = copy(img);
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = out.data[i]! >= cutoff ? 255 : 0;
  return out;
}

// ------------------------------------------------------------------ geometry

/** Bounding box of pixels with alpha >= alphaMin, or null when there are none. */
export function contentBox(img: Image, alphaMin = 1): Box | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3]! >= alphaMin) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function crop(img: Image, b: Box): Image {
  const out = makeImage(b.w, b.h);
  for (let y = 0; y < b.h; y++) {
    const sy = y + b.y;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < b.w; x++) {
      const sx = x + b.x;
      if (sx < 0 || sx >= img.width) continue;
      const s = (sy * img.width + sx) * 4;
      out.data.set(img.data.subarray(s, s + 4), (y * b.w + x) * 4);
    }
  }
  return out;
}

/** Trim to the content box. `box` is null for an empty image (the image is returned unchanged). */
export function trimToContent(img: Image, alphaMin = 1): { image: Image; box: Box | null } {
  const box = contentBox(img, alphaMin);
  return box ? { image: crop(img, box), box } : { image: img, box: null };
}

/** Cut an image into cols x rows equal cells, row-major. Remainder pixels on the right and bottom are dropped. */
export function splitGrid(img: Image, cols: number, rows: number): Image[] {
  const w = Math.floor(img.width / cols);
  const h = Math.floor(img.height / rows);
  const out: Image[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push(crop(img, { x: c * w, y: r * h, w, h }));
  return out;
}

export function mirrorHorizontal(img: Image): Image {
  const out = makeImage(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const s = (y * img.width + x) * 4;
      out.data.set(img.data.subarray(s, s + 4), (y * img.width + (img.width - 1 - x)) * 4);
    }
  }
  return out;
}
export function mirrorMask(mask: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + (width - 1 - x)] = mask[y * width + x]!;
  return out;
}

/** Nearest-neighbour resize (keeps hard pixels; use for integer zoom and for the final pixel snap). */
export function resizeNearest(img: Image, w: number, h: number): Image {
  const out = makeImage(w, h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / w));
      const s = (sy * img.width + sx) * 4;
      out.data.set(img.data.subarray(s, s + 4), (y * w + x) * 4);
    }
  }
  return out;
}

/** Area-average resize on premultiplied colour (the filter the brief asks for; canvas smoothing is not area-exact). */
export function resizeBox(img: Image, w: number, h: number): Image {
  const { width: sw, height: sh } = img;
  const mid = new Float64Array(w * sh * 4); // premultiplied r,g,b and alpha, columns reduced
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = (x * sw) / w;
      const x1 = ((x + 1) * sw) / w;
      let pr = 0, pg = 0, pb = 0, pa = 0, wt = 0;
      for (let i = Math.floor(x0); i < Math.min(sw, Math.ceil(x1)); i++) {
        const k = Math.min(i + 1, x1) - Math.max(i, x0);
        const s = (y * sw + i) * 4;
        const a = img.data[s + 3]! / 255;
        pr += img.data[s]! * a * k;
        pg += img.data[s + 1]! * a * k;
        pb += img.data[s + 2]! * a * k;
        pa += a * k;
        wt += k;
      }
      const o = (y * w + x) * 4;
      mid[o] = pr / wt;
      mid[o + 1] = pg / wt;
      mid[o + 2] = pb / wt;
      mid[o + 3] = pa / wt;
    }
  }
  const out = makeImage(w, h);
  for (let y = 0; y < h; y++) {
    const y0 = (y * sh) / h;
    const y1 = ((y + 1) * sh) / h;
    for (let x = 0; x < w; x++) {
      let pr = 0, pg = 0, pb = 0, pa = 0, wt = 0;
      for (let j = Math.floor(y0); j < Math.min(sh, Math.ceil(y1)); j++) {
        const k = Math.min(j + 1, y1) - Math.max(j, y0);
        const s = (j * w + x) * 4;
        pr += mid[s]! * k;
        pg += mid[s + 1]! * k;
        pb += mid[s + 2]! * k;
        pa += mid[s + 3]! * k;
        wt += k;
      }
      const a = pa / wt;
      const o = (y * w + x) * 4;
      if (a > 0) {
        out.data[o] = clamp8(pr / wt / a);
        out.data[o + 1] = clamp8(pg / wt / a);
        out.data[o + 2] = clamp8(pb / wt / a);
      }
      out.data[o + 3] = clamp8(a * 255);
    }
  }
  return out;
}

export interface FitOptions {
  /** foot: bottom of the content on `footY`, centred on `anchorX`. center: centred both ways. stretch: no trim, resize to the cell. */
  readonly mode?: 'foot' | 'center' | 'stretch';
  /** Fraction of the cell height where the feet (bottom of the content) sit. Default 0.9. */
  readonly footY?: number;
  /** Fraction of the cell width for the horizontal centre. Default 0.5. */
  readonly anchorX?: number;
  /** Empty pixels kept around the content. Default 2. */
  readonly margin?: number;
  /** Allow enlarging small content (default false). */
  readonly allowUpscale?: boolean;
  /** Alpha cutoff for the final binary alpha; null keeps soft alpha. Default 128. */
  readonly alphaCutoff?: number | null;
  /** Ignore alpha below this when finding the content box, so stray specks do not shrink the sprite. Default 16. */
  readonly boxAlphaMin?: number;
}

/**
 * Snap every frame of one slot group into a fixed cell with ONE shared crop window and scale, so relative motion and
 * size across frames survive. Output frames are exactly `cell` size.
 */
export function fitGroupToCell(frames: readonly Image[], cell: Size, o: FitOptions = {}): { frames: Image[]; box: Box | null; scale: number } {
  const mode = o.mode ?? 'foot';
  const cutoff = o.alphaCutoff === undefined ? 128 : o.alphaCutoff;
  const finish = (im: Image): Image => (cutoff === null ? im : thresholdAlpha(im, cutoff));
  if (mode === 'stretch') return { frames: frames.map((fr) => finish(resizeBox(fr, cell.w, cell.h))), box: null, scale: 1 };
  let u: Box | null = null;
  for (const fr of frames) {
    const b = contentBox(fr, o.boxAlphaMin ?? 16);
    if (!b) continue;
    u = u ? { x: Math.min(u.x, b.x), y: Math.min(u.y, b.y), w: Math.max(u.x + u.w, b.x + b.w) - Math.min(u.x, b.x), h: Math.max(u.y + u.h, b.y + b.h) - Math.min(u.y, b.y) } : b;
  }
  if (!u) return { frames: frames.map(() => makeImage(cell.w, cell.h)), box: null, scale: 1 };
  const m = o.margin ?? 2;
  const footLine = Math.round((o.footY ?? 0.9) * cell.h);
  const availW = Math.max(1, cell.w - 2 * m);
  const availH = Math.max(1, mode === 'foot' ? footLine - m : cell.h - 2 * m);
  let scale = Math.min(availW / u.w, availH / u.h);
  if (!o.allowUpscale) scale = Math.min(scale, 1);
  const tw = Math.min(availW, Math.max(1, Math.round(u.w * scale)));
  const th = Math.min(availH, Math.max(1, Math.round(u.h * scale)));
  const dx = Math.min(cell.w - tw, Math.max(0, Math.round((o.anchorX ?? 0.5) * cell.w - tw / 2)));
  const dy = Math.max(0, mode === 'foot' ? footLine - th : Math.round((cell.h - th) / 2));
  const out = frames.map((fr) => {
    const win = crop(fr, u);
    const sized = tw === u.w && th === u.h ? win : tw >= u.w && th >= u.h ? resizeNearest(win, tw, th) : resizeBox(win, tw, th);
    const cellImg = makeImage(cell.w, cell.h);
    for (let y = 0; y < th; y++) {
      if (y + dy >= cell.h) break;
      for (let x = 0; x < tw; x++) {
        if (x + dx >= cell.w) break;
        const s = (y * tw + x) * 4;
        cellImg.data.set(sized.data.subarray(s, s + 4), ((y + dy) * cell.w + (x + dx)) * 4);
      }
    }
    return finish(cellImg);
  });
  return { frames: out, box: u, scale };
}

export const fitToCell = (img: Image, cell: Size, o?: FitOptions): Image => fitGroupToCell([img], cell, o).frames[0]!;

// ------------------------------------------------------------------ palette

const pack = (r: number, g: number, b: number): number => (r << 16) | (g << 8) | b;
const unpack = (p: number): Rgb => [(p >> 16) & 255, (p >> 8) & 255, p & 255];

export type PixelFilter = (r: number, g: number, b: number) => boolean;

/** Deterministic median cut over the opaque pixels (alpha >= 128). `skip` pixels (for example team magenta) are not counted. */
export function paletteFromImage(img: Image, maxColors: number, skip?: PixelFilter): Rgb[] {
  const hist = new Map<number, number>();
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3]! < 128) continue;
    const r = img.data[i]!, g = img.data[i + 1]!, b = img.data[i + 2]!;
    if (skip?.(r, g, b)) continue;
    const p = pack(r, g, b);
    hist.set(p, (hist.get(p) ?? 0) + 1);
  }
  const all = [...hist.entries()].sort((a, b) => a[0] - b[0]);
  if (all.length === 0) return [];
  const boxes: [number, number][][] = [all];
  const pop = (bx: [number, number][]): number => bx.reduce((s, e) => s + e[1], 0);
  while (boxes.length < Math.max(1, maxColors)) {
    let bi = -1;
    for (let i = 0; i < boxes.length; i++) if (boxes[i]!.length > 1 && (bi < 0 || pop(boxes[i]!) > pop(boxes[bi]!))) bi = i;
    if (bi < 0) break;
    const bx = boxes[bi]!;
    const range = [0, 1, 2].map((c) => {
      const vals = bx.map((e) => unpack(e[0])[c]!);
      return Math.max(...vals) - Math.min(...vals);
    });
    const ch = range.indexOf(Math.max(...range));
    bx.sort((a, b) => unpack(a[0])[ch]! - unpack(b[0])[ch]! || a[0] - b[0]);
    const half = pop(bx) / 2;
    let acc = 0;
    let cut = 1;
    for (let i = 0; i < bx.length - 1; i++) {
      acc += bx[i]![1];
      cut = i + 1;
      if (acc >= half) break;
    }
    boxes.splice(bi, 1, bx.slice(0, cut), bx.slice(cut));
  }
  const seen = new Set<number>();
  const pal: Rgb[] = [];
  for (const bx of boxes) {
    const n = pop(bx);
    let r = 0, g = 0, b = 0;
    for (const [p, c] of bx) {
      const [pr, pg, pb] = unpack(p);
      r += pr * c;
      g += pg * c;
      b += pb * c;
    }
    const col = pack(Math.round(r / n), Math.round(g / n), Math.round(b / n));
    if (!seen.has(col)) {
      seen.add(col);
      pal.push(unpack(col));
    }
  }
  return pal;
}

/** Snap every opaque pixel to its nearest palette colour (Lab). Alpha is untouched; `skip` pixels are kept as they are. */
export function applyPalette(img: Image, palette: readonly Rgb[], skip?: PixelFilter): Image {
  const out = copy(img);
  if (!palette.length) return out;
  const labs = palette.map((c) => rgbToLab(c[0], c[1], c[2]));
  const cache = new Map<number, Rgb>();
  for (let i = 0; i < out.data.length; i += 4) {
    if (out.data[i + 3]! < 128) continue;
    const r = out.data[i]!, g = out.data[i + 1]!, b = out.data[i + 2]!;
    if (skip?.(r, g, b)) continue;
    const p = pack(r, g, b);
    let c = cache.get(p);
    if (!c) {
      const lab = rgbToLab(r, g, b);
      let best = 0;
      let bd = Infinity;
      for (let k = 0; k < labs.length; k++) {
        const d = labDist(lab, labs[k]!);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      c = palette[best]!;
      cache.set(p, c);
    }
    out.data[i] = c[0];
    out.data[i + 1] = c[1];
    out.data[i + 2] = c[2];
  }
  return out;
}

export function quantize(img: Image, maxColors: number, skip?: PixelFilter): { image: Image; palette: Rgb[] } {
  const palette = paletteFromImage(img, maxColors, skip);
  return { image: applyPalette(img, palette, skip), palette };
}

export function countColors(img: Image): number {
  const s = new Set<number>();
  for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3]! >= 128) s.add(pack(img.data[i]!, img.data[i + 1]!, img.data[i + 2]!));
  return s.size;
}

// ------------------------------------------------------------------ outline

export interface OutlineOptions {
  /** Fixed outline colour. Default: the neighbouring colour darkened by `factor`. */
  readonly color?: Rgb;
  /** Darkening for the local colour (default 0.3 of its brightness). */
  readonly factor?: number;
  readonly cutoff?: number;
}

/** 1 px outline outside the silhouette (4-neighbourhood). The image keeps its size; leave a margin when fitting. */
export function addOutline(img: Image, o: OutlineOptions = {}): Image {
  const cutoff = o.cutoff ?? 128;
  const factor = o.factor ?? 0.3;
  const { width: w, height: h } = img;
  const out = copy(img);
  const solid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && img.data[(y * w + x) * 4 + 3]! >= cutoff;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solid(x, y)) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (!solid(x + dx, y + dy)) continue;
        const s = ((y + dy) * w + (x + dx)) * 4;
        r += img.data[s]!;
        g += img.data[s + 1]!;
        b += img.data[s + 2]!;
        n++;
      }
      if (!n) continue;
      const i = (y * w + x) * 4;
      const c = o.color ?? ([clamp8((r / n) * factor), clamp8((g / n) * factor), clamp8((b / n) * factor)] as const);
      out.data[i] = c[0];
      out.data[i + 1] = c[1];
      out.data[i + 2] = c[2];
      out.data[i + 3] = 255;
    }
  }
  return out;
}

// ------------------------------------------------------------------ team colour

export interface TeamRegion {
  /** Hue in degrees (default 300, magenta). */
  readonly hue?: number;
  /** Allowed hue distance (default 25). */
  readonly tolerance?: number;
  readonly minSaturation?: number;
  readonly minValue?: number;
}

/** Hue (degrees), saturation and value (0..1). */
export function hsvOf(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = d === 0 ? 0 : max === r ? (((g - b) / d) % 6) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  return [(h + 360) % 360, max === 0 ? 0 : d / max, max / 255];
}

/** Does this pixel belong to the team-colour region? Used as the `skip` filter so quantising keeps the ramp intact. */
export function teamPixelTest(region: TeamRegion = {}): PixelFilter {
  const hue = region.hue ?? 300;
  const tol = region.tolerance ?? 25;
  const minS = region.minSaturation ?? 0.4;
  const minV = region.minValue ?? 0.3;
  return (r, g, b) => {
    const [h, s, v] = hsvOf(r, g, b);
    return s >= minS && v >= minV && Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) <= tol;
  };
}

/**
 * Team mask: one byte per pixel. 0 = not team colour, 1 = dark tone, 2 = mid tone, 3 = light tone of the ramp
 * (#7F007F, #FF00FF, #FF7FFF map to 1, 2, 3). Only opaque pixels are marked.
 */
export function extractTeamMask(img: Image, region: TeamRegion = {}): { mask: Uint8Array; count: number } {
  const test = teamPixelTest(region);
  const mask = new Uint8Array(img.width * img.height);
  let count = 0;
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    if (img.data[i + 3]! < 128 || !test(img.data[i]!, img.data[i + 1]!, img.data[i + 2]!)) continue;
    const [, s, v] = hsvOf(img.data[i]!, img.data[i + 1]!, img.data[i + 2]!);
    mask[p] = v < 0.75 ? 1 : s > 0.75 ? 2 : 3;
    count++;
  }
  return { mask, count };
}

/** Replace masked pixels with a team's three tones (dark, mid, light). Alpha and all other pixels are untouched. */
export function recolourTeam(img: Image, mask: Uint8Array, ramp: readonly [Rgb, Rgb, Rgb]): Image {
  const out = copy(img);
  for (let p = 0; p < mask.length; p++) {
    const t = mask[p]!;
    if (!t) continue;
    const c = ramp[t - 1]!;
    out.data[p * 4] = c[0];
    out.data[p * 4 + 1] = c[1];
    out.data[p * 4 + 2] = c[2];
  }
  return out;
}

// ------------------------------------------------------------------ sheets

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export interface AtlasManifest {
  readonly width: number;
  readonly height: number;
  readonly entries: Readonly<Record<string, { readonly frames: readonly Rect[] }>>;
}

/** One horizontal strip of equally sized frames. */
export function packStrip(frames: readonly Image[]): { image: Image; frames: Rect[] } {
  const w = frames[0]?.width ?? 1;
  const h = frames[0]?.height ?? 1;
  const image = makeImage(w * Math.max(1, frames.length), h);
  const rects: Rect[] = [];
  frames.forEach((fr, n) => {
    for (let y = 0; y < h; y++) image.data.set(fr.data.subarray(y * w * 4, (y + 1) * w * 4), (y * image.width + n * w) * 4);
    rects.push({ x: n * w, y: 0, w, h });
  });
  return { image, frames: rects };
}

/**
 * Pack several slots into one sprite sheet with a manifest. Entries are sorted by key, laid out on shelves, and never
 * overlap. Frames inside an entry must share one size.
 */
export function packAtlas(entries: readonly { key: string; frames: readonly Image[] }[], o: { maxWidth?: number; padding?: number } = {}): { image: Image; manifest: AtlasManifest } {
  const pad = o.padding ?? 1;
  const maxW = o.maxWidth ?? 2048;
  const sorted = [...entries].filter((e) => e.frames.length > 0).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  type Placed = { key: string; frames: readonly Image[]; x: number; y: number; perRow: number; bw: number; bh: number };
  const placed: Placed[] = [];
  let cx = 0;
  let cy = 0;
  let shelfH = 0;
  for (const e of sorted) {
    const fw = e.frames[0]!.width + pad;
    const fh = e.frames[0]!.height + pad;
    const perRow = Math.max(1, Math.min(e.frames.length, Math.floor(maxW / fw)));
    const bw = perRow * fw;
    const bh = Math.ceil(e.frames.length / perRow) * fh;
    if (cx + bw > maxW && cx > 0) {
      cy += shelfH;
      cx = 0;
      shelfH = 0;
    }
    placed.push({ key: e.key, frames: e.frames, x: cx, y: cy, perRow, bw, bh });
    cx += bw;
    shelfH = Math.max(shelfH, bh);
  }
  const width = Math.max(1, ...placed.map((p) => p.x + p.bw));
  const height = Math.max(1, cy + shelfH);
  const image = makeImage(width, height);
  const manifest: Record<string, { frames: Rect[] }> = {};
  for (const p of placed) {
    const rects: Rect[] = [];
    p.frames.forEach((fr, n) => {
      const x = p.x + (n % p.perRow) * (fr.width + pad);
      const y = p.y + Math.floor(n / p.perRow) * (fr.height + pad);
      for (let r = 0; r < fr.height; r++) image.data.set(fr.data.subarray(r * fr.width * 4, (r + 1) * fr.width * 4), ((y + r) * width + x) * 4);
      rects.push({ x, y, w: fr.width, h: fr.height });
    });
    manifest[p.key] = { frames: rects };
  }
  return { image, manifest: { width, height, entries: manifest } };
}
