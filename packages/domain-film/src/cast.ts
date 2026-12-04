/**
 * Cast looks and poses (pure, headless). A look is authored shot state: it is set through the `set-look` command, journaled, undoable,
 * and read by the stage, the director camera and the Character Caster widget. Every field has a default, so a journal written before
 * looks existed replays unchanged (R-o): a performer with no look entry is drawn with `defaultLook`.
 */
import { appearanceFor } from './shot';

/** Parts of the bundled body that take a colour (material names in woman-casual.glb). */
export const LOOK_PARTS = ['skin', 'hair', 'shirt', 'pants', 'shoes'] as const;
export type LookPart = (typeof LOOK_PARTS)[number];
export const PART_LABEL: Readonly<Record<LookPart, string>> = { skin: 'Skin', hair: 'Hair colour', shirt: 'Top', pants: 'Trousers', shoes: 'Shoes' };

export const HAIR_STYLES = ['modeled', 'cropped', 'shaved', 'bun', 'ponytail', 'afro', 'long'] as const;
export type HairStyle = (typeof HAIR_STYLES)[number];
export const HAIR_STYLE_LABEL: Readonly<Record<HairStyle, string>> = {
  modeled: 'Shoulder length',
  cropped: 'Cropped',
  shaved: 'Shaved',
  bun: 'Bun',
  ponytail: 'Ponytail',
  afro: 'Afro',
  long: 'Long',
};

export const HEADWEAR = ['none', 'cap', 'beanie', 'tophat'] as const;
export type Headwear = (typeof HEADWEAR)[number];
export const HEADWEAR_LABEL: Readonly<Record<Headwear, string>> = { none: 'No hat', cap: 'Cap', beanie: 'Beanie', tophat: 'Top hat' };

/**
 * Held poses. Each maps to a clip of the bundled body and the point in it that is held (a fraction of the clip). `idle` keeps the idle
 * loop. A pose is held while the performer stands still; walking always uses the walk cycle. Fractions were picked by eye.
 */
export const POSES = ['idle', 'standing', 'sitting', 'clapping', 'punch', 'sword', 'jump', 'fallen'] as const;
export type Pose = (typeof POSES)[number];
export const POSE_LABEL: Readonly<Record<Pose, string>> = {
  idle: 'Idle',
  standing: 'Stand tall',
  sitting: 'Sit',
  clapping: 'Clap',
  punch: 'Punch',
  sword: 'Sword slash',
  jump: 'Jump',
  fallen: 'Fallen',
};
/** Words for a pose in an image prompt. */
export const POSE_WORDS: Readonly<Record<Pose, string>> = {
  idle: 'standing relaxed',
  standing: 'standing upright, arms at the sides',
  sitting: 'sitting down',
  clapping: 'clapping hands',
  punch: 'throwing a punch',
  sword: 'swinging a sword',
  jump: 'jumping in the air',
  fallen: 'lying fallen on the floor',
};
export const POSE_CLIP: Readonly<Record<Exclude<Pose, 'idle'>, { suffix: string; at: number }>> = {
  standing: { suffix: 'Female_Standing', at: 0.5 },
  sitting: { suffix: 'Female_Sitting', at: 0.5 },
  clapping: { suffix: 'Female_Clapping', at: 0.3 },
  punch: { suffix: 'Female_Punch', at: 0.35 },
  sword: { suffix: 'Female_SwordSlash', at: 0.45 },
  jump: { suffix: 'Female_Jump', at: 0.45 },
  fallen: { suffix: 'Female_Death', at: 0.98 },
};

export const MAX_NOTES = 200;

/** A hex colour as the look commands take it, and the words that say so. */
export const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;
export const HEX_HINT = 'Use a colour like #a1b2c3.';
/** The top colour when a performer has none recorded (an entity without a colour prop). */
export const FALLBACK_SHIRT = '#9aa0a6';
/** Fixed colours of things drawn into a picture or onto a figure, not UI styling: numbered boxes sent to the image model, the fitting-room backdrop and lights, a top hat, glasses. */
export const MARKUP_COLOURS = ['#ff3b30', '#0a84ff', '#30d158', '#ffd60a', '#bf5af2', '#64d2ff', '#ff9f0a', '#ff375f'] as const;
export const MARKUP_INK = '#000000';
export const FITTING_BACKDROP = '#d6d6d6';
export const FITTING_SKY = '#ffffff';
export const FITTING_GROUND = '#8a8a8a';
export const TOPHAT_COLOUR = '#1b1b1f';
export const GLASSES_COLOUR = '#141414';

export interface Look {
  readonly skin: string;
  readonly hair: string;
  readonly shirt: string;
  readonly pants: string;
  readonly shoes: string;
  readonly hairStyle: HairStyle;
  readonly headwear: Headwear;
  readonly glasses: boolean;
  readonly pose: Pose;
  /** Wardrobe and character notes for the image prompt ("long trench coat, nervous"). The 3D body shows colours only. */
  readonly notes: string;
}
export type LookPatch = Partial<Look>;

export const DEFAULT_PANTS = '#3b4252';
export const DEFAULT_SHOES = '#2b2b2b';

/** Swatches offered for clothes. Skin and hair use SKIN_TONES and HAIR_COLORS from the shot model. */
export const CLOTH_COLORS = ['#d9534f', '#4f8fd9', '#5fb85f', '#d9b64f', '#c678dd', '#56b6c2', '#e5a050', '#f2f2f2', '#9aa0a6', '#3b4252', '#1f1f1f', '#7a4b2a'] as const;

/** The look a performer has before anyone set one: today's fixed cast look, the entity colour as the top. */
export function defaultLook(id: string, color: string): Look {
  const a = appearanceFor(id, color);
  return { skin: a.skin, hair: a.hair, shirt: color, pants: DEFAULT_PANTS, shoes: DEFAULT_SHOES, hairStyle: 'modeled', headwear: 'none', glasses: false, pose: 'idle', notes: '' };
}

/** The authored look (defaults for every field the entry lacks, so older or partial entries still read). */
export function lookOf(looks: Readonly<Record<string, LookPatch>> | undefined, id: string, color: string): Look {
  const set = looks && Object.hasOwn(looks, id) ? looks[id] : undefined;
  return { ...defaultLook(id, color), ...(set ?? {}) };
}

const HEX = HEX_PATTERN;
/** Plain-words problem with a look patch, or null. */
export function lookProblem(p: LookPatch): string | null {
  for (const k of LOOK_PARTS) {
    const v = p[k];
    if (v !== undefined && !HEX.test(v)) return `${PART_LABEL[k]} must be a colour. ${HEX_HINT}`;
  }
  if (p.notes !== undefined && p.notes.length > MAX_NOTES) return `Notes can be at most ${MAX_NOTES} characters.`;
  return null;
}

/** Colours are stored lower case so equal looks compare equal whatever the colour picker returned. */
export function normaliseLook(p: LookPatch): LookPatch {
  const out: Record<string, unknown> = { ...p };
  for (const k of LOOK_PARTS) if (typeof out[k] === 'string') out[k] = (out[k] as string).toLowerCase();
  if (typeof out['notes'] === 'string') out['notes'] = (out['notes'] as string).trim();
  return out as LookPatch;
}

/** True when applying `patch` would change nothing for this performer. */
export function lookUnchanged(current: Look, patch: LookPatch): boolean {
  return (Object.keys(patch) as (keyof Look)[]).every((k) => patch[k] === undefined || patch[k] === current[k]);
}

/** A stable fingerprint of a look, used to tell whether a character design still matches the performer it was drawn for. */
export function lookFingerprint(l: Look): string {
  return [l.skin, l.hair, l.shirt, l.pants, l.shoes, l.hairStyle, l.headwear, l.glasses ? 'g' : '-', l.notes].join('|');
}

// ------------------------------------------------------------------ words for image prompts

const NAMED: readonly [string, number, number, number][] = [
  ['black', 20, 20, 20], ['charcoal', 55, 58, 64], ['dark grey', 80, 84, 92], ['grey', 154, 160, 166], ['light grey', 200, 200, 200], ['white', 242, 242, 242],
  ['red', 217, 83, 79], ['dark red', 140, 30, 30], ['orange', 229, 160, 80], ['mustard yellow', 217, 182, 79], ['yellow', 240, 220, 80], ['green', 95, 184, 95],
  ['dark green', 40, 90, 50], ['teal', 86, 182, 194], ['blue', 79, 143, 217], ['navy', 30, 40, 90], ['purple', 198, 120, 221], ['pink', 230, 140, 170],
  ['brown', 122, 75, 42], ['tan', 200, 160, 110],
];
const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
/** Nearest plain colour name, with the exact hex so the image model can match it. */
export function colourWords(hex: string): string {
  if (!HEX.test(hex)) return hex;
  const [r, g, b] = rgb(hex);
  let best = NAMED[0] as (typeof NAMED)[number];
  let d = Infinity;
  for (const n of NAMED) {
    const e = (n[1] - r) ** 2 + (n[2] - g) ** 2 + (n[3] - b) ** 2;
    if (e < d) {
      d = e;
      best = n;
    }
  }
  return `${best[0]} (${hex.toLowerCase()})`;
}
/** Skin in words by lightness, plus the hex. */
export function skinWords(hex: string): string {
  if (!HEX.test(hex)) return hex;
  const [r, g, b] = rgb(hex);
  const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const w = l > 0.8 ? 'very fair' : l > 0.7 ? 'fair' : l > 0.58 ? 'light-medium' : l > 0.45 ? 'medium tan' : l > 0.32 ? 'brown' : 'deep brown';
  return `${w} skin (${hex.toLowerCase()})`;
}
const HAIR_WORDS: Readonly<Record<HairStyle, string>> = {
  modeled: 'shoulder-length hair',
  cropped: 'short cropped hair',
  shaved: 'a shaved head',
  bun: 'hair up in a bun',
  ponytail: 'hair in a ponytail',
  afro: 'an afro',
  long: 'long hair past the shoulders',
};
const HAT_WORDS: Readonly<Record<Headwear, string>> = { none: '', cap: 'a baseball cap', beanie: 'a knit beanie', tophat: 'a top hat' };

/** The look as one sentence for an image prompt. */
export function describeLook(l: Look): string {
  const hair = l.hairStyle === 'shaved' ? HAIR_WORDS.shaved : `${HAIR_WORDS[l.hairStyle]} in ${colourWords(l.hair)}`;
  const parts = [
    skinWords(l.skin),
    hair,
    `a ${colourWords(l.shirt)} top`,
    `${colourWords(l.pants)} trousers`,
    `${colourWords(l.shoes)} shoes`,
    l.headwear !== 'none' ? HAT_WORDS[l.headwear] : '',
    l.glasses ? 'glasses' : '',
  ].filter(Boolean);
  return `${parts.join(', ')}${l.notes ? `. Wardrobe and character notes: ${l.notes}` : ''}`;
}
