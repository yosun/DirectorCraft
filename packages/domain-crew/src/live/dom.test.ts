// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { POLICY_MESSAGE, createBridgeClient, resetPolicyFlag } from './client';
import { TOKEN_KEY, adoptFragmentToken, defaultBridgeUrl, saveBridgeUrl } from './store';

beforeEach(() => {
  resetPolicyFlag();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

describe('connect panel inputs', () => {
  it('takes the pairing token from the address fragment, stores it for this tab and strips it', () => {
    history.replaceState(null, '', '/?domain=crew#kc-bridge=abc_DEF-123');
    expect(adoptFragmentToken()).toBe('abc_DEF-123');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('abc_DEF-123');
    expect(location.hash).toBe('');
    expect(location.search).toBe('?domain=crew');
    expect(adoptFragmentToken()).toBe('abc_DEF-123'); // still known after the fragment is gone
  });
  it('keeps other fragment parts', () => {
    history.replaceState(null, '', '/#a=1&kc-bridge=tok&b=2');
    expect(adoptFragmentToken()).toBe('tok');
    expect(location.hash).toBe('#a=1&b=2');
  });
  it('defaults to the bridge address', () => {
    expect(defaultBridgeUrl()).toBe('http://127.0.0.1:1337');
  });
  it('keeps an address typed under Advanced for later visits, and forgets it when it is the default again', () => {
    saveBridgeUrl('http://127.0.0.1:4242/');
    expect(defaultBridgeUrl()).toBe('http://127.0.0.1:4242');
    saveBridgeUrl('http://127.0.0.1:1337');
    expect(defaultBridgeUrl()).toBe('http://127.0.0.1:1337');
    expect(localStorage.getItem('dc:crew-bridge-url')).toBeNull();
  });
});

describe('a page whose security policy blocks the bridge', () => {
  it('says so in plain words and names both routes', async () => {
    const client = createBridgeClient({
      token: 't',
      fetch: (async () => {
        document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { violatedDirective: "connect-src 'self' blob:" }));
        throw new TypeError('Failed to fetch');
      }) as typeof fetch,
    });
    await expect(client.status()).rejects.toMatchObject({ code: 'blocked-by-policy', message: POLICY_MESSAGE });
    expect(POLICY_MESSAGE).toMatch(/pnpm dev/);
    expect(POLICY_MESSAGE).toMatch(/--serve apps\/host\/dist/);
  });
});
