import { defineConfig } from '@playwright/test';

// Film-only run on a private port so it does not collide with other workers' dev servers on 5173.
// BASE_URL (e.g. a `vite preview` of the production build) disables the managed server.
// PROD=1 serves the static production build (`vite preview`) on its own port; otherwise the dev server.
const PROD = process.env.PROD === '1';
const PORT = PROD ? 5197 : 5198;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: '.',
  testMatch: 'film*.spec.ts',
  outputDir: '../.tmp/playwright-film',
  reporter: [['list']],
  timeout: 90_000,
  use: { baseURL, storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] }, launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
  webServer: process.env.BASE_URL
    ? undefined
    : { command: `pnpm --filter @directorcraft/host exec vite ${PROD ? 'preview' : ''} --port ${PORT} --strictPort`, url: baseURL, reuseExistingServer: true, timeout: 90_000, cwd: '..' },
});
