import { describe, expect, it } from 'vitest';
import { ALLOWED_MODEL_IDS, DEFAULT_MODEL_PLAN, FalImagesOutputSchema, MODELS, PRICES_AS_OF, getModel, imageSizeOf, imageUrlsOf, textOnlyModelFor } from './models';

const refs = (n: number): string[] => Array.from({ length: n }, (_, i) => `https://v3.fal.media/files/r${i}.png`);

describe('model input builders match the brief', () => {
  it('Nano Banana 2 edit: exact field names, png output, seed, one image', () => {
    const m = getModel('fal-ai/nano-banana-2/edit');
    expect(m.build({ prompt: 'a worker', refs: refs(2), seed: 7, aspect: '1:1' })).toEqual({ prompt: 'a worker', image_urls: refs(2), num_images: 1, aspect_ratio: '1:1', output_format: 'png', seed: 7 });
  });
  it('Nano Banana strip aspect: 4:1 only where the schema lists it', () => {
    expect(getModel('fal-ai/nano-banana-2/edit').build({ prompt: 'strip', refs: refs(1), aspect: '4:1' }).aspect_ratio).toBe('4:1');
    expect(getModel('fal-ai/nano-banana/edit').build({ prompt: 'strip', refs: refs(1), aspect: '4:1' }).aspect_ratio).toBe('1:1');
  });
  it('FLUX Kontext takes a single image_url and png', () => {
    const b = getModel('fal-ai/flux-pro/kontext').build({ prompt: 'turn it', refs: refs(1), seed: 1 });
    expect(b).toMatchObject({ image_url: refs(1)[0], output_format: 'png', num_images: 1 });
    expect(b).not.toHaveProperty('image_urls');
    expect(() => getModel('fal-ai/flux-pro/kontext').build({ prompt: 'turn it', refs: refs(2) })).toThrow(/at most 1/);
  });
  it('klein 9B caps references at 4 and uses 4 steps', () => {
    const m = getModel('fal-ai/flux-2/klein/9b/edit');
    expect(m.build({ prompt: 'x y z', refs: refs(4) })).toMatchObject({ num_inference_steps: 4 });
    expect(() => m.build({ prompt: 'x y z', refs: refs(5) })).toThrow(/at most 4/);
  });
  it('only Qwen edit carries a real negative_prompt field', () => {
    const withNeg = Object.values(MODELS).filter((m) => m.supportsNegative).map((m) => m.id);
    expect(withNeg).toEqual(['fal-ai/qwen-image-edit-2511']);
    expect(getModel('fal-ai/qwen-image-edit-2511').build({ prompt: 'abc', refs: refs(1), negativePrompt: 'blur' })).toMatchObject({ negative_prompt: 'blur' });
    expect(getModel('fal-ai/nano-banana-2/edit').build({ prompt: 'abc', refs: refs(1), negativePrompt: 'blur' })).not.toHaveProperty('negative_prompt');
  });
  it('Recraft: pixel_art style, prompt capped at 1000 characters, palette as r,g,b objects, no seed', () => {
    const m = getModel('fal-ai/recraft/v3/text-to-image');
    expect(m.build({ prompt: 'an icon', refs: [], palette: [[1, 2, 3]], seed: 5 })).toEqual({ prompt: 'an icon', style: 'digital_illustration/pixel_art', image_size: 'square_hd', colors: [{ r: 1, g: 2, b: 3 }] });
    expect(() => m.build({ prompt: 'x'.repeat(1001), refs: [] })).toThrow();
    expect(m.supportsSeed).toBe(false);
  });
  it('background removal models take one image_url', () => {
    expect(getModel('fal-ai/birefnet/v2').build({ prompt: '', refs: refs(1) })).toMatchObject({ image_url: refs(1)[0], output_format: 'png' });
    expect(getModel('fal-ai/bria/background/remove').build({ prompt: '', refs: refs(1) })).toEqual({ image_url: refs(1)[0] });
  });
  it('edit models refuse an empty reference list, and every input is strict (unknown fields would throw)', () => {
    expect(() => getModel('fal-ai/nano-banana/edit').build({ prompt: 'abc', refs: [] })).toThrow(/reference/);
    for (const m of Object.values(MODELS)) expect(m.inputSchema.safeParse({ extra: 1 }).success).toBe(false);
  });
  it('rejects a too-short prompt and a seed out of range', () => {
    expect(() => getModel('fal-ai/nano-banana/edit').build({ prompt: 'a', refs: refs(1) })).toThrow();
    expect(() => getModel('fal-ai/nano-banana/edit').build({ prompt: 'abc', refs: refs(1), seed: -1 })).toThrow();
  });
  it('maps aspect ratios onto fal image_size names', () => {
    expect(imageSizeOf('1:1')).toBe('square_hd');
    expect(imageSizeOf('4:1')).toBe('landscape_16_9');
    expect(imageSizeOf('3:4')).toBe('portrait_4_3');
    expect(imageSizeOf(undefined)).toBe('square_hd');
  });
});

describe('prices (estimates from the brief, 2026-11-29)', () => {
  const ctx = (refCount: number) => ({ refCount, outputMp: 1 });
  it('matches the brief figures', () => {
    expect(PRICES_AS_OF).toBe('2026-11-29');
    expect(getModel('fal-ai/nano-banana-pro').price(ctx(0))).toBe(0.15);
    expect(getModel('fal-ai/nano-banana-2/edit').price(ctx(2))).toBe(0.08);
    expect(getModel('fal-ai/nano-banana/edit').price(ctx(2))).toBe(0.0398);
    expect(getModel('fal-ai/flux-2-pro/edit').price(ctx(2))).toBeCloseTo(0.06, 10);
    expect(getModel('fal-ai/flux-2/klein/9b/edit').price(ctx(2))).toBeCloseTo(0.033, 10);
    expect(getModel('fal-ai/nano-banana-2/edit').price({ refCount: 1, outputMp: 1, resolution: '2K' })).toBeCloseTo(0.12, 10);
  });
});

describe('outputs and plan tables', () => {
  it('accepts images[] and image{} outputs and rejects empty ones', () => {
    const a = FalImagesOutputSchema.parse({ images: [{ url: 'https://v3.fal.media/a.png', extra: 1 }], seed: 9, timings: {} });
    expect(imageUrlsOf(a)).toEqual(['https://v3.fal.media/a.png']);
    expect(imageUrlsOf(FalImagesOutputSchema.parse({ image: { url: 'https://v3.fal.media/b.png' } }))).toEqual(['https://v3.fal.media/b.png']);
    expect(FalImagesOutputSchema.safeParse({ images: [] }).success).toBe(false);
    expect(FalImagesOutputSchema.safeParse({}).success).toBe(false);
    expect(FalImagesOutputSchema.safeParse({ images: [{ url: 'not a url' }] }).success).toBe(false);
  });
  it('every default and fallback model exists, and the allowed-model list covers them', () => {
    for (const p of Object.values(DEFAULT_MODEL_PLAN)) for (const id of [p.primary, ...p.fallbacks]) expect(MODELS[id], id).toBeDefined();
    expect(ALLOWED_MODEL_IDS).toContain('fal-ai/nano-banana-pro');
    expect(ALLOWED_MODEL_IDS).toContain('fal-ai/birefnet/v2');
    expect(textOnlyModelFor('fal-ai/nano-banana-2/edit')).toBe('fal-ai/nano-banana-2');
    expect(getModel(textOnlyModelFor('fal-ai/anything/edit')).kind).toBe('t2i');
  });
});
