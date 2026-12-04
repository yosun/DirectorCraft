import { describe, expect, it } from 'vitest';
import { FLARE_EDIT_ID, FlareEditInputSchema, buildFlareEdit, flareEditPriceUsd } from './flare';

describe('GPT Image 2.6 Flare edit (fal schema read 2026-12-03)', () => {
  it('builds the exact body fal documents, markup included', () => {
    expect(FLARE_EDIT_ID).toBe('openai/gpt-image-2.6/flare/edit');
    const body = buildFlareEdit({ prompt: 'first frame', imageUrls: ['https://v3b.fal.media/a.png', 'https://v3b.fal.media/b.png'], markupUrl: 'https://v3b.fal.media/m.png', width: 1920, height: 1072, quality: 'medium' });
    expect(body).toEqual({
      prompt: 'first frame',
      image_urls: ['https://v3b.fal.media/a.png', 'https://v3b.fal.media/b.png'],
      markup_image_url: 'https://v3b.fal.media/m.png',
      image_size: { width: 1920, height: 1072 },
      quality: 'medium',
      num_images: 1,
      output_format: 'png',
      background: 'opaque',
    });
  });
  it('refuses no image, more than 16 images and unknown fields', () => {
    expect(() => buildFlareEdit({ prompt: 'x', imageUrls: [], width: 1024, height: 1536, quality: 'low' })).toThrow();
    expect(() => buildFlareEdit({ prompt: 'x', imageUrls: Array.from({ length: 17 }, (_, i) => `u${i}`), width: 1024, height: 1536, quality: 'low' })).toThrow();
    expect(FlareEditInputSchema.safeParse({ ...buildFlareEdit({ prompt: 'x', imageUrls: ['u'], width: 1024, height: 1536, quality: 'low' }), extra: 1 }).success).toBe(false);
  });
  it('estimates from the published table plus each reference', () => {
    expect(flareEditPriceUsd({ width: 1024, height: 1536, quality: 'high', refs: 1 })).toBeCloseTo(0.04916, 4);
    expect(flareEditPriceUsd({ width: 1920, height: 1072, quality: 'medium', refs: 4 })).toBeCloseTo(0.06338, 4);
  });
});
