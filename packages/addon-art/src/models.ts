/**
 * Typed per-model input builders from the verified brief (.crew/rts/art-models.md section 2, 7).
 * Field names are the exact names from fal's OpenAPI files read on 2026-11-29. Every input is validated with a strict
 * Zod schema before it can be sent, and every output with a loose one (fal adds fields).
 *
 * UNVERIFIED (no live key): that any authenticated call to these endpoints succeeds, whether data URIs are accepted in
 * `image_urls` (see `referenceMode`, configurable), reference caps for Nano Banana, seed determinism, pixel-art quality.
 */
import { z } from 'zod';
import type { Rgb } from './types';

export const PRICES_AS_OF = '2026-11-29';
export const PRICE_LABEL = `estimate from fal prices read ${PRICES_AS_OF}; real prices can differ`;

export type StepRole = 'anchor' | 'base' | 'direction' | 'strip' | 'building' | 'stage' | 'icon' | 'portrait' | 'terrain' | 'node' | 'freeform';
export type ModelKind = 't2i' | 'edit' | 'bg-remove';
export type ReferenceMode = 'upload' | 'data-uri';

export interface GenRequest {
  readonly prompt: string;
  readonly negativePrompt?: string | undefined;
  /** Reference images as URLs (or data URIs when the model is configured for that). Order matters: image 1 first. */
  readonly refs: readonly string[];
  readonly seed?: number | undefined;
  /** Aspect ratio such as `1:1`; mapped per model. */
  readonly aspect?: string | undefined;
  readonly resolution?: '0.5K' | '1K' | '2K' | '4K' | undefined;
  /** Palette hint for models that take one (Recraft). */
  readonly palette?: readonly Rgb[] | undefined;
  /** Camera-angle models only. UNVERIFIED mapping from facing to angle. */
  readonly horizontalAngle?: number | undefined;
}

export interface PriceContext {
  readonly refCount: number;
  /** Output megapixels, about 1 for our requests. */
  readonly outputMp: number;
  readonly resolution?: GenRequest['resolution'];
}

export interface ModelSpec {
  readonly id: string;
  readonly label: string;
  readonly kind: ModelKind;
  /** Maximum reference images (0 for text-to-image). */
  readonly refCap: number;
  readonly supportsSeed: boolean;
  /** True when the schema has a real `negative_prompt` field; otherwise exclusions are folded into the prompt. */
  readonly supportsNegative: boolean;
  /** Hard prompt cap from the schema, when there is one. */
  readonly promptMax?: number;
  /** Aspect ratios the schema accepts (null: not aspect based). */
  readonly aspects: readonly string[] | null;
  /** Default way to hand reference images to the model. Data URIs are UNVERIFIED for every model, so the default is upload. */
  readonly referenceMode: ReferenceMode;
  /** Estimated dollars for one call. */
  price(ctx: PriceContext): number;
  readonly priceBasis: string;
  readonly inputSchema: z.ZodType;
  /** Build and validate the request body. Throws a ZodError on invalid input. */
  build(req: GenRequest): Record<string, unknown>;
}

// ------------------------------------------------------------------ outputs

const ImageFile = z.looseObject({ url: z.url(), content_type: z.string().optional(), file_name: z.string().optional(), width: z.number().optional(), height: z.number().optional() });
/** `images: [...]` (edit and text-to-image models) or `image: {...}` (background removal). */
export const FalImagesOutputSchema = z
  .looseObject({ images: z.array(ImageFile).min(1).optional(), image: ImageFile.optional(), seed: z.number().optional() })
  .refine((o) => o.images !== undefined || o.image !== undefined, 'no image in the output');
export type FalImagesOutput = z.infer<typeof FalImagesOutputSchema>;
export function imageUrlsOf(out: FalImagesOutput): string[] {
  return out.images ? out.images.map((i) => i.url) : out.image ? [out.image.url] : [];
}
export const seedOf = (out: FalImagesOutput): number | undefined => out.seed;

// ------------------------------------------------------------------ shared helpers

const NB_ASPECTS = ['auto', '21:9', '16:9', '3:2', '4:3', '5:4', '1:1', '4:5', '3:4', '2:3', '9:16'] as const;
const NB2_ASPECTS = [...NB_ASPECTS, '4:1', '1:4', '8:1', '1:8'] as const;
const KONTEXT_ASPECTS = ['21:9', '16:9', '4:3', '3:2', '1:1', '2:3', '3:4', '9:16', '9:21'] as const;
const IMAGE_SIZES = ['square_hd', 'square', 'portrait_4_3', 'portrait_16_9', 'landscape_4_3', 'landscape_16_9'] as const;
const RESOLUTIONS = ['0.5K', '1K', '2K', '4K'] as const;
const RES_MULT: Record<string, number> = { '0.5K': 0.75, '1K': 1, '2K': 1.5, '4K': 2 };

export function aspectOf(supported: readonly string[], want: string | undefined): string {
  return want && supported.includes(want) ? want : '1:1';
}
/** Map an aspect ratio onto fal's `image_size` enum names. */
export function imageSizeOf(aspect: string | undefined): (typeof IMAGE_SIZES)[number] {
  const [w, h] = (aspect ?? '1:1').split(':').map(Number);
  if (!w || !h) return 'square_hd';
  const r = w / h;
  if (r > 1.6) return 'landscape_16_9';
  if (r > 1.05) return 'landscape_4_3';
  if (r < 0.6) return 'portrait_16_9';
  if (r < 0.95) return 'portrait_4_3';
  return 'square_hd';
}

const PROMPT = (max: number) => z.string().min(3).max(max);
const SEED = z.number().int().min(0).max(0xffffffff).optional();
const URLS = (max: number) => z.array(z.string().min(1)).min(1).max(max);
const dropUndef = <T extends Record<string, unknown>>(o: T): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const rgbObj = (c: Rgb) => ({ r: c[0], g: c[1], b: c[2] });
const mp = (c: PriceContext): number => Math.max(1, Math.ceil(c.outputMp));

type Def = Omit<ModelSpec, 'inputSchema' | 'build'> & { schema: z.ZodType; make(req: GenRequest): Record<string, unknown> };
function define(d: Def): ModelSpec {
  const { schema, make, ...rest } = d;
  return {
    ...rest,
    inputSchema: schema,
    build(req) {
      if (d.kind === 'edit' && req.refs.length === 0) throw new Error(`${d.id} needs at least one reference image`);
      if (req.refs.length > d.refCap) throw new Error(`${d.id} takes at most ${d.refCap} reference images`);
      return schema.parse(dropUndef(make(req))) as Record<string, unknown>;
    },
  };
}

// ------------------------------------------------------------------ models

const nanoT2i = (id: string, label: string, usd: number, aspects: readonly string[], withResolution: boolean): ModelSpec =>
  define({
    id,
    label,
    kind: 't2i',
    refCap: 0,
    supportsSeed: true,
    supportsNegative: false,
    promptMax: 50000,
    aspects,
    referenceMode: 'upload',
    price: (c) => usd * (withResolution ? (RES_MULT[c.resolution ?? '1K'] ?? 1) : 1),
    priceBasis: `$${usd} per image at 1K`,
    schema: z.strictObject({
      prompt: PROMPT(50000),
      num_images: z.literal(1),
      aspect_ratio: z.enum(aspects as [string, ...string[]]),
      output_format: z.literal('png'),
      seed: SEED,
      resolution: z.enum(RESOLUTIONS).optional(),
    }),
    make: (r) => ({ prompt: r.prompt, num_images: 1, aspect_ratio: aspectOf(aspects, r.aspect), output_format: 'png', seed: r.seed, resolution: withResolution ? r.resolution : undefined }),
  });

const nanoEdit = (id: string, label: string, usd: number, aspects: readonly string[], withResolution: boolean): ModelSpec =>
  define({
    id,
    label,
    kind: 'edit',
    refCap: 14, // fal's article says 14 for NB2 and Pro (SECONDARY); the schema has no cap. UNVERIFIED for v1, so the pipeline sends at most 3.
    supportsSeed: true,
    supportsNegative: false,
    promptMax: 50000,
    aspects,
    referenceMode: 'upload',
    price: (c) => usd * (withResolution ? (RES_MULT[c.resolution ?? '1K'] ?? 1) : 1),
    priceBasis: `$${usd} per image at 1K`,
    schema: z.strictObject({
      prompt: PROMPT(50000),
      image_urls: URLS(14),
      num_images: z.literal(1),
      aspect_ratio: z.enum(aspects as [string, ...string[]]),
      output_format: z.literal('png'),
      seed: SEED,
      resolution: z.enum(RESOLUTIONS).optional(),
    }),
    make: (r) => ({
      prompt: r.prompt,
      image_urls: [...r.refs],
      num_images: 1,
      aspect_ratio: aspectOf(aspects, r.aspect),
      output_format: 'png',
      seed: r.seed,
      resolution: withResolution ? r.resolution : undefined,
    }),
  });

const MODEL_LIST: readonly ModelSpec[] = [
  nanoT2i('fal-ai/nano-banana-pro', 'Nano Banana Pro (text to image)', 0.15, NB2_ASPECTS, true),
  nanoT2i('fal-ai/nano-banana-2', 'Nano Banana 2 (text to image)', 0.08, NB2_ASPECTS, true),
  nanoEdit('fal-ai/nano-banana-pro/edit', 'Nano Banana Pro (edit)', 0.15, NB2_ASPECTS, true),
  nanoEdit('fal-ai/nano-banana-2/edit', 'Nano Banana 2 (edit)', 0.08, NB2_ASPECTS, true),
  nanoEdit('fal-ai/nano-banana/edit', 'Nano Banana (edit)', 0.0398, NB_ASPECTS, false),

  define({
    id: 'fal-ai/flux-2-pro',
    label: 'FLUX.2 pro (text to image)',
    kind: 't2i',
    refCap: 0,
    supportsSeed: true,
    supportsNegative: false,
    aspects: null,
    referenceMode: 'upload',
    price: () => 0.03,
    priceBasis: '$0.03 for the first output megapixel',
    schema: z.strictObject({ prompt: PROMPT(20000), image_size: z.enum(IMAGE_SIZES), seed: SEED, output_format: z.literal('png') }),
    make: (r) => ({ prompt: r.prompt, image_size: imageSizeOf(r.aspect), seed: r.seed, output_format: 'png' }),
  }),
  define({
    id: 'fal-ai/flux-2-pro/edit',
    label: 'FLUX.2 pro (edit)',
    kind: 'edit',
    refCap: 9,
    supportsSeed: true,
    supportsNegative: false,
    aspects: null,
    referenceMode: 'upload',
    price: (c) => 0.03 + 0.015 * (c.refCount + (mp(c) - 1)),
    priceBasis: '$0.03 for the first output megapixel + $0.015 per extra input or output megapixel',
    schema: z.strictObject({ prompt: PROMPT(20000), image_urls: URLS(9), image_size: z.enum(IMAGE_SIZES), seed: SEED, output_format: z.literal('png') }),
    make: (r) => ({ prompt: r.prompt, image_urls: [...r.refs], image_size: imageSizeOf(r.aspect), seed: r.seed, output_format: 'png' }),
  }),
  define({
    id: 'fal-ai/flux-2/klein/9b/edit',
    label: 'FLUX.2 klein 9B (edit, budget)',
    kind: 'edit',
    refCap: 4,
    supportsSeed: true,
    supportsNegative: false,
    aspects: null,
    referenceMode: 'upload',
    price: (c) => 0.011 * (c.refCount + mp(c)),
    priceBasis: '$0.011 per megapixel in and out',
    schema: z.strictObject({ prompt: PROMPT(20000), image_urls: URLS(4), image_size: z.enum(IMAGE_SIZES), num_inference_steps: z.literal(4), seed: SEED }),
    make: (r) => ({ prompt: r.prompt, image_urls: [...r.refs], image_size: imageSizeOf(r.aspect), num_inference_steps: 4, seed: r.seed }),
  }),
  define({
    id: 'fal-ai/flux-pro/kontext',
    label: 'FLUX Kontext pro (edit, one reference)',
    kind: 'edit',
    refCap: 1,
    supportsSeed: true,
    supportsNegative: false,
    aspects: KONTEXT_ASPECTS,
    referenceMode: 'upload',
    price: () => 0.04,
    priceBasis: '$0.04 per image',
    schema: z.strictObject({
      prompt: PROMPT(20000),
      image_url: z.string().min(1),
      seed: SEED,
      guidance_scale: z.number().min(1).max(20),
      aspect_ratio: z.enum(KONTEXT_ASPECTS),
      output_format: z.literal('png'),
      num_images: z.literal(1),
    }),
    make: (r) => ({ prompt: r.prompt, image_url: r.refs[0], seed: r.seed, guidance_scale: 3.5, aspect_ratio: aspectOf(KONTEXT_ASPECTS, r.aspect), output_format: 'png', num_images: 1 }),
  }),
  define({
    id: 'fal-ai/qwen-image-edit-2511',
    label: 'Qwen Image Edit 2511 (edit, negative prompt)',
    kind: 'edit',
    refCap: 4,
    supportsSeed: true,
    supportsNegative: true,
    aspects: null,
    referenceMode: 'upload',
    price: (c) => 0.03 * mp(c),
    priceBasis: '$0.03 per megapixel',
    schema: z.strictObject({ prompt: PROMPT(20000), image_urls: URLS(4), negative_prompt: z.string().max(4000).optional(), guidance_scale: z.number().min(1).max(20), seed: SEED, image_size: z.enum(IMAGE_SIZES) }),
    make: (r) => ({ prompt: r.prompt, image_urls: [...r.refs], negative_prompt: r.negativePrompt, guidance_scale: 4.5, seed: r.seed, image_size: imageSizeOf(r.aspect) }),
  }),
  define({
    id: 'fal-ai/flux-2-lora-gallery/multiple-angles',
    label: 'FLUX.2 multiple angles (facing variants, UNVERIFIED quality)',
    kind: 'edit',
    refCap: 1,
    supportsSeed: true,
    supportsNegative: false,
    aspects: null,
    referenceMode: 'upload',
    price: (c) => 0.021 * mp(c),
    priceBasis: '$0.021 per processed megapixel',
    schema: z.strictObject({ image_urls: URLS(1), horizontal_angle: z.number().min(0).max(360), vertical_angle: z.number().min(0).max(60), zoom: z.number().min(0).max(10), seed: SEED }),
    make: (r) => ({ image_urls: [...r.refs], horizontal_angle: r.horizontalAngle ?? 0, vertical_angle: 30, zoom: 5, seed: r.seed }),
  }),
  define({
    id: 'fal-ai/recraft/v3/text-to-image',
    label: 'Recraft v3 pixel art (text to image, icons and terrain)',
    kind: 't2i',
    refCap: 0,
    supportsSeed: false,
    supportsNegative: false,
    promptMax: 1000,
    aspects: null,
    referenceMode: 'upload',
    price: () => 0.04,
    priceBasis: '$0.04 per image',
    schema: z.strictObject({
      prompt: PROMPT(1000),
      style: z.literal('digital_illustration/pixel_art'),
      image_size: z.enum(IMAGE_SIZES),
      colors: z.array(z.strictObject({ r: z.number().int().min(0).max(255), g: z.number().int().min(0).max(255), b: z.number().int().min(0).max(255) })).max(16).optional(),
    }),
    make: (r) => ({ prompt: r.prompt, style: 'digital_illustration/pixel_art', image_size: imageSizeOf(r.aspect), colors: r.palette?.slice(0, 16).map(rgbObj) }),
  }),
  define({
    id: 'fal-ai/birefnet/v2',
    label: 'BiRefNet v2 (background removal fallback)',
    kind: 'bg-remove',
    refCap: 1,
    supportsSeed: false,
    supportsNegative: false,
    aspects: null,
    referenceMode: 'upload',
    price: () => 0.003, // UNVERIFIED: fal's sources disagree ($0 per second vs $0.0008 per second); brief assumes 0.003
    priceBasis: 'under a cent; exact price unverified',
    schema: z.strictObject({ image_url: z.string().min(1), model: z.literal('General Use (Light)'), operating_resolution: z.literal('1024x1024'), refine_foreground: z.literal(true), output_format: z.literal('png') }),
    make: (r) => ({ image_url: r.refs[0], model: 'General Use (Light)', operating_resolution: '1024x1024', refine_foreground: true, output_format: 'png' }),
  }),
  define({
    id: 'fal-ai/bria/background/remove',
    label: 'Bria RMBG 2.0 (background removal, licensed training data)',
    kind: 'bg-remove',
    refCap: 1,
    supportsSeed: false,
    supportsNegative: false,
    aspects: null,
    referenceMode: 'upload',
    price: () => 0.018,
    priceBasis: '$0.018 per image',
    schema: z.strictObject({ image_url: z.string().min(1) }),
    make: (r) => ({ image_url: r.refs[0] }),
  }),
];

export const MODELS: Readonly<Record<string, ModelSpec>> = Object.fromEntries(MODEL_LIST.map((m) => [m.id, m]));
export function getModel(id: string): ModelSpec {
  const m = MODELS[id];
  if (!m) throw new Error(`Unknown model ${id}`);
  return m;
}
export const modelsOfKind = (kind: ModelKind): ModelSpec[] => MODEL_LIST.filter((m) => m.kind === kind);

/** Brief section 7: primary and fallback per step role. Fallbacks are tried once, in order, after the primary's attempts. */
export const DEFAULT_MODEL_PLAN: Readonly<Record<StepRole, { readonly primary: string; readonly fallbacks: readonly string[] }>> = {
  anchor: { primary: 'fal-ai/nano-banana-pro', fallbacks: ['fal-ai/nano-banana-2', 'fal-ai/flux-2-pro'] },
  base: { primary: 'fal-ai/nano-banana-2/edit', fallbacks: ['fal-ai/flux-2-pro/edit', 'fal-ai/flux-2/klein/9b/edit'] },
  direction: { primary: 'fal-ai/nano-banana/edit', fallbacks: ['fal-ai/flux-pro/kontext'] },
  strip: { primary: 'fal-ai/nano-banana/edit', fallbacks: ['fal-ai/nano-banana-2/edit', 'fal-ai/flux-2/klein/9b/edit'] },
  building: { primary: 'fal-ai/nano-banana-2/edit', fallbacks: ['fal-ai/flux-2-pro/edit', 'fal-ai/flux-pro/kontext'] },
  stage: { primary: 'fal-ai/nano-banana-2/edit', fallbacks: ['fal-ai/flux-2-pro/edit', 'fal-ai/flux-pro/kontext'] },
  icon: { primary: 'fal-ai/recraft/v3/text-to-image', fallbacks: ['fal-ai/nano-banana/edit'] },
  portrait: { primary: 'fal-ai/nano-banana-2/edit', fallbacks: ['fal-ai/nano-banana-pro/edit', 'fal-ai/flux-2-pro/edit'] },
  terrain: { primary: 'fal-ai/flux-2-pro', fallbacks: ['fal-ai/recraft/v3/text-to-image'] },
  node: { primary: 'fal-ai/nano-banana-2/edit', fallbacks: ['fal-ai/flux-2-pro/edit'] },
  freeform: { primary: 'fal-ai/nano-banana-2/edit', fallbacks: ['fal-ai/flux-2-pro/edit'] },
};
export const DEFAULT_BG_REMOVAL = { primary: 'fal-ai/birefnet/v2', fallbacks: ['fal-ai/bria/background/remove'] } as const;

/** Allowed-models list to paste into the fal key dialog (brief section 7). Wildcard support in that dialog is UNVERIFIED. */
export const ALLOWED_MODEL_IDS: readonly string[] = [...new Set([...Object.values(DEFAULT_MODEL_PLAN).flatMap((p) => [p.primary, ...p.fallbacks]), DEFAULT_BG_REMOVAL.primary, ...DEFAULT_BG_REMOVAL.fallbacks])].sort();

/** Text-to-image stand-in for an edit model, used when there is no reference image (freeform without an anchor). */
export function textOnlyModelFor(editId: string): string {
  const m: Record<string, string> = {
    'fal-ai/nano-banana-pro/edit': 'fal-ai/nano-banana-pro',
    'fal-ai/nano-banana-2/edit': 'fal-ai/nano-banana-2',
    'fal-ai/nano-banana/edit': 'fal-ai/nano-banana-2',
  };
  return m[editId] ?? 'fal-ai/flux-2-pro';
}

/** Facing to `horizontal_angle` for the multiple-angles model. UNVERIFIED mapping (fal: 0 front, 90 right, 180 back). */
export const FACING_ANGLE: Readonly<Record<string, number>> = { s: 0, se: 45, e: 90, ne: 135, n: 180 };
