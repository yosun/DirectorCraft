import { defineConfig } from '@playwright/test';

// S2 + S6b run: own port and own build output, never apps/host/dist.
//   cd apps/host && pnpm exec vite build --outDir ../../.tmp/s2-dist --emptyOutDir
//   pnpm exec playwright test -c e2e/s2.playwright.config.ts
//   AXE_CORE_PATH=.tmp/axe.min.js enables axe when @axe-core/playwright is not installed (see a11y.spec.ts)
const PORT = 4001;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: '.',
  testMatch: ['surface-session.spec.ts', 'a11y.spec.ts', 'viewport.spec.ts', 'surface.spec.ts', 'help.spec.ts'],
  outputDir: '../.tmp/playwright-s2',
  reporter: [['list']],
  timeout: 90_000,
  workers: 1,
  use: {
    baseURL,
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : { command: `pnpm --filter @directorcraft/host exec vite preview --bypass-lock --outDir ../../.tmp/s2-dist --port ${PORT} --strictPort`, url: baseURL, reuseExistingServer: false, timeout: 60_000, cwd: '..' },
});
