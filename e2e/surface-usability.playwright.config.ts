import { defineConfig } from '@playwright/test';

// S1 surface usability run. Own port and own build output so it never collides with other workers' servers:
//   cd apps/host && pnpm exec vite build --outDir ../../.tmp/s2-dist --emptyOutDir
//   pnpm exec playwright test -c e2e/surface-usability.playwright.config.ts
const PORT = 4001;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: '.',
  testMatch: 'surface-usability.spec.ts',
  outputDir: '../.tmp/playwright-s1',
  reporter: [['list']],
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL,
    // The first-run help panel is dismissed; the spec starts from otherwise clean storage.
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : { command: `pnpm --filter @directorcraft/host exec vite preview --bypass-lock --outDir ../../.tmp/s2-dist --port ${PORT} --strictPort`, url: baseURL, reuseExistingServer: false, timeout: 60_000, cwd: '..' },
});
