import { describe, expect, it } from 'vitest';
import { connectAllows as sharedAllows, parsePolicy as sharedParse } from '@directorcraft/shared';
import { connectAllows, parsePolicy } from './csp';

// The host keeps its own copy of the policy reader (vite loads csp.ts natively and cannot load a TypeScript workspace package).
// The picture add-on uses the copy in @directorcraft/shared. Both must answer the same.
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

describe('the host copy of the policy reader agrees with @directorcraft/shared', () => {
  it('for every policy and address', () => {
    for (const p of policies) {
      expect([...parsePolicy(p)]).toEqual([...sharedParse(p)]);
      for (const u of urls) expect(connectAllows(p, u, page), `${p} ${u}`).toBe(sharedAllows(p, u, page));
    }
  });
});
