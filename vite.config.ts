import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { contentSecurityPolicy } from './vite.csp';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiKey = (env.GEMINI_API_KEY || env.VITE_GEMINI_API_KEY || env.API_KEY || '').trim();
  // Only from .env.local for local use; the hosted build gets no key (it would be public).
  const anthropicKey = (env.ANTHROPIC_API_KEY || env.VITE_ANTHROPIC_API_KEY || '').trim();
  const falKey = (env.FAL_KEY || env.VITE_FAL_KEY || '').trim();

  return {
    // github.io serves the app from /family-time-box/ (BASE_PATH); a custom domain, local dev and local builds use /.
    base: env.BASE_PATH || '/',
    server: {
      port: 3000,
      host: '127.0.0.1',
    },
    define: {
      'import.meta.env.VITE_GEMINI_API_KEY': JSON.stringify(apiKey),
      'import.meta.env.VITE_ANTHROPIC_API_KEY': JSON.stringify(anthropicKey),
      'import.meta.env.VITE_FAL_KEY': JSON.stringify(falKey),
    },
    plugins: [react(), contentSecurityPolicy(env.VITE_FIREBASE_CONFIG, env.VITE_FUNCTIONS_REGION)],
    // Vite's dependency scan does not follow `new Worker(new URL(...))`. Without the workers listed
    // here, their packages are found on first use, and the dev server then reloads the open page.
    optimizeDeps: { entries: ['index.html', 'workers/*.ts'] },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
  };
});
