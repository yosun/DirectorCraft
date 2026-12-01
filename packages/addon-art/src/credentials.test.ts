import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CredentialError, KEY_STORAGE_NAME, PROXY_STORAGE_NAME, createCredentialStore, hostAllowedForKey, isMediaUrl, keyProblem, parseProxyUrl, redact } from './credentials';
import { FAKE_KEY, memStorage } from './testkit';

describe('credential store', () => {
  it('keeps the key in memory only unless the person asks to remember it', () => {
    const storage = memStorage();
    const s = createCredentialStore(storage);
    expect(s.setKey(FAKE_KEY)).toEqual({ remembered: false });
    expect(s.getKey()).toBe(FAKE_KEY);
    expect(storage.data.size).toBe(0);
    expect(s.isRemembered()).toBe(false);
  });

  it('stores a remembered key only in localStorage under the documented name, and restores it', () => {
    const storage = memStorage();
    createCredentialStore(storage).setKey(FAKE_KEY, { remember: true });
    expect([...storage.data.keys()]).toEqual([KEY_STORAGE_NAME]);
    expect(KEY_STORAGE_NAME).toBe('directorcraft.addon-art.fal-key');
    const again = createCredentialStore(storage);
    expect(again.getKey()).toBe(FAKE_KEY);
    expect(again.isRemembered()).toBe(true);
  });

  it('forget key removes it from memory and storage and tells subscribers', () => {
    const storage = memStorage();
    const s = createCredentialStore(storage);
    let calls = 0;
    s.subscribe(() => void calls++);
    s.setKey(FAKE_KEY, { remember: true });
    s.forgetKey();
    expect(s.hasKey()).toBe(false);
    expect(storage.data.size).toBe(0);
    expect(calls).toBe(2);
    expect(createCredentialStore(storage).hasKey()).toBe(false);
  });

  it('saving again without remember clears an older remembered copy', () => {
    const storage = memStorage();
    const s = createCredentialStore(storage);
    s.setKey(FAKE_KEY, { remember: true });
    s.setKey('anotherkey123:abcdef', { remember: false });
    expect(storage.data.size).toBe(0);
  });

  it('rejects a bad key with a plain message that never echoes the key', () => {
    const s = createCredentialStore();
    for (const bad of ['short', 'has space inside1234', 'tab\there12345', 'é'.repeat(20), 'x'.repeat(600)]) {
      try {
        s.setKey(bad);
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(CredentialError);
        expect((e as Error).message).not.toContain(bad);
        expect((e as Error).message).toMatch(/fal key/);
      }
    }
  });

  it('survives a storage that throws: the key stays in memory and the error is plain', () => {
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error(`quota ${FAKE_KEY}`); }, removeItem: () => { throw new Error('denied'); } };
    const s = createCredentialStore(throwing);
    expect(() => s.setKey(FAKE_KEY, { remember: true })).toThrowError(CredentialError);
    try {
      s.setKey(FAKE_KEY, { remember: true });
    } catch (e) {
      expect((e as Error).message).not.toContain(FAKE_KEY);
    }
    expect(s.getKey()).toBe(FAKE_KEY);
    s.forgetKey();
    expect(s.hasKey()).toBe(false);
  });

  it('never reveals the key through JSON or string conversion of the store', () => {
    const s = createCredentialStore();
    s.setKey(FAKE_KEY);
    expect(JSON.stringify(s)).not.toContain('s3cr3t');
    expect(JSON.stringify(s)).toBe('{"hasKey":true,"remembered":false}');
    expect(String(s)).not.toContain('s3cr3t');
  });

  it('keeps an optional proxy url, validates it, and can clear it', () => {
    const storage = memStorage();
    const s = createCredentialStore(storage);
    s.setProxyUrl('https://proxy.example.com/fal');
    expect(storage.data.get(PROXY_STORAGE_NAME)).toBe('https://proxy.example.com/fal');
    expect(createCredentialStore(storage).getProxyUrl()).toBe('https://proxy.example.com/fal');
    expect(() => s.setProxyUrl('http://proxy.example.com')).toThrowError(CredentialError);
    expect(() => s.setProxyUrl('https://user:pw@proxy.example.com')).toThrowError(CredentialError);
    expect(() => s.setProxyUrl('not a url')).toThrowError(CredentialError);
    s.setProxyUrl('');
    expect(s.getProxyUrl()).toBeUndefined();
    expect(parseProxyUrl('http://localhost:8787/fal')).toBe('http://localhost:8787/fal');
  });
});

describe('where the key may go', () => {
  it('allows only the fal queue, rest and api hosts over https (the add-on never calls fal.run)', () => {
    for (const ok of ['https://queue.fal.run/fal-ai/x', 'https://rest.fal.ai/storage/upload/initiate', 'https://api.fal.ai/v1/models/pricing']) expect(hostAllowedForKey(ok)).toBe(true);
  });
  it('does not send the key to fal.run, which nothing calls (F-07)', () => {
    expect(hostAllowedForKey('https://fal.run/x')).toBe(false);
  });
  it('refuses the media CDN, look-alike hosts, http and urls with user info', () => {
    for (const bad of [
      'https://v3.fal.media/files/a.png', 'https://fal.media/x', 'http://queue.fal.run/x', 'https://queue.fal.run.evil.com/x', 'https://evilqueue.fal.run.evil/x',
      'https://user:pw@queue.fal.run/x', 'https://example.com/queue.fal.run', 'queue.fal.run', '', 'ftp://queue.fal.run/x',
    ]) expect(hostAllowedForKey(bad), bad).toBe(false);
  });
  it('treats fal.media and its subdomains as media hosts, nothing else', () => {
    expect(isMediaUrl('https://v3.fal.media/a.png')).toBe(true);
    expect(isMediaUrl('https://fal.media/a.png')).toBe(true);
    expect(isMediaUrl('https://evilfal.media/a.png')).toBe(false);
    expect(isMediaUrl('http://v3.fal.media/a.png')).toBe(false);
    expect(isMediaUrl('https://cdn.example.com/a.png', ['example.com'])).toBe(true);
  });
});

describe('redaction', () => {
  it('removes the key, both halves, its url-encoded form and key-shaped headers', () => {
    const text = `failed with ${FAKE_KEY}; half s3cr3tFAKEvalue9876; enc ${encodeURIComponent(FAKE_KEY)}; Authorization: Key abc123def456ghi; api_key=zzzzzzzz1234`;
    const out = redact(text, [FAKE_KEY]);
    for (const leak of [FAKE_KEY, 's3cr3tFAKEvalue9876', 'fakeid1234', encodeURIComponent(FAKE_KEY), 'abc123def456ghi', 'zzzzzzzz1234']) expect(out).not.toContain(leak);
  });
  it('property: a secret never survives redaction wherever it sits in the text', () => {
    fc.assert(fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 }), fc.stringMatching(/^[A-Za-z0-9]{10,24}:[A-Za-z0-9]{10,24}$/), (a, b, secret) => {
      expect(redact(`${a}${secret}${b}`, [secret])).not.toContain(secret);
    }));
  });
  it('keyProblem accepts a plausible key', () => {
    expect(keyProblem(FAKE_KEY)).toBeUndefined();
  });
});
