import assert from 'node:assert/strict';
import { createServer } from 'vite';
// Offline test of the FLUX Kontext restoration path: fal's queue API is answered here.
const originalFetch = globalThis.fetch;
const requests = [];
let submitStatus = 200;
let output;
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const url = new URL(request.url);
  assert.ok(/(^|\.)fal\.(run|ai|media)$|falrun\.com$/.test(url.hostname), `unexpected host ${url.hostname}`);
  const body = request.method === 'POST' ? await request.json().catch(() => undefined) : undefined;
  requests.push({ method: request.method, url: request.url, auth: request.headers.get('authorization'), body });
  const base = 'https://queue.fal.run/fal-ai/flux-pro/requests/req-1';
  if (request.method === 'POST') {
    if (submitStatus !== 200) return reply({ detail: 'Error' }, submitStatus);
    return reply({ request_id: 'req-1', status_url: `${base}/status`, response_url: base, cancel_url: `${base}/cancel` });
  }
  if (url.pathname.endsWith('/status')) return reply({ status: 'COMPLETED', request_id: 'req-1' });
  return reply(output);
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
globalThis.localStorage = { store: new Map(), getItem(k) { return this.store.get(k) ?? null; }, setItem(k, v) { this.store.set(k, String(v)); }, removeItem(k) { this.store.delete(k); } };
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const flux = await server.ssrLoadModule('/services/fluxService.ts');
  const provider = await server.ssrLoadModule('/services/aiProvider.ts');
  const input = 'data:image/png;base64,aGVsbG8=';

  await assert.rejects(flux.restorePhoto(input), /fal\.ai API key/);
  assert.equal(requests.length, 0);
  console.log('PASS: a missing key fails before any request.');

  const { setBrowserAiKey } = await server.ssrLoadModule('/services/aiKeys.ts');
  setBrowserAiKey('fal', 'test-key');
  output = { images: [{ url: 'data:image/jpeg;base64,cmVzdG9yZWQ=', content_type: 'image/jpeg' }], has_nsfw_concepts: [false], seed: 1, prompt: '', timings: {} };
  assert.equal(provider.getRestorationProvider(), 'gemini');
  provider.setRestorationProvider('flux');
  assert.equal(await provider.restorePhoto(input), 'data:image/jpeg;base64,cmVzdG9yZWQ=');
  const submit = requests.find(entry => entry.method === 'POST');
  assert.ok(submit.url.includes('fal-ai/flux-pro/kontext'), submit.url);
  assert.equal(submit.auth, 'Key test-key');
  assert.equal(submit.body.image_url, input);
  assert.equal(submit.body.sync_mode, true);
  assert.equal(submit.body.num_images, 1);
  assert.match(submit.body.prompt, /Preserve every person's identity/);
  console.log('PASS: the restoration switch routes to FLUX Kontext with the shared brief, inline image and sync mode.');

  requests.length = 0;
  assert.equal(await provider.restorePhoto(input, { notes: 'The coat: #2b3a67' }), 'data:image/jpeg;base64,cmVzdG9yZWQ=');
  const withNotes = requests.find(entry => entry.method === 'POST');
  assert.ok(withNotes.body.prompt.endsWith('<family_notes>\nThe coat: #2b3a67\n</family_notes>'), withNotes.body.prompt);
  console.log('PASS: FLUX Kontext gets the family notes inside the shared fence.');

  output = { ...output, has_nsfw_concepts: [true] };
  const blocked = await provider.restorePhoto(input).catch(error => error);
  assert.equal(blocked.blocked, true);
  assert.match(provider.getRestorationErrorMessage(blocked, 'en'), /safety filter/);
  console.log('PASS: a safety-filtered result is reported instead of saved.');

  output = { images: [], has_nsfw_concepts: [], seed: 1, prompt: '', timings: {} };
  await assert.rejects(flux.restorePhoto(input), /no restored image/);
  console.log('PASS: an empty result cannot overwrite the photo.');

  requests.length = 0;
  submitStatus = 401;
  const denied = await flux.restorePhoto(input).catch(error => error);
  assert.equal(denied.status, 401);
  assert.equal(requests.filter(entry => entry.method === 'POST').length, 1);
  assert.match(flux.getFluxErrorMessage(denied, 'sk'), /odmietlo prístup/);
  console.log('PASS: a rejected key is not retried and shows a key explanation.');

  assert.equal(flux.closestAspectRatio(3000, 2000), '3:2');
  assert.equal(flux.closestAspectRatio(1000, 1300), '3:4');
  assert.equal(flux.closestAspectRatio(1000, 1000), '1:1');
  console.log('PASS: scans get the nearest supported aspect ratio.');
} finally {
  globalThis.fetch = originalFetch;
  await server.close();
}
