import { defineConfig } from '@playwright/test';

// CrewCraft Live run on its own private port 4017 and its own output folder. Never touches apps/host/dist.
// BASE_URL points at an already running server and disables the managed one.
const PORT = 4017;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: '.',
  testMatch: process.env.CREW_LIVE_SPEC ?? 'task-crew-live.spec.ts',
  outputDir: '../.tmp/playwright-crew-live',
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
    : { command: `npx vite --bypass-lock --port ${PORT} --strictPort`, url: baseURL, reuseExistingServer: true, timeout: 240_000, cwd: '../apps/host' },
});
