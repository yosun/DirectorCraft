import { describe, expect, it } from 'vitest';
import { combineObjectServices } from '@directorcraft/shared';
import { AI3D_NO_PATH_WORDS, createAi3dObjectService } from './ai3dObjects';
import { parseCheck } from './ai3dRequests';
import { createFalObjectService } from './objectService';
import { createCredentialStore } from './credentials';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const KEY = 'ai3d-secret-key-0123456789';
const META = 'LLM_123456_metasecret';
const OAI = 'sk-openai-secret-0123456789';
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

interface Call {
  url: string;
  method: string;
  auth: string | undefined;
  idem: string | undefined;
  json: Record<string, unknown> | null;
  form: string[] | null;
}

function server(o: { jobs?: Record<string, { status?: string; artifacts?: unknown[]; error?: unknown }>; submitStatus?: number; submitBody?: string; html?: boolean; check?: string; polls?: number } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const pollsLeft = new Map<string, number>();
  const fetch = async (url: string, init: RequestInit = {}) => {
    const h = (init.headers ?? {}) as Record<string, string>;
    const body = init.body;
    const form = body instanceof FormData ? [...body.keys()] : null;
    calls.push({ url, method: init.method ?? 'GET', auth: h['Authorization'], idem: h['Idempotency-Key'], json: typeof body === 'string' ? JSON.parse(body) : null, form });
    if (o.html) return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    if (url === '/ai3d/v2/uploads') return Response.json({ image_url: 'https://signed.example/pic.png' });
    if (url === '/ai3d/v2/jobs') {
      if (o.submitStatus) return new Response(o.submitBody ?? '', { status: o.submitStatus });
      const model = String((JSON.parse(body as string) as { model: string }).model);
      const id = `job-${++n}-${model}`;
      pollsLeft.set(id, o.polls ?? 1);
      return Response.json({ id, status: 'queued', model }, { status: 202 });
    }
    const jm = /^\/ai3d\/v2\/jobs\/(job-\d+-([a-z0-9-]+))$/.exec(url);
    if (jm) {
      const [, id, model] = jm as unknown as [string, string, string];
      const left = pollsLeft.get(id) ?? 0;
      if (left > 0) {
        pollsLeft.set(id, left - 1);
        return Response.json({ id, status: 'running' });
      }
      const preset = o.jobs?.[model];
      const artifacts = preset?.artifacts ?? (model === 'idol' || model === 'triposplat' ? [{ name: 'idol.ply', role: 'splat', download_url: `https://api.ai3d.dev/v2/jobs/${id}/artifacts/idol.ply` }] : [{ name: 'x.png', role: 'image', content_type: 'image/png', download_url: `https://api.ai3d.dev/v2/jobs/${id}/artifacts/x.png` }]);
      return Response.json({ id, status: preset?.status ?? 'succeeded', artifacts, error: preset?.error ?? null });
    }
    if (url.includes('/artifacts/')) return new Response(url.endsWith('.ply') ? new TextEncoder().encode('ply\nsplat') : PNG, { headers: { 'content-type': 'application/octet-stream' } });
    if (url === 'https://api.meta.ai/v1/chat/completions') return Response.json({ choices: [{ message: { content: o.check ?? '{"ok": false, "problems": ["The legs are cut off."], "fix": "Show the whole chair."}' } }] });
    if (url === 'https://api.meta.ai/v1/images/edits' || url === 'https://api.openai.com/v1/images/edits') return Response.json({ data: [{ b64_json: b64(PNG) }] });
    return new Response('not mocked', { status: 404 });
  };
  return { calls, fetch };
}

function setup(o: Parameters<typeof server>[0] = {}, keys: { ai3d?: boolean; meta?: boolean; openai?: boolean } = { ai3d: true, meta: true, openai: true }) {
  const s = server(o);
  let id = 0;
  const svc = createAi3dObjectService({ fetch: s.fetch, newId: () => `id${++id}`, sleep: () => Promise.resolve(), now: () => 0 });
  if (keys.ai3d) svc.keys.find((k) => k.id === 'ai3d')!.saveKey(KEY, false);
  if (keys.meta) svc.keys.find((k) => k.id === 'meta')!.saveKey(META, false);
  if (keys.openai) svc.keys.find((k) => k.id === 'openai')!.saveKey(OAI, false);
  return { svc, ...s };
}
const image = { bytes: PNG, type: 'image/png' as const };

describe('AI3D objects: the picture is drawn, checked, fixed and approved before any 3D work', () => {
  it('routes, choices, keys, checker and fixers', () => {
    const { svc, calls } = setup();
    expect(svc.routes.map((r) => [r.route, r.draft?.modelLabel ?? null, r.choices?.map((c) => c.id), r.keys])).toEqual([
      ['text-splat', 'Sana Sprint (AI3D)', ['idol-fast', 'idol-render', 'triposplat'], ['ai3d']],
      ['image', null, ['idol-fast', 'idol-render', 'triposplat'], ['ai3d']],
    ]);
    expect(svc.keys.map((k) => k.id)).toEqual(['ai3d', 'meta', 'openai']);
    expect(svc.checker).toEqual({ modelLabel: 'Muse Ember (Meta)', estimateUsd: 0.005, key: 'meta' });
    expect(svc.fixers?.map((f) => [f.id, f.key])).toEqual([['klein', 'ai3d'], ['muse', 'meta'], ['gpt', 'openai']]);
    expect(calls).toEqual([]); // construction calls nothing
  });

  it('draws with Sana Sprint through the page path, with the key and an idempotency key', async () => {
    const { svc, calls } = setup();
    const status: string[] = [];
    const d = await svc.drawPicture!({ route: 'text-splat', prompt: ' a red armchair ', onStatus: (w) => status.push(w) });
    const submit = calls.find((c) => c.url === '/ai3d/v2/jobs')!;
    expect(submit.auth).toBe(`Bearer ${KEY}`);
    expect(submit.idem).toBe('dc-id1');
    expect(submit.json).toMatchObject({ model: 'sana-sprint', input: { image_size: 'square_hd', output_format: 'png' } });
    expect(String((submit.json!['input'] as { prompt: string }).prompt)).toMatch(/^a red armchair\. One single object/);
    expect(calls.at(-1)!.url).toBe('/ai3d/v2/jobs/job-1-sana-sprint/artifacts/x.png');
    expect(d).toMatchObject({ type: 'image/png', prompt: 'a red armchair', modelLabel: 'Sana Sprint (AI3D)', costUsd: 0.005 });
    expect(status).toEqual(expect.arrayContaining(["waiting in AI3D's queue", 'drawing the picture', 'downloading the picture']));
  });

  it('checks a picture with Muse Ember and reads its JSON', async () => {
    const { svc, calls } = setup();
    const c = await svc.checkPicture!({ image, prompt: 'a red armchair' });
    expect(c).toEqual({ ok: false, problems: ['The legs are cut off.'], fix: 'Show the whole chair.', modelLabel: 'Muse Ember (Meta)', costUsd: 0.005 });
    const call = calls[0]!;
    expect(call.url).toBe('https://api.meta.ai/v1/chat/completions');
    expect(call.auth).toBe(`Bearer ${META}`);
    expect(call.json).toMatchObject({ model: 'muse-ember-1.0' });
    expect(JSON.stringify(call.json)).toContain(`data:image/png;base64,${b64(PNG)}`);
  });

  it('fixes with each fixer, each with its own key and nobody else\'s', async () => {
    const { svc, calls } = setup();
    const k = await svc.fixPicture!({ image, prompt: 'a red armchair', instruction: 'Show the whole chair.', fixer: 'klein' });
    expect(k.modelLabel).toBe('FLUX.3 Klein edit (AI3D)');
    expect(calls.map((c) => c.url).slice(0, 2)).toEqual(['/ai3d/v2/uploads', '/ai3d/v2/jobs']);
    expect(calls[1]!.json).toMatchObject({ model: 'flux-3-klein-edit', image_url: 'https://signed.example/pic.png', input: { enable_prompt_expansion: false } });
    expect(String((calls[1]!.json!['input'] as { prompt: string }).prompt)).toMatch(/^Show the whole chair\. Keep it the same a red armchair\./);
    calls.length = 0;
    const m = await svc.fixPicture!({ image, prompt: 'chair', instruction: '', fixer: 'muse' });
    expect([m.modelLabel, calls[0]!.url, calls[0]!.auth, (calls[0]!.json as { model: string }).model]).toEqual(['Muse Image (Meta)', 'https://api.meta.ai/v1/images/edits', `Bearer ${META}`, 'muse-image-1.0']);
    calls.length = 0;
    const g = await svc.fixPicture!({ image, prompt: 'chair', instruction: '', fixer: 'gpt' });
    expect([g.modelLabel, calls[0]!.url, calls[0]!.auth, calls[0]!.form]).toEqual(['GPT Image 2.6 Flare (OpenAI)', 'https://api.openai.com/v1/images/edits', `Bearer ${OAI}`, ['model', 'prompt', 'size', 'quality', 'image']]);
    expect(g.bytes).toEqual(PNG);
  });

  it('makes the splat only from an approved picture, with the chosen model', async () => {
    const { svc, calls } = setup();
    await expect(svc.generate({ route: 'text-splat', prompt: 'chair' })).rejects.toThrow('Draw a picture and approve it first.');
    expect(calls).toEqual([]);
    const r = await svc.generate({ route: 'text-splat', prompt: 'a red chair', image });
    expect(calls.find((c) => c.url === '/ai3d/v2/jobs')!.json).toEqual({ model: 'idol', image_url: 'https://signed.example/pic.png', input: { mode: 'Real photo' } });
    expect(r.files.map((f) => [f.kind, f.format, f.fileName])).toEqual([['splat', 'ply-splat', 'a-red-chair.ply']]);
    expect(r).toMatchObject({ model: 'idol', costUsd: 0.01, preview: PNG });
    calls.length = 0;
    await svc.generate({ route: 'image', prompt: '', image, choice: 'idol-render' });
    expect(calls.find((c) => c.url === '/ai3d/v2/jobs')!.json).toMatchObject({ model: 'idol', input: { mode: 'Synthetic' } });
    calls.length = 0;
    const t = await svc.generate({ route: 'image', prompt: 'lamp', image, choice: 'triposplat' });
    expect(calls.find((c) => c.url === '/ai3d/v2/jobs')!.json).toMatchObject({ model: 'triposplat', input: { output_format: 'ply' } });
    expect(t.costUsd).toBe(0.3);
  });
});

describe('AI3D objects: plain-words failures, never the key', () => {
  it('missing keys are named before any call', async () => {
    const { svc, calls } = setup({}, {});
    await expect(svc.drawPicture!({ route: 'text-splat', prompt: 'chair' })).rejects.toThrow('Add your AI3D key first.');
    await expect(svc.checkPicture!({ image, prompt: 'chair' })).rejects.toThrow('Add your Meta Model API key first.');
    await expect(svc.fixPicture!({ image, prompt: 'chair', instruction: '', fixer: 'gpt' })).rejects.toThrow('Add your OpenAI key first.');
    expect(calls).toEqual([]);
  });

  it('a site without the /ai3d path says so', async () => {
    const { svc } = setup({ html: true });
    await expect(svc.drawPicture!({ route: 'text-splat', prompt: 'chair' })).rejects.toThrow(AI3D_NO_PATH_WORDS);
  });

  it('TripoSplat that AI3D cannot price is explained, and not retried', async () => {
    const { svc, calls } = setup({ submitStatus: 503, submitBody: '{"detail":"model pricing is temporarily unavailable; retry shortly"}' });
    await expect(svc.generate({ route: 'image', prompt: '', image, choice: 'triposplat' })).rejects.toThrow('AI3D cannot price the 3D splat right now, so it did not start. Try again shortly, or pick another model.');
    expect(calls.filter((c) => c.url === '/ai3d/v2/jobs')).toHaveLength(1);
  });

  it('a failed job, an unconfirmed job, and a 402 read as plain words without the key', async () => {
    const f = setup({ jobs: { idol: { status: 'failed', error: `bad ${KEY}` } } });
    const e = (await f.svc.generate({ route: 'image', prompt: '', image }).catch((x: Error) => x)) as Error;
    expect(e.message).toMatch(/^AI3D could not finish the 3D splat/);
    expect(e.message).not.toContain(KEY);
    const u = setup({ jobs: { idol: { status: 'submission_unknown' } } });
    await expect(u.svc.generate({ route: 'image', prompt: '', image })).rejects.toThrow(/nothing was sent twice/);
    const p = setup({ submitStatus: 402 });
    await expect(p.svc.drawPicture!({ route: 'text-splat', prompt: 'chair' })).rejects.toThrow('The AI3D account has no credit left.');
  });

  it('an artifact address off api.ai3d.dev is not fetched', async () => {
    const { svc, calls } = setup({ jobs: { 'sana-sprint': { artifacts: [{ name: 'x.png', role: 'image', download_url: 'https://evil.example/x.png' }] } } });
    await expect(svc.drawPicture!({ route: 'text-splat', prompt: 'chair' })).rejects.toThrow(/not on api\.ai3d\.dev/);
    expect(calls.some((c) => c.url.includes('evil'))).toBe(false);
  });

  it('reads a checker reply in a code fence, and treats an unreadable one as not ok', () => {
    expect(parseCheck('Here:\n```json\n{"ok": true, "problems": []}\n```')).toEqual({ ok: true, problems: [] });
    expect(parseCheck('{"ok": true, "problems": ["x"]}').ok).toBe(false);
    expect(parseCheck('no idea').ok).toBe(false);
  });
});

describe('combineObjectServices', () => {
  it('AI3D serves the splat routes; fal adds picking out and meshes; keys listed once', () => {
    const ai3d = setup().svc;
    const fal = createFalObjectService({ fetch: () => Promise.reject(new Error('no')), indexedDB: undefined, keyStorage: undefined, document: { querySelectorAll: () => [] as never, addEventListener: () => undefined, removeEventListener: () => undefined }, pageUrl: 'https://x/' }, { credentials: createCredentialStore() });
    const both = combineObjectServices(ai3d, fal);
    expect(both.routes.map((r) => [r.route, r.keys.join()])).toEqual([['text-splat', 'ai3d'], ['image', 'ai3d'], ['image-cutout', 'fal'], ['text-mesh', 'fal']]);
    expect(both.keys.map((k) => k.id)).toEqual(['ai3d', 'meta', 'openai', 'fal']);
    expect(both.checker?.modelLabel).toBe('Muse Ember (Meta)');
    expect(both.fixers?.map((f) => f.id)).toEqual(['klein', 'muse', 'gpt']);
  });
});
