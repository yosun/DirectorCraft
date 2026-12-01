/**
 * Thin PNG decode/encode behind an interface, so postprocess stays pure and tests need no canvas.
 * `createBrowserCodec` uses createImageBitmap and OffscreenCanvas (injectable); `createRawCodec` is a lossless
 * in-memory container used by tests and anywhere no canvas exists.
 */
import type { Image } from './types';

export interface ImageCodec {
  decode(bytes: Uint8Array, mime?: string): Promise<Image>;
  /** Encode to PNG (the raw codec writes its own container). */
  encode(img: Image): Promise<Uint8Array>;
}

export class CodecError extends Error {
  constructor(message = 'The image could not be read.') {
    super(message);
    this.name = 'CodecError';
  }
}

/** Most pixels a decoded image may have (about 16 MP): guards memory on a hostile or broken download. */
export const MAX_DECODE_PIXELS = 16_000_000;

interface Ctx2d {
  drawImage(bmp: unknown, x: number, y: number): void;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  putImageData(d: unknown, x: number, y: number): void;
}
interface CanvasLike {
  getContext(kind: '2d', opts?: { willReadFrequently?: boolean }): Ctx2d | null;
  convertToBlob(opts?: { type?: string }): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
}
export interface CanvasEnv {
  createImageBitmap?: (blob: Blob, opts?: { premultiplyAlpha?: 'none' | 'premultiply' | 'default' }) => Promise<{ width: number; height: number; close?(): void }>;
  OffscreenCanvas?: new (w: number, h: number) => CanvasLike;
}

export function createBrowserCodec(env: CanvasEnv = globalThis as unknown as CanvasEnv): ImageCodec {
  const need = (): Required<CanvasEnv> => {
    if (!env.createImageBitmap || !env.OffscreenCanvas) throw new CodecError('This browser cannot process images here (no OffscreenCanvas).');
    return env as Required<CanvasEnv>;
  };
  return {
    async decode(bytes, mime = 'image/png') {
      const e = need();
      let bmp: Awaited<ReturnType<Required<CanvasEnv>['createImageBitmap']>>;
      try {
        bmp = await e.createImageBitmap(new Blob([bytes as BlobPart], { type: mime }), { premultiplyAlpha: 'none' });
      } catch {
        throw new CodecError();
      }
      try {
        if (bmp.width * bmp.height > MAX_DECODE_PIXELS || bmp.width < 1 || bmp.height < 1) throw new CodecError('The image is too large to process.');
        const ctx = new e.OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new CodecError();
        ctx.drawImage(bmp, 0, 0);
        const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
        return { data: new Uint8ClampedArray(d.data), width: bmp.width, height: bmp.height };
      } finally {
        bmp.close?.();
      }
    },
    async encode(img) {
      const e = need();
      const canvas = new e.OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new CodecError('This browser cannot process images here.');
      const out = ctx.createImageData(img.width, img.height);
      out.data.set(img.data);
      ctx.putImageData(out, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return new Uint8Array(await blob.arrayBuffer());
    },
  };
}

const MAGIC = [0x52, 0x41, 0x57, 0x30]; // "RAW0"

/** Lossless container: magic, width and height (u32 big endian), then RGBA. Not PNG; for tests and headless use. */
export function createRawCodec(): ImageCodec {
  return {
    decode(bytes) {
      if (bytes.length < 12 || MAGIC.some((m, i) => bytes[i] !== m)) return Promise.reject(new CodecError());
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const width = dv.getUint32(4);
      const height = dv.getUint32(8);
      if (width < 1 || height < 1 || width * height > MAX_DECODE_PIXELS || bytes.length !== 12 + width * height * 4) return Promise.reject(new CodecError());
      return Promise.resolve({ data: new Uint8ClampedArray(bytes.slice(12)), width, height });
    },
    encode(img) {
      const out = new Uint8Array(12 + img.data.length);
      out.set(MAGIC);
      const dv = new DataView(out.buffer);
      dv.setUint32(4, img.width);
      dv.setUint32(8, img.height);
      out.set(img.data, 12);
      return Promise.resolve(out);
    },
  };
}
