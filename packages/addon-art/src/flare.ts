/**
 * GPT Image 2.6 Flare (edit) on fal: `openai/gpt-image-2.6/flare/edit`. Field names and limits are from fal's OpenAPI file for that
 * endpoint, read 2026-12-03 (https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=openai/gpt-image-2.6/flare/edit):
 * `prompt` (1..32000 chars) and `image_urls` (up to 16) are required; `markup_image_url` is a transparent PNG of annotations that
 * guides the edit of the first image and must match its size; `image_size` takes `{width, height}`; `quality` low..max.
 *
 * Prices are token based. The estimate uses fal's published per-image output table (same page, read 2026-12-03) plus an illustrative
 * 1,000 input tokens per reference at $8 per million. Real charges depend on reported token use.
 * UNVERIFIED without a live key: that a call succeeds, and how closely the model follows the markup.
 */
import { z } from 'zod';

export const FLARE_EDIT_ID = 'openai/gpt-image-2.6/flare/edit';
export const FLARE_LABEL = 'GPT Image 2.6 Flare (fal.ai)';
export const FLARE_PRICES_AS_OF = '2026-12-03';
export const FLARE_MAX_REFS = 16;

export const FLARE_QUALITIES = ['low', 'medium', 'high'] as const;
export type FlareQuality = (typeof FLARE_QUALITIES)[number];

const Size = z.strictObject({ width: z.number().int().min(256).max(3840), height: z.number().int().min(256).max(3840) });
export const FlareEditInputSchema = z.strictObject({
  prompt: z.string().min(1).max(32000),
  image_urls: z.array(z.string().min(1)).min(1).max(FLARE_MAX_REFS),
  markup_image_url: z.string().min(1).optional(),
  image_size: Size,
  quality: z.enum(FLARE_QUALITIES),
  num_images: z.literal(1),
  output_format: z.literal('png'),
  background: z.literal('opaque'),
});
export type FlareEditInput = z.infer<typeof FlareEditInputSchema>;

export interface FlareEditRequest {
  readonly prompt: string;
  readonly imageUrls: readonly string[];
  readonly markupUrl?: string | undefined;
  readonly width: number;
  readonly height: number;
  readonly quality: FlareQuality;
}

/** Build and validate the request body. Throws a ZodError on invalid input. */
export function buildFlareEdit(r: FlareEditRequest): FlareEditInput {
  return FlareEditInputSchema.parse({
    prompt: r.prompt,
    image_urls: [...r.imageUrls],
    ...(r.markupUrl ? { markup_image_url: r.markupUrl } : {}),
    image_size: { width: r.width, height: r.height },
    quality: r.quality,
    num_images: 1,
    output_format: 'png',
    background: 'opaque',
  });
}

/** fal's table: output cost of one still image by size and quality (USD). */
const OUTPUT_TABLE: readonly { w: number; h: number; low: number; medium: number; high: number }[] = [
  { w: 1024, h: 768, low: 0.01689, medium: 0.02979, high: 0.03612 },
  { w: 1024, h: 1024, low: 0.02469, medium: 0.04347, high: 0.05268 },
  { w: 1024, h: 1536, low: 0.01992, medium: 0.03396, high: 0.04116 },
  { w: 1536, h: 1536, low: 0.03516, medium: 0.06216, high: 0.07533 },
  { w: 1920, h: 1072, low: 0.01851, medium: 0.03138, high: 0.03945 },
  { w: 2560, h: 1440, low: 0.02583, medium: 0.04731, high: 0.05529 },
];
const REF_USD = 0.008;

/** Estimated dollars for one call: the nearest table size by pixel count, plus each reference (and the markup) as input. */
export function flareEditPriceUsd(o: { width: number; height: number; quality: FlareQuality; refs: number }): number {
  const px = o.width * o.height;
  const row = [...OUTPUT_TABLE].sort((a, b) => Math.abs(a.w * a.h - px) - Math.abs(b.w * b.h - px))[0] as (typeof OUTPUT_TABLE)[number];
  return Math.round((row[o.quality] + REF_USD * o.refs) * 10000) / 10000;
}

/**
 * A model the fal image service can draw with. One descriptor per edit endpoint: the service knows nothing else about a model, so another
 * can be added with an entry like this one (field names from fal's OpenAPI file for that endpoint, never guessed).
 */
export interface FalImageModel {
  readonly endpoint: string;
  readonly label: string;
  /** Most reference pictures in one request (the picture being edited counts). */
  readonly maxImages: number;
  build(r: { prompt: string; imageUrls: readonly string[]; markupUrl?: string | undefined; width: number; height: number; quality: FlareQuality }): Record<string, unknown>;
  priceUsd(o: { width: number; height: number; quality: FlareQuality; refs: number }): number;
}

export const FLARE_MODEL: FalImageModel = {
  endpoint: FLARE_EDIT_ID,
  label: FLARE_LABEL,
  maxImages: FLARE_MAX_REFS,
  build: (r) => buildFlareEdit({ prompt: r.prompt, imageUrls: r.imageUrls, markupUrl: r.markupUrl, width: r.width, height: r.height, quality: r.quality }),
  priceUsd: flareEditPriceUsd,
};
