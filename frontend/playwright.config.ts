import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
      ],
    },
  },
  projects: [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'chromium-mobile', use: { ...devices['Pixel 7'] } },
    {
      name: 'webkit-iphone',
      testMatch: ['**/chat550.spec.ts', '**/audio551.spec.ts'],
      grep: /Galleria iPhone|MP3 •/,
      use: {
        ...devices['iPhone 13'],
        browserName: 'webkit',
        launchOptions: { args: [] },
      },
    },
  ],
  webServer: [
    {
      command: 'cargo run -p tacitus-backend',
      env: { GIF_PROVIDER: 'tacitus' },
      cwd: '..',
      url: 'http://127.0.0.1:3000/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'npm run dev -- --host 127.0.0.1',
      cwd: '.',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
