/**
 * The exact requests the 3D-object pipeline sends to AI3D, Meta Model API and OpenAI, as pure builders. Used by the browser service that
 * runs on the person's own keys (`ai3dObjects.ts`) and by the hosted service on the site's server, which holds the keys and builds every
 * provider request itself (`infra/lambda/gen`), so a page can never make the server send anything else.
 * No network, no clock, no randomness.
 */
// Self-contained on purpose (no workspace imports): the site's server bundles this file on its own.
/** Same shape as `ObjectChoice` in @directorcraft/shared. */
export interface SplatChoice {
  readonly id: string;
  readonly label: string;
  readonly estimateUsd: number;
  readonly typicalSeconds: number;
  readonly note: string;
}
export interface CheckReading {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly fix?: string | undefined;
}

export const AI3D_MODELS = { draw: 'sana-sprint', klein: 'flux-3-klein-edit', idol: 'idol', triposplat: 'triposplat' } as const;
export const META_MODELS = { check: 'muse-ember-1.0', image: 'muse-image-1.0' } as const;
export const OPENAI_IMAGE_MODEL = 'gpt-image-2.6-flare';

/**
 * Estimated dollars, read 2026-12-03 from AI3D's /v2/billing/prices and the providers' pages. Sana Sprint reserves 2 megapixels at
 * $0.0025; FLUX.3 Klein edit reserves 2 at $0.009; Idol is $0.01 through Muna ("Real photo") and $0.10 otherwise; TripoSplat reserves
 * 30 Tripo credits at $0.01. Muse Ember and GPT Image are billed by tokens; the figures for them are rough estimates.
 */
export const AI3D_PRICE_USD = { draw: 0.005, check: 0.005, klein: 0.018, muse: 0.01, gpt: 0.02, idolFast: 0.01, idolRender: 0.1, triposplat: 0.3 } as const;

export const SPLAT_CHOICES: readonly SplatChoice[] = [
  { id: 'idol-fast', label: 'Idol, fast', estimateUsd: AI3D_PRICE_USD.idolFast, typicalSeconds: 15, note: 'About 15 seconds. Works for photos and for drawn pictures.' },
  { id: 'idol-render', label: 'Idol, render mode', estimateUsd: AI3D_PRICE_USD.idolRender, typicalSeconds: 90, note: 'Tighter framing made for renders and drawn pictures; slower.' },
  { id: 'triposplat', label: 'TripoSplat', estimateUsd: AI3D_PRICE_USD.triposplat, typicalSeconds: 60, note: "Tripo's picture-to-splat model." },
];
export type SplatChoiceId = 'idol-fast' | 'idol-render' | 'triposplat';
export type FixerId = 'klein' | 'muse' | 'gpt';
export const FIXER_PRICE: Readonly<Record<FixerId, number>> = { klein: AI3D_PRICE_USD.klein, muse: AI3D_PRICE_USD.muse, gpt: AI3D_PRICE_USD.gpt };
export const SPLAT_PRICE: Readonly<Record<SplatChoiceId, number>> = { 'idol-fast': AI3D_PRICE_USD.idolFast, 'idol-render': AI3D_PRICE_USD.idolRender, triposplat: AI3D_PRICE_USD.triposplat };

/** Added to the person's words so the picture suits a picture-to-3D model: one object, whole, plain background. */
export const DRAW_SUFFIX = '. One single object, the whole object in view and centred, on a plain light grey background, soft even studio light, no other objects, no text.';
export const PROMPT_MAX = 1000;
export const INSTRUCTION_MAX = 1000;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** Plain words when a description is unusable, else the cleaned text. */
export function cleanPrompt(raw: unknown, max = PROMPT_MAX): string | { problem: string } {
  if (typeof raw !== 'string') return { problem: 'Describe the object first.' };
  // eslint-disable-next-line no-control-regex -- control characters are dropped, line breaks become spaces
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return { problem: 'Describe the object first.' };
  if (s.length > max) return { problem: `Use a shorter description (under ${max.toLocaleString('en-US')} characters).` };
  return s;
}

export const drawJobBody = (prompt: string) => ({ model: AI3D_MODELS.draw, input: { prompt: `${prompt}${DRAW_SUFFIX}`, image_size: 'square_hd', output_format: 'png' } });

export const fixPrompt = (what: string, instruction: string) =>
  `${instruction.trim() || 'Make this a clean input for 3D reconstruction.'} Keep it the same ${what}. One single object, the whole object in view and centred with a margin on every side, on a plain light grey background, soft even studio light, no other objects, no text.`;

export const kleinJobBody = (imageUrl: string, what: string, instruction: string) => ({
  model: AI3D_MODELS.klein,
  image_url: imageUrl,
  input: { prompt: fixPrompt(what, instruction), image_size: 'square_hd', output_format: 'png', enable_prompt_expansion: false },
});

export function splatJobBody(choice: SplatChoiceId, imageUrl: string) {
  return choice === 'triposplat'
    ? { model: AI3D_MODELS.triposplat, image_url: imageUrl, input: { output_format: 'ply' } }
    : { model: AI3D_MODELS.idol, image_url: imageUrl, input: { mode: choice === 'idol-fast' ? 'Real photo' : 'Synthetic' } };
}

export const checkPrompt = (what: string) =>
  `You check pictures before a single-image-to-3D model turns them into a 3D Gaussian splat. The person asked for: "${what}".
A good picture shows exactly one whole object matching that description, fully in frame with a margin on every side (nothing cut off), centred, on a plain uncluttered background, evenly lit, with no text, watermark, frame, extra objects or people, and with a clear three-quarter or front view.
Reply with JSON only, no other text: {"ok": true|false, "problems": ["short plain sentence", ...], "fix": "one instruction for an image editor that would fix every problem, or an empty string"}. Use an empty problems list when ok is true.`;

export const checkBody = (dataUri: string, what: string) => ({
  model: META_MODELS.check,
  messages: [{ role: 'user', content: [{ type: 'text', text: checkPrompt(what.slice(0, 600)) }, { type: 'image_url', image_url: { url: dataUri } }] }],
});

export const museFixBody = (dataUri: string, what: string, instruction: string) => ({
  model: META_MODELS.image,
  prompt: fixPrompt(what.slice(0, 600), instruction.slice(0, INSTRUCTION_MAX)),
  images: [{ image_url: dataUri }],
  n: 1,
  output_format: 'png',
  size: '1024x1024',
});

/** The fields of OpenAI's multipart images/edits request, besides the picture itself (`image`). */
export const gptFixFields = (what: string, instruction: string): Record<string, string> => ({
  model: OPENAI_IMAGE_MODEL,
  prompt: fixPrompt(what.slice(0, 600), instruction.slice(0, INSTRUCTION_MAX)),
  size: '1024x1024',
  quality: 'low',
});

/** Read a checker's reply: JSON, perhaps inside a code fence or after some words. Anything unreadable is "not sure", never "ok". */
export function parseCheck(text: string): CheckReading {
  const m = /\{[\s\S]*\}/.exec(text);
  try {
    const j = JSON.parse(m ? m[0] : text) as { ok?: unknown; problems?: unknown; fix?: unknown };
    const problems = Array.isArray(j.problems) ? j.problems.map((p) => String(p).trim()).filter(Boolean).slice(0, 6) : [];
    const fix = typeof j.fix === 'string' && j.fix.trim() ? j.fix.trim().slice(0, 600) : undefined;
    return { ok: j.ok === true && problems.length === 0, problems, ...(fix ? { fix } : {}) };
  } catch {
    return { ok: false, problems: ['The checker gave an answer that could not be read. Look at the picture yourself.'] };
  }
}

/** Plain words for an AI3D answer that is not a success. */
export function ai3dWords(status: number, detail: string, what: string): string {
  const d = detail.toLowerCase();
  if (status === 401) return 'AI3D did not accept the key. It may be wrong or revoked.';
  if (status === 402 || /credit|insufficient|balance/.test(d)) return 'The AI3D account has no credit left. Add credit on api.ai3d.dev and try again.';
  if (status === 403) return `AI3D refused this key for ${what}. The key needs write permission and must allow this model.`;
  if (status === 429) return 'AI3D is busy or the request limit was reached. Wait a moment and try again.';
  if (status === 503 && /pricing/.test(d)) return `AI3D cannot price ${what} right now, so it did not start. Try again shortly, or pick another model.`;
  if (status === 422 || status === 400) return `AI3D could not use this request for ${what}.`;
  if (status >= 500) return `AI3D had a problem on its side with ${what}. Try again shortly.`;
  return `AI3D answered ${status} for ${what}.`;
}

/** Which artifact of a finished AI3D job is the picture, and which the splat. */
export interface Ai3dArtifact {
  readonly name?: string;
  readonly role?: string;
  readonly content_type?: string;
  readonly download_url?: string;
}
export const isImageArtifact = (a: Ai3dArtifact) => a.role === 'image' || /^image\//.test(a.content_type ?? '') || /\.(png|jpe?g|webp)$/i.test(a.name ?? '');
export const isSplatArtifact = (a: Ai3dArtifact) => a.role === 'splat' || /\.(ply|splat)$/i.test(a.name ?? '');
export function imageTypeOf(bytes: Uint8Array, contentType = ''): ImageType {
  if (bytes[0] === 0x89) return 'image/png';
  if (bytes[0] === 0xff) return 'image/jpeg';
  if (/webp/.test(contentType) || bytes[8] === 0x57) return 'image/webp';
  return 'image/png';
}
