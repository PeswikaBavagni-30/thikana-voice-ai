// Browser end-to-end tests (npm run e2e). Uses the installed Microsoft Edge (or Chrome with
// E2E_BROWSER=chrome), so no browser download is needed. Starts its own server on port 3199
// with local-only geocoding and tiles that never leave the machine.
import { defineConfig } from '@playwright/test';

const PORT = 3199;
export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: process.env.E2E_BROWSER === 'chrome' ? 'chrome' : 'msedge',
    viewport: { width: 1440, height: 900 },
    permissions: ['geolocation'],
    geolocation: { latitude: 17.25, longitude: 78.38 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node server/index.js',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { PORT: String(PORT), GEOCODER: 'local', TILES_OFFLINE: 'true', AUTH_ENABLED: 'false', THIKANA_E2E: '1' },
  },
});
