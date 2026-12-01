import { defineConfig } from '@playwright/test';

// AWS-only run on a private port so it does not collide with other workers' dev servers.
// BASE_URL (e.g. `vite preview` of the production build) disables the managed server.
// AWS_PREVIEW=1 serves the production build (`vite build` output) with `vite preview` instead of the dev server.
const PREVIEW = process.env.AWS_PREVIEW === '1';
const PORT = PREVIEW ? 5292 : 5291;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: '.',
  testMatch: 'aws*.spec.ts',
  outputDir: '../.tmp/playwright-aws',
  reporter: [['list']],
  timeout: 90_000,
  use: { baseURL, storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] }, launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
  webServer: process.env.BASE_URL
    ? undefined
    : { command: `pnpm --filter @directorcraft/host exec vite ${PREVIEW ? 'preview' : '--bypass-lock'} --port ${PORT} --strictPort`, url: baseURL, reuseExistingServer: true, timeout: 90_000, cwd: '..' },
});
