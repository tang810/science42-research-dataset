import 'dotenv/config';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './suites',
  testMatch: '**/*.spec.mjs',
  timeout: 20 * 60 * 1000,
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'results/playwright-results.json' }]],
  outputDir: 'results/playwright-output',
  use: {
    baseURL: (process.env.SCIENCE42_BASE_URL || 'https://www.science42.tech').replace(/\/$/, ''),
    headless: process.env.HEADLESS !== 'false',
    storageState: process.env.SCIENCE42_STORAGE_STATE || 'shared/auth/.auth/science42.json',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
