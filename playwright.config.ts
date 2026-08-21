import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173/japanese-lexical-tutor/',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'pnpm build && pnpm preview --host 127.0.0.1 --port 4173',
    url: 'http://127.0.0.1:4173/japanese-lexical-tutor/',
    reuseExistingServer: false,
    timeout: 120_000,
    env: { VITE_E2E_LOCAL_ONLY: 'true' },
  },
  projects: [
    { name: 'webkit-ipad', use: { ...devices['iPad Pro 11'], browserName: 'webkit' } },
    { name: 'webkit-ipad-landscape', use: { ...devices['iPad Pro 11 landscape'], browserName: 'webkit' } },
    { name: 'chromium-ipad', use: { ...devices['iPad Pro 11'], browserName: 'chromium' } },
  ],
})
