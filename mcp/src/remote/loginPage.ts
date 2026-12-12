/** The sign-in page the browser lands on when Claude connects. Uses Firebase Auth, like the app. */

export interface WebConfig { apiKey: string; authDomain: string; projectId: string }

const FIREBASE_SDK_VERSION = '12.19.0';

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));

const layout = (title: string, body: string, script = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --ink:#2b2620; --paper:#f8f3ea; --soft:#6b5f52; --line:#d9cdbb; }
  @media (prefers-color-scheme: dark) { :root { --ink:#efe6d6; --paper:#1f1b17; --soft:#b5a894; --line:#4a4036; } }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--paper); color:var(--ink); font:16px/1.5 system-ui, sans-serif; }
  main { max-width:30rem; padding:2rem 1.5rem; }
  h1 { font:italic 600 1.8rem/1.2 Georgia, serif; margin:0 0 1rem; }
  p { margin:0 0 1rem; } .soft { color:var(--soft); font-size:.95rem; }
  .actions { display:flex; gap:.75rem; flex-wrap:wrap; margin-top:1.5rem; }
  button, a.button { font:inherit; padding:.65rem 1.2rem; border-radius:4px; border:1px solid var(--line); background:transparent; color:var(--ink); cursor:pointer; text-decoration:none; }
  button.primary, a.primary-link { background:var(--ink); color:var(--paper); border-color:var(--ink); display:inline-block; }
  button:disabled { opacity:.6; cursor:default; }
  #status { min-height:1.5rem; margin-top:1rem; }
</style></head>
<body><main>${body}</main>${script}</body></html>`;

export const loginPage = (options: { requestId: string; clientName: string; redirectHost: string; webConfig: WebConfig }) => layout('Connect Claude to Family Time Box', `
  <h1>Family Time Box</h1>
  <p><strong>${escapeHtml(options.clientName)}</strong> wants to connect to the family archive.</p>
  <p class="soft">It will be able to read photos, people and the family tree, and to suggest dates, places, captions, names and relatives. Suggestions are only added after someone in the family confirms them in the app.</p>
  <p class="soft">Sign in with the Google account you use for Family Time Box. Afterwards you go back to ${escapeHtml(options.redirectHost)}.</p>
  <div class="actions">
    <button id="signin" class="primary" type="button">Sign in with Google</button>
    <a class="button" href="login/cancel?request=${encodeURIComponent(options.requestId)}">Cancel</a>
  </div>
  <p id="status" role="status" aria-live="polite"></p>
  <p id="continue" hidden><a id="continue-link" class="button primary-link" href="#">Return to Claude</a></p>`, `
<script type="module">
import { initializeApp } from 'https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js';
const auth = getAuth(initializeApp(${JSON.stringify(options.webConfig).replace(/</g, '\\u003c')}));
const request = ${JSON.stringify(options.requestId)};
const status = document.getElementById('status');
const button = document.getElementById('signin');
button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = 'Signing in…';
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const { user } = await signInWithPopup(auth, provider);
    const idToken = await user.getIdToken();
    await signOut(auth); // This page keeps no session.
    const response = await fetch('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request, idToken }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.redirect) throw new Error(result.error || 'Sign-in failed.');
    // On phones, the Claude app only receives the code when the user taps the link: Android and iOS
    // hand a claude.ai link to the app for a tap, not for a script-driven redirect after sign-in.
    // So the page always ends with a button, and only desktop browsers also continue by themselves.
    const link = document.getElementById('continue-link');
    link.href = result.redirect;
    document.getElementById('continue').hidden = false;
    document.querySelector('.actions').hidden = true;
    status.textContent = 'Signed in. Tap Return to Claude to finish connecting.';
    link.focus();
    if (!/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
      status.textContent = 'Signed in. Returning to Claude…';
      location.assign(result.redirect);
    }
  } catch (error) {
    status.textContent = error.code === 'auth/popup-closed-by-user' ? 'Sign-in was cancelled.' : (error.message || 'Sign-in failed.');
    button.disabled = false;
  }
});
</script>`);

export const messagePage = (title: string, message: string) => layout(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
