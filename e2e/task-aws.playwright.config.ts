import { defineConfig } from '@playwright/test';

// AWS user-task suite on its own private port (4005) and, for the production build, its own outDir (.tmp/s5-dist).
//   playwright test -c task-aws.playwright.config.ts            -> managed dev server
//   S5_PROD=1 playwright test -c task-aws.playwright.config.ts  -> vite build into .tmp/s5-dist, then vite preview
// BASE_URL points at an already running server and disables the managed one.
const PROD = process.env.S5_PROD === '1';
const baseURL = process.env.BASE_URL ?? 'http://localhost:4005';
const host = 'pnpm --filter @directorcraft/host';

export default defineConfig({
  testDir: '.',
  // S5_ALL=1 also runs the older AWS specs (aws, aws-s3, and the AWS tests of offline-and-theme and help; pass -g AWS).
  testMatch: process.env.S5_ALL === '1' ? /(task-aws|aws|aws-s3|offline-and-theme|help)\.spec\.ts/ : 'task-aws.spec.ts',
  outputDir: '../.tmp/playwright-task-aws',
  reporter: [['list']],
  timeout: 90_000,
  workers: 1,
  use: {
    baseURL,
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: PROD
          ? `${host} exec vite build --outDir ../../.tmp/s5-dist --emptyOutDir && ${host} exec vite preview --outDir ../../.tmp/s5-dist --port 4005 --strictPort`
          : `${host} exec vite --port 4005 --strictPort`,
        url: baseURL,
        reuseExistingServer: !PROD,
        timeout: 240_000,
        cwd: '..',
      },
});
