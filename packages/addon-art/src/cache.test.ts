import { describe, expect, it } from 'vitest';
import {
  ArtPackError, CacheError, ART_PACK_FORMAT, buildArtPackManifest, bytesHash, cacheKey, createArtPack, createIndexedDbStore, createMemoryStore, dataUrlBytes, parseArtPack, serializeArtPack, type CacheEntry, type IdbFactoryLike, type PackSlotInput,
} from './cache';
import { FAKE_KEY, STYLE, fakeIndexedDb } from './testkit';
import { LABEL_AI } from './types';

const entry = (key: string, b = [1, 2, 3]): CacheEntry => ({ key, bytes: new Uint8Array(b), meta: { model: 'm', costUsd: 0.04, createdAt: 1 } });
const parts = { model: 'fal-ai/nano-banana-2/edit', prompt: 'a worker', refHashes: ['aa', 'bb'], seed: 5, params: { aspect: '1:1' } };

describe('cache key', () => {
  it('is a content address: the same parts give the same key, any change gives another', () => {
    const k = cacheKey(parts);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey({ ...parts })).toBe(k);
    expect(cacheKey({ ...parts, params: { aspect: '1:1' } })).toBe(k);
    for (const change of [{ model: 'x' }, { prompt: 'b' }, { refHashes: ['aa'] }, { refHashes: ['bb', 'aa'] }, { seed: 6 }, { params: { aspect: '4:1' } }, { negativePrompt: 'n' }, { attempt: 2 }]) expect(cacheKey({ ...parts, ...change })).not.toBe(k);
  });
  it('does not depend on object key order, and holds no secret or url', () => {
    expect(cacheKey({ ...parts, params: { b: 1, a: 2 } })).toBe(cacheKey({ ...parts, params: { a: 2, b: 1 } }));
    expect(cacheKey(parts)).not.toContain('s3cr3t');
  });
  it('hashes bytes by content', () => {
    expect(bytesHash(new Uint8Array([1, 2]))).toBe(bytesHash(new Uint8Array([1, 2])));
    expect(bytesHash(new Uint8Array([1, 2]))).not.toBe(bytesHash(new Uint8Array([2, 1])));
    expect(bytesHash(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

for (const [name, make] of [
  ['memory store', () => createMemoryStore()],
  ['IndexedDB store (fake)', () => createIndexedDbStore({ factory: fakeIndexedDb() })],
] as const) {
  describe(name, () => {
    it('stores, reads, lists, deletes and clears', async () => {
      const s = make();
      expect(await s.get('a')).toBeUndefined();
      await s.put(entry('b', [9]));
      await s.put(entry('a'));
      expect([...(await s.get('a'))!.bytes]).toEqual([1, 2, 3]);
      expect((await s.get('a'))!.meta).toMatchObject({ model: 'm', costUsd: 0.04 });
      expect(await s.keys()).toEqual(['a', 'b']);
      await s.delete('a');
      expect(await s.keys()).toEqual(['b']);
      await s.clear();
      expect(await s.keys()).toEqual([]);
    });
    it('does not alias the stored bytes', async () => {
      const s = make();
      const e = entry('k');
      await s.put(e);
      e.bytes[0] = 99;
      expect((await s.get('k'))!.bytes[0]).toBe(1);
    });
  });
}

describe('IndexedDB store specifics', () => {
  it('opens nothing until the first call', async () => {
    const f = fakeIndexedDb();
    const s = createIndexedDbStore({ factory: f });
    expect(f.opened).toBe(0);
    await s.get('x');
    await s.get('y');
    expect(f.opened).toBe(1);
  });
  it('surfaces a failed write as a plain CacheError, with no key in it', async () => {
    const s = createIndexedDbStore({ factory: fakeIndexedDb({ failWrites: true }) });
    const err = await s.put(entry(FAKE_KEY)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CacheError);
    expect((err as Error).message).not.toContain('s3cr3t');
    expect((err as Error).message).toMatch(/storage may be full/);
  });
  it('reports a database that cannot open', async () => {
    const broken = { open: () => ({ result: undefined as never, error: 1, onsuccess: null, onerror: null, onupgradeneeded: null } as never) };
    const s = createIndexedDbStore({ factory: { open: () => { const r = broken.open(); queueMicrotask(() => (r as { onerror: ((e: unknown) => void) | null }).onerror?.({})); return r; } } });
    await expect(s.get('x')).rejects.toBeInstanceOf(CacheError);
  });
});

async function pack(): Promise<{ text: string; slots: Record<string, PackSlotInput> }> {
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const slots: Record<string, PackSlotInput> = {
    'rts/highmark/worker/idle/s': { png: fakePng, frames: 1, cell: { w: 48, h: 48 }, team: true, model: 'fal-ai/nano-banana-2/edit', requestId: 'req-1', seed: 7, costUsd: 0.08, needsReview: false },
    'rts/highmark/worker/idle/e': { png: fakePng, frames: 1, cell: { w: 48, h: 48 }, team: true, model: 'fal-ai/nano-banana/edit', costUsd: 0.0398, needsReview: true },
    'rts/highmark/worker/idle/se': { png: fakePng, frames: 4, cell: { w: 48, h: 48 }, team: false, model: 'fal-ai/nano-banana/edit', costUsd: 0.0398, needsReview: false },
  };
  return { text: serializeArtPack(buildArtPackManifest({ styleGuide: STYLE, slots, anchorPng: fakePng, createdAt: 1_700_000_000_000 })), slots };
}

describe('ArtPack export and import', () => {
  it('round trips: the manifest carries the label, style guide, models and cost, and lookup returns images', async () => {
    const { text } = await pack();
    const m = JSON.parse(text);
    expect(m).toMatchObject({ format: ART_PACK_FORMAT, version: 1, label: 'AI generated (fal.ai)', styleGuide: { id: 'rts-fantasy' } });
    expect(m.models).toEqual(['fal-ai/nano-banana-2/edit', 'fal-ai/nano-banana/edit']);
    expect(m.costUsd).toBeCloseTo(0.1596, 4);
    expect(m.costNote).toMatch(/estimate/);
    const p = parseArtPack(text);
    expect(p.keys()).toHaveLength(3);
    const ref = p.lookup('rts/highmark/worker/idle/s')!;
    expect(ref).toMatchObject({ frames: 1, cell: { w: 48, h: 48 }, team: true, mirrored: false, label: LABEL_AI });
    expect(ref.src).toMatch(/^data:image\/png;base64,/);
    expect([...dataUrlBytes(ref.src)]).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  });

  it('asset swap: a missing slot gives undefined so a renderer draws its placeholder', async () => {
    const p = parseArtPack((await pack()).text);
    expect(p.lookup('rts/highmark/worker/idle/n')).toBeUndefined();
    expect(p.lookup('nonsense')).toBeUndefined();
    expect(p.lookup('')).toBeUndefined();
  });

  it('serves the mirrored facings from their source and says to flip them', async () => {
    const p = parseArtPack((await pack()).text);
    expect(p.lookup('rts/highmark/worker/idle/sw')).toMatchObject({ mirrored: true, frames: 4 });
    expect(p.lookup('rts/highmark/worker/idle/w')).toMatchObject({ mirrored: true, team: true });
    expect(p.lookup('rts/highmark/worker/idle/nw')).toBeUndefined(); // ne was never drawn
    expect(p.lookup('rts/highmark/worker/idle/se')!.mirrored).toBe(false);
  });

  it('never contains a key: export refuses text that would, and the format has no field for one', async () => {
    const { text } = await pack();
    expect(text).not.toContain('s3cr3t');
    const m = parseArtPack(text).manifest;
    expect(() => serializeArtPack({ ...m, costNote: `oops ${FAKE_KEY}` }, [FAKE_KEY])).toThrowError(ArtPackError);
    expect(() => serializeArtPack({ ...m, costNote: `oops ${FAKE_KEY}` }, [FAKE_KEY])).toThrow(/your key/);
    expect(() => serializeArtPack(m, [FAKE_KEY])).not.toThrow();
  });

  it('rejects files that are not art packs, in plain words', async () => {
    const { text } = await pack();
    const good = JSON.parse(text);
    const bad: [string, string][] = [
      ['not json', 'hello'],
      ['wrong format', JSON.stringify({ ...good, format: 'other' })],
      ['wrong label', JSON.stringify({ ...good, label: 'Hand drawn' })],
      ['newer version', JSON.stringify({ ...good, version: 2 })],
      ['extra field', JSON.stringify({ ...good, apiKey: 'x' })],
      ['remote image', JSON.stringify({ ...good, slots: { a: { ...Object.values(good.slots)[0] as object, image: 'https://evil.example/a.png' } } })],
      ['non-png data url', JSON.stringify({ ...good, slots: { a: { ...Object.values(good.slots)[0] as object, image: 'data:text/html;base64,AAAA' } } })],
      ['bad cell', JSON.stringify({ ...good, slots: { a: { ...Object.values(good.slots)[0] as object, cell: { w: 0, h: 5 } } } })],
    ];
    for (const [name, t] of bad) {
      const err = (() => { try { parseArtPack(t); } catch (e) { return e; } })();
      expect(err, name).toBeInstanceOf(ArtPackError);
      expect((err as Error).message, name).toMatch(/art pack|JSON/);
    }
    expect(() => parseArtPack('x'.repeat(130_000_000))).toThrow(/too large/);
  });

  it('createArtPack works on a manifest built in memory', async () => {
    const { text } = await pack();
    const m = parseArtPack(text).manifest;
    expect(createArtPack(m).keys()).toEqual(parseArtPack(text).keys());
  });
});

describe('IdbFactoryLike (G-RTS-141)', () => {
  it('is satisfied by the browser\'s own IDBFactory without a cast (checked by the typecheck)', () => {
    const take = (f: IdbFactoryLike): IdbFactoryLike => f;
    const real = null as unknown as IDBFactory;
    expect(take(real)).toBeNull();
  });
});
