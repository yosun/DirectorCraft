import { defineConfig } from 'vitest/config';

const proj = (name: string, root: string, environment: 'node' | 'jsdom') => ({
  test: { name, root, environment, include: ['src/**/*.test.{ts,tsx}'], passWithNoTests: true },
});

export default defineConfig({
  cacheDir: '.tmp/vitest',
  test: {
    projects: [
      proj('core', 'packages/core', 'node'),
      proj('surface', 'packages/surface', 'jsdom'),
      proj('domain-film', 'packages/domain-film', 'jsdom'),
      proj('domain-crew', 'packages/domain-crew', 'node'),
      proj('domain-aws', 'packages/domain-aws', 'node'),
      proj('domain-rts', 'packages/domain-rts', 'node'),
      proj('addon-art', 'packages/addon-art', 'node'),
      proj('widget-timeline', 'packages/widget-timeline', 'jsdom'),
      proj('host', 'apps/host', 'jsdom'),
      { test: { name: 'infra', root: 'infra', environment: 'node', include: ['test/**/*.test.ts', 'deploy/**/*.test.mjs'], passWithNoTests: true } },
      { test: { name: 'scripts', root: 'scripts', environment: 'node', include: ['*.test.mjs'], passWithNoTests: true } },
    ],
  },
});
