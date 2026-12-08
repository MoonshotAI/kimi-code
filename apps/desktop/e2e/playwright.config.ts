import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const journeySpecs = ['**/desktop/e2e/*.spec.ts', '**/desktop/test/e2e/**/*.spec.ts'];

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: '../test-results/e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env['CI'],
  timeout: process.platform === 'win32' ? 240_000 : 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env['CI']
    ? [['list'], ['html', { outputFolder: fileURLToPath(new URL('../playwright-report', import.meta.url)), open: 'never' }]]
    : [['list']],
  projects: [
    { name: 'app-shell', testDir: '..', testMatch: journeySpecs },
  ],
});
