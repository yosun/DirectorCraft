import { describe, expect, it } from 'vitest';
import { connectAllows, scopeImageStore, type ImageService } from '@directorcraft/shared';
import { createCredentialStore } from './credentials';
import type { FalClient } from './fal';
import { FAL_BLOCKED_WORDS, FAL_IMAGE_PROBE_URLS, createFalImageService, type FalImageEnv } from './imageService';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const DEPLOYED = "default-src 'self'; connect-src 'self' blob:";
const OPENED = "default-src 'self'; connect-src 'self' blob: https://queue.fal.run https://rest.fal.ai https://*.fal.media";

function env(header?: string) {
  const calls: string[] = [];
  const listeners: Record<string, ((e: Event) => void)[]> = {};
  const e: FalImageEnv & { calls: string[]; fire(type: string, ev: object): void } = {
    calls,
    fetch: (url) => {
      calls.push(url);
      return Promise.resolve(new Response(null, { headers: header ? { 'content-security-policy': header } : {} }));
    },
    indexedDB: undefined,
    keyStorage: undefined,
    document: {
      querySelectorAll: () => [] as unknown as NodeListOf<Element>,
      addEventListener: ((t: string, fn: (e: Event) => void) => void (listeners[t] ??= []).push(fn)) as Document['addEventListener'],
      removeEventListener: (() => undefined) as Document['removeEventListener'],
    },
    pageUrl: 'https://directorcraft.tech/',
    fire: (type, ev) => (listeners[type] ?? []).forEach((f) => f(ev as Event)),
  };
  return e;
}
function fakeFal(over: Partial<FalClient> = {}) {
  const runs: { endpoint: string; input: Record<string, unknown> }[] = [];
  const uploads: number[] = [];
  const fal = {
    uploadReference: (b: Uint8Array) => {
      uploads.push(b.length);
      return Promise.resolve(`https://v3b.fal.media/up${uploads.length}.png`);
    },
    run: (endpoint: string, input: Record<string, unknown>) => {
      runs.push({ endpoint, input });
      return Promise.resolve({ output: { images: [{ url: 'https://v3b.fal.media/out.png' }] }, requestId: 'r1' });
    },
    downloadImage: () => Promise.resolve(png),
    ...over,
  } as unknown as FalClient;
  return { fal, runs, uploads };
}
const REQ = { purpose: 'test', prompt: 'p', images: [png], width: 1024, height: 1536, quality: 'low' as const };

describe('fal image service (vertical-neutral add-on)', () => {
  it('calls nothing at construction; a policy without fal is explained in plain words, an opened one is not blocked', async () => {
    const e = env(DEPLOYED);
    const f = fakeFal();
    const svc = createFalImageService(e, { credentials: createCredentialStore(), fal: f.fal });
    expect(e.calls).toEqual([]);
    expect(await svc.blockedReason()).toBe(FAL_BLOCKED_WORDS);
    expect(e.calls).toEqual(['https://directorcraft.tech/']); // the page itself, never fal
    expect(f.runs).toEqual([]);
    expect(await createFalImageService(env(OPENED), { credentials: createCredentialStore(), fal: f.fal }).blockedReason()).toBeNull();
    expect(await createFalImageService(env(), { credentials: createCredentialStore(), fal: f.fal }).blockedReason()).toBeNull();
  });

  it('the opened policy lets every address the service uses through', () => {
    for (const u of FAL_IMAGE_PROBE_URLS) expect(connectAllows(OPENED, u, 'https://directorcraft.tech/'), u).toBe(true);
    for (const u of FAL_IMAGE_PROBE_URLS) expect(connectAllows(DEPLOYED, u, 'https://directorcraft.tech/'), u).toBe(false);
  });

  it('refuses before any call: no key, no picture, too many pictures', async () => {
    const f = fakeFal();
    const svc = createFalImageService(env(), { credentials: createCredentialStore(), fal: f.fal });
    await expect(svc.generate(REQ)).rejects.toThrow('Add your fal key first.');
    svc.saveKey('fal-test-key-123456', false);
    await expect(svc.generate({ ...REQ, images: [] })).rejects.toThrow(/at least one picture/);
    await expect(svc.generate({ ...REQ, images: Array.from({ length: svc.maxImages + 1 }, () => png) })).rejects.toThrow(/at most 16/);
    expect(f.uploads).toEqual([]);
  });

  it('sends the pictures and the markup to GPT Image 2.6 Flare edit in order, returns the picture, and never shows the key', async () => {
    const f = fakeFal();
    const svc = createFalImageService(env(), { credentials: createCredentialStore(), fal: f.fal });
    expect(svc.saveKey('short', false)).toMatch(/does not look like a fal key/);
    expect(svc.saveKey('fal-test-key-123456', false)).toBeNull();
    expect(svc.access()).toEqual({ hasKey: true, remembered: false });
    const status: string[] = [];
    const r = await svc.generate({ ...REQ, images: [png, png, png], markup: png, width: 1920, height: 1072, quality: 'medium', onStatus: (w) => status.push(w) });
    expect(r.bytes).toEqual(png);
    expect(r.model).toBe('openai/gpt-image-2.6/flare/edit');
    expect(f.runs[0]!.input).toMatchObject({
      image_urls: ['https://v3b.fal.media/up1.png', 'https://v3b.fal.media/up2.png', 'https://v3b.fal.media/up3.png'],
      markup_image_url: 'https://v3b.fal.media/up4.png',
      image_size: { width: 1920, height: 1072 },
      quality: 'medium',
    });
    expect(r.costUsd).toBeGreaterThan(0.03);
    expect(status[0]).toBe('sending the pictures');
    expect(JSON.stringify(svc)).not.toContain('fal-test-key');
    svc.forgetKey();
    expect(svc.access().hasKey).toBe(false);
  });

  it('a policy violation the check did not predict is named by address, and the key is redacted from any error', async () => {
    const e = env();
    const f = fakeFal({ uploadReference: () => Promise.reject(new Error('network down for Key fal-test-key-123456')) });
    const svc = createFalImageService(e, { credentials: createCredentialStore(), fal: f.fal });
    svc.saveKey('fal-test-key-123456', false);
    await expect(svc.generate(REQ)).rejects.toThrow(/Something went wrong: network down for Key \[removed\]/);
    e.fire('securitypolicyviolation', { violatedDirective: 'connect-src', blockedURI: 'https://storage.googleapis.com/upload/abc?sig=1' });
    expect(await svc.blockedReason()).toContain('https://storage.googleapis.com');
    await expect(svc.generate(REQ)).rejects.toThrow(/security policy blocked https:\/\/storage\.googleapis\.com/);
  });

  it('stores pictures per vertical under their own prefix, and a service works with no database', async () => {
    const svc: ImageService = createFalImageService(env(), { credentials: createCredentialStore(), fal: fakeFal().fal });
    const film = scopeImageStore(svc.store, 'film-caster:');
    const board = scopeImageStore(svc.store, 'board:');
    await film.put('design:a', { bytes: png, meta: { name: 'A' } });
    await board.put('design:a', { bytes: png, meta: { name: 'other' } });
    expect(await film.keys()).toEqual(['design:a']);
    expect((await film.get('design:a'))?.meta).toEqual({ name: 'A' });
    await film.delete('design:a');
    expect(await film.keys()).toEqual([]);
    expect(await board.keys()).toEqual(['design:a']);
  });
});
