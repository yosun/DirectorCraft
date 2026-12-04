/**
 * The fal.ai models behind the 3D-object routes: endpoint ids, input and output schemas, prices and input builders.
 * Pure data and checks: nothing here calls the network.
 *
 * Every route goes through fal's QUEUE (queue.fal.run) on purpose. The deployed site's Content-Security-Policy opens only queue.fal.run,
 * rest.fal.ai and *.fal.media, and `KEY_HOSTS` in credentials.ts leaves out fal.run, so the synchronous fal.run route is never used.
 *
 * Routes verified from fal's llms.txt pages on 2026-12-03. UNVERIFIED end to end: no live key was available.
 */
import { z } from 'zod';

export const OBJECT_ENDPOINTS = {
  /** Hunyuan 3D 3.1 Pro, text to 3D. */
  textMesh: 'fal-ai/hunyuan-3d/v3.1/pro/text-to-3d',
  /** SAM 3D Objects: a picture and the name of one object in it become a Gaussian splat (and usually a GLB). */
  sam3dObjects: 'fal-ai/sam-3/3d-objects',
  /** Idol (Sperid Labs): a picture of one object becomes a Gaussian splat in seconds. Read from fal's llms.txt on 2026-12-03. */
  idol: 'speridlabs/idol',
} as const;

/**
 * Splats Idol is asked for: fal's default, 262,144. Measured on this machine (2026-12-03) the stage's own splat drawing converts and
 * uploads that many in about 100 ms and re-sorts them in about 1.5 ms per camera turn; at Idol's maximum (1,048,576) it is about
 * 580 ms and 5.4 ms, with 52 MB of GPU memory per splat file. Fewer splats also download faster.
 */
export const IDOL_GAUSSIANS = 262_144;

/** Estimated dollars per call. face_count and enable_pbr cost $0.15 each on Hunyuan, so they are never sent. */
export const OBJECT_PRICE_USD = { textMesh: 0.375, sam3dObjects: 0.02, flux2Pro: 0.03, idol: 0.1 } as const;

/** Biggest picture the picture route accepts, in bytes. */
export const OBJECT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const OBJECT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** Hunyuan takes at most 1024 UTF-8 characters of prompt; counted in bytes, which is never looser. */
export const TEXT_PROMPT_MAX_BYTES = 1024;
/** SAM 3D's object name ("chair"). */
export const SAM_PROMPT_MAX = 120;

/** Added to the person's words so the picture suits a picture-to-3D model: one object, whole, plain background. */
export const PICTURE_PROMPT_SUFFIX = '. One single object, the whole object in view and centred, on a plain light grey background, soft even studio light, no other objects, no text.';

// ------------------------------------------------------------------ outputs

/** A file fal hosts. Only the address is required; the rest is read when it is there. */
export const FalFileSchema = z.looseObject({
  url: z.url(),
  content_type: z.string().nullish(),
  file_name: z.string().nullish(),
  file_size: z.number().nullish(),
});
export type FalFile = z.infer<typeof FalFileSchema>;

export const HunyuanOutputSchema = z.looseObject({
  model_glb: FalFileSchema,
  thumbnail: FalFileSchema.nullish(),
  model_urls: z.looseObject({}).nullish(),
  seed: z.number().nullish(),
});
export type HunyuanOutput = z.infer<typeof HunyuanOutputSchema>;

export const Sam3dOutputSchema = z.looseObject({
  gaussian_splat: FalFileSchema,
  model_glb: FalFileSchema.nullish(),
  /** Items carry nested number arrays (rotation, translation, scale, camera_pose) and can be `{}`: nothing inside is required. */
  metadata: z.array(z.looseObject({})),
  individual_splats: z.array(FalFileSchema).nullish(),
  individual_glbs: z.array(FalFileSchema).nullish(),
  artifacts_zip: FalFileSchema.nullish(),
});
export type Sam3dOutput = z.infer<typeof Sam3dOutputSchema>;

/**
 * Idol's answer. `model_mesh` is the splat (a 3DGS .ply, despite the name); `model_glb` is only a point-cloud preview of the splat
 * centres, so it is not offered as a mesh. `preprocessed_image` is the cut-out picture the model saw.
 */
export const IdolOutputSchema = z.looseObject({
  model_mesh: FalFileSchema,
  model_glb: FalFileSchema.nullish(),
  preprocessed_image: FalFileSchema.nullish(),
  num_gaussians: z.number().nullish(),
  seed: z.number().nullish(),
  timings: z.looseObject({}).nullish(),
});
export type IdolOutput = z.infer<typeof IdolOutputSchema>;

/** The mesh address of a SAM 3D answer: the whole-scene GLB, else the first single-object GLB, else none. */
export const sam3dMeshUrl = (o: Sam3dOutput): string | undefined => o.model_glb?.url ?? o.individual_glbs?.[0]?.url;

// ------------------------------------------------------------------ inputs

export const HunyuanInputSchema = z.strictObject({
  prompt: z
    .string()
    .min(1)
    .refine((s) => new TextEncoder().encode(s).length <= TEXT_PROMPT_MAX_BYTES, 'prompt too long'),
  generate_type: z.literal('Normal'),
});

export const Sam3dInputSchema = z.strictObject({
  image_url: z.string().min(1),
  prompt: z.string().min(1).max(SAM_PROMPT_MAX),
  export_textured_glb: z.literal(true),
});

export const IdolInputSchema = z.strictObject({
  image_url: z.string().min(1),
  image_type: z.enum(['synthetic', 'real']),
  num_gaussians: z.number().int().min(32_768).max(1_048_576),
});

export const hunyuanInput = (prompt: string): Record<string, unknown> => HunyuanInputSchema.parse({ prompt, generate_type: 'Normal' });
export const sam3dInput = (imageUrl: string, prompt: string): Record<string, unknown> => Sam3dInputSchema.parse({ image_url: imageUrl, prompt, export_textured_glb: true });

export const idolInput = (imageUrl: string, photo: boolean): Record<string, unknown> =>
  IdolInputSchema.parse({ image_url: imageUrl, image_type: photo ? 'real' : 'synthetic', num_gaussians: IDOL_GAUSSIANS });

/** `data:<type>;base64,...` for a picture, so no upload host is needed. */
export function toDataUri(bytes: Uint8Array, type: string): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(bin)}`;
}
