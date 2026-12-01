import { describe, expect, it } from 'vitest';
import {
  alphaStats, checkCellFrame, checkGroupConsistency, checkKeyedFrame, checkPaletteSize, checkReadability, checkTeamColour, checkTileable, combine,
} from './quality';
import { chromaKey, fitToCell, mirrorHorizontal } from './postprocess';
import { KEY_RGB, makeSprite } from './testkit';
import { makeImage, type Image } from './types';

const keyed = (o: Parameters<typeof makeSprite>[0] = {}): Image => chromaKey(makeSprite({ size: 128, ...o }), { key: KEY_RGB }).image;
const codes = (r: { reasons: readonly { code: string }[] }): string[] => r.reasons.map((x) => x.code);
const blob = (w: number, h: number, boxes: [number, number, number, number][]): Image => {
  const img = makeImage(w, h);
  for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data.set([120, 90, 60, 255], (y * w + x) * 4);
  return img;
};

describe('keyed frame checks', () => {
  it('passes a well-framed keyed subject', () => {
    expect(checkKeyedFrame(keyed(), { key: KEY_RGB })).toEqual({ pass: true, reasons: [] });
  });
  it('fails an empty frame with a plain reason', () => {
    const r = checkKeyedFrame(makeImage(32, 32));
    expect(codes(r)).toEqual(['empty']);
    expect(r.reasons[0]!.message).toMatch(/empty/);
  });
  it('fails a subject that touches the border', () => expect(codes(checkKeyedFrame(keyed({ touchBorder: true })))).toContain('clipped'));
  it('fails a subject that is too small or too large for the frame', () => {
    expect(codes(checkKeyedFrame(keyed({ height: 0.3 })))).toContain('too-small');
    expect(codes(checkKeyedFrame(keyed({ height: 0.98 })))).toContain('too-large');
  });
  it('fails leftover background colour inside the subject', () => {
    const img = keyed();
    const box = { x: 50, y: 50 };
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) img.data.set([0, 255, 0, 255], ((box.y + y) * img.width + box.x + x) * 4);
    expect(codes(checkKeyedFrame(img, { key: KEY_RGB }))).toContain('background-leak');
  });
  it('fails blurry semi-transparent edges', () => {
    const img = keyed();
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i] === 255) img.data[i] = 128;
    expect(codes(checkKeyedFrame(img))).toContain('soft-edges');
  });
});

describe('palette, team colour, cell', () => {
  it('flags too few and too many colours', () => {
    expect(codes(checkPaletteSize(makeImage(8, 8, [1, 2, 3, 255])))).toEqual(['palette-too-few']);
    const noisy = makeImage(16, 16);
    for (let i = 0; i < 256; i++) noisy.data.set([i, (i * 7) % 256, (i * 13) % 256, 255], i * 4);
    expect(codes(checkPaletteSize(noisy))).toEqual(['palette-too-many']);
    expect(checkPaletteSize(makeSprite({ size: 32 })).pass).toBe(true);
  });
  it('requires magenta where the role needs it and caps how much there is', () => {
    expect(codes(checkTeamColour(makeSprite({ team: false }), { required: true }))).toEqual(['no-team-colour']);
    expect(checkTeamColour(makeSprite({ team: false }), { required: false }).pass).toBe(true);
    expect(checkTeamColour(makeSprite(), { required: true }).pass).toBe(true);
    expect(codes(checkTeamColour(makeImage(8, 8, [255, 0, 255, 255]), { required: true }))).toEqual(['too-much-team-colour']);
  });
  it('flags empty cells and cells whose sprite touches the edge', () => {
    expect(codes(checkCellFrame(makeImage(16, 16)))).toEqual(['empty']);
    expect(codes(checkCellFrame(blob(16, 16, [[0, 4, 8, 12]])))).toEqual(['clipped']);
    expect(checkCellFrame(blob(16, 16, [[4, 4, 12, 12]])).pass).toBe(true);
  });
  it('counts opaque and semi-transparent pixels', () => {
    const img = makeImage(2, 1);
    img.data.set([0, 0, 0, 255, 0, 0, 0, 100]);
    expect(alphaStats(img)).toEqual({ total: 2, opaque: 1, semi: 1 });
  });
});

describe('silhouette readability at 32 and 64 px', () => {
  it('passes a solid sprite', () => expect(checkReadability(fitToCell(keyed(), { w: 64, h: 64 })).pass).toBe(true));
  it('fails scattered specks', () => {
    const specks = makeImage(64, 64);
    for (let i = 0; i < 12; i++) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) specks.data.set([200, 200, 200, 255], ((4 + (i % 4) * 15 + dy) * 64 + 4 + Math.floor(i / 4) * 20 + dx) * 4);
    const r = checkReadability(specks);
    expect(r.pass).toBe(false);
    expect(codes(r).every((c) => c === 'unreadable-32' || c === 'unreadable-64')).toBe(true);
  });
  it('fails a hair-thin outline shape', () => {
    const thin = makeImage(64, 64);
    for (let t = 8; t < 56; t++) thin.data.set([10, 10, 10, 255], (t * 64 + t) * 4);
    const r = checkReadability(thin);
    expect(r.pass).toBe(false);
    expect(r.reasons[0]!.message).toMatch(/pixels/);
  });
  it('judges a small solid shape by its form, not its pixel size', () => expect(checkReadability(blob(64, 64, [[30, 30, 33, 33]]), { minCoverage: 0.1 }).pass).toBe(true));
});

describe('group consistency', () => {
  const frame = (w: number, h: number): Image => fitToCell(blob(64, 64, [[16, 8, 16 + w, 8 + h]]), { w: 64, h: 64 }, { mode: 'foot', footY: 0.9, margin: 2, allowUpscale: false });
  it('passes identical frames', () => expect(checkGroupConsistency([frame(24, 40), frame(24, 40), frame(24, 40)]).pass).toBe(true));
  it('flags one frame far bigger than the rest', () => expect(codes(checkGroupConsistency([frame(24, 40), frame(24, 40), frame(40, 52)]))).toContain('size-drift'));
  it('flags feet at different heights', () => {
    const a = frame(24, 40);
    const b = makeImage(64, 64);
    b.data.set(a.data);
    const lifted = makeImage(64, 64);
    for (let y = 0; y < 50; y++) lifted.data.set(a.data.subarray((y + 6) * 64 * 4, (y + 7) * 64 * 4), y * 64 * 4);
    expect(codes(checkGroupConsistency([a, b, lifted]))).toContain('foot-drift');
  });
  it('flags a colour change between frames', () => {
    const a = frame(24, 40);
    const red = makeImage(64, 64);
    red.data.set(a.data);
    for (let i = 0; i < red.data.length; i += 4) if (red.data[i + 3]) red.data.set([250, 20, 20], i);
    expect(codes(checkGroupConsistency([a, a, red]))).toContain('palette-drift');
  });
  it('flags a character that is a different size from the approved base pose', () => {
    expect(codes(checkGroupConsistency([frame(40, 52)], { base: frame(24, 40) }))).toContain('size-drift');
    expect(checkGroupConsistency([frame(24, 40)], { base: mirrorHorizontal(frame(24, 40)) }).pass).toBe(true);
  });
  it('an empty group is fine and results combine', () => {
    expect(checkGroupConsistency([]).pass).toBe(true);
    expect(combine(checkCellFrame(makeImage(4, 4)), checkPaletteSize(makeImage(4, 4))).reasons).toHaveLength(2);
  });
});

describe('tileable terrain', () => {
  it('passes matching edges and fails mismatched ones', () => {
    expect(checkTileable(makeImage(16, 16, [90, 120, 60, 255])).pass).toBe(true);
    const seam = makeImage(16, 16, [20, 20, 20, 255]);
    for (let y = 0; y < 16; y++) seam.data.set([240, 240, 240, 255], (y * 16 + 15) * 4);
    for (let x = 0; x < 16; x++) seam.data.set([240, 240, 240, 255], (15 * 16 + x) * 4);
    expect(codes(checkTileable(seam))).toEqual(['not-tileable']);
  });
});
