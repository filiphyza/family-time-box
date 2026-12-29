import { defineConfig } from '@playwright/test';

// A second checkout can be tested beside the first on its own port: PLAYWRIGHT_PORT=3310.
const port = Number(process.env.PLAYWRIGHT_PORT) || 3000;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 30000,
  use: {
    baseURL,
    headless: true,
    // Ordinary regression tests exercise unrelated features with background work
    // paused. Dedicated recognition tests explicitly enable the automatic queue.
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [
      { name: 'ancestry-lens-recognition-paused', value: 'true' },
      { name: 'ancestry-lens-similarity-paused', value: 'true' },
      { name: 'ancestry-lens-duplicates-paused', value: 'true' },
    ] }] },
    channel: process.platform === 'win32' ? 'msedge' : undefined,
  },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
