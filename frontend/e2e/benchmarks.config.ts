import { defineConfig, devices } from '@playwright/test';

// Use the same release bundle for every measurement. A supplied URL permits
// alternating two isolated versions without starting or rebuilding either one.
const external = process.env.TACITUS_URL;
const reuseExistingServer = !process.env.CI;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.benchmark.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: '../test-results/benchmarks',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: external ?? 'http://127.0.0.1:4173',
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: external
    ? []
    : [
        {
          command: 'cargo run --locked -p tacitus-backend',
          cwd: '../..',
          url: 'http://127.0.0.1:3000/health',
          reuseExistingServer,
          timeout: 120_000,
        },
        {
          command: 'npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
          cwd: '..',
          url: 'http://127.0.0.1:4173/version.json',
          reuseExistingServer,
          timeout: 30_000,
        },
      ],
});
