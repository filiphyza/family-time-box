import { test as base, expect } from '@playwright/test';

// Shared by the tests of the built site (playwright.csp.config.ts).
export { expect };

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

/**
 * `violations`: everything the policy refused on the page. Must be empty unless a test empties it.
 * `mock(pattern, handler)`: answers an outside address; anything else outside the app is an error.
 * Playwright answers only requests that the policy has let through.
 */
export const test = base.extend({
  violations: [async ({ page }, use) => {
    const violations = [];
    await page.exposeFunction('reportViolation', violation => { violations.push(violation); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', event =>
      window.reportViolation(`${event.effectiveDirective} ${event.blockedURI}`)));
    await use(violations);
    expect(violations).toEqual([]);
  }, { auto: true }],
  outside: [async ({ context, baseURL }, use) => {
    const outside = { requests: [], unexpected: [] };
    const origin = new URL(baseURL).origin;
    await context.route(url => url.protocol.startsWith('http') && url.origin !== origin, route => {
      outside.unexpected.push(route.request().url());
      return route.abort();
    });
    outside.mock = (pattern, handler) => context.route(pattern, async route => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      outside.requests.push(request.url());
      const answer = await handler(request);
      return route.fulfill({ ...answer, headers: { ...CORS, ...answer.headers } });
    });
    await use(outside);
    expect(outside.unexpected).toEqual([]);
  }, { auto: true }],
});

export const drawing = page => page.evaluate(() => {
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
  const context = canvas.getContext('2d');
  context.fillStyle = '#8ab0ce'; context.fillRect(0, 0, 640, 300);
  context.fillStyle = '#5c774c'; context.fillRect(0, 300, 640, 180);
  context.fillStyle = '#785039'; context.fillRect(180, 160, 260, 220);
  return canvas.toDataURL().split(',')[1];
}).then(data => Buffer.from(data, 'base64'));

/** Opens the archive of this browser (the build itself starts in cloud mode) with one uploaded photo. */
export const openLocalArchive = async (page, storage = {}) => {
  await page.addInitScript(storage => {
    for (const [name, value] of Object.entries(storage)) if (localStorage.getItem(name) === null) localStorage.setItem(name, value);
  }, { 'ancestry-lens-settings': JSON.stringify({ language: 'en', storageType: 'local', slideSeconds: 60 }), ...storage });
  await page.goto('./');
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  const buffer = await drawing(page);
  await expect(page.locator('input[type=file]')).toBeEnabled(); // files given while the archive is loading are not taken
  await page.locator('input[type=file]').setInputFiles({ name: 'house.png', mimeType: 'image/png', buffer });
  await expect(page.getByRole('img', { name: 'Family Photo', exact: true })).toBeVisible();
  return buffer;
};
// In Safari, Firebase loads the sign-in library when the app starts and shows nothing until it answers;
// elsewhere on the first click.
export const mockSignInLibrary = async outside => {
  // Stands in for Google's iframe library: the same iframe, without the message channel to it.
  await outside.mock('https://apis.google.com/js/api.js**', () => ({ contentType: 'text/javascript', body: `
    const iframe = { restyle: async () => {}, ping: async done => done(),
      register: (name, handler) => { window.fireAuthEvent = authEvent => handler({ authEvent }); },
      send: (type, message, done) => { setTimeout(() => { try { done([{ webStorageSupport: true }]); } catch { /* the SDK throws after every answer */ } }); } };
    const context = { open: ({ url, where }, opened) => new Promise(resolve => {
      const element = document.createElement('iframe');
      element.onload = () => resolve(opened(iframe)); element.src = url; where.appendChild(element);
    }) };
    window.gapi = { load: (name, { callback }) => callback(), iframes: { getContext: () => context, CROSS_ORIGIN_IFRAMES_FILTER: {} } };
    window[new URL(document.currentScript.src).searchParams.get('onload')]();` }));
  await outside.mock('https://demo-ftb.firebaseapp.com/__/auth/**', () => ({ contentType: 'text/html', body: '<title>auth</title>' }));
};
export const PAUSED = { 'ancestry-lens-recognition-paused': 'true', 'ancestry-lens-similarity-paused': 'true', 'ancestry-lens-duplicates-paused': 'true' };
export const openEditor = async page => {
  await page.getByRole('img', { name: 'Family Photo', exact: true }).click();
  return page.getByRole('dialog', { name: 'Photo Details', exact: true });
};
export const loaded = image => expect.poll(() => image.evaluate(element => element.complete && element.naturalWidth)).toBeTruthy();
