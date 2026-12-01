import { defineConfig } from '@playwright/test';

// S1d run on its own port (4031) with the dev server; never touches apps/host/dist.
//   S1D_PROD=1 builds into .tmp/s1d-dist and serves that with `vite preview` on 4032.
// S1D_SPEC is a testMatch regex source (default: the specs S1d touched plus the task and a11y specs).
const PROD = process.env.S1D_PROD === '1';
const PORT = PROD ? 4032 : 4031;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const spec = new RegExp(process.env.S1D_SPEC ?? '(s1d|help|final-screenshots|task-film|task-aws|task-crew|a11y)\\.spec\\.ts$');

export default defineConfig({
  testDir: '.',
  testMatch: spec,
  outputDir: '../.tmp/playwright-s1d',
  reporter: [['list']],
  timeout: 120_000,
  workers: 2,
  use: {
    baseURL,
    permissions: ['clipboard-read', 'clipboard-write'], // task-crew copies the report
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: PROD
          ? `npx vite build --outDir ../../.tmp/s1d-dist --emptyOutDir && npx vite preview --outDir ../../.tmp/s1d-dist --port ${PORT} --strictPort`
          : `npx vite --bypass-lock --port ${PORT} --strictPort`,
        url: baseURL,
        reuseExistingServer: true,
        timeout: 240_000,
        cwd: '../apps/host',
      },
});
