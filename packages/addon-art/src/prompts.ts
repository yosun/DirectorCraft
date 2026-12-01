/**
 * Slot-type prompt templates (art-models.md section 6.6). Pure: same input, same text.
 * Filled from a StyleGuide and the SlotSpec. No colour literals: key and team colours are numbers formatted on demand.
 */
import type { ModelSpec, StepRole } from './models';
import { hexOf, type Direction, type Rgb, type SlotSpec, type StyleGuide, parseHex } from './types';

/** Team-colour ramp the models are told to paint, dark to light. The key colour must never come near it. */
export const TEAM_RAMP: readonly [Rgb, Rgb, Rgb] = [
  [127, 0, 127],
  [255, 0, 255],
  [255, 127, 255],
];
export const KEY_GREEN: Rgb = [0, 255, 0];
export const KEY_BLUE: Rgb = [0, 0, 255];

export const AVOID_TERMS =
  'photorealism, 3D render, blur, soft gradients, anti-aliased edges, painterly brush strokes, extra limbs, text, letters, logos, watermark, cast shadow, ground plane, perspective distortion, cropped subject, multiple subjects, magenta anywhere except the team-colour parts, gore';
const AVOID_SHORT = 'photorealism, blur, gradients, text, watermark, cast shadow, cropped subject, magenta outside team-colour parts, gore';

/** Terms that would make the art derivative. Original art only (brief section 8). */
const BORROWED = ['warcraft', 'starcraft', 'blizzard', 'diablo', 'overwatch', 'zerg', 'protoss', 'terran', 'orcs of azeroth', 'azeroth', 'command & conquer', 'age of empires'];
export function borrowedTermIn(text: string): string | undefined {
  const t = text.toLowerCase();
  return BORROWED.find((b) => t.includes(b));
}

export class PromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptError';
  }
}

// ------------------------------------------------------------------ key colour

export function hueOf([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
const saturationOf = ([r, g, b]: Rgb): number => {
  const max = Math.max(r, g, b);
  return max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
};
const rgbDist = (a: Rgb, b: Rgb): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hueGap = (a: number, b: number): number => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** A usable chroma key is saturated, and its hue is at least 60 degrees from team magenta and far from every ramp colour. */
export function isKeyColorSafe(c: Rgb): boolean {
  return saturationOf(c) >= 0.7 && hueGap(hueOf(c), hueOf(TEAM_RAMP[1])) >= 60 && TEAM_RAMP.every((t) => rgbDist(c, t) >= 150);
}

/** Pick the key colour: the preferred side, else the other, never unsafe, away from the faction palette. */
export function chooseKeyColor(style: StyleGuide): Rgb {
  const order: Rgb[] = style.keyColor === 'blue' ? [KEY_BLUE, KEY_GREEN] : [KEY_GREEN, KEY_BLUE];
  const palette = style.palette.map(parseHex);
  const clearance = (c: Rgb): number => (palette.length ? Math.min(...palette.map((p) => rgbDist(c, p))) : Infinity);
  const safe = order.filter(isKeyColorSafe);
  const clear = safe.find((c) => clearance(c) >= 120);
  if (clear) return clear;
  return [...safe].sort((a, b) => clearance(b) - clearance(a))[0] ?? KEY_GREEN;
}

export function keyColorName(c: Rgb): string {
  return `solid ${c[2] > c[1] ? 'blue' : 'green'} ${hexOf(c)}`;
}

// ------------------------------------------------------------------ text pieces

const FACING_TEXT: Readonly<Record<Direction, string>> = {
  s: 'facing the camera (south, toward the bottom of the screen)',
  se: 'facing south-east (toward the lower right of the screen)',
  e: 'facing east (toward the right of the screen)',
  ne: 'facing north-east (toward the upper right of the screen)',
  n: 'facing away from the camera (north, toward the top of the screen)',
  sw: 'facing south-west (toward the lower left of the screen)',
  w: 'facing west (toward the left of the screen)',
  nw: 'facing north-west (toward the upper left of the screen)',
  none: 'facing the camera',
};

const FRAME_LISTS: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  move: { 4: 'contact, left foot forward; passing, body 1 pixel higher; contact, right foot forward; passing, body 1 pixel higher', 6: 'contact left; down; passing; contact right; down; passing' },
  attack: { 3: 'wind-up, weapon raised; strike at full extension; recover', 4: 'wind-up, weapon raised; strike at full extension; follow-through; recover' },
  die: { 3: 'staggers; falls to one knee; lies collapsed', 4: 'staggers; falls to one knee; lies collapsed; lies still' },
  harvest: { 3: 'tool raised; tool striking; tool lowered', 4: 'tool raised; tool striking; tool lowered; carrying the load' },
};
export function frameListFor(state: string, n: number): string {
  return FRAME_LISTS[state]?.[n] ?? Array.from({ length: n }, (_, i) => `frame ${i + 1} of ${n} of the ${state} action`).join('; ');
}

const STAGE_TEXT: Readonly<Record<string, string>> = {
  'construct-1': 'bare foundation with a few stacked materials',
  'construct-2': 'half-built walls with scaffolding',
  'construct-3': 'nearly finished, roof unfinished, scaffolding still up',
  die: 'a flat low heap of broken stone and timber (rubble)',
  attack: 'firing or attacking, small flashes only',
  move: 'in flight, lifted off the ground',
  idle: 'finished and idle',
};

export type RefRole = 'anchor' | 'base' | 'previous';

export interface PromptInput {
  readonly slot: SlotSpec;
  readonly style: StyleGuide;
  readonly model: ModelSpec;
  readonly role: StepRole;
  readonly keyColor: Rgb;
  /** What each reference image is, in the order they are sent (image 1 first). Empty for text-to-image. */
  readonly refRoles?: readonly RefRole[];
  /** Facing to draw (unit base pose and direction steps). Defaults to the slot's direction. */
  readonly facing?: Direction;
  /** Strip layout: frames, and columns by rows when the model cannot make a wide strip. */
  readonly layout?: { readonly frames: number; readonly cols: number; readonly rows: number };
  /** Free text for freeform mode. */
  readonly freeform?: string;
}

export interface BuiltPrompt {
  readonly prompt: string;
  /** Present only when the model has a real negative_prompt field. */
  readonly negativePrompt?: string;
  /** True when the exclusions were folded into the positive prompt. */
  readonly foldedExclusions: boolean;
  readonly keyColor: Rgb;
}

interface Section {
  readonly id: string;
  readonly text: string;
  readonly priority: number;
}

const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const withStop = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);

function refSentences(i: PromptInput): string {
  const role = i.slot.roleLabel.toLowerCase();
  const who = i.slot.faction && i.slot.faction !== 'neutral' ? `${i.slot.faction} ${role}` : role;
  return (i.refRoles ?? [])
    .map((r, n) => {
      const img = `Image ${n + 1}`;
      if (r === 'anchor') return `${img} is the strict style reference: copy its pixel size, outline weight, palette, shading ramps and light direction exactly.`;
      if (r === 'base') return `${img} is the approved base pose of the ${who}: keep the same design, colours and proportions.`;
      return `${img} is the previous approved view of the ${who}: keep everything the same except what is asked below.`;
    })
    .join(' ');
}

function subjectLine(i: PromptInput): string {
  const { slot, style, role } = i;
  const who = slot.faction && slot.faction !== 'neutral' ? `${slot.faction} ${slot.roleLabel.toLowerCase()}` : slot.roleLabel.toLowerCase();
  const desc = slot.description ? `, ${clean(slot.description)}` : '';
  const facing = FACING_TEXT[i.facing ?? slot.direction] ?? FACING_TEXT.none;
  const tiles = `${Math.max(1, Math.round(slot.size.w / 32))} by ${Math.max(1, Math.round(slot.size.h / 32))}`;
  switch (role) {
    case 'anchor':
      return `A style reference sheet for the ${slot.faction ?? 'main'} faction of ${style.name}. In one image, in a clean 3 by 2 grid on the ${keyColorName(i.keyColor)} background: a worker unit, a melee soldier, a ranged unit, a small building, a command icon, and a 5-colour palette swatch strip along the bottom. All items share one consistent pixel size, outline weight, palette and light direction.`;
    case 'base':
      return `Draw a NEW unit in that style: the ${who}${desc}. Pose: standing, relaxed, ${facing}, full body, feet on the ground line.`;
    case 'direction':
      return `Redraw exactly the same character, turned so it is ${facing}. Only the rotation changes. Keep the feet on the same ground line and the figure at the same scale and position in the frame.`;
    case 'strip': {
      const l = i.layout ?? { frames: slot.frames, cols: slot.frames, rows: 1 };
      const arrangement = l.rows === 1 ? `a horizontal strip of ${l.frames} equally spaced frames, left to right` : `a grid of ${l.cols} by ${l.rows} equally sized frames, read left to right then top to bottom`;
      return `Draw ${arrangement}, the same character ${facing} performing "${slot.state}". Frames: ${frameListFor(slot.state, l.frames)}. Identical character, scale, palette and outline in every frame. Every frame is the same size, the feet touch the same ground line, and nothing overlaps a neighbouring frame.`;
    }
    case 'building':
    case 'node':
      return `Draw the ${who}${desc}. It occupies ${tiles} map tiles seen from the oblique camera, entrance facing the viewer's lower left, roof and walls readable as one silhouette.`;
    case 'stage':
      return `Redraw the same ${who} as: ${STAGE_TEXT[slot.state] ?? slot.state}. Same footprint, same camera, same palette and pixel size. Keep the ground contact area identical so the stages can be swapped in place.`;
    case 'icon':
      return `A small command icon for "${slot.roleLabel}"${desc}: one bold object centred, seen straight on, 3 to 4 colours plus outline, readable at ${slot.size.w} by ${slot.size.h} pixels, no text.`;
    case 'portrait':
      return `Paint a shoulder-up portrait of the ${who}${desc}, looking toward the viewer, three-quarter turn, expressive face, no frame, no text.`;
    case 'terrain':
      return `Seamless tileable top-down ${slot.roleLabel.toLowerCase()} ground texture. Limited palette of 6 to 8 colours, low-contrast noise so it repeats without visible seams, no objects, no horizon, no shadows, no text. Tiles perfectly in all four directions.`;
    case 'freeform':
      return withStop(clean(i.freeform ?? ''));
  }
}

/** Build the prompt for one generation step. Throws PromptError for derivative wording or an empty freeform request. */
export function buildPrompt(i: PromptInput): BuiltPrompt {
  const { style, model, role } = i;
  if (role === 'freeform') {
    const free = clean(i.freeform ?? '');
    if (free.length < 3) throw new PromptError('Write a few words describing the art you want.');
  }
  const userText = [i.freeform, i.slot.description, i.slot.roleLabel, i.slot.factionText, style.themeText].filter(Boolean).join(' ');
  const borrowed = borrowedTermIn(userText);
  if (borrowed) throw new PromptError(`Original art only. Remove "${borrowed}" from the text; names from other games are not used.`);

  const sections: Section[] = [];
  const add = (id: string, text: string | undefined, priority: number): void => {
    if (text && clean(text)) sections.push({ id, text: clean(text), priority });
  };

  add('opening', `Original pixel-art game asset for a 1990s-style real-time strategy game. ${clean(style.themeText)}`, 40);
  add('refs', refSentences(i), 90);
  add('subject', subjectLine(i), 100);
  add('faction', i.slot.factionText ? `Faction identity: ${clean(i.slot.factionText)}.` : undefined, 70);
  add(
    'look',
    role === 'terrain'
      ? `Key light from the ${clean(style.lightDirection)}. Chunky visible pixels, hard edges, no anti-aliasing, no dithering, no gradients, no photographic texture.`
      : `${withStop(clean(style.camera))} Key light from the ${clean(style.lightDirection)}. Chunky visible pixels, ${clean(style.outline)}, limited palette of at most 24 colours, 3 to 4 tone shading per material, hard edges, no anti-aliasing, no dithering, no gradients, no photographic texture.`,
    60,
  );
  add('palette', style.palette.length ? `Palette direction: ${style.palette.slice(0, 12).map((h) => h.toUpperCase()).join(', ')}.` : undefined, 30);
  if (role !== 'terrain') {
    add(
      'team',
      `Team-colour parts (cloth, banners, trim, lights) painted with a flat three-tone magenta ramp (${TEAM_RAMP.map(hexOf).join(', ')}). Magenta appears nowhere else.`,
      i.slot.kind === 'terrain' ? 10 : 50,
    );
    add('background', `The subject is fully inside the frame with a margin of about 10%, on a flat ${keyColorName(i.keyColor)} background, with no ground, no cast shadow, no text, no watermark, no frame.`, 95);
  } else {
    add('background', 'Fills the whole frame edge to edge; no border, no text, no watermark.', 95);
  }

  const fold = !model.supportsNegative;
  const avoid = (short: boolean): string => `Avoid: ${short ? AVOID_SHORT : AVOID_TERMS}.`;
  const max = Math.min(model.promptMax ?? 2000, 2000);
  const order = ['opening', 'refs', 'subject', 'faction', 'look', 'palette', 'team', 'background', 'avoid'];
  const assemble = (secs: readonly Section[]): string => [...secs].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)).map((s) => withStop(s.text)).join(' ');

  let secs: Section[] = [...sections];
  if (fold) secs.push({ id: 'avoid', text: avoid(false), priority: 80 });
  if (assemble(secs).length > max && fold) secs = secs.map((s) => (s.id === 'avoid' ? { ...s, text: avoid(true) } : s));
  while (assemble(secs).length > max) {
    const droppable = [...secs].filter((s) => s.priority < 90).sort((a, b) => a.priority - b.priority)[0];
    if (!droppable) break;
    secs = secs.filter((s) => s !== droppable);
  }
  let prompt = assemble(secs);
  if (prompt.length > max) {
    // The mandatory sections alone are too long (a very long freeform request): cut the subject, keep the background rule.
    const bg = secs.find((s) => s.id === 'background');
    const rest = secs.filter((s) => s.id !== 'background');
    const room = Math.max(40, max - (bg ? withStop(bg.text).length + 1 : 0));
    prompt = `${assemble(rest).slice(0, room - 1).trimEnd()}… ${bg ? withStop(bg.text) : ''}`.trim();
  }
  return fold ? { prompt, foldedExclusions: true, keyColor: i.keyColor } : { prompt, negativePrompt: AVOID_TERMS, foldedExclusions: false, keyColor: i.keyColor };
}
