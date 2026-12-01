import { dataUrlBytes, extractTeamMask, parseArtPack, recolourTeam, type ArtPack as AddonArtPack, type Image as PixelImage, type Rgb } from '@directorcraft/addon-art';
import type { ArtRecolour, render } from '@directorcraft/domain-rts';

/**
 * Between an addon-art pack (PNG strips as data URLs) and the RTS renderer (decoded images, looked up by slot id, synchronously).
 * Every strip is decoded once, here, when the pack is applied; until a strip is decoded the renderer simply gets `undefined` and draws its
 * placeholder, so a pack never blocks the game (G-RTS-114). The renderer flips the stored facings itself, so sw, w and nw are never asked for.
 * A pack strip that carries addon-art's magenta team ramp is recoloured per player by `makeRecolour` (G-RTS-140).
 */

export type ArtImage = render.ArtImage;
export type Decode = (png: Uint8Array) => Promise<ArtImage>;

const browserDecode: Decode = async (png) => (await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }))) as ArtImage;

export interface DecodedArt {
  readonly pack: AddonArtPack;
  /** The renderer's lookup: a decoded strip, or undefined (placeholder). */
  readonly lookup: render.ArtPack;
  /** Replaces the team ramp with a player's colour (handed to the renderer with the lookup). */
  readonly recolour: ArtRecolour;
  /** Frees the decoded pictures. */
  readonly close: () => void;
}

/** Pixels in and out of an `ArtImage`; the browser's is canvas based, tests pass their own. */
export interface RecolourEnv {
  readonly pixels: (img: ArtImage) => PixelImage;
  readonly image: (p: PixelImage) => ArtImage;
}

const browserRecolourEnv: RecolourEnv = {
  pixels: (img) => {
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img as CanvasImageSource, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height);
    return { data: d.data, width: d.width, height: d.height };
  },
  image: (p) => {
    const c = document.createElement('canvas');
    c.width = p.width;
    c.height = p.height;
    c.getContext('2d')!.putImageData(new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
    return c as ArtImage;
  },
};

const lerp = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * The renderer's `recolour` hook on addon-art's `extractTeamMask` and `recolourTeam`: the mask of a strip is read once, and each
 * (strip, team colour) pair is painted once. The team colour is the mid tone, with a darker and a lighter tone either side of it.
 * A strip with no team pixels is returned as it is.
 */
export function makeRecolour(env: RecolourEnv = browserRecolourEnv): ArtRecolour {
  const cache = new WeakMap<object, { src: PixelImage; mask: Uint8Array; teamPixels: number; byTeam: Map<string, ArtImage> }>();
  return (img, team) => {
    let e = cache.get(img);
    if (!e) {
      const src = env.pixels(img);
      const { mask, count } = extractTeamMask(src);
      cache.set(img, (e = { src, mask, teamPixels: count, byTeam: new Map() }));
    }
    if (e.teamPixels === 0) return img;
    const key = team.map((v) => Math.round(v)).join(',');
    let out = e.byTeam.get(key);
    if (!out) {
      const mid: Rgb = [team[0], team[1], team[2]];
      out = env.image(recolourTeam(e.src, e.mask, [lerp(mid, [0, 0, 0], 0.4), mid, lerp(mid, [255, 255, 255], 0.4)]));
      e.byTeam.set(key, out);
    }
    return out;
  };
}

/** Parses pack text (throws `ArtPackError` in plain words) and starts decoding its strips. Resolves when every strip is decoded. */
export async function decodePack(text: string, decode: Decode = browserDecode): Promise<DecodedArt> {
  return decodeParsed(parseArtPack(text), decode);
}

export async function decodeParsed(pack: AddonArtPack, decode: Decode = browserDecode): Promise<DecodedArt> {
  const images = new Map<string, ArtImage>();
  let closed = false;
  await Promise.all(
    pack.keys().map(async (key) => {
      const ref = pack.lookup(key);
      if (!ref) return;
      try {
        const img = await decode(dataUrlBytes(ref.src));
        if (closed) (img as { close?: () => void }).close?.();
        else images.set(key, img);
      } catch {
        /* one strip that will not decode leaves its placeholder; the rest still show */
      }
    }),
  );
  return {
    pack,
    lookup: (slotId) => images.get(slotId),
    recolour: makeRecolour(),
    close: () => {
      closed = true;
      for (const img of images.values()) (img as { close?: () => void }).close?.();
      images.clear();
    },
  };
}
