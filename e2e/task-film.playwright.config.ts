import { defineConfig } from '@playwright/test';

// Film-only user-task run (S3) on private ports. Never touches apps/host/dist.
//   dev:  vite dev server on 4003 (default)
//   prod: S3_PROD=1 builds into .tmp/s3-dist and serves it with `vite preview` on 4013
// BASE_URL points at an already running server and disables the managed one.
const PROD = process.env.S3_PROD === '1';
const PORT = PROD ? 4013 : 4003;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const spec = process.env.S3_SPEC ?? 'task-film.spec.ts';

export default defineConfig({
  testDir: '.',
  testMatch: spec,
  outputDir: PROD ? '../.tmp/playwright-s3-prod' : '../.tmp/playwright-s3',
  reporter: [['list']],
  timeout: 120_000,
  workers: 1,
  use: {
    baseURL,
    // The first-run help panel is dismissed; e2e/help.spec.ts covers the first run.
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: PROD
          ? `npx vite build --outDir ../../.tmp/s3-dist --emptyOutDir && npx vite preview --outDir ../../.tmp/s3-dist --port ${PORT} --strictPort`
          : `npx vite --bypass-lock --port ${PORT} --strictPort`,
        url: baseURL,
        reuseExistingServer: true,
        timeout: 240_000,
        cwd: '../apps/host',
      },
});
