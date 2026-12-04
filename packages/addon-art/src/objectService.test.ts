import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ObjectGenRequest, ObjectService } from '@directorcraft/shared';
import { createCredentialStore } from './credentials';
import { FalError, createFalClient, type FalClient } from './fal';
import { FAL_OBJECT_BLOCKED_WORDS, OBJECT_DB, createFalObjectService, objectSlug } from './objectService';
import { OBJECT_ENDPOINTS, OBJECT_PRICE_USD, Sam3dOutputSchema, sam3dMeshUrl } from './objectModels';
import { FAKE_KEY, fakeClock, fakeFal as fakeFalServer, fakeIndexedDb, memStorage } from './testkit';

const KEY = 'fal-test-key-123456';
const DEPLOYED = "default-src 'self'; connect-src 'self' blob:";
const textOf = (b: Uint8Array): string => new TextDecoder().decode(b);
const bytesOf = (s: string): Uint8Array => new TextEncoder().encode(s);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function env(header?: string) {
  const calls: string[] = [];
  const e = {
    calls,
    fetch: (url: string) => {
      calls.push(url);
      return Promise.resolve(new Response(null, { headers: header ? { 'content-security-policy': header } : {} }));
    },
    indexedDB: undefined,
    keyStorage: undefined,
    document: {
      querySelectorAll: () => [] as unknown as NodeListOf<Element>,
      addEventListener: (() => undefined) as Document['addEventListener'],
      removeEventListener: (() => undefined) as Document['removeEventListener'],
    },
    pageUrl: 'https://directorcraft.tech/',
  };
  return e;
}

const file = (name: string) => ({ url: `https://v3b.fal.media/files/${name}`, content_type: 'application/octet-stream', file_name: name, file_size: 10 });
const HUNYUAN = { model_glb: file('model.glb'), thumbnail: file('thumb.png'), model_urls: { glb: file('model.glb') }, seed: 7 };
const SAM = { gaussian_splat: file('splat.ply'), model_glb: file('scene.glb'), metadata: [{}] };
const IDOL = { model_mesh: file('idol.ply'), model_glb: file('points.glb'), preprocessed_image: file('seen.png'), num_gaussians: 262144, seed: 3, camera: { yaw: 0 }, timings: { total: 1.2 } };

interface Answers {
  hunyuan?: unknown;
  sam?: unknown;
  idol?: unknown;
  fail?: Error;
  failDownload?: (url: string) => boolean;
}
function fakeFal(a: Answers = {}) {
  const runs: { via: 'run' | 'runJson'; endpoint: string; input: Record<string, unknown>; signal?: AbortSignal | undefined }[] = [];
  const downloads: string[] = [];
  const fal = {
    async run(endpoint: string, input: Record<string, unknown>, o?: { signal?: AbortSignal }) {
      runs.push({ via: 'run', endpoint, input, signal: o?.signal });
      if (a.fail) throw a.fail;
      return { output: { images: [{ url: 'https://v3b.fal.media/files/picture.png' }] }, requestId: 'r0' };
    },
    async runJson(endpoint: string, input: Record<string, unknown>, schema: z.ZodType, o?: { signal?: AbortSignal; onStatus?: (s: { status: string }) => void }) {
      runs.push({ via: 'runJson', endpoint, input, signal: o?.signal });
      if (a.fail) throw a.fail;
      o?.onStatus?.({ status: 'IN_QUEUE' });
      o?.onStatus?.({ status: 'IN_PROGRESS' });
      const raw = endpoint === OBJECT_ENDPOINTS.textMesh ? (a.hunyuan ?? HUNYUAN) : endpoint === OBJECT_ENDPOINTS.idol ? (a.idol ?? IDOL) : (a.sam ?? SAM);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new FalError('bad_response');
      return { output: parsed.data, requestId: 'r1' };
    },
    async downloadImage(url: string) {
      downloads.push(url);
      if (a.failDownload?.(url)) throw new FalError('network');
      return bytesOf(`bytes:${url.split('/').pop()}`);
    },
  } as unknown as FalClient;
  return { fal, runs, downloads };
}

function setup(a: Answers = {}, withKey = true) {
  const f = fakeFal(a);
  const e = env();
  const credentials = createCredentialStore();
  const svc = createFalObjectService(e, { credentials, fal: f.fal });
  if (withKey) svc.keys[0]!.saveKey(KEY, false);
  return { svc, f, e, credentials };
}
const generate = (svc: ObjectService, req: Partial<ObjectGenRequest> & { route: ObjectGenRequest['route'] }) => svc.generate({ prompt: 'a red chair', ...req });
const image = { bytes: PNG, type: 'image/png' as const };

describe('fal object service: routes and prices', () => {
  it('lists the four routes, splats first, with labels, outputs and prices', () => {
    const { svc } = setup();
    expect(svc.routes.map((r) => [r.route, r.label, r.modelLabel, r.output, r.estimateUsd])).toEqual([
      ['text-splat', 'Text to 3D splat', 'FLUX.2 pro + Idol (fal.ai)', ['splat'], 0.1],
      ['image', 'Picture to 3D splat', 'Idol (fal.ai)', ['splat'], 0.1],
      ['image-cutout', 'Pick an object out of a picture', 'SAM 3D Objects (fal.ai)', ['splat', 'mesh'], 0.02],
      ['text-mesh', 'Text to 3D mesh', 'Hunyuan 3D 3.1 Pro (fal.ai)', ['mesh'], 0.375],
    ]);
    expect(svc.routes.map((r) => r.typicalSeconds)).toEqual([20, 20, 90, 150]);
    expect(svc.routes[0]!.draft).toEqual({ modelLabel: 'FLUX.2 pro (fal.ai)', estimateUsd: 0.03, typicalSeconds: 10 });
    for (const r of svc.routes) expect(r.note.length).toBeGreaterThan(10);
    expect(svc.keys.map((k) => k.label)).toEqual(['fal key']);
    expect(svc.routes.every((r) => r.keys.join() === 'fal')).toBe(true);
    expect(svc.sourceLabel).toBe('AI generated (fal.ai)');
  });

  it('calls nothing at construction', () => {
    const e = env();
    createFalObjectService(e, { credentials: createCredentialStore() });
    expect(e.calls).toEqual([]);
  });

  it('keeps the database name', () => expect(OBJECT_DB).toBe('directorcraft-objects'));

  it('makes slugs from the words', () => {
    expect(objectSlug('A Red Chair!')).toBe('a-red-chair');
    expect(objectSlug('x'.repeat(60))).toHaveLength(40);
    expect(objectSlug('椅子')).toBe('object');
  });
});

describe('fal object service: text-mesh', () => {
  it('sends exactly the Hunyuan body and returns one GLB with the thumbnail as preview', async () => {
    const { svc, f } = setup();
    const status: string[] = [];
    const r = await generate(svc, { route: 'text-mesh', prompt: '  a red chair  ', onStatus: (w) => status.push(w) });
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]).toMatchObject({ via: 'runJson', endpoint: 'fal-ai/hunyuan-3d/v3.1/pro/text-to-3d' });
    expect(f.runs[0]!.input).toEqual({ prompt: 'a red chair', generate_type: 'Normal' });
    expect(r.files).toHaveLength(1);
    expect(r.files[0]).toMatchObject({ kind: 'mesh', format: 'glb', fileName: 'a-red-chair.glb' });
    expect(textOf(r.files[0]!.bytes)).toBe('bytes:model.glb');
    expect(textOf(r.preview!)).toBe('bytes:thumb.png');
    expect(r.model).toBe('fal-ai/hunyuan-3d/v3.1/pro/text-to-3d');
    expect(r.costUsd).toBe(OBJECT_PRICE_USD.textMesh);
    expect(status).toContain('building the 3D object');
    expect(status).toContain('downloading the mesh');
  });

  it('works without a thumbnail, and a failed thumbnail download does not sink the mesh', async () => {
    const a = setup({ hunyuan: { model_glb: file('m.glb') } });
    expect((await generate(a.svc, { route: 'text-mesh' })).preview).toBeUndefined();
    const b = setup({ failDownload: (u) => u.endsWith('thumb.png') });
    const r = await generate(b.svc, { route: 'text-mesh' });
    expect(r.files).toHaveLength(1);
    expect(r.preview).toBeUndefined();
  });

  it('rejects an empty or too long description before any call', async () => {
    const { svc, f } = setup();
    await expect(generate(svc, { route: 'text-mesh', prompt: '   ' })).rejects.toThrow('Describe the object first.');
    await expect(generate(svc, { route: 'text-mesh', prompt: 'x'.repeat(1025) })).rejects.toThrow(/shorter description/);
    expect(f.runs).toEqual([]);
  });

  it('an answer without model_glb is a plain-words failure', async () => {
    const { svc } = setup({ hunyuan: { thumbnail: file('t.png') } });
    await expect(generate(svc, { route: 'text-mesh' })).rejects.toThrow('fal sent an answer that could not be read.');
  });
});

describe('fal object service: picture to splat (Idol)', () => {
  it('sends a data URI, the picture kind and the splat count; returns one splat, with the cut-out picture as preview', async () => {
    const { svc, f } = setup();
    const r = await generate(svc, { route: 'image', prompt: ' lamp ', image: { bytes: PNG, type: 'image/jpeg' }, photo: true });
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]).toMatchObject({ via: 'runJson', endpoint: 'speridlabs/idol' });
    expect(f.runs[0]!.input).toEqual({ image_url: `data:image/jpeg;base64,${btoa(String.fromCharCode(...PNG))}`, image_type: 'real', num_gaussians: 262144 });
    expect(r.files.map((x) => [x.kind, x.format, x.fileName])).toEqual([['splat', 'ply-splat', 'lamp.ply']]);
    expect(textOf(r.files[0]!.bytes)).toBe('bytes:idol.ply');
    expect(textOf(r.preview!)).toBe('bytes:seen.png');
    expect(f.downloads).not.toContain('https://v3b.fal.media/files/points.glb'); // the point-cloud preview is not a mesh
    expect(r).toMatchObject({ model: 'speridlabs/idol', costUsd: 0.1 });
  });

  it('a render is "synthetic"; the name is optional; a picture is still required', async () => {
    const { svc, f } = setup();
    const r = await generate(svc, { route: 'image', prompt: '', image });
    expect(f.runs[0]!.input['image_type']).toBe('synthetic');
    expect(r.files[0]!.fileName).toBe('object.ply');
    await expect(generate(svc, { route: 'image', prompt: '' })).rejects.toThrow('Choose a picture first.');
  });

  it('an answer without the splat is a plain-words failure', async () => {
    const { svc } = setup({ idol: { model_glb: file('points.glb') } });
    await expect(generate(svc, { route: 'image', image })).rejects.toThrow('fal sent an answer that could not be read.');
  });
});

describe('fal object service: image-cutout (SAM 3D)', () => {
  it('sends a data URI with the right type, the person word, and export_textured_glb; returns splat and mesh', async () => {
    const { svc, f } = setup();
    const r = await generate(svc, { route: 'image-cutout', prompt: ' chair ', image: { bytes: PNG, type: 'image/webp' } });
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]).toMatchObject({ via: 'runJson', endpoint: 'fal-ai/sam-3/3d-objects' });
    expect(f.runs[0]!.input).toEqual({ image_url: `data:image/webp;base64,${btoa(String.fromCharCode(...PNG))}`, prompt: 'chair', export_textured_glb: true });
    expect(r.files.map((x) => [x.kind, x.format, x.fileName])).toEqual([
      ['splat', 'ply-splat', 'chair.ply'],
      ['mesh', 'glb', 'chair.glb'],
    ]);
    expect(textOf(r.files[0]!.bytes)).toBe('bytes:splat.ply');
    expect(textOf(r.files[1]!.bytes)).toBe('bytes:scene.glb');
    expect(r.costUsd).toBe(0.02);
    expect(r.model).toBe('fal-ai/sam-3/3d-objects');
    expect(f.downloads).toHaveLength(2);
  });

  it('returns the splat only when no mesh address exists', async () => {
    const { svc, f } = setup({ sam: { gaussian_splat: file('s.ply'), metadata: [{}] } });
    const r = await generate(svc, { route: 'image-cutout', prompt: 'chair', image });
    expect(r.files.map((x) => x.kind)).toEqual(['splat']);
    expect(f.downloads).toEqual(['https://v3b.fal.media/files/s.ply']);
  });

  it('falls back to the first individual GLB', async () => {
    const { svc, f } = setup({ sam: { gaussian_splat: file('s.ply'), individual_glbs: [file('one.glb'), file('two.glb')], metadata: [] } });
    const r = await generate(svc, { route: 'image-cutout', prompt: 'chair', image });
    expect(r.files.map((x) => x.kind)).toEqual(['splat', 'mesh']);
    expect(f.downloads).toContain('https://v3b.fal.media/files/one.glb');
    expect(f.downloads).not.toContain('https://v3b.fal.media/files/two.glb');
  });

  it('parses empty metadata items and nested number arrays, and prefers model_glb', () => {
    const nested = { object_index: 0, rotation: [[1, 0], [0, 1]], translation: [[0, 1, 2]], scale: [[1, 1, 1]], camera_pose: [[1, 0, 0, 0]] };
    const parsed = Sam3dOutputSchema.parse({ ...SAM, metadata: [{}, nested], individual_glbs: [file('x.glb')], individual_splats: [file('x.ply')], artifacts_zip: file('a.zip') });
    expect(parsed.metadata).toHaveLength(2);
    expect(sam3dMeshUrl(parsed)).toBe(SAM.model_glb.url);
    expect(Sam3dOutputSchema.safeParse({ ...SAM, gaussian_splat: undefined }).success).toBe(false);
    expect(Sam3dOutputSchema.safeParse({ ...SAM, metadata: undefined }).success).toBe(false);
  });

  it('refuses a missing picture, an empty object name, a wrong type and a big picture before any call', async () => {
    const { svc, f } = setup();
    await expect(generate(svc, { route: 'image-cutout', prompt: 'chair' })).rejects.toThrow('Choose a picture first.');
    await expect(generate(svc, { route: 'image-cutout', prompt: '  ', image })).rejects.toThrow(/Say which object/);
    await expect(generate(svc, { route: 'image-cutout', prompt: 'chair', image: { bytes: PNG, type: 'image/gif' as never } })).rejects.toThrow('Use a PNG, JPEG or WebP picture.');
    await expect(generate(svc, { route: 'image-cutout', prompt: 'chair', image: { bytes: new Uint8Array(8 * 1024 * 1024 + 1), type: 'image/png' } })).rejects.toThrow('Use a picture under 8 MB.');
    await expect(generate(svc, { route: 'image-cutout', prompt: 'x'.repeat(121), image })).rejects.toThrow(/fewer than 120/);
    expect(f.runs).toEqual([]);
  });
});

describe('fal object service: text-splat', () => {
  it('draws the picture with FLUX.2 pro first (nothing 3D yet), and refuses to make the splat before a picture is approved', async () => {
    const { svc, f } = setup();
    const status: string[] = [];
    const d = await svc.drawPicture!({ route: 'text-splat', prompt: ' a red chair ', onStatus: (w) => status.push(w) });
    expect(f.runs.map((x) => [x.via, x.endpoint])).toEqual([['run', 'fal-ai/flux-2-pro']]);
    expect(f.runs[0]!.input).toMatchObject({ output_format: 'png', image_size: 'square_hd' });
    expect(String(f.runs[0]!.input['prompt'])).toMatch(/^a red chair\. One single object, the whole object in view and centred, on a plain light grey background/);
    expect(d).toMatchObject({ type: 'image/png', prompt: 'a red chair', modelLabel: 'FLUX.2 pro (fal.ai)', costUsd: 0.03 });
    expect(textOf(d.bytes)).toBe('bytes:picture.png');
    expect(status[0]).toBe('drawing the picture');
    await expect(generate(svc, { route: 'text-splat' })).rejects.toThrow('Draw a picture and approve it first.');
    expect(f.runs).toHaveLength(1);
  });

  it('turns the approved picture into a splat with Idol, as a render', async () => {
    const { svc, f } = setup();
    const r = await generate(svc, { route: 'text-splat', prompt: 'a red chair', image });
    expect(f.runs.map((x) => x.endpoint)).toEqual(['speridlabs/idol']);
    expect(f.runs[0]!.input).toEqual({ image_url: `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`, image_type: 'synthetic', num_gaussians: 262144 });
    expect(r.files.map((x) => x.fileName)).toEqual(['a-red-chair.ply']);
    expect(r).toMatchObject({ model: 'speridlabs/idol', costUsd: 0.1 });
    expect(r.preview).toEqual(PNG);
  });
});

describe('fal object service: access and errors', () => {
  it('without a key: "Add your fal key first." and no calls', async () => {
    const { svc, f } = setup({}, false);
    for (const route of ['text-mesh', 'text-splat', 'image'] as const) await expect(generate(svc, { route, image })).rejects.toThrow('Add your fal key first.');
    expect(f.runs).toEqual([]);
    expect(svc.keys[0]!.access()).toEqual({ hasKey: false, remembered: false });
    svc.keys[0]!.saveKey(KEY, false);
    expect(svc.keys[0]!.access().hasKey).toBe(true);
  });

  it('turns a FalError into its plain words', async () => {
    const { svc } = setup({ fail: new FalError('quota') });
    await expect(generate(svc, { route: 'text-mesh' })).rejects.toThrow('The fal account has no credit left.');
  });

  it('never puts the key in a message', async () => {
    const { svc } = setup({ fail: new Error(`boom with ${KEY} inside`) });
    const err = await generate(svc, { route: 'text-mesh' }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^Something went wrong: /);
    expect((err as Error).message).not.toContain(KEY);
    const err2 = await setup({ fail: new FalError('server', { detail: KEY, secrets: [KEY] }) }).svc.generate({ route: 'text-mesh', prompt: 'x' }).catch((e: Error) => e);
    expect((err2 as Error).message).not.toContain(KEY);
  });

  it('passes the cancel signal to fal', async () => {
    const { svc, f } = setup();
    const ac = new AbortController();
    await generate(svc, { route: 'text-mesh', signal: ac.signal });
    expect(f.runs[0]!.signal).toBe(ac.signal);
  });

  it('explains a page policy that blocks fal, and calls nothing outside the page', async () => {
    const e = env(DEPLOYED);
    const svc = createFalObjectService(e, { credentials: createCredentialStore(), fal: fakeFal().fal });
    expect(await svc.blockedReason()).toBe(FAL_OBJECT_BLOCKED_WORDS);
    expect(e.calls).toEqual(['https://directorcraft.tech/']);
  });

  it('keeps objects in memory without IndexedDB and in the objects database with it', async () => {
    const { svc } = setup();
    await svc.store.put('k', { bytes: PNG, meta: { source: 'x' } });
    expect((await svc.store.get('k'))?.bytes).toEqual(PNG);
    const idb = fakeIndexedDb();
    const e = { ...env(), indexedDB: idb };
    const withDb = createFalObjectService(e, { credentials: createCredentialStore(), fal: fakeFal().fal });
    await withDb.store.put('k', { bytes: PNG, meta: { source: 'x', costUsd: 0.1, createdAt: 5 } });
    expect([...idb.stores.keys()].some((k) => k.startsWith(`${OBJECT_DB}/`))).toBe(true);
    expect((await withDb.store.get('k'))?.meta).toMatchObject({ source: 'x' });
  });
});

describe('FalClient.runJson', () => {
  const setupClient = () => {
    const server = fakeFalServer();
    const creds = createCredentialStore(memStorage());
    creds.setKey(FAKE_KEY);
    return { server, client: createFalClient({ fetch: server.fetch, credentials: creds, clock: fakeClock() }) };
  };

  it('returns the answer parsed with the given schema, through the queue', async () => {
    const { server, client } = setupClient();
    const { output, requestId } = await client.runJson('fal-ai/sam-3/3d-objects', { prompt: 'chair' }, z.looseObject({ images: z.array(z.looseObject({ url: z.string() })) }));
    expect(output.images[0]!.url).toContain('fal.media');
    expect(requestId).toBe('req-0');
    expect(server.requests[0]).toMatchObject({ method: 'POST', url: 'https://queue.fal.run/fal-ai/sam-3/3d-objects' });
  });

  it('a mismatch with the schema is a bad_response in plain words', async () => {
    const { client } = setupClient();
    const err = await client.runJson('fal-ai/sam-3/3d-objects', {}, z.looseObject({ gaussian_splat: z.looseObject({ url: z.string() }) })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FalError);
    expect((err as FalError).kind).toBe('bad_response');
  });
});
