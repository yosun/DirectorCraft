import { describe, expect, it } from 'vitest';
import { connectAllows, metaPolicies, pagePolicies, parsePolicy } from './csp';

const page = 'https://directorcraft.tech/';
const policies = [
  "default-src 'self'; connect-src 'self' blob:",
  "default-src 'self'; connect-src 'self' blob: https://queue.fal.run https://rest.fal.ai https://*.fal.media",
  "default-src 'self'",
  "img-src 'self'",
  "connect-src 'none'",
  'connect-src https:',
  'connect-src *',
  'connect-src queue.fal.run',
];
const urls = ['https://queue.fal.run/x', 'https://rest.fal.ai/', 'https://v3b.fal.media/files/a.png', 'https://api.fal.ai/', 'https://directorcraft.tech/a.js', 'https://evil.example/'];

describe('policy reading', () => {
  it('a wildcard host matches subdomains only, and the closed policy blocks fal', () => {
    expect(connectAllows(policies[1]!, 'https://v3b.fal.media/x', page)).toBe(true);
    expect(connectAllows(policies[1]!, 'https://fal.media/x', page)).toBe(false);
    expect(connectAllows(policies[0]!, 'https://queue.fal.run/', page)).toBe(false);
  });
  it('reads meta policies and the page header, and a page that cannot be asked adds nothing', async () => {
    const doc = { querySelectorAll: () => [{ getAttribute: (n: string) => (n === 'http-equiv' ? 'Content-Security-Policy' : "connect-src 'self'") }] };
    expect(metaPolicies(doc)).toEqual(["connect-src 'self'"]);
    const withHeader = await pagePolicies({ document: doc, pageUrl: page, fetch: () => Promise.resolve({ headers: { get: () => "default-src 'none'" } }) });
    expect(withHeader).toEqual(["connect-src 'self'", "default-src 'none'"]);
    const failed = await pagePolicies({ document: doc, pageUrl: page, fetch: () => Promise.reject(new Error('offline')) });
    expect(failed).toEqual(["connect-src 'self'"]);
  });
});
