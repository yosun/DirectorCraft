/**
 * AWSCraft canonical asset registry. Engine-independent on purpose: this folder imports nothing from ../render, the surface or the
 * core, so another renderer (or a docs page, or a test) can use the same registry. A test enforces that.
 *
 * One registry row = one AWS thing: a service, a deployable resource, a resource variant or a spatial group. Each row maps
 * to the 2014 Simple Icons v2.4 artwork (historical), the current Architecture Icons (modern), and the sprite built from the
 * historical artwork (world, portrait, command-card). Rows are data (assets/registry/aws-assets.json); to add a service, add a
 * row and run the pipeline in assets/pipeline. No engine code changes.
 */
import registryJson from '../../assets/registry/aws-assets.json';
import spriteIndex from '../../assets/sprites/index.json';
import classicIndex from '../../assets/classic-study/index.json';
import industrialIndex from '../../assets/industrial/index.json';

export type AssetKind = 'service' | 'resource' | 'variant' | 'group' | 'category';
export type Representation = 'sprite' | 'boundary' | 'plate' | 'none';
export type FamilyId = 'compute' | 'networking' | 'database' | 'storage' | 'group';

export interface Family {
  readonly label: string;
  readonly color: string;
  readonly dark: string;
}
export interface HistoricalRef {
  /** Picture file inside the 2014 deck, e.g. "image13.png". Null when v2.4 has no icon for it. */
  readonly image: string | null;
  readonly caption?: string;
  /** product = the service's own icon used for a resource of that service; resource = the deck's icon for that resource. */
  readonly role: 'product' | 'resource' | 'none';
  readonly note?: string;
  readonly boundary?: { readonly slide: number; readonly caption: string; readonly stroke: string; readonly dash: string };
}
export interface ModernRef {
  readonly resource?: string | null;
  readonly service?: string | null;
  readonly group?: string | null;
}
export interface AwsAsset {
  readonly id: string;
  readonly kind: AssetKind;
  readonly variantOf?: string;
  readonly service: string;
  readonly name: string;
  readonly family: FamilyId;
  readonly terms: { readonly singular: string; readonly plural: string };
  readonly representation: Representation;
  readonly historical: HistoricalRef;
  readonly modern: ModernRef;
  readonly ground: { readonly tiles: number };
  readonly sprite: { readonly heightPx: number };
}
export interface SpriteInfo {
  readonly file: string;
  readonly shadow?: string;
  readonly w: number;
  readonly h: number;
  readonly anchor: { readonly x: number; readonly y: number };
}

export const FAMILIES = registryJson.families as unknown as Readonly<Record<FamilyId, Family>>;
export const AWS_ASSETS = registryJson.assets as unknown as readonly AwsAsset[];

const byId = new Map(AWS_ASSETS.map((a) => [a.id, a] as const));
export const assetById = (id: string): AwsAsset | undefined => byId.get(id);

/** Sprite pixel info for an asset (undefined when it has no historical artwork). */
export function spriteOf(assetId: string): SpriteInfo | undefined {
  const image = byId.get(assetId)?.historical.image;
  return image ? (spriteIndex.sprites as Record<string, SpriteInfo>)[image] : undefined;
}

/** Cutouts have a two-pixel transparent inset and stand on their bottom centre. */
const cutouts = (index: Record<string, { w: number; h: number }>) => new Map<string, SpriteInfo>(
  Object.entries(index).map(([id, { w, h }]) => [id, {
    file: `${id.replace(':', '-')}.png`,
    w, h,
    anchor: { x: w / 2, y: h - 2 },
  }]),
);
const classicSprites = cutouts(classicIndex);
const industrialSprites = cutouts(industrialIndex);
export const classicSpriteOf = (id: string): SpriteInfo | undefined => classicSprites.get(id);
export const industrialSpriteOf = (id: string): SpriteInfo | undefined => industrialSprites.get(id);

/** Everything that stands for the same artwork: used to report duplicates without merging distinct resource types. */
export function assetsSharingArtwork(): ReadonlyMap<string, readonly string[]> {
  const m = new Map<string, string[]>();
  for (const a of AWS_ASSETS) {
    const img = a.historical.image;
    if (img) m.set(img, [...(m.get(img) ?? []), a.id]);
  }
  return new Map([...m].filter(([, ids]) => ids.length > 1));
}
