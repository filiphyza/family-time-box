import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';

/**
 * Content Security Policy of the built site: what the page may run, and whom it may talk to.
 *
 * GitHub Pages cannot send headers, so the build writes the policy into index.html as a <meta> tag.
 * The dev server has none (hot reload needs inline scripts); `npm run test:csp` checks the build.
 * A new outside service has to be added here, or the browser refuses it on the hosted site only.
 *
 * What it does not do:
 * - It does not stop data going to an allowed host (anyone can own a Firebase project).
 * - A <meta> policy does not cover our workers in Chromium: a worker takes its policy from
 *   the headers of its own file, and there are none. workers/sameOriginOnly.ts narrows the analysis workers.
 * - frame-ancestors and report-uri are ignored in a <meta> tag.
 */
const directives = (scriptHashes: string[], authDomain?: string, functionsHost?: string): Record<string, string[]> => ({
  // Whatever is not listed below is refused.
  'default-src': ["'none'"],
  'script-src': [
    "'self'",
    // The inline theme script in index.html.
    ...scriptHashes,
    // Compiling the local models' WebAssembly (not JavaScript eval), for browsers that apply the
    // page's policy to its workers.
    "'wasm-unsafe-eval'",
    // Firebase sign-in loads js/api.js, which loads its iframe helper from /_/scs/.
    'https://apis.google.com',
  ],
  'worker-src': ["'self'"],
  // The <style> in index.html and React's style attributes.
  'style-src': ["'self'", "'unsafe-inline'"],
  // Small font files are inlined into the stylesheet.
  'font-src': ["'self'", 'data:'],
  'img-src': [
    "'self'",
    // Local archives, previews and freshly restored photos.
    'data:', 'blob:',
    // Photos of the cloud archive (Storage download links).
    'https://firebasestorage.googleapis.com',
    // Firestore's check whether the network is up after a failed connection: this one image.
    'https://www.google.com/images/cleardot.gif',
  ],
  'connect-src': [
    "'self'",
    // The app reads its own images with fetch(dataUrl) and fetch(blobUrl).
    'data:', 'blob:',
    // Firebase: sign-in, session renewal, records, image files.
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://firestore.googleapis.com',
    'https://firebasestorage.googleapis.com',
    // The function copyScan of the built-in project. In other projects the app does without it.
    ...(functionsHost ? [`https://${functionsHost}`] : []),
    // The sign-in library reports its loading times to the host it came from.
    'https://apis.google.com',
    // Gemini, Claude and FLUX (fal.ai), called with the family's own keys.
    'https://generativelanguage.googleapis.com',
    'https://api.anthropic.com',
    'https://queue.fal.run',
    // Where fal.ai puts a result that it does not return inline.
    'https://fal.media', 'https://*.fal.media',
  ],
  // Sign-in reports its result through a hidden iframe on the project's authDomain. Settings accepts
  // any Firebase project, so this covers both default domains, plus the built-in project's own one.
  'frame-src': [
    'https://*.firebaseapp.com', 'https://*.web.app',
    ...(authDomain && !/\.(firebaseapp\.com|web\.app)$/.test(authDomain) ? [`https://${authDomain}`] : []),
  ],
  'manifest-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  // Every form is handled in JavaScript; none is submitted anywhere.
  'form-action': ["'none'"],
});

const authDomainOf = (firebaseConfig?: string): string | undefined => {
  try {
    const value = JSON.parse(firebaseConfig || '{}')?.authDomain;
    // Anything that is not a plain host name must not reach the policy.
    return typeof value === 'string' && /^[a-z0-9.-]+$/i.test(value) ? value : undefined;
  } catch { return undefined; }
};

/** Of the built-in project only. */
const functionsHostOf = (firebaseConfig?: string, region = 'us-central1'): string | undefined => {
  try {
    const { projectId } = JSON.parse(firebaseConfig || '{}') ?? {};
    return [projectId, region].every(part => typeof part === 'string' && /^[a-z0-9-]+$/.test(part)) ? `${region}-${projectId}.cloudfunctions.net` : undefined;
  } catch { return undefined; }
};

export const contentSecurityPolicy = (firebaseConfig?: string, functionsRegion?: string): Plugin => ({
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: {
    // After Vite has added its own tags, so that the hashes match the final page.
    order: 'post',
    handler(html) {
      const hashes = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(([, code]) =>
        // Browsers hash the text with LF line ends, whatever the file has.
        `'sha256-${createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64')}'`);
      const policy = Object.entries(directives(hashes, authDomainOf(firebaseConfig), functionsHostOf(firebaseConfig, functionsRegion || undefined)))
        .map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
      // First in <head>, but the charset has to stay within the first 1024 bytes.
      const charset = /<meta charset="[^"]*"\s*\/?>/i;
      const position = html.search(charset);
      if (position < 0 || /<(script|style|link)\b/i.test(html.slice(0, position))) {
        throw new Error('index.html must start its <head> with <meta charset>; the content security policy goes right after it.');
      }
      return html.replace(charset, tag => `${tag}\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  },
});
