import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPublishableKey, NOT_CONFIGURED_WORDS, readPlatformConfig } from './config';

describe('platform config', () => {
  it('with no key accounts are off and the API base is /api', () => {
    expect(readPlatformConfig({})).toEqual({ publishableKey: undefined, apiBase: '/api' });
    expect(readPlatformConfig({ VITE_CLERK_PUBLISHABLE_KEY: '   ' }).publishableKey).toBeUndefined();
  });
  it('accepts a publishable key and trims the API base', () => {
    const k = `pk_test_${btoa('example.clerk.accounts.dev$')}`;
    expect(readPlatformConfig({ VITE_CLERK_PUBLISHABLE_KEY: ` ${k} `, VITE_PLATFORM_API_BASE: 'https://api.example.com/api///' })).toEqual({ publishableKey: k, apiBase: 'https://api.example.com/api' });
  });
  it('never accepts a secret key or junk as the publishable key', () => {
    for (const bad of ['sk_test_abcdefghijklmnop', 'rk_live_abcdefghijklmnop', 'pk_test_', 'pk_live_short', 'hello']) {
      expect(isPublishableKey(bad), bad).toBe(false);
      expect(readPlatformConfig({ VITE_CLERK_PUBLISHABLE_KEY: bad }).publishableKey).toBeUndefined();
    }
  });
  it('says in plain words that accounts are off and BYOK still works', () => {
    expect(NOT_CONFIGURED_WORDS).toMatch(/Accounts are not configured in this build/);
    expect(NOT_CONFIGURED_WORDS).toMatch(/own fal key/);
  });
});

describe('the default path never loads account code (static)', () => {
  const src = (f: string): string => readFileSync(resolve(import.meta.dirname, '..', f), 'utf8');
  const staticImports = (text: string): string[] => [...text.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gms)].filter((m) => !/^\s*import\s+type\b/.test(m[0])).map((m) => m[1]!);
  it('App.tsx, the studio, the drawer and the bridge import neither Clerk nor addon-account as values', () => {
    for (const f of ['App.tsx', 'rts/artStudio.ts', 'rts/ArtDrawer.tsx', 'account/bridge.ts', 'account/config.ts', 'main.tsx']) {
      for (const spec of staticImports(src(f))) {
        expect(spec, f).not.toMatch(/^@clerk\//);
        expect(spec, f).not.toBe('@directorcraft/addon-account');
      }
    }
  });
  it('the account chunk is reached only through a lazy glob, so the page also builds without it', () => {
    expect(src('App.tsx')).toMatch(/import\.meta\.glob<.*>\('\.\/account\/AccountRoot\.tsx'\)/);
    expect(src('App.tsx')).toMatch(/lazy\(loadAccountRoot\)/);
    expect(src('App.tsx')).not.toMatch(/import\(['"]\.\/account\/AccountRoot/);
  });
});
