import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import type { FirebaseConfig } from '../../types';
import { credentialsFile, writeCredentials, type StoredCredentials } from './credentials';
import { FirestoreSource, IdTokenProvider } from './firestoreSource';

/**
 * One-time sign-in. Serves a page on http://localhost (an authorized Firebase domain by default)
 * that signs in with Google through the Firebase web SDK, exactly like the app, and hands the
 * Firebase refresh token back to this process. The token is only saved after a test read proves
 * the account has access to the family archive.
 */

const PORT = Number(process.env.FTB_LOGIN_PORT || 4180);
const FIREBASE_SDK_VERSION = '12.19.0';

const parseConfig = (raw: string | undefined): FirebaseConfig | undefined => {
  if (!raw?.trim()) return undefined;
  const value = JSON.parse(raw.trim());
  if (!value?.apiKey || !value?.projectId || !value?.authDomain) throw new Error('The Firebase config needs apiKey, authDomain and projectId.');
  return value as FirebaseConfig;
};

/** The same web config the hosted build gets: --config, FTB_FIREBASE_CONFIG, or the repo variable via gh. */
const findFirebaseConfig = async (argv: string[], appRoot: string): Promise<FirebaseConfig> => {
  const flag = argv.indexOf('--config');
  const explicit = parseConfig(flag >= 0 ? argv[flag + 1] : undefined) || parseConfig(process.env.FTB_FIREBASE_CONFIG);
  if (explicit) return explicit;
  for (const gh of ['gh', 'C:\\Program Files\\GitHub CLI\\gh.exe']) {
    try {
      const { stdout } = await promisify(execFile)(gh, ['variable', 'get', 'FIREBASE_CONFIG'], { cwd: appRoot, windowsHide: true });
      const config = parseConfig(stdout);
      if (config) return config;
    } catch { /* try the next way */ }
  }
  throw new Error('Could not find the Firebase web config. Pass it with --config \'{"apiKey":...}\' or set FTB_FIREBASE_CONFIG (the value of the FIREBASE_CONFIG repository variable).');
};

const page = (config: FirebaseConfig, nonce: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Family Time Box connector sign-in</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#2b2620}
button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:1px solid #8a7b66;background:#f6efe3;cursor:pointer}
#status{margin-top:1rem}</style></head>
<body><h1>Family Time Box connector</h1>
<p>Sign in with the Google account you use for Family Time Box. Claude will then be able to <strong>read</strong> the archive as you. It cannot change anything.</p>
<button id="go">Sign in with Google</button><p id="status"></p>
<script type="module">
import { initializeApp } from 'https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js';
const auth = getAuth(initializeApp(${JSON.stringify(config).replace(/</g, '\\u003c')}));
const status = document.getElementById('status');
document.getElementById('go').onclick = async () => {
  try {
    status.textContent = 'Signing in…';
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const { user } = await signInWithPopup(auth, provider);
    const response = await fetch('/token/${nonce}', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: user.refreshToken, email: user.email }) });
    status.textContent = await response.text();
    await signOut(auth); // This page keeps no session; the connector has its own copy.
  } catch (error) { status.textContent = 'Sign-in failed: ' + (error.code || error.message); }
};
</script></body></html>`;

const readBody = (request: IncomingMessage) => new Promise<string>((resolve, reject) => {
  let body = '';
  request.on('data', chunk => { body += chunk; if (body.length > 100_000) request.destroy(); });
  request.on('end', () => resolve(body));
  request.on('error', reject);
});

const openBrowser = (url: string) => {
  const command = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command[0] as string, command[1] as string[], { stdio: 'ignore', detached: true }).unref();
};

export const runLogin = async (argv: string[], appRoot: string): Promise<void> => {
  const config = await findFirebaseConfig(argv, appRoot);
  const nonce = randomBytes(16).toString('hex');
  const origin = `http://localhost:${PORT}`;
  const loginUrl = `${origin}/login/${nonce}`;

  await new Promise<void>((resolve, reject) => {
    const send = (response: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8') => {
      response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      response.end(body);
    };
    const server = createServer(async (request, response) => {
      try {
        if (request.method === 'GET' && request.url === `/login/${nonce}`) return send(response, 200, page(config, nonce), 'text/html; charset=utf-8');
        if (request.method !== 'POST' || request.url !== `/token/${nonce}`) return send(response, 404, 'Not found');
        if (request.headers.origin !== origin) return send(response, 403, 'Wrong origin');
        const { refreshToken, email } = JSON.parse(await readBody(request));
        if (typeof refreshToken !== 'string' || !refreshToken) return send(response, 400, 'No token received.');
        const credentials: StoredCredentials = { firebaseConfig: config, refreshToken, email: String(email || ''), referer: `${origin}/`, savedAt: new Date().toISOString() };
        const tokens = new IdTokenProvider(credentials, async () => undefined);
        try {
          const tree = await new FirestoreSource(credentials, tokens).loadFamilyTree();
          await writeCredentials(credentials);
          send(response, 200, `Signed in as ${credentials.email}. The connector can read the archive (${tree.people.length} people in the family tree). You can close this tab.`);
          console.error(`Signed in as ${credentials.email}. Saved to ${credentialsFile()}.`);
          server.close();
          resolve();
        } catch (error) {
          send(response, 403, `${(error as Error).message} Nothing was saved.`);
          console.error(`Sign-in for ${credentials.email} was not saved: ${(error as Error).message}`);
        }
      } catch (error) {
        send(response, 500, `Error: ${(error as Error).message}`);
      }
    });
    server.on('error', reject);
    server.listen(PORT, 'localhost', () => {
      console.error(`Opening ${loginUrl}\nIf no browser opens, paste that address into one. Waiting for sign-in (Ctrl+C to cancel)…`);
      if (!argv.includes('--no-browser')) openBrowser(loginUrl);
    });
  });
};
