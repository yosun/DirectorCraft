/**
 * Quality checks over pixel buffers (art-models.md section 6.7). Each returns pass/fail with plain-words reasons that
 * the retry logic in pipeline.ts and the panel use. Thresholds are the brief's starting values and are untuned (UNVERIFIED
 * against real model output); every one can be overridden.
 */
import { contentBox, countColors, extractTeamMask, fitGroupToCell, hsvOf, labDist, rgbToLab, type TeamRegion } from './postprocess';
import type { Image, Rgb } from './types';

export type ReasonCode =
  | 'empty' | 'clipped' | 'too-small' | 'too-large' | 'background-leak' | 'soft-edges' | 'palette-too-few' | 'palette-too-many'
  | 'unreadable-32' | 'unreadable-64' | 'no-team-colour' | 'too-much-team-colour' | 'size-drift' | 'foot-drift' | 'palette-drift' | 'not-tileable';

export interface Reason {
  readonly code: ReasonCode;
  /** Plain words for the panel. */
  readonly message: string;
  readonly value?: number;
  readonly limit?: number;
}
export interface CheckResult {
  readonly pass: boolean;
  readonly reasons: readonly Reason[];
}

const result = (reasons: Reason[]): CheckResult => ({ pass: reasons.length === 0, reasons });
export const combine = (...rs: readonly CheckResult[]): CheckResult => result(rs.flatMap((r) => [...r.reasons]));
const pct = (n: number): string => `${Math.round(n * 100)}%`;

export interface Stats {
  readonly total: number;
  readonly opaque: number;
  readonly semi: number;
}
export function alphaStats(img: Image): Stats {
  let opaque = 0;
  let semi = 0;
  for (let i = 3; i < img.data.length; i += 4) {
    const a = img.data[i]!;
    if (a === 255) opaque++;
    else if (a > 0) semi++;
  }
  return { total: img.width * img.height, opaque, semi };
}

export interface KeyedCheckOptions {
  /** The key colour that was removed; pixels still close to it inside the subject count as leaks. */
  readonly key?: Rgb;
  readonly minHeightFraction?: number;
  readonly maxHeightFraction?: number;
  readonly maxSemiFraction?: number;
  readonly maxLeakFraction?: number;
  /** Hue distance (degrees) within which a bright, saturated opaque pixel counts as key coloured. */
  readonly leakHueTolerance?: number;
}

/** Check a keyed full-size frame: empty, subject touching the border, subject too small or large, leftover key, soft edges. */
export function checkKeyedFrame(img: Image, o: KeyedCheckOptions = {}): CheckResult {
  const reasons: Reason[] = [];
  const box = contentBox(img, 16);
  if (!box) return result([{ code: 'empty', message: 'The picture came back empty after the background was removed.' }]);
  if (box.x === 0 || box.y === 0 || box.x + box.w >= img.width || box.y + box.h >= img.height) reasons.push({ code: 'clipped', message: 'The subject touches the edge of the picture, so part of it may be cut off.' });
  const frac = box.h / img.height;
  const lo = o.minHeightFraction ?? 0.6;
  const hi = o.maxHeightFraction ?? 0.95;
  if (frac < lo) reasons.push({ code: 'too-small', message: `The subject fills only ${pct(frac)} of the frame height; it should fill at least ${pct(lo)}.`, value: frac, limit: lo });
  if (frac > hi) reasons.push({ code: 'too-large', message: `The subject fills ${pct(frac)} of the frame height; it should leave a margin (at most ${pct(hi)}).`, value: frac, limit: hi });
  const st = alphaStats(img);
  const solidish = st.opaque + st.semi;
  const semiFrac = solidish ? st.semi / solidish : 0;
  const maxSemi = o.maxSemiFraction ?? 0.03;
  if (semiFrac > maxSemi) reasons.push({ code: 'soft-edges', message: `${pct(semiFrac)} of the subject has blurry see-through edges; pixel art needs hard edges.`, value: semiFrac, limit: maxSemi });
  if (o.key) {
    // Key-coloured pixels that survived keying: same hue family as the key, saturated and bright. A subject never uses the key (the key is chosen away from the palette).
    const [kh, ks] = hsvOf(o.key[0], o.key[1], o.key[2]);
    const tol = o.leakHueTolerance ?? 25;
    let leak = 0;
    let seen = 0;
    for (let y = box.y; y < box.y + box.h; y++) {
      for (let x = box.x; x < box.x + box.w; x++) {
        const i = (y * img.width + x) * 4;
        if (img.data[i + 3]! < 200) continue;
        seen++;
        const [h, s, v] = hsvOf(img.data[i]!, img.data[i + 1]!, img.data[i + 2]!);
        if (s >= Math.min(0.5, ks) && v >= 0.4 && Math.min(Math.abs(h - kh), 360 - Math.abs(h - kh)) <= tol) leak++;
      }
    }
    const lf = seen ? leak / seen : 0;
    const maxLeak = o.maxLeakFraction ?? 0.005;
    if (lf > maxLeak) reasons.push({ code: 'background-leak', message: `Background colour is still showing inside the subject (${pct(lf)} of its pixels).`, value: lf, limit: maxLeak });
  }
  return result(reasons);
}

export interface PaletteCheckOptions {
  readonly min?: number;
  readonly max?: number;
}
/** Colour count before quantising: fewer than 6 means flat or blank, more than 40 means a painterly or photographic look. */
export function checkPaletteSize(img: Image, o: PaletteCheckOptions = {}): CheckResult {
  const n = countColors(img);
  const min = o.min ?? 6;
  const max = o.max ?? 40;
  if (n < min) return result([{ code: 'palette-too-few', message: `Only ${n} colours; the picture looks flat or blank.`, value: n, limit: min }]);
  if (n > max) return result([{ code: 'palette-too-many', message: `${n} colours; that is more than pixel art uses. It may look painted rather than pixelated.`, value: n, limit: max }]);
  return result([]);
}

/** Team colour: present when the slot needs it, and not covering most of the sprite. */
export function checkTeamColour(img: Image, o: { required: boolean; region?: TeamRegion; maxFraction?: number }): CheckResult {
  const { count } = extractTeamMask(img, o.region);
  const st = alphaStats(img);
  const solid = st.opaque + st.semi;
  const maxF = o.maxFraction ?? 0.5;
  if (o.required && count === 0) return result([{ code: 'no-team-colour', message: 'No team-colour (magenta) parts were drawn, so the unit cannot show its owner.' }]);
  if (solid && count / solid > maxF) return result([{ code: 'too-much-team-colour', message: `Magenta covers ${pct(count / solid)} of the sprite; it should only mark cloth, banners and trim.`, value: count / solid, limit: maxF }]);
  return result([]);
}

function components(mask: Uint8Array, w: number, h: number): number[] {
  const seen = new Uint8Array(mask.length);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    let n = 0;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      n++;
      const x = p % w;
      const y = (p - x) / w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
        if (q >= 0 && mask[q] && !seen[q]) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    sizes.push(n);
  }
  return sizes;
}

export interface ReadabilityOptions {
  readonly sizes?: readonly (32 | 64)[];
  readonly minCoverage?: number;
  readonly minMainBlob?: number;
  readonly minSolidCore?: number;
}

/**
 * Silhouette readability: shrink to 32 and 64 px (the sizes a player sees) and require a filled, connected, not
 * hair-thin shape. Rejects scattered specks, wisps and sprites that dissolve when small.
 */
export function checkReadability(img: Image, o: ReadabilityOptions = {}): CheckResult {
  const reasons: Reason[] = [];
  for (const s of o.sizes ?? [32, 64]) {
    const fit = fitGroupToCell([img], { w: s, h: s }, { mode: 'center', margin: 1, allowUpscale: true, alphaCutoff: 128, boxAlphaMin: 16 }).frames[0]!;
    const mask = new Uint8Array(s * s);
    let n = 0;
    for (let p = 0; p < mask.length; p++) {
      if (fit.data[p * 4 + 3]! >= 128) {
        mask[p] = 1;
        n++;
      }
    }
    const fail = (message: string, value: number, limit: number): void => void reasons.push({ code: s === 32 ? 'unreadable-32' : 'unreadable-64', message, value, limit });
    const coverage = n / (s * s);
    const minCov = o.minCoverage ?? 0.1;
    if (coverage < minCov) {
      fail(`At ${s} pixels the shape fills only ${pct(coverage)} of its box, so it will be hard to see.`, coverage, minCov);
      continue;
    }
    const blobs = components(mask, s, s);
    const main = Math.max(...blobs) / n;
    const minMain = o.minMainBlob ?? 0.9;
    if (main < minMain) {
      fail(`At ${s} pixels the shape breaks into separate specks.`, main, minMain);
      continue;
    }
    const core = new Uint8Array(mask.length);
    let kept = 0;
    for (let y = 1; y < s - 1; y++) {
      for (let x = 1; x < s - 1; x++) {
        const p = y * s + x;
        if (mask[p] && mask[p - 1] && mask[p + 1] && mask[p - s] && mask[p + s]) {
          core[p] = 1;
          kept++;
        }
      }
    }
    const solid = kept / n;
    const minSolid = o.minSolidCore ?? 0.2;
    if (solid < minSolid) fail(`At ${s} pixels the shape is too thin to read.`, solid, minSolid);
  }
  return result(reasons);
}

export interface GroupCheckOptions {
  /** Largest allowed area difference to the median frame (brief: 0.4 across a strip). */
  readonly maxAreaDrift?: number;
  /** Largest allowed difference of the feet row, as a fraction of the frame height (brief: 0.03). */
  readonly maxFootDrift?: number;
  /** Largest Lab distance between a frame's mean colour and the median frame's. */
  readonly maxColorDrift?: number;
  /** Approved base pose to compare areas against (brief: 0.25). */
  readonly base?: Image;
  readonly maxBaseDrift?: number;
}

const median = (a: number[]): number => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;

/** Consistency of one slot group: silhouette size, feet row and mean colour across frames, and area against the base pose. */
export function checkGroupConsistency(frames: readonly Image[], o: GroupCheckOptions = {}): CheckResult {
  const reasons: Reason[] = [];
  if (frames.length === 0) return result(reasons);
  const area = frames.map((f) => alphaStats(f).opaque);
  const med = median(area);
  const maxA = o.maxAreaDrift ?? 0.4;
  if (med > 0) {
    const worst = Math.max(...area.map((a) => Math.abs(a - med) / med));
    if (worst > maxA) reasons.push({ code: 'size-drift', message: `One frame is ${pct(worst)} bigger or smaller than the others; the character should keep the same size.`, value: worst, limit: maxA });
  }
  const feet = frames.map((f) => {
    const b = contentBox(f, 16);
    return b ? (b.y + b.h) / f.height : 0;
  });
  const maxFoot = o.maxFootDrift ?? 0.03;
  const footMed = median(feet);
  const footWorst = Math.max(...feet.map((v) => Math.abs(v - footMed)));
  if (footWorst > maxFoot) reasons.push({ code: 'foot-drift', message: 'The feet sit at different heights from frame to frame.', value: footWorst, limit: maxFoot });
  const means = frames.map((f) => {
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < f.data.length; i += 4) {
      if (f.data[i + 3]! < 128) continue;
      r += f.data[i]!;
      g += f.data[i + 1]!;
      b += f.data[i + 2]!;
      n++;
    }
    return n ? rgbToLab(r / n, g / n, b / n) : ([0, 0, 0] as const);
  });
  const mid = [median(means.map((m) => m[0])), median(means.map((m) => m[1])), median(means.map((m) => m[2]))] as const;
  const maxC = o.maxColorDrift ?? 20;
  const colWorst = Math.max(...means.map((m) => labDist(m, mid)));
  if (colWorst > maxC) reasons.push({ code: 'palette-drift', message: 'The colours change too much from frame to frame.', value: colWorst, limit: maxC });
  if (o.base) {
    const ba = alphaStats(o.base).opaque;
    const maxB = o.maxBaseDrift ?? 0.25;
    if (ba > 0 && med > 0 && Math.abs(med - ba) / ba > maxB) reasons.push({ code: 'size-drift', message: 'The character is a different size from the approved base pose.', value: Math.abs(med - ba) / ba, limit: maxB });
  }
  return result(reasons);
}

/** A final cell frame: not empty, not touching the cell border. */
export function checkCellFrame(img: Image): CheckResult {
  const box = contentBox(img, 128);
  if (!box) return result([{ code: 'empty', message: 'The frame is empty.' }]);
  if (box.x === 0 || box.y === 0 || box.x + box.w >= img.width || box.y + box.h >= img.height) return result([{ code: 'clipped', message: 'The sprite touches the edge of its cell and may be cut off.' }]);
  return result([]);
}

/**
 * Terrain: the left and right edge columns, and the top and bottom rows, should match so the tile repeats.
 * shortcut: checked, not repaired; the brief's offset-and-blend seam repair is not built, so a failing tile is regenerated.
 */
export function checkTileable(img: Image, maxMeanDiff = 28): CheckResult {
  const { width: w, height: h, data } = img;
  let sum = 0;
  let n = 0;
  const diff = (a: number, b: number): void => {
    for (let c = 0; c < 3; c++) sum += Math.abs(data[a + c]! - data[b + c]!);
    n += 3;
  };
  for (let y = 0; y < h; y++) diff(y * w * 4, (y * w + w - 1) * 4);
  for (let x = 0; x < w; x++) diff(x * 4, ((h - 1) * w + x) * 4);
  const mean = n ? sum / n : 0;
  return mean > maxMeanDiff ? result([{ code: 'not-tileable', message: 'The edges do not match, so the tile would show seams when repeated.', value: mean, limit: maxMeanDiff }]) : result([]);
}
