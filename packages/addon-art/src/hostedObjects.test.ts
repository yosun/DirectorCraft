import { describe, expect, it } from 'vitest';
import { combineObjectServices } from '@directorcraft/shared';
import { createAi3dObjectService } from './ai3dObjects';
import { createHostedObjectService, withHostedFallback } from './hostedObjects';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);
const image = { bytes: PNG, type: 'image/png' as const };
const STATUS = { ok: true, services: { ai3d: true, meta: true, openai: false }, dailyBudgetUsd: 10, visitorDailyUsd: 1, spentTodayUsd: 0.5 };

function server(o: { status?: unknown; statusHtml?: boolean; fail?: { path: string; status: number; message: string } } = {}) {
  const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
  let polls = 0;
  const fetch = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null });
    if (o.fail && url.endsWith(o.fail.path)) return Response.json({ error: { code: 'x', message: o.fail.message } }, { status: o.fail.status });
    if (url === '/api/gen/status') return o.statusHtml ? new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) : Response.json(o.status ?? STATUS);
    if (url === '/api/gen/draw' || url === '/api/gen/splat') return Response.json({ job: url.endsWith('draw') ? 'tok-draw' : 'tok-splat' }, { status: 202 });
    if (url === '/api/gen/check') return Response.json({ ok: true, problems: [] });
    if (url === '/api/gen/fix') return Response.json({ image: { type: 'image/png', data: btoa(String.fromCharCode(...PNG)) } });
    if (url.startsWith('/api/gen/jobs/')) {
      polls++;
      const splat = url.includes('splat');
      return Response.json(polls % 2 ? { status: 'running', files: [] } : { status: 'succeeded', files: [{ name: splat ? 'idol.ply' : 'p.png', role: splat ? 'splat' : 'image', content_type: splat ? 'application/octet-stream' : 'image/png', token: splat ? 'f-splat' : 'f-img' }] });
    }
    if (url === '/api/gen/files/f-img') return new Response(PNG);
    if (url === '/api/gen/files/f-splat') return new Response('ply\nsplat');
    return new Response('nope', { status: 404 });
  };
  return { calls, fetch };
}
const make = (o?: Parameters<typeof server>[0]) => {
  const s = server(o);
  return { ...s, svc: createHostedObjectService({ fetch: s.fetch, sleep: () => Promise.resolve(), now: () => 0 }) };
};

describe('hosted objects: the page talks only to its own server, with no key', () => {
  it('draws, checks, fixes and makes the splat through /api/gen', async () => {
    const { svc, calls } = make();
    expect(calls).toEqual([]); // construction calls nothing
    expect(svc.keys).toEqual([]);
    expect(svc.routes.every((r) => r.keys.length === 0)).toBe(true);
    const d = await svc.drawPicture!({ route: 'text-splat', prompt: ' armchair ' });
    expect(d).toMatchObject({ type: 'image/png', prompt: 'armchair', modelLabel: 'Sana Sprint (AI3D)' });
    expect(calls.map((c) => c.url)).toEqual(['/api/gen/draw', '/api/gen/jobs/tok-draw', '/api/gen/jobs/tok-draw', '/api/gen/files/f-img']);
    expect(await svc.checkPicture!({ image, prompt: 'armchair' })).toMatchObject({ ok: true, problems: [] });
    const f = await svc.fixPicture!({ image, prompt: 'armchair', instruction: 'legs', fixer: 'muse' });
    expect(f).toMatchObject({ modelLabel: 'Muse Image (Meta)', bytes: PNG });
    expect(calls.find((c) => c.url === '/api/gen/fix')!.body).toEqual({ fixer: 'muse', prompt: 'armchair', instruction: 'legs', image: { type: 'image/png', data: btoa(String.fromCharCode(...PNG)) } });
    const r = await svc.generate({ route: 'text-splat', prompt: 'a red chair', image, choice: 'idol-fast' });
    expect(calls.find((c) => c.url === '/api/gen/splat')!.body).toMatchObject({ choice: 'idol-fast' });
    expect(r.files.map((x) => [x.kind, x.format, x.fileName])).toEqual([['splat', 'ply-splat', 'a-red-chair.ply']]);
    expect(calls.every((c) => c.url.startsWith('/api/gen/'))).toBe(true);
  });

  it("the server's plain words reach the person (budget used up)", async () => {
    const { svc } = make({ fail: { path: '/draw', status: 429, message: "You have used today's free allowance ($1). It starts again at midnight UTC." } });
    await expect(svc.drawPicture!({ route: 'text-splat', prompt: 'x' })).rejects.toThrow("You have used today's free allowance ($1).");
  });

  it('status shapes what is offered: fixers without a server key are left out, and the notice says who pays', async () => {
    const { svc } = make();
    expect(await svc.blockedReason()).toBeNull();
    expect(svc.fixers?.map((f) => f.id)).toEqual(['klein', 'muse']);
    expect(svc.notice).toBe('Free to try: this site pays, up to $1 a day for each visitor and $10 a day in all. No key needed.');
    const spent = make({ status: { ...STATUS, spentTodayUsd: 10 } });
    expect(await spent.svc.blockedReason()).toMatch(/budget for everyone \(\$10\) is used up/);
  });

  it('a picture over 4 MB is refused before sending', async () => {
    const { svc, calls } = make();
    await expect(svc.generate({ route: 'image', prompt: '', image: { bytes: new Uint8Array(4 * 1024 * 1024 + 1), type: 'image/png' } })).rejects.toThrow('Use a picture under 4 MB.');
    expect(calls).toEqual([]);
  });
});

describe('withHostedFallback', () => {
  const own = () => {
    const svc = createAi3dObjectService({ fetch: () => Promise.reject(new Error('no')), newId: () => 'x' });
    return svc;
  };
  it('uses the server when it answers, and the own keys when it does not', async () => {
    const yes = withHostedFallback(make().svc, own());
    expect(yes.keys.map((k) => k.id)).toEqual(['ai3d', 'meta', 'openai']); // before the first look: own keys
    let heard = 0;
    yes.subscribe(() => heard++);
    expect(await yes.blockedReason()).toBeNull();
    expect(heard).toBeGreaterThan(0);
    expect(yes.keys).toEqual([]);
    expect(yes.notice).toMatch(/^Free to try/);

    const no = withHostedFallback(make({ statusHtml: true }).svc, own());
    await no.blockedReason();
    expect(no.keys.map((k) => k.id)).toEqual(['ai3d', 'meta', 'openai']);
    expect(no.notice).toBeUndefined();
  });

  it('combined with fal, the routes and keys follow the switch', async () => {
    const both = combineObjectServices(withHostedFallback(make().svc, own()), { ...own(), routes: [], keys: [] });
    await both.blockedReason();
    expect(both.routes.map((r) => [r.route, r.keys.join()])).toEqual([['text-splat', ''], ['image', '']]);
    expect(both.notice).toMatch(/^Free to try/);
  });
});
