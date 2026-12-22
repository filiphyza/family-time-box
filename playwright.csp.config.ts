import { defineConfig } from '@playwright/test';

// The content security policy and the split into script files exist only in the built site, so these
// tests build it (as deployed: same base path, cloud mode, but a made-up Firebase project) and use that.
const port = Number(process.env.PLAYWRIGHT_PORT) || 4173;
const origin = `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests-build',
  outputDir: './test-results/csp',
  workers: 1,
  timeout: 60000,
  use: { baseURL: `${origin}/family-time-box/`, headless: true, locale: 'en-US', actionTimeout: 15000 },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // Every browser on an iPhone is WebKit. Unlike Chromium it may apply the page's policy to workers.
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: `npm run build -- --outDir dist-csp && npm run preview -- --outDir dist-csp --host localhost --port ${port} --strictPort`,
    url: `${origin}/family-time-box/`,
    // Never an older build that happens to be running.
    reuseExistingServer: false,
    timeout: 120000,
    env: {
      BASE_PATH: '/family-time-box/',
      VITE_FIREBASE_CONFIG: JSON.stringify({
        apiKey: 'demo-key', authDomain: 'demo-ftb.firebaseapp.com', projectId: 'demo-ftb',
        storageBucket: 'demo-ftb.firebasestorage.app', messagingSenderId: '1', appId: '1:1:web:1',
      }),
    },
  },
});
