import { defineConfig, devices } from '@playwright/test';

const BENCH_URL = process.env['BENCH_URL'] ?? 'http://127.0.0.1:4321';

export default defineConfig({
  testDir: 'tests/bench',
  outputDir: '.astro/playwright-bench',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: BENCH_URL,
    locale: 'ro-RO',
    timezoneId: 'Europe/Bucharest',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'bench', use: { ...devices['Desktop Chrome'] } }],
});
