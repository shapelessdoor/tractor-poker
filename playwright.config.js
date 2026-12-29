'use strict';

const { defineConfig, devices } = require('@playwright/test');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.E2E_PORT || 18129);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const DATA_DIR = process.env.E2E_DATA || path.join(os.tmpdir(), `tractor-poker-e2e-${process.pid}`);

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 45000,
  expect: { timeout: 10000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['line']],
  use: {
    baseURL: BASE_URL,
    headless: true,
    viewport: { width: 1280, height: 900 },
    actionTimeout: 10000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } },
    },
  ],
  webServer: {
    command: 'node server.js',
    url: `${BASE_URL}/api/rooms`,
    reuseExistingServer: false,
    timeout: 30000,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(PORT),
      SS_DATA: DATA_DIR,
      SS_BOT_DELAY_MS: '1',
      SS_PLAY_DELAY_MS: '5',
      SS_TRICK_MS: '5',
      SS_DECLARE_THINK_MS: '0',
      SS_ABSENT_GRACE_MS: '500',
    },
  },
});
