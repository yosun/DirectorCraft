import { z } from 'zod';

/** Plain, non-premultiplied RGBA pixels (row-major, 4 bytes per pixel). No DOM types. */
export interface Image {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}
export type Rgb = readonly [number, number, number];
export interface Size {
  readonly w: number;
  readonly h: number;
}

export const LABEL_AI = 'AI generated (fal.ai)';
export const HONEST_LINE = 'Generated art is AI generated (fal.ai) with your own key. Nothing is sent until you press Generate.';

export const SLOT_KINDS = ['unit', 'building', 'node', 'icon', 'portrait', 'terrain', 'freeform'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];

/** Facings an art slot may carry. R0 lists the five stored ones; sw, w and nw are mirrors and are never generated. */
export const DIRECTIONS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw', 'none'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const STORED_DIRECTIONS = ['s', 'se', 'e', 'ne', 'n'] as const;
export const MIRROR_SOURCE: Readonly<Record<string, string>> = { sw: 'se', w: 'e', nw: 'ne' };

/**
 * What the add-on needs to know about one art slot. Structural and add-on owned: the host maps its own slot table
 * (for example domain-rts ArtSlot) with `slotSpecFromArtSlot`. No domain import.
 */
export const SlotSpecSchema = z.strictObject({
  /** Unique slot key, for example `rts-fantasy/highmark/worker/idle/s`. Also the ArtPack lookup key. */
  key: z.string().min(1).max(200),
  kind: z.enum(SLOT_KINDS),
  /** idle, move, attack, harvest, die, construct-1..3, icon, portrait, terrain-tile (free text for other hosts). */
  state: z.string().min(1).max(60),
  direction: z.enum(DIRECTIONS),
  /** Pixel size of one final frame. */
  size: z.strictObject({ w: z.number().int().min(8).max(1024), h: z.number().int().min(8).max(1024) }),
  /** Frames in the slot strip (terrain: tile variants). */
  frames: z.number().int().min(1).max(32),
  /** Human label of the role, for prompts and the panel ("Worker"). */
  roleLabel: z.string().min(1).max(80),
  /** Which StyleGuide governs this slot (the ruleset id). */
  styleGuideId: z.string().min(1).max(80),
  faction: z.string().max(80).optional(),
  /** Optional faction look, appended to the prompt. */
  factionText: z.string().max(400).optional(),
  /** Optional role description for the prompt. */
  description: z.string().max(400).optional(),
  /** Groups slots that share a character or building (default: first three key segments). */
  group: z.string().max(200).optional(),
});
export type SlotSpec = z.infer<typeof SlotSpecSchema>;

export const StyleGuideSchema = z.strictObject({
  id: z.string().min(1).max(80),
  /** Ruleset or game name used in prompts ("Realm of Banners"). */
  name: z.string().min(1).max(120),
  /** Short paragraph of theme text. */
  themeText: z.string().max(600),
  /** Palette direction as `#rrggbb` colours (may be empty). */
  palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(48),
  camera: z.string().max(200),
  lightDirection: z.string().max(80),
  outline: z.string().max(120),
  /** Preferred chroma-key side; the add-on still avoids the palette and the team-colour magenta. */
  keyColor: z.enum(['green', 'blue']).optional(),
});
export type StyleGuide = z.infer<typeof StyleGuideSchema>;

export const DEFAULT_STYLE_GUIDE: StyleGuide = {
  id: 'default',
  name: 'a fantasy strategy game',
  themeText: 'Original, readable game art with a clear silhouette.',
  palette: [],
  camera: 'Oblique three-quarter top-down view, camera pitch about 45 degrees, orthographic',
  lightDirection: 'upper left',
  outline: 'crisp 1-pixel dark outline',
};

export const groupOf = (s: SlotSpec): string => s.group ?? s.key.split('/').slice(0, 3).join('/');

/** Structural shape of domain-rts `ArtSlot` (and nothing else from that package). */
export interface ArtSlotLike {
  readonly id: string;
  readonly key: { readonly ruleset: string; readonly faction: string; readonly subject: string; readonly state: string; readonly direction: string };
  readonly frames: number;
  readonly cell: { readonly w: number; readonly h: number };
}

const UNIT_ROLES = new Set(['worker', 'melee', 'ranged', 'caster', 'siege', 'air', 'naval', 'transport']);
const titleCase = (s: string): string => s.replace(/[-_:]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Map R0's ArtSlot onto a SlotSpec. Unit roles are recognised by name; `node-*` are nodes; any other role is a building. */
export function slotSpecFromArtSlot(slot: ArtSlotLike, labels?: { readonly role?: string; readonly factionText?: string; readonly description?: string }): SlotSpec {
  const { subject, state, faction, ruleset, direction } = slot.key;
  const kind: SlotKind =
    state === 'icon' ? 'icon' : state === 'portrait' ? 'portrait' : state === 'terrain-tile' || subject.startsWith('terrain:') ? 'terrain' : subject.startsWith('node-') ? 'node' : UNIT_ROLES.has(subject) ? 'unit' : 'building';
  return SlotSpecSchema.parse({
    key: slot.id,
    kind,
    state,
    direction,
    size: { w: slot.cell.w, h: slot.cell.h },
    frames: slot.frames,
    roleLabel: labels?.role ?? titleCase(subject),
    styleGuideId: ruleset,
    faction,
    ...(labels?.factionText ? { factionText: labels.factionText } : {}),
    ...(labels?.description ? { description: labels.description } : {}),
    group: `${ruleset}/${faction}/${subject}`,
  });
}

export const hexOf = (c: Rgb): string => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
export function parseHex(h: string): Rgb {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(h);
  if (!m) throw new Error('Not a #rrggbb colour');
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const makeImage = (width: number, height: number, fill?: readonly [number, number, number, number]): Image => {
  const data = new Uint8ClampedArray(width * height * 4);
  if (fill) for (let i = 0; i < data.length; i += 4) data.set(fill, i);
  return { data, width, height };
};
