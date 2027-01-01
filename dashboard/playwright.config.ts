import { defineConfig, devices } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { testOperator } from './tests/operator-fixture';

const port = Number(process.env.PLAYWRIGHT_PORT || 3010);
const mongodbUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
// Specs write and delete rows directly: never let them reach a shared or production database.
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(mongodbUri)) {
  throw new Error('The browser tests only run against a MongoDB on this machine, and MONGODB_URI points elsewhere.');
}
// Share the ephemeral signing secret between the local server and the test worker.
process.env.MCP_DELIVERY_SECRET ||= randomBytes(32).toString('hex');

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'list',

  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'on-first-retry',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  // Run the suite against a production build, not `next dev`.
  // react-leaflet v4 double-initialises the Leaflet map under React StrictMode's
  // dev-only double-invoke of layout effects ("Map container is already
  // initialized"), which crashes /dashboard/map and takes the whole React tree
  // down with it. Production builds do not double-invoke, so the map renders
  // correctly there — testing the prod build exercises what users actually get.
  webServer: {
    // The default closes idle connections after 5s, just as a test may reuse one ("socket hang up").
    command: 'npm run build && npm run start -- --keepAliveTimeout 60000',
    env: {
      PORT: String(port),
      BUYER_MAIL_LOCAL: '1', SMTP_USER: '', SMTP_PASSWORD: '',
      MONGODB_URI: mongodbUri,
      SKIP_BUILD_TYPE_CHECK: '1',
      ...testOperator,
    },
    port,
    reuseExistingServer: true,
    timeout: 300000,
  },
});
