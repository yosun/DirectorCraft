import { defineConfig } from '@playwright/test';

// One config for the whole suite.
//   pnpm e2e       -> dev server (vite) on private port 5300
//   pnpm e2e:prod  -> `vite build` output served by `vite preview` on private port 5301 (PROD=1)
//   PERF=1         -> only e2e/perf.spec.ts and e2e/perf-rts.spec.ts, one worker, nothing else running (timings are meaningless under parallel load)
// BASE_URL points the suite at an already running server and disables the managed one.
const PROD = process.env.PROD === '1';
const PERF = process.env.PERF === '1';
// E2E_PORT lets a second worker run its own server beside the default ones.
const PORT = Number(process.env.E2E_PORT) || (PROD ? 5301 : 5300);
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const host = 'pnpm --filter @directorcraft/host';

export default defineConfig({
  testDir: './e2e',
  testMatch: PERF ? '**/perf*.spec.ts' : '**/*.spec.ts',
  testIgnore: PERF ? undefined : '**/perf*.spec.ts',
  outputDir: PROD ? '.tmp/playwright-results-prod' : '.tmp/playwright-results',
  reporter: [['list']],
  timeout: 90_000,
  workers: PERF ? 1 : 2,
  use: {
    baseURL,
    // task-crew.spec.ts copies the report to the clipboard and reads it back
    permissions: ['clipboard-read', 'clipboard-write'],
    // The first-run help panel is dismissed for the suite; e2e/help.spec.ts clears this to test the first run.
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    // WebGL in headless Chromium for R3F
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: PROD
          // VITE_DC_FIXTURE=1: only the e2e build carries the `?fixture=1` test domain; the deployed build has none (S9 F-10).
          ? `VITE_DC_FIXTURE=1 ${host} run build && ${host} exec vite preview --port ${PORT} --strictPort`
          : `${host} exec vite --port ${PORT} --strictPort`,
        url: baseURL,
        reuseExistingServer: false,
        timeout: 180_000,
      },
});
