import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStore } from './cache';
import { createCredentialStore } from './credentials';
import { createFalClient } from './fal';
import { createPipeline, type GenerateRequest } from './pipeline';
import { FAKE_KEY, STYLE, fakeClock, memStorage, makeSprite, raw, rawBytes, workerSlots } from './testkit';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('idle makes zero network calls', () => {
  it('importing the package starts no timer and sends nothing', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.useFakeTimers();
    vi.resetModules();
    await import('./index');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('building every service (credentials, fal client, pipeline) and planning sends nothing', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network is off')));
    const storage = memStorage();
    const creds = createCredentialStore(storage);
    creds.setKey(FAKE_KEY, { remember: true });
    creds.setProxyUrl('https://proxy.example.com/fal');
    const client = createFalClient({ fetch: fetchSpy, credentials: creds, clock: fakeClock() });
    const pipeline = createPipeline({ fal: client, codec: raw, store: createMemoryStore(), clock: fakeClock(), ids: { next: () => 'r' } });
    const req: GenerateRequest = { mode: 'template', slots: workerSlots(), style: STYLE, anchor: await rawBytes(makeSprite({ size: 64 })), seed: 1 };
    await pipeline.plan(req);
    pipeline.planAnchors({ style: STYLE, seed: 1 });
    await pipeline.plan({ ...req, mode: 'freeform', slots: workerSlots().slice(0, 1), freeformPrompt: 'a worker with a hammer' });
    creds.forgetKey();
    client.forgetUploads();
    pipeline.cancel();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(client.limiter.active).toBe(0);
  });

  it('refuses to call fal at all without a key', async () => {
    const fetchSpy = vi.fn();
    const client = createFalClient({ fetch: fetchSpy, credentials: createCredentialStore(), clock: fakeClock() });
    await expect(client.run('fal-ai/nano-banana/edit', { prompt: 'abc' })).rejects.toMatchObject({ kind: 'no_key' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('source hygiene', () => {
  const dir = new URL('.', import.meta.url).pathname;
  const files = readdirSync(dir).filter((f) => /\.(ts|tsx|css)$/.test(f) && !/\.test\.|\.d\.ts$|^testkit/.test(f));
  const text = (f: string): string => readFileSync(join(dir, f), 'utf8');

  it('the panel and its stylesheet hold no colour literals (theme variables only)', () => {
    for (const f of ['ArtStudioPanel.tsx', 'artStudio.css']) {
      for (const line of text(f).split('\n')) {
        const code = line.replace(/\/\*.*?\*\//g, '').replace(/^\s*\/\/.*$/, '');
        expect(code, `${f}: ${line}`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/);
      }
    }
  });

  it('only core, the platform contract and the shared contract are imported from the workspace (never Clerk, never the account add-on), and no module reads a clock or randomness except the system clock', () => {
    for (const f of files) {
      const src = text(f);
      for (const m of src.matchAll(/from ['"](@directorcraft\/[^'"]+)['"]/g)) expect(['@directorcraft/core', '@directorcraft/platform-contract', '@directorcraft/shared'], f).toContain(m[1]);
      expect(src, f).not.toMatch(/['"]@clerk\//);
      expect(src, f).not.toMatch(/Math\.random|crypto\.getRandomValues|crypto\.randomUUID/);
      if (f !== 'fal.ts') expect(src, f).not.toMatch(/Date\.now\(|new Date\(/);
    }
  });

  it('no module logs to the console', () => {
    for (const f of files) expect(text(f), f).not.toMatch(/console\.(log|info|warn|error|debug)/);
  });

  it('only the credential store touches localStorage-style storage', () => {
    for (const f of files.filter((x) => x !== 'credentials.ts')) expect(text(f), f).not.toMatch(/localStorage|sessionStorage/);
  });
});
