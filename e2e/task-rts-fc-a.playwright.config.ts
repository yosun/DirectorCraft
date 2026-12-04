import { defineConfig } from '@playwright/test';

// RTS finish-core worker A (building tiers, transports, auto-cast cards): own private port (4017) and output dir, dev server only.
//   playwright test -c task-rts-fc-a.playwright.config.ts       -> managed dev server (vite --bypass-lock, so another dev server may run)
// BASE_URL points at an already running server and disables the managed one.
const baseURL = process.env.BASE_URL ?? 'http://localhost:4017';

export default defineConfig({
  testDir: '.',
  testMatch: 'task-rts-fc-a.spec.ts',
  outputDir: '../.tmp/playwright-fc-a',
  reporter: [['list']],
  timeout: 240_000,
  workers: 1,
  use: {
    baseURL,
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }, { name: 'dc:rts-view', value: '2d' }] }] },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: 'pnpm --filter @directorcraft/host exec vite --port 4017 --strictPort --bypass-lock',
        url: baseURL,
        reuseExistingServer: true,
        timeout: 240_000,
        cwd: '..',
      },
});
