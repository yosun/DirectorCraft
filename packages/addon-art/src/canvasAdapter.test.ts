import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CodecError, MAX_DECODE_PIXELS, createBrowserCodec, createRawCodec } from './canvasAdapter';
import { fakeCanvasEnv, makeSprite } from './testkit';

describe('raw codec (headless and tests)', () => {
  it('property: encode then decode returns the same pixels', async () => {
    const codec = createRawCodec();
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }), fc.integer({ min: 0, max: 255 }), async (w, h, v) => {
      const img = { data: new Uint8ClampedArray(w * h * 4).fill(v), width: w, height: h };
      const back = await codec.decode(await codec.encode(img));
      expect([back.width, back.height, [...back.data]]).toEqual([w, h, [...img.data]]);
    }));
  });
  it('rejects bytes that are not its container, truncated data and absurd sizes, in plain words', async () => {
    const codec = createRawCodec();
    const good = await codec.encode(makeSprite({ size: 8 }));
    for (const bad of [new Uint8Array([1, 2, 3]), good.slice(0, good.length - 1), new Uint8Array(40)]) await expect(codec.decode(bad)).rejects.toBeInstanceOf(CodecError);
    const huge = new Uint8Array(12);
    huge.set([0x52, 0x41, 0x57, 0x30]);
    new DataView(huge.buffer).setUint32(4, MAX_DECODE_PIXELS);
    new DataView(huge.buffer).setUint32(8, 2);
    await expect(codec.decode(huge)).rejects.toThrow(/could not be read/);
  });
});

describe('browser codec over an injected createImageBitmap and OffscreenCanvas', () => {
  it('decodes through the bitmap and canvas and returns plain RGBA', async () => {
    const src = makeSprite({ size: 8 });
    const img = await createBrowserCodec(fakeCanvasEnv(src)).decode(new Uint8Array([1, 2, 3]));
    expect([img.width, img.height]).toEqual([8, 8]);
    expect([...img.data]).toEqual([...src.data]);
  });
  it('encodes through convertToBlob', async () => {
    const src = makeSprite({ size: 8 });
    const bytes = await createBrowserCodec(fakeCanvasEnv()).encode(src);
    expect([...bytes]).toEqual([...src.data]);
  });
  it('says so plainly when the browser has no canvas support, and when an image cannot be decoded', async () => {
    await expect(createBrowserCodec({}).decode(new Uint8Array([1]))).rejects.toThrow(/OffscreenCanvas/);
    const env = fakeCanvasEnv();
    env.createImageBitmap = () => Promise.reject(new Error('bad image'));
    await expect(createBrowserCodec(env).decode(new Uint8Array([1]))).rejects.toBeInstanceOf(CodecError);
  });
  it('refuses a decoded image that is too large', async () => {
    const env = fakeCanvasEnv();
    env.createImageBitmap = async () => ({ width: 5000, height: 5000 });
    await expect(createBrowserCodec(env).decode(new Uint8Array([1]))).rejects.toThrow(/too large/);
  });
});
