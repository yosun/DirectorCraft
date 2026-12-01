import { defineConfig } from '@playwright/test';

// S6a only: private ports (dev 4988, prod preview 4989), prod build in .tmp/s6a-dist (never apps/host/dist).
const DEV = 4988;
const PROD = 4989;
export default defineConfig({
  testDir: './e2e-s6a',
  outputDir: '../../.tmp/playwright-results-s6a',
  reporter: [['list']],
  timeout: 60_000,
  workers: 1,
  use: { launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
  projects: [
    { name: 'dev', use: { baseURL: `http://localhost:${DEV}` } },
    { name: 'prod', use: { baseURL: `http://localhost:${PROD}` } },
  ],
  webServer: [
    { command: `vite --port ${DEV} --strictPort --bypass-lock`, url: `http://localhost:${DEV}`, reuseExistingServer: false, timeout: 120_000 },
    {
      command: `vite build --outDir ../../.tmp/s6a-dist && vite preview --outDir ../../.tmp/s6a-dist --port ${PROD} --strictPort`,
      url: `http://localhost:${PROD}`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
