/** The 2D context the renderer draws on. Tests pass a counting fake that implements the subset the renderer calls. */
export type Ctx2D = CanvasRenderingContext2D;

/** What the renderer needs from a canvas (an HTMLCanvasElement or an OffscreenCanvas). */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: '2d'): Ctx2D | null;
}

/** An image the art pack hands out. `width` and `height` are its pixel size. */
export type ArtImage = (ImageBitmap | HTMLImageElement | HTMLCanvasElement) & { readonly width: number; readonly height: number };

/**
 * Art lookup, structurally the same as addon-art's `ArtPack.lookup` once the host has decoded the strip: a slot id
 * (`ruleset/faction/subject/state/direction`, see `artSlotId`) gives the strip image, or undefined, in which case the
 * renderer draws its own placeholder. The strip holds `ArtSlot.frames` frames of `ArtSlot.cell` size, left to right. Slots
 * for the mirrored facings (sw, w, nw) are never asked for: the renderer flips the stored facing.
 */
export type ArtPack = (slotId: string) => ArtImage | undefined;

export type CreateCanvas = (w: number, h: number) => CanvasLike;

/** Default canvas factory (browser). Tests inject their own. */
export const createDomCanvas: CreateCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
