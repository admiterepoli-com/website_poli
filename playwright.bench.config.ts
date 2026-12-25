import { defineConfig, devices } from '@playwright/test';

import { benchSiteUrl, runningBenchPorts } from './scripts/bench-ports';

export default defineConfig({
  testDir: 'tests/bench',
  outputDir: '.astro/playwright-bench',
  fullyParallel: false,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: benchSiteUrl(runningBenchPorts()),
    locale: 'ro-RO',
    timezoneId: 'Europe/Bucharest',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'bench', use: { ...devices['Desktop Chrome'] } }],
});
