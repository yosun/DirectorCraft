import { describe, expect, it } from 'vitest';
import { createCredentialStore } from './credentials';
import { createMemoryStore, parseArtPack, serializeArtPack } from './cache';
import { createFalClient, FalError } from './fal';
import {
  PipelineError, buildJobs, createPipeline, deriveSeed, initialStatus, reduceStatus, selectRefs, stripLayout, type GenerateRequest, type PipelineEvent, type PipelineStatus,
} from './pipeline';
import { getModel } from './models';
import { chromaKey } from './postprocess';
import { FAKE_KEY, STYLE, fakeClock, fakeFal, fakeGateway, makeSprite, makeStripSheet, raw, rawBytes, slot, workerSlots, type FakeGateway } from './testkit';
import { LABEL_AI, type Image, type SlotSpec } from './types';

const WORKER = 'rts-fantasy/highmark/worker';
const goodImage = (_n: number, _endpoint: string, input: Record<string, unknown>): Image => (/grid of 2 by 2/.test(String(input.prompt)) ? makeStripSheet(4, 2, 2, 64) : makeSprite({ size: 128 }));
const badImage = (): Image => makeSprite({ size: 128, height: 0.3 });

async function anchorBytes(): Promise<Uint8Array> {
  return rawBytes(makeSprite({ size: 128 }));
}

async function setup(generate: Parameters<typeof fakeGateway>[0] = goodImage, o: { onRun?: (n: number) => void | Promise<void>; store?: ReturnType<typeof createMemoryStore> } = {}) {
  const gw: FakeGateway = fakeGateway(generate, o.onRun ? { onRun: o.onRun } : {});
  const store = o.store ?? createMemoryStore();
  const events: PipelineEvent[] = [];
  let id = 0;
  const pipeline = createPipeline({ fal: gw, codec: raw, store, clock: fakeClock(), ids: { next: () => `run-${++id}` }, onEvent: (e) => void events.push(e) });
  const req: GenerateRequest = { mode: 'template', slots: workerSlots(), style: STYLE, anchor: await anchorBytes(), seed: 1234, spendCapUsd: 50 };
  return { gw, store, events, pipeline, req };
}

describe('job order and references', () => {
  it('orders one unit base pose, facings, strip, icon, portrait, and leaves mirrored facings out', () => {
    const { groups, derived } = buildJobs(workerSlots());
    expect(groups).toHaveLength(1);
    expect(groups[0]!.map((j) => `${j.role}:${j.slot.key.slice(WORKER.length + 1)}`)).toEqual([
      'base:idle/s', 'direction:idle/se', 'direction:idle/e', 'direction:idle/ne', 'direction:idle/n', 'strip:move/s', 'icon:icon/none', 'portrait:portrait/none',
    ]);
    expect(derived).toEqual([`${WORKER}/idle/sw`]);
    const [base, se, e, , , strip, icon, portrait] = groups[0]!;
    expect(base!.refSlots).toEqual([]);
    expect(se!.refSlots).toEqual([`${WORKER}/idle/s`]); // previous facing is the base pose: no duplicate
    expect(e!.refSlots).toEqual([`${WORKER}/idle/se`, `${WORKER}/idle/s`]);
    expect(strip!.refSlots).toEqual([`${WORKER}/idle/s`]);
    expect(icon!.refSlots).toEqual([]);
    expect(portrait!.needs).toBe(`${WORKER}/idle/s`);
  });

  it('drops references by priority: anchor first, then the previous view, then the base', () => {
    const items = [{ role: 'previous' as const, n: 1 }, { role: 'base' as const, n: 2 }, { role: 'anchor' as const, n: 3 }];
    expect(selectRefs(items, 3).map((i) => i.n)).toEqual([1, 2, 3]);
    expect(selectRefs(items, 2).map((i) => i.n)).toEqual([1, 3]);
    expect(selectRefs(items, 1).map((i) => i.n)).toEqual([3]);
    expect(selectRefs(items, 0)).toEqual([]);
  });

  it('uses a row strip where the model takes N:1 and a grid where it does not', () => {
    expect(stripLayout(getModel('fal-ai/nano-banana-2/edit'), 4)).toEqual({ frames: 4, cols: 4, rows: 1, aspect: '4:1' });
    expect(stripLayout(getModel('fal-ai/nano-banana/edit'), 4)).toEqual({ frames: 4, cols: 2, rows: 2, aspect: '1:1' });
    expect(stripLayout(getModel('fal-ai/nano-banana/edit'), 6)).toMatchObject({ cols: 3, rows: 2 });
    expect(stripLayout(getModel('fal-ai/nano-banana/edit'), 1)).toMatchObject({ cols: 1, rows: 1 });
  });

  it('derives seeds from project seed, slot, tile and attempt without any randomness', () => {
    expect(deriveSeed(1, 'a', 0, 1)).toBe(deriveSeed(1, 'a', 0, 1));
    const seeds = new Set([deriveSeed(1, 'a', 0, 1), deriveSeed(2, 'a', 0, 1), deriveSeed(1, 'b', 0, 1), deriveSeed(1, 'a', 1, 1), deriveSeed(1, 'a', 0, 2)]);
    expect(seeds.size).toBe(5);
    for (const s of seeds) expect(s).toBeLessThanOrEqual(0xffffffff);
  });
});

describe('plan and cost estimate (no network)', () => {
  it('estimates before any call from the brief prices, labelled as an estimate, and calls nothing', async () => {
    const { pipeline, gw, req } = await setup();
    const plan = await pipeline.plan(req);
    expect(gw.calls).toHaveLength(0);
    expect(plan.blockedReason).toBeUndefined();
    expect(plan.jobs).toHaveLength(8);
    expect(plan.derived).toEqual([`${WORKER}/idle/sw`]);
    // base 0.08 + 4 facings x 0.0398 + strip 0.0398 + icon 0.04 + portrait 0.08, times the 1.5 retry factor
    expect(plan.estimate.usd).toBeCloseTo((0.08 + 4 * 0.0398 + 0.0398 + 0.04 + 0.08) * 1.5, 3);
    expect(plan.estimate.maxUsd).toBeGreaterThan(plan.estimate.usd);
    expect(plan.estimate.label).toMatch(/estimate/);
    expect(plan.requiresConfirmation).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/flipping/);
    expect(plan.estimate.byModel['fal-ai/nano-banana-2/edit']).toBeGreaterThan(0);
  });

  it('asks for confirmation over the spending cap, and does not call anything without it', async () => {
    const { pipeline, gw, req } = await setup();
    const over = { ...req, spendCapUsd: 0.3 };
    expect((await pipeline.plan(over)).requiresConfirmation).toBe(true);
    await expect(pipeline.run(over, { confirmed: false })).rejects.toMatchObject({ code: 'needs_confirmation' });
    expect(gw.calls).toHaveLength(0);
    const r = await pipeline.run(over, { confirmed: true });
    expect(r.status).toBe('complete');
  });

  it('blocks template mode without an anchor, an empty selection, and original-art violations, in plain words', async () => {
    const { pipeline, req } = await setup();
    expect((await pipeline.plan({ ...req, anchor: undefined })).blockedReason).toMatch(/style anchor/);
    expect((await pipeline.plan({ ...req, slots: [] })).blockedReason).toMatch(/No slots/);
    const bad = { ...req, slots: [slot('k/a/b/idle/s', { description: 'a Warcraft grunt' })] };
    expect((await pipeline.plan(bad)).blockedReason).toMatch(/Original art only/);
    await expect(pipeline.run({ ...req, anchor: undefined }, { confirmed: true })).rejects.toBeInstanceOf(PipelineError);
  });

  it('prices cached work at zero', async () => {
    const { pipeline, req, store } = await setup();
    await pipeline.run(req, { confirmed: true });
    const again = createPipeline({ fal: fakeGateway(goodImage), codec: raw, store, clock: fakeClock(), ids: { next: () => 'x' } });
    const plan = await again.plan(req);
    expect(plan.jobs.every((j) => j.cached)).toBe(true);
    expect(plan.estimate.usd).toBe(0);
  });
});

describe('running a template', () => {
  it('draws every slot in order with the previous output as a reference, derived seeds and the style anchor', async () => {
    const { pipeline, gw, req, events } = await setup();
    const result = await pipeline.run(req, { confirmed: false });
    expect(result.status).toBe('complete');
    expect(Object.keys(result.slots).sort()).toEqual(req.slots.filter((s) => s.direction !== 'sw').map((s) => s.key).sort());
    expect(Object.values(result.slots).every((s) => s.status === 'accepted')).toBe(true);
    // base pose: anchor only
    expect(gw.runs[0]!.endpoint).toBe('fal-ai/nano-banana-2/edit');
    expect(gw.runs[0]!.input.image_urls).toHaveLength(1);
    expect(gw.runs[0]!.input.seed).toBe(deriveSeed(1234, `${WORKER}/idle/s`, 0, 1));
    // south-east: base pose and anchor
    expect(gw.runs[1]!.endpoint).toBe('fal-ai/nano-banana/edit');
    expect(gw.runs[1]!.input.image_urls).toHaveLength(2);
    expect(String(gw.runs[1]!.input.prompt)).toContain('south-east');
    // east: previous facing, base and anchor
    expect(gw.runs[2]!.input.image_urls).toHaveLength(3);
    expect(String(gw.runs[2]!.input.prompt)).toContain('Image 3 is the strict style reference');
    // every reference was uploaded once per distinct image (the anchor, then each approved raw output)
    expect(gw.uploads.length).toBeGreaterThanOrEqual(5);
    expect(events.filter((e) => e.type === 'plan')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
  });

  it('returns cell-sized frames with team colour, a four-frame strip, and a shared palette', async () => {
    const { pipeline, req } = await setup();
    const { slots } = await pipeline.run(req, { confirmed: false });
    const idle = slots[`${WORKER}/idle/s`]!;
    expect([idle.frames[0]!.width, idle.frames[0]!.height]).toEqual([48, 48]);
    expect(idle.team).toBe(true);
    expect(idle.costUsd).toBeCloseTo(0.08, 4);
    expect(slots[`${WORKER}/move/s`]!.frames).toHaveLength(4);
    expect(slots[`${WORKER}/portrait/none`]!.frames[0]!.width).toBe(64);
    for (const s of Object.values(slots)) expect(s.frames.every((f) => [...f.data].some((v, i) => i % 4 === 3 && v === 255))).toBe(true);
  });

  it('exports an ArtPack whose lookup serves mirrored facings and misses the rest (placeholder fallback)', async () => {
    const { pipeline, req } = await setup();
    const result = await pipeline.run(req, { confirmed: false });
    const manifest = await pipeline.packFromResult(result, { style: STYLE, anchor: req.anchor });
    const pack = parseArtPack(serializeArtPack(manifest));
    expect(pack.manifest.label).toBe(LABEL_AI);
    expect(pack.lookup(`${WORKER}/idle/s`)).toMatchObject({ frames: 1, mirrored: false });
    expect(pack.lookup(`${WORKER}/idle/sw`)).toMatchObject({ mirrored: true });
    expect(pack.lookup(`${WORKER}/move/s`)).toMatchObject({ frames: 4, cell: { w: 48, h: 48 } });
    expect(pack.lookup(`${WORKER}/attack/s`)).toBeUndefined();
    expect(manifest.costUsd).toBeGreaterThan(0.3);
    expect(manifest.models.length).toBeGreaterThan(1);
  });

  it('adds nothing to any journal: the add-on only reports through onEvent', async () => {
    const { pipeline, req, events } = await setup();
    await pipeline.run(req, { confirmed: false });
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(['plan', 'slot', 'spend', 'done']));
  });
});

describe('rejection criteria and retry budget', () => {
  it('retries with a new seed after a rejected picture and accepts the next good one', async () => {
    const { pipeline, gw, req } = await setup((n, e, i) => (n < 2 ? badImage() : goodImage(n, e, i)));
    const { slots } = await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: true });
    const s = slots[`${WORKER}/idle/s`]!;
    expect(s.status).toBe('accepted');
    expect(s.attempts.map((a) => a.attempt)).toEqual([1, 2, 3]);
    expect(s.attempts[0]!.reasons.map((r) => r.code)).toContain('too-small');
    expect(new Set(gw.runs.map((r) => r.input.seed)).size).toBe(3);
    expect(s.costUsd).toBeCloseTo(0.24, 4);
  });

  it('names the earlier picture on every redraw after a rejected one, so hosted generation can draw it again for nothing', async () => {
    const { pipeline, gw, req } = await setup((n, e, i) => (n < 2 ? badImage() : goodImage(n, e, i)));
    await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: true });
    expect(gw.runs.map((r) => r.redrawOf)).toEqual([undefined, 'req-0', 'req-1']);
  });

  it('does not name an earlier picture when the earlier attempt drew nothing', async () => {
    let first = true;
    const { pipeline, gw, req } = await setup((n, e, i) => {
      if (first) {
        first = false;
        throw new Error('the model returned a file nobody can read');
      }
      return goodImage(n, e, i);
    });
    await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: true });
    expect(gw.runs[0]?.redrawOf).toBeUndefined();
    expect(gw.runs[1]?.redrawOf).toBeUndefined();
  });

  it('after the primary attempts it tries the fallback model once', async () => {
    const { pipeline, gw, req } = await setup((n, e, i) => (n < 3 ? badImage() : goodImage(n, e, i)));
    const { slots } = await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: true });
    expect(slots[`${WORKER}/idle/s`]!.status).toBe('accepted');
    expect(gw.runs.map((r) => r.endpoint)).toEqual(['fal-ai/nano-banana-2/edit', 'fal-ai/nano-banana-2/edit', 'fal-ai/nano-banana-2/edit', 'fal-ai/flux-2-pro/edit']);
    expect(slots[`${WORKER}/idle/s`]!.model).toBe('fal-ai/flux-2-pro/edit');
  });

  it('flags a slot for review when nothing passes, keeps the best candidate with plain reasons, and skips what depends on it', async () => {
    const { pipeline, req } = await setup(() => badImage());
    const { slots, status } = await pipeline.run({ ...req, slots: req.slots.filter((s) => s.state === 'idle' && s.direction !== 'sw').slice(0, 2) }, { confirmed: true });
    expect(status).toBe('complete');
    const base = slots[`${WORKER}/idle/s`]!;
    expect(base.status).toBe('rejected');
    expect(base.frames).toHaveLength(1);
    expect(base.reasons.length).toBeGreaterThan(0);
    expect(base.reasons.every((r) => !/^[A-Z_]+$/.test(r.message) && r.message.length > 10)).toBe(true);
    expect(base.attempts).toHaveLength(5); // 3 primary + 2 fallbacks
    expect(slots[`${WORKER}/idle/se`]).toMatchObject({ status: 'skipped', message: expect.stringMatching(/not accepted/) });
  });

  it('a rejected picture can still be exported when the person keeps it, marked needs-review', async () => {
    const { pipeline, req } = await setup(() => badImage());
    const result = await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: true });
    const none = await pipeline.packFromResult(result, { style: STYLE });
    expect(Object.keys(none.slots)).toEqual([]);
    const kept = await pipeline.packFromResult(result, { style: STYLE, includeNeedsReview: true });
    expect(Object.values(kept.slots)[0]).toMatchObject({ needsReview: true });
  });

  it('falls back to fal background removal when the local key leaves green inside the subject', async () => {
    const leaky = makeSprite({ size: 128 });
    for (let y = 50; y < 70; y++) for (let x = 54; x < 74; x++) leaky.data.set([70, 170, 70, 255], (y * 128 + x) * 4); // survives keying: not close enough to the key colour
    const clean = chromaKey(makeSprite({ size: 128 })).image;
    const { pipeline, gw, req } = await setup((_n, endpoint) => (endpoint.includes('birefnet') ? clean : leaky));
    const { slots } = await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: true });
    expect(gw.runs.map((r) => r.endpoint)).toEqual(['fal-ai/nano-banana-2/edit', 'fal-ai/birefnet/v2']);
    expect(slots[`${WORKER}/idle/s`]).toMatchObject({ status: 'accepted' });
    expect(slots[`${WORKER}/idle/s`]!.costUsd).toBeCloseTo(0.083, 4);
  });
});

describe('spend cap, cancel, resume', () => {
  it('stops at the cap when it was not confirmed and keeps what is finished', async () => {
    const { pipeline, req, events } = await setup(() => badImage());
    const four = ['a', 'b', 'c', 'd'].map((n) => slot(`rts-fantasy/highmark/${n}/idle/s`, { roleLabel: n }));
    const small = { ...req, slots: four, spendCapUsd: 0.5 };
    const plan = await pipeline.plan(small);
    expect(plan.estimate.usd).toBeLessThanOrEqual(0.5);
    expect(plan.requiresConfirmation).toBe(false);
    const r = await pipeline.run(small, { confirmed: false });
    expect(r.status).toBe('stopped');
    expect(r.spentUsd).toBeLessThanOrEqual(0.5 + 1e-9);
    expect(events.some((e) => e.type === 'budget-reached')).toBe(true);
    expect(r.message).toMatch(/spending limit/);
    expect(Object.values(r.slots).some((s) => /spending limit/.test(s.message ?? ''))).toBe(true);
  });

  it('cancel stops scheduling, reports cancelled slots, and finished work resumes from the cache with fewer calls', async () => {
    let cancelAt = 3;
    const holder: { p?: Awaited<ReturnType<typeof setup>>['pipeline'] } = {};
    const ctx = await setup(goodImage, { onRun: (n) => { if (n === cancelAt) holder.p?.cancel(); } });
    holder.p = ctx.pipeline;
    const first = await ctx.pipeline.run(ctx.req, { confirmed: false });
    expect(first.status).toBe('cancelled');
    const done = Object.values(first.slots).filter((s) => s.status === 'accepted').length;
    expect(done).toBeGreaterThanOrEqual(3);
    expect(Object.values(first.slots).some((s) => s.status === 'cancelled')).toBe(true);
    const callsBefore = ctx.gw.runs.length;

    cancelAt = -1;
    const gw2 = fakeGateway(goodImage);
    const again = createPipeline({ fal: gw2, codec: raw, store: ctx.store, clock: fakeClock(), ids: { next: () => 'r2' } });
    const second = await again.run(ctx.req, { confirmed: false });
    expect(second.status).toBe('complete');
    expect(gw2.runs.length).toBeLessThan(8);
    expect(gw2.runs.length + callsBefore).toBeGreaterThanOrEqual(8);
    expect(Object.values(second.slots).every((s) => s.status === 'accepted')).toBe(true);
  });

  it('resume: a repeat run makes zero fal calls and zero uploads and gives identical pictures', async () => {
    const a = await setup();
    const first = await a.pipeline.run(a.req, { confirmed: false });
    const gw2 = fakeGateway(goodImage);
    const events: PipelineEvent[] = [];
    const p2 = createPipeline({ fal: gw2, codec: raw, store: a.store, clock: fakeClock(), ids: { next: () => 'r2' }, onEvent: (e) => void events.push(e) });
    const second = await p2.run(a.req, { confirmed: false });
    expect(gw2.calls).toHaveLength(0);
    expect(second.spentUsd).toBe(0);
    for (const [k, s] of Object.entries(first.slots)) expect(second.slots[k]!.frames.map((f) => [...f.data])).toEqual(s.frames.map((f) => [...f.data]));
    expect(events.filter((e) => e.type === 'slot' && e.state === 'cache-hit').length).toBeGreaterThan(0);
  });

  it('a full or blocked cache does not lose the picture that was just paid for', async () => {
    const store = createMemoryStore();
    store.put = () => Promise.reject(new Error('quota'));
    const { pipeline, req } = await setup(goodImage, { store });
    const r = await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: false });
    expect(r.slots[`${WORKER}/idle/s`]!.status).toBe('accepted');
  });

  it('only one run at a time', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { pipeline, req } = await setup(goodImage, { onRun: () => gate });
    const first = pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: false });
    await new Promise((r) => setTimeout(r, 0));
    await expect(pipeline.run(req, { confirmed: false })).rejects.toMatchObject({ code: 'busy' });
    release();
    await first;
  });
});

describe('failures', () => {
  it('an auth error stops the whole run with a plain message and no further calls', async () => {
    const { pipeline, gw, req } = await setup(() => { throw new FalError('auth'); });
    const r = await pipeline.run(req, { confirmed: false });
    expect(r.status).toBe('error');
    expect(r.message).toMatch(/did not accept the key/);
    expect(gw.runs).toHaveLength(1);
    expect(Object.values(r.slots).filter((s) => s.status === 'skipped' || s.status === 'failed').length).toBe(Object.keys(r.slots).length);
  });

  it('a content-policy refusal fails that slot only, with a plain message, and is not retried', async () => {
    const { pipeline, gw, req } = await setup((n, e, i) => { if (String(i.prompt).includes('highmark worker')) throw new FalError('content_policy'); return goodImage(n, e, i); });
    const two = { ...req, slots: [...req.slots.slice(0, 1), slot('rts-fantasy/highmark/miner/idle/s', { roleLabel: 'Miner' })] };
    const r = await pipeline.run(two, { confirmed: false });
    expect(r.slots[`${WORKER}/idle/s`]).toMatchObject({ status: 'failed', message: expect.stringMatching(/refused this prompt/) });
    expect(r.slots['rts-fantasy/highmark/miner/idle/s']!.status).toBe('accepted');
    expect(gw.runs.filter((x) => x.input.seed === deriveSeed(1234, `${WORKER}/idle/s`, 0, 2))).toHaveLength(0);
  });

  it('a transient failure counts as an attempt and the next one is drawn', async () => {
    const { pipeline, req } = await setup((n, e, i) => { if (n === 0) throw new FalError('server'); return goodImage(n, e, i); });
    const r = await pipeline.run({ ...req, slots: req.slots.slice(0, 1) }, { confirmed: false });
    expect(r.slots[`${WORKER}/idle/s`]).toMatchObject({ status: 'accepted' });
    expect(r.slots[`${WORKER}/idle/s`]!.attempts).toHaveLength(2);
  });
});

describe('freeform mode', () => {
  const free = (anchor?: Uint8Array): GenerateRequest => ({ mode: 'freeform', slots: [slot('free/one', { kind: 'freeform', direction: 'none', roleLabel: 'Banner bearer' })], style: STYLE, freeformPrompt: 'a banner-bearer with a long red cape', anchor, seed: 5, spendCapUsd: 5 });

  it('draws one slot from free text plus the style lock and the anchor', async () => {
    const { pipeline, gw } = await setup();
    const r = await pipeline.run(free(await anchorBytes()), { confirmed: false });
    expect(r.slots['free/one']).toMatchObject({ status: 'accepted' });
    expect(gw.runs).toHaveLength(1);
    expect(String(gw.runs[0]!.input.prompt)).toContain('a banner-bearer with a long red cape');
    expect(String(gw.runs[0]!.input.prompt)).toContain('strict style reference');
    expect(gw.runs[0]!.input.image_urls).toHaveLength(1);
  });

  it('without an anchor it uses a text-to-image model and says so', async () => {
    const { pipeline, gw } = await setup();
    const plan = await pipeline.plan(free());
    expect(plan.warnings.join(' ')).toMatch(/words alone/);
    await pipeline.run(free(), { confirmed: false });
    expect(gw.runs[0]!.endpoint).toBe('fal-ai/nano-banana-2');
    expect(gw.runs[0]!.input).not.toHaveProperty('image_urls');
    expect(gw.uploads).toHaveLength(0);
  });

  it('needs words and exactly one slot', async () => {
    const { pipeline } = await setup();
    expect((await pipeline.plan({ ...free(), freeformPrompt: ' ' })).blockedReason).toMatch(/few words/);
    expect((await pipeline.plan({ ...free(), slots: [] })).blockedReason).toMatch(/exactly one slot/);
  });
});

describe('terrain tiles and anchors', () => {
  it('draws each tile variant as its own call with its own seed and stretches it to the tile size', async () => {
    const flat = { data: new Uint8ClampedArray(64 * 64 * 4).fill(120), width: 64, height: 64 } as Image;
    flat.data.forEach((_, i) => (flat.data[i] = i % 4 === 3 ? 255 : 90 + ((i >> 2) % 7) * 3));
    const { pipeline, gw, req } = await setup(() => flat);
    const terrain = slot('rts-fantasy/neutral/terrain:grass/terrain-tile/none', { kind: 'terrain', state: 'terrain-tile', direction: 'none', frames: 2, size: { w: 32, h: 32 }, roleLabel: 'Grass', faction: 'neutral' });
    const r = await pipeline.run({ ...req, slots: [terrain] }, { confirmed: false });
    expect(gw.runs.map((x) => x.endpoint)).toEqual(['fal-ai/flux-2-pro', 'fal-ai/flux-2-pro']);
    expect(new Set(gw.runs.map((x) => x.input.seed)).size).toBe(2);
    expect(r.slots[terrain.key]).toMatchObject({ status: 'accepted' });
    expect(r.slots[terrain.key]!.frames).toHaveLength(2);
    expect([r.slots[terrain.key]!.frames[0]!.width, r.slots[terrain.key]!.frames[0]!.height]).toEqual([32, 32]);
  });

  it('plans and draws anchor candidates with different seeds and a 3:2 sheet', async () => {
    const { pipeline, gw } = await setup();
    const plan = pipeline.planAnchors({ style: STYLE, seed: 9, faction: 'highmark' });
    expect(plan).toMatchObject({ count: 4, model: 'fal-ai/nano-banana-pro', requiresConfirmation: false });
    expect(plan.estimate.usd).toBeCloseTo(0.6, 4);
    expect(gw.calls).toHaveLength(0);
    const out = await pipeline.generateAnchors({ style: STYLE, seed: 9, faction: 'highmark' }, { confirmed: false });
    expect(out).toHaveLength(4);
    expect(new Set(out.map((c) => c.id)).size).toBe(4);
    expect(new Set(gw.runs.map((r) => r.input.seed)).size).toBe(4);
    expect(gw.runs.every((r) => r.input.aspect_ratio === '3:2' && String(r.input.prompt).includes('style reference sheet'))).toBe(true);
  });

  it('asks for confirmation when the anchors cost more than the cap', async () => {
    const { pipeline, gw } = await setup();
    await expect(pipeline.generateAnchors({ style: STYLE, seed: 9, spendCapUsd: 0.3 }, { confirmed: false })).rejects.toMatchObject({ code: 'needs_confirmation' });
    expect(gw.calls).toHaveLength(0);
  });
});

describe('status reducer', () => {
  it('folds events into the panel status', async () => {
    const { pipeline, req, events } = await setup();
    await pipeline.run(req, { confirmed: false });
    const status = events.reduce<PipelineStatus>(reduceStatus, initialStatus());
    expect(status.phase).toBe('done');
    expect(status.spentUsd).toBeGreaterThan(0);
    expect(status.slots[`${WORKER}/idle/s`]!.state).toBe('accepted');
    expect(status.slots[`${WORKER}/idle/sw`]!.state).toBe('derived');
  });
});

describe('a key never leaks, end to end (real fal client over a fake server)', () => {
  it('appears in no event, plan, result, cache key or meta, export or error, and only on the allowed hosts', async () => {
    const server = fakeFal({ image: () => rawBytes(makeSprite({ size: 128 })), statuses: ['COMPLETED'] });
    const clock = fakeClock();
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    const client = createFalClient({ fetch: server.fetch, credentials: creds, clock });
    const store = createMemoryStore();
    const events: PipelineEvent[] = [];
    const pipeline = createPipeline({ fal: client, codec: raw, store, clock, ids: { next: () => 'run' }, onEvent: (e) => void events.push(e) });
    const req: GenerateRequest = { mode: 'template', slots: workerSlots().slice(0, 3), style: STYLE, anchor: await anchorBytes(), seed: 3, spendCapUsd: 50 };
    const plan = await pipeline.plan(req);
    const result = await pipeline.run(req, { confirmed: false });
    expect(result.status).toBe('complete');
    const manifest = await pipeline.packFromResult(result, { style: STYLE, anchor: req.anchor });
    const exported = serializeArtPack(manifest, [FAKE_KEY]);
    const strip = (r: typeof result) => JSON.stringify({ ...r, slots: Object.fromEntries(Object.entries(r.slots).map(([k, s]) => [k, { ...s, frames: s.frames.length }])) });
    const keys = await store.keys();
    const metas = await Promise.all(keys.map(async (k) => JSON.stringify((await store.get(k))!.meta)));
    const everything = [JSON.stringify(events), JSON.stringify(plan), strip(result), exported, keys.join(), metas.join(), JSON.stringify(manifest)].join('\n');
    expect(everything).not.toContain('s3cr3t');
    expect(everything).not.toContain('fakeid1234');
    for (const r of server.requests) {
      const host = new URL(r.url).host;
      if (!['queue.fal.run', 'rest.fal.ai', 'api.fal.ai'].includes(host)) expect(JSON.stringify(r.headers)).not.toContain('s3cr3t');
      expect(r.url).not.toContain('s3cr3t');
      expect(typeof r.body === 'string' ? r.body : '').not.toContain('s3cr3t');
    }
    expect(server.requests.some((r) => r.headers.authorization === `Key ${FAKE_KEY}`)).toBe(true);
  });

  it('a failing run with a key-echoing server shows only plain text in results and events', async () => {
    const server = fakeFal({ submit: () => ({ status: 401, json: { detail: `invalid ${FAKE_KEY}` } }) });
    const creds = createCredentialStore();
    creds.setKey(FAKE_KEY);
    const clock = fakeClock();
    const events: PipelineEvent[] = [];
    const pipeline = createPipeline({ fal: createFalClient({ fetch: server.fetch, credentials: creds, clock }), codec: raw, store: createMemoryStore(), clock, ids: { next: () => 'r' }, onEvent: (e) => void events.push(e) });
    const req: GenerateRequest = { mode: 'template', slots: workerSlots().slice(0, 2), style: STYLE, anchor: await anchorBytes(), seed: 3, spendCapUsd: 50 };
    const r = await pipeline.run(req, { confirmed: false });
    expect(r.status).toBe('error');
    expect(JSON.stringify([events, r.message, Object.values(r.slots).map((s) => s.message)])).not.toContain('s3cr3t');
    expect(r.message).toBe('fal did not accept the key. It may be wrong, expired, or not allowed to use this model.');
  });
});

describe('jobs from mixed slot lists', () => {
  it('groups buildings with stages after the finished building and keeps nodes apart', () => {
    const b = (state: string, over: Partial<SlotSpec> = {}): SlotSpec => slot(`r/f/hall/${state}/none`, { kind: 'building', state, direction: 'none', size: { w: 128, h: 128 }, roleLabel: 'Hall', frames: 1, ...over });
    const { groups } = buildJobs([b('construct-2'), b('idle'), b('die'), b('construct-1'), slot('r/neutral/node-mined/idle/none', { kind: 'node', direction: 'none', faction: 'neutral' })]);
    expect(groups).toHaveLength(2);
    const hall = groups.find((g) => g[0]!.slot.key.includes('hall'))!;
    expect(hall.map((j) => `${j.role}:${j.slot.state}`)).toEqual(['building:idle', 'stage:construct-1', 'stage:construct-2', 'stage:die']);
    expect(hall[1]!.refSlots).toEqual(['r/f/hall/idle/none']);
  });
});
