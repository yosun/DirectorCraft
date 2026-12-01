import { defineConfig } from '@playwright/test';

// One-off regression pass of the existing root e2e specs against a private dev server, because lazy domains change when window.__dc appears.
const PORT = 4988;
const baseURL = `http://localhost:${PORT}`;
export default defineConfig({
  testDir: '../../e2e',
  testMatch: ['host-smoke', 'surface', 'crew', 'aws', 'aws-s3', 'film', 'offline-and-theme', 'help'].map((n) => `**/${n}.spec.ts`),
  outputDir: '../../.tmp/playwright-results-s6a-regress',
  reporter: [['list']],
  timeout: 90_000,
  workers: 2,
  use: {
    baseURL,
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: { command: `vite --port ${PORT} --strictPort --bypass-lock`, url: baseURL, reuseExistingServer: false, timeout: 120_000 },
});
