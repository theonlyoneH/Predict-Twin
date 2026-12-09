/**
 * Browser click-through of the running app (not part of `npm test`: it needs the whole stack running).
 *
 *   npm --prefix frontend run e2e                       # local `npm run dev` at http://localhost:5173
 *   E2E_BASE_URL=https://localhost:8443 E2E_USER=admin E2E_PASSWORD=… npm --prefix frontend run e2e   # Docker stack
 *
 * Uses the Edge (default) or Chrome already installed on this PC: E2E_CHANNEL=chrome. No Playwright browser download.
 * Docker stack also: E2E_OPC_ENDPOINT=opc.tcp://simulator:4840/UA/PredictTwin (the simulator as the backend sees it).
 * E2E_SKIP_GENERATE=1 leaves out the GPU text / photo → 3D steps (about 3 minutes; never with the Docker stack running).
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 3 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { outputFolder: './report', open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    channel: process.env.E2E_CHANNEL ?? 'msedge',
    headless: process.env.E2E_HEADED ? false : true,
    ignoreHTTPSErrors: true, // the Docker stack's certificate is self-signed
    viewport: { width: 1440, height: 900 },
    actionTimeout: 20_000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
