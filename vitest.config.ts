import { existsSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const proj = (name: string, root: string, environment: 'node' | 'jsdom') => ({
  test: { name, root, environment, include: ['src/**/*.test.{ts,tsx}'], passWithNoTests: true },
});

// Domains with a fixed environment are listed here. Any other packages/domain-* is picked up automatically in node;
// a test that needs the DOM says so itself with a `// @vitest-environment jsdom` first line.
const DOMAIN_ENV: Record<string, 'node' | 'jsdom'> = { 'domain-film': 'jsdom', 'domain-crew': 'node', 'domain-aws': 'node', 'domain-rts': 'node' };
const discoveredDomains = readdirSync('packages').filter((n) => /^domain-/.test(n) && !(n in DOMAIN_ENV)).sort();

export default defineConfig({
  cacheDir: '.tmp/vitest',
  test: {
    projects: [
      proj('core', 'packages/core', 'node'),
      proj('surface', 'packages/surface', 'jsdom'),
      ...Object.entries(DOMAIN_ENV).map(([n, env]) => proj(n, `packages/${n}`, env)),
      ...discoveredDomains.map((n) => proj(n, `packages/${n}`, 'node')),
      proj('shared', 'packages/shared', 'node'),
      proj('addon-art', 'packages/addon-art', 'node'),
      proj('widget-timeline', 'packages/widget-timeline', 'jsdom'),
      // The hosted-accounts add-on and its backend are optional (the public repository has neither); they are tested when present.
      ...(existsSync('packages/platform-contract') ? [proj('platform-contract', 'packages/platform-contract', 'node')] : []),
      ...(existsSync('packages/platform-server') ? [proj('platform-server', 'packages/platform-server', 'node')] : []),
      ...(existsSync('packages/addon-account') ? [proj('addon-account', 'packages/addon-account', 'jsdom')] : []),
      proj('host', 'apps/host', 'jsdom'),
      { test: { name: 'infra', root: 'infra', environment: 'node', include: ['test/**/*.test.ts', 'deploy/**/*.test.mjs'], passWithNoTests: true } },
      { test: { name: 'scripts', root: 'scripts', environment: 'node', include: ['*.test.mjs'], passWithNoTests: true } },
    ],
  },
});
