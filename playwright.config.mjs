// End-to-end tests: the real server and a real MongoDB, with fake WhatsApp and Razorpay.
// Every test runs three times: desktop Chrome, an Android phone (Chrome) and an iPhone (Safari engine).
// Run in GitHub Actions (.github/workflows/e2e.yml). Locally: start MongoDB, then `npx playwright test`.
import { defineConfig, devices } from '@playwright/test';

const APP = 'http://127.0.0.1:4800';
const FAKE = 'http://127.0.0.1:4900';
const secrets = { RAZORPAY_KEY_SECRET: 'test_key_secret', RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret' };

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: /.*\.spec\.mjs/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: APP, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop-chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'android-chrome', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-safari', use: { ...devices['iPhone 14'] } },
  ],
  webServer: [
    { command: 'node tests/e2e/fake-apis.mjs', url: `${FAKE}/_health`, reuseExistingServer: false,
      env: { FAKE_PORT: '4900', APP_URL: APP, ...secrets } },
    { command: 'node server/index.js', url: `${APP}/healthz`, reuseExistingServer: false, timeout: 60_000,
      env: {
        PORT: '4800', APP_ENV: 'test', NODE_ENV: 'test', FAKE_API_BASE: FAKE,
        MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', DB_NAME: 'washbae_e2e',
        OWNER_PIN: '9999', STAFF_PIN: '1111', SHOP_NAME: 'Washbae',
        WA_TOKEN: 'test', WA_PHONE_ID: '100', RAZORPAY_KEY_ID: 'rzp_test_e2e', ...secrets,
        BREVO_API_KEY: 'test', EMAIL_FROM: 'bills@washbae.test', GOOGLE_CLIENT_ID: 'e2e.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test',
      } },
  ],
});
