import { buildArtPackManifest, DEFAULT_STYLE_GUIDE, LABEL_AI, serializeArtPack, StyleGuideSchema, createRawCodec } from '@directorcraft/addon-art';
import { createFakeIdbFactory } from '@directorcraft/core';
import { enumerateArtSlots, getRuleset } from '@directorcraft/domain-rts';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { falPreviewCsp } from '../csp';
import { ArtDrawer } from './ArtDrawer';
import { CSP_BLOCKED_WORDS, createStudio, slotSpecsFor, styleGuideFor, type StudioEnv } from './artStudio';
import { createHostDb } from './hostDb';
import type { RtsSession } from './registry';

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
  vi.restoreAllMocks();
});
beforeEach(() => localStorage.clear());

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const packText = (slotKey = 'rts-fantasy/highmark/serf/idle/s') =>
  serializeArtPack(buildArtPackManifest({ styleGuide: DEFAULT_STYLE_GUIDE, createdAt: 1, slots: { [slotKey]: { png, frames: 1, cell: { w: 64, h: 64 }, team: false, model: 'm', costUsd: 0.1, needsReview: false } } }));

function mk(over: Partial<StudioEnv> & { headers?: Record<string, string> } = {}) {
  const fetchSpy = vi.fn(async (_u: string, _i?: RequestInit) => new Response('', { status: 200, headers: over.headers ?? {} }));
  const idb = createFakeIdbFactory();
  const downloads: { name: string; text: string }[] = [];
  const env: StudioEnv = {
    fetch: fetchSpy,
    indexedDB: idb as never,
    localStorage,
    document,
    pageUrl: 'https://example.org/',
    codec: createRawCodec(),
    now: () => 1000,
    download: (name, text) => void downloads.push({ name, text }),
    ...over,
  };
  const applied: unknown[] = [];
  const db = createHostDb(idb);
  const studio = createStudio({
    domain: 'rts-fantasy',
    ruleset: getRuleset('rts-fantasy'),
    env,
    db,
    packKey: 'artpack:rts-fantasy',
    apply: (a) => void applied.push(a),
    decode: async () => ({ width: 64, height: 64 }) as never,
  });
  return { studio, fetchSpy, downloads, applied, db, env, idb };
}

const falCalls = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.filter((c) => /fal\./.test(String(c[0])));

describe('art slots and style guide come from the ruleset', () => {
  it.each(['rts-fantasy', 'rts-scifi'] as const)('%s: every art slot maps to a slot spec with its own key, size and frames', (id) => {
    const rs = getRuleset(id);
    const table = enumerateArtSlots(rs).slots;
    const specs = slotSpecsFor(rs);
    expect(specs.map((s) => s.key)).toEqual(table.map((s) => s.id));
    expect(specs.every((s, i) => s.frames === table[i]!.frames && s.size.w === table[i]!.cell.w && s.styleGuideId === id)).toBe(true);
    expect(specs.some((s) => s.kind === 'unit') && specs.some((s) => s.kind === 'building') && specs.some((s) => s.kind === 'terrain') && specs.some((s) => s.kind === 'icon')).toBe(true);
    // roles are named by the unit or building, not by the role id
    expect(specs.find((s) => s.key.includes('/worker/') && s.state === 'idle')!.roleLabel).not.toMatch(/worker/i);
    const style = styleGuideFor(rs);
    expect(StyleGuideSchema.safeParse(style).success).toBe(true);
    expect(style.name).toBe(rs.name);
  });
});

describe('Art Studio makes no network call until Generate (fetch spy)', () => {
  it('creating the studio, loading, estimating and choosing models call no fetch at all', async () => {
    const t = mk();
    await t.studio.start();
    t.studio.estimateAnchors();
    t.studio.setModel('strip', 'fal-ai/nano-banana-2/edit');
    t.studio.setSpendCap(2);
    await t.studio.estimate({ mode: 'template', slotKeys: [t.studio.getState().slots[0]!.key] });
    expect(t.fetchSpy).not.toHaveBeenCalled();
  });

  it('mounting the drawer (the page the person sees) calls neither the injected fetch nor window.fetch', async () => {
    const globalFetch = vi.spyOn(globalThis, 'fetch');
    const t = mk();
    const session = { id: 'rts-fantasy' } as RtsSession;
    render(<ArtDrawer session={session} onClose={() => {}} studio={t.studio} />);
    expect(screen.getByRole('dialog', { name: 'Art Studio' })).toBeTruthy();
    expect(screen.getByText(/Nothing is sent until you press a Generate button/)).toBeTruthy();
    expect(screen.getByText(/No generated art is in use yet/)).toBeTruthy();
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(t.fetchSpy).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('with the deployed policy (a <meta> or a header) Generate explains it in plain words and sends nothing to fal', async () => {
    document.head.innerHTML = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' blob:">`;
    const t = mk();
    expect(t.studio.saveKey('0123abcd:secretsecret', false)).toBeUndefined();
    await t.studio.generateAnchors({ confirmed: true });
    expect(t.studio.getState().error).toBe(CSP_BLOCKED_WORDS);
    expect(CSP_BLOCKED_WORDS).toMatch(/security policy blocks it.*Run locally or ask the owner to allow queue\.fal\.run/);
    await t.studio.generate({ mode: 'freeform', slotKeys: [t.studio.getState().slots[0]!.key], freeformPrompt: 'a test' }, { confirmed: true });
    expect(t.studio.getState().error).toBe(CSP_BLOCKED_WORDS);
    expect(falCalls(t.fetchSpy)).toHaveLength(0);
  });

  it('a policy header on the page itself is read too (one same-site request, never fal)', async () => {
    const t = mk({ headers: { 'content-security-policy': "default-src 'self'; connect-src 'self' blob:" } });
    t.studio.saveKey('0123abcd:secretsecret', false);
    await t.studio.generateAnchors({ confirmed: true });
    expect(t.studio.getState().error).toBe(CSP_BLOCKED_WORDS);
    expect(t.fetchSpy.mock.calls.map((c) => [String(c[0]), (c[1] as RequestInit | undefined)?.method])).toEqual([['https://example.org/', 'HEAD']]);
  });

  it('the opt-in preview policy is not read as blocking: Generate goes on to the add-on (no policy message)', async () => {
    document.head.innerHTML = `<meta http-equiv="Content-Security-Policy" content="${falPreviewCsp()}">`;
    const t = mk();
    t.studio.saveKey('0123abcd:secretsecret', false);
    t.fetchSpy.mockImplementation(async () => {
      throw new TypeError('offline in this test');
    });
    // the key was saved, so the add-on tries fal; the injected fetch refuses (this test never leaves the machine)
    const p = t.studio.generateAnchors({ confirmed: true });
    await vi.waitFor(() => expect(falCalls(t.fetchSpy).length).toBeGreaterThan(0), { timeout: 5000 });
    expect(t.studio.getState().error).not.toBe(CSP_BLOCKED_WORDS);
    t.studio.cancel();
    void p.catch(() => {});
  }, 15_000);

  it("the browser's own violation report is explained the same way", async () => {
    const t = mk();
    const ev = Object.assign(new Event('securitypolicyviolation'), { violatedDirective: 'connect-src', blockedURI: 'https://queue.fal.run/fal-ai/x' });
    act(() => void document.dispatchEvent(ev));
    expect(t.studio.getState().error).toBe(CSP_BLOCKED_WORDS);
    t.studio.dispose();
  });
});

describe('art packs: stored in IndexedDB, swapped in live, placeholders when absent', () => {
  it('importing a pack stores it, hands decoded art to the renderer, and a new studio restores it', async () => {
    const t = mk();
    await t.studio.importPack({ size: packText().length, text: async () => packText() });
    expect(t.studio.getState().error).toBeNull();
    expect(t.studio.getState().packSlots).toBe(1);
    expect(t.applied).toHaveLength(1);
    const art = t.applied[0] as { lookup: (k: string) => unknown };
    expect(art.lookup('rts-fantasy/highmark/serf/idle/s')).toBeTruthy();
    expect(art.lookup('rts-fantasy/highmark/serf/move/s')).toBeUndefined(); // missing slot: the renderer draws its placeholder
    // reload of the page: a new studio on the same database
    const again = createStudio({ domain: 'rts-fantasy', ruleset: getRuleset('rts-fantasy'), env: t.env, db: t.db, packKey: 'artpack:rts-fantasy', apply: (a) => void t.applied.push(a), decode: async () => ({ width: 64, height: 64 }) as never });
    await again.start();
    expect(again.getState().packSlots).toBe(1);
    expect(t.applied).toHaveLength(2);
    expect(t.fetchSpy).not.toHaveBeenCalled();
    // the label is the only one generated art may carry
    expect(JSON.parse(packText()).label).toBe(LABEL_AI);
  });

  it.each([
    ['not JSON', 'nope {', /not an art pack/],
    ['an unrelated JSON file', '{"a":1}', /not a DirectorCraft art pack/],
    ['too large', 'x', /too large/],
  ])('a pack file that is %s is refused in words and nothing is replaced', async (_n, text, re) => {
    const t = mk();
    await t.studio.importPack({ size: text === 'x' ? 101 * 1024 * 1024 : text.length, text: async () => text });
    expect(t.studio.getState().error).toMatch(re);
    expect(t.applied).toHaveLength(0);
    expect(t.studio.getState().packSlots).toBe(0);
  });

  it('Go back to placeholder art removes the stored pack and clears the renderer', async () => {
    const t = mk();
    await t.studio.importPack({ size: 10, text: async () => packText() });
    await t.studio.removePack();
    expect(t.applied.at(-1)).toBeUndefined();
    expect(await t.db.text('artpack:rts-fantasy')).toBeUndefined();
    expect(t.studio.getState().packSlots).toBe(0);
  });

  it('exporting with nothing generated says so; exporting a pack downloads it and never carries a key', async () => {
    const t = mk();
    t.studio.exportPack();
    expect(t.studio.getState().error).toMatch(/no generated art/);
    t.studio.saveKey('0123abcd:secretsecret', true);
    await t.studio.importPack({ size: 10, text: async () => packText() });
    t.studio.exportPack();
    expect(t.downloads).toHaveLength(1);
    expect(t.downloads[0]!.name).toBe('rts-fantasy-art-pack.json');
    expect(t.downloads[0]!.text).not.toContain('secretsecret');
  });

  it('a full browser disk while saving a pack is reported in words and the renderer keeps what it had', async () => {
    const t = mk();
    t.idb.failNextWrites(1);
    await t.studio.importPack({ size: 10, text: async () => packText() });
    expect(t.studio.getState().error).toMatch(/no room left|could not store/);
    expect(t.applied).toHaveLength(0);
  });
});
