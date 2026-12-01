import { defineConfig } from '@playwright/test';

// Crew-only run on private port 4004 (S4). Never touches apps/host/dist.
//   dev:  vite dev server (default)
//   prod: S4_PROD=1 builds into .tmp/s4-dist and serves it with `vite preview`
// BASE_URL points at an already running server and disables the managed one.
const PROD = process.env.S4_PROD === '1';
const PORT = 4004;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const spec = process.env.S4_SPEC ?? 'task-crew*.spec.ts';

export default defineConfig({
  testDir: '.',
  testMatch: spec,
  outputDir: '../.tmp/playwright-s4',
  reporter: [['list']],
  timeout: 90_000,
  workers: 1,
  use: {
    baseURL,
    // The first-run help panel is dismissed; e2e/first-run.spec.ts and help.spec.ts cover the first run.
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    permissions: ['clipboard-read', 'clipboard-write'],
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: PROD
          ? `npx vite build --outDir ../../.tmp/s4-dist --emptyOutDir && npx vite preview --outDir ../../.tmp/s4-dist --port ${PORT} --strictPort`
          : `npx vite --bypass-lock --port ${PORT} --strictPort`,
        url: baseURL,
        reuseExistingServer: true,
        timeout: 240_000,
        cwd: '../apps/host',
      },
});
