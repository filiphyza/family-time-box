import assert from 'node:assert/strict';
import { createServer } from 'vite';
// Offline test of the FLUX Kontext restoration path: fal's queue API is answered here.
const originalFetch = globalThis.fetch;
const requests = [];
const unexpected = [];
let submitStatus = 200;
// Set by a test to answer (or fail) one request differently; undefined means the usual answer.
let answer = () => undefined;
let output;
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const url = new URL(request.url);
  request.signal.throwIfAborted(); // as the real fetch does
  // Nothing gets out: every request ends in this function. The SDK's second host is falrun.com.
  if (!/^(queue\.fal\.run|queue\.falrun\.com|v3\.fal\.media)$/.test(url.hostname)) {
    unexpected.push(request.url);
    throw new Error(`unexpected host ${url.hostname}`);
  }
  const body = request.method === 'POST' ? await request.json().catch(() => undefined) : undefined;
  requests.push({ method: request.method, url: request.url, auth: request.headers.get('authorization'), body });
  const special = await answer(request, url);
  if (special) return special;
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

  // One press of Restore: at most one submitted job, whatever goes wrong. A second one is billed too.
  submitStatus = 200;
  output = { images: [{ url: 'https://v3.fal.media/files/a/result.jpg', content_type: 'image/jpeg' }], has_nsfw_concepts: [false], seed: 1, prompt: '', timings: {} };
  const restored = 'data:image/jpeg;base64,cmVzdG9yZWQ=';
  const image = () => new Response('restored', { headers: { 'Content-Type': 'image/jpeg' } });
  const lost = message => { throw new TypeError(message); };
  const silence = request => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)));
  /** Runs one restoration with a clock 1000 times as fast. */
  const press = async handler => {
    requests.length = 0;
    answer = (request, url) => handler(request, url) ?? (url.hostname === 'v3.fal.media' ? image() : undefined);
    const { setTimeout: realTimeout } = globalThis;
    globalThis.setTimeout = (callback, ms, ...rest) => realTimeout(callback, ms / 1000, ...rest);
    try {
      const result = await Promise.race([flux.restorePhoto(input).catch(error => error), new Promise(resolve => realTimeout(resolve, 5000, 'still waiting'))]);
      const submits = requests.filter(entry => entry.method !== 'GET').length;
      const message = result instanceof Error ? ['en', 'sk'].map(language => flux.getFluxErrorMessage(result, language)) : result;
      return { submits, message };
    } finally { globalThis.setTimeout = realTimeout; answer = () => undefined; }
  };
  const UNKNOWN = [/may still have been accepted and charged\. Check your usage/, /mohla byť prijatá a účtovaná/];
  const onSubmit = respond => request => request.method === 'POST' ? respond(request) : undefined;
  const failures = [
    ...[[401, /denied access/], [402, /out of credit/], [422, /did not accept/], [429, /rate limit/]].map(([status, text]) => [status, () => reply({ detail: 'Error' }, status), [text]]),
    ...[500, 502, 503, 504].map(status => [status, () => reply({ detail: 'Error' }, status), UNKNOWN]),
    ['Failed to fetch', () => lost('Failed to fetch'), UNKNOWN],
    ['connection reset', () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }); }, UNKNOWN],
    ['connect timeout', () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT', syscall: 'connect' }) }); }, UNKNOWN],
    ['no answer', silence, UNKNOWN],
    ['cut off answer', () => new Response(new ReadableStream({ start: controller => controller.error(new TypeError('Failed to fetch')) }), { headers: { 'Content-Type': 'application/json' } }), UNKNOWN],
    ['no job number', () => reply({}), UNKNOWN],
  ];
  const submits = {};
  const results = [];
  for (const [name, respond, texts] of failures) {
    const result = await press(onSubmit(respond));
    submits[name] = result.submits;
    results.push([name, result.message, texts]);
  }
  console.log('Submitted jobs per kind of failure:', JSON.stringify(submits));
  assert.deepEqual(submits, Object.fromEntries(failures.map(([name]) => [name, 1])));
  for (const [name, message, texts] of results) texts.forEach((text, index) => assert.match(String(message[index]), text, String(name)));
  console.log('PASS: a failed submission is never repeated, on any host, and an unknown outcome is said to be one.');

  const stages = { status: url => url.pathname.endsWith('/status'), result: url => url.pathname.endsWith('/req-1'), image: url => url.hostname === 'v3.fal.media' };
  const readFailures = { 500: () => reply({}, 500), 503: () => reply({}, 503), 404: () => reply({}, 404), 'Failed to fetch': () => lost('Failed to fetch'), 'no answer': silence };
  for (const [stage, matches] of Object.entries(stages)) for (const [name, respond] of Object.entries(readFailures)) {
    let failed = false;
    const once = await press((request, url) => {
      if (request.method !== 'GET' || !matches(url) || failed) return undefined;
      failed = true;
      return respond(request);
    });
    assert.ok(failed);
    assert.deepEqual(once, { submits: 1, message: restored }, `${stage}: ${name}`);
  }
  console.log('PASS: a status, result or image request that fails once still brings the paid photo, with one submission.');

  for (const [stage, matches] of Object.entries(stages)) for (const respond of [() => reply({}, 503), () => reply({}, 401), () => lost('Failed to fetch')]) {
    const never = await press((request, url) => request.method === 'GET' && matches(url) ? respond() : undefined);
    assert.equal(never.submits, 1);
    UNKNOWN.forEach((text, index) => assert.match(never.message[index], text, stage));
  }
  const endless = await press((request, url) => stages.status(url) ? reply({ status: 'IN_PROGRESS', request_id: 'req-1' }) : undefined);
  assert.equal(endless.submits, 1);
  assert.match(endless.message[0], UNKNOWN[0]);
  const unusable = await press((request, url) => stages.result(url) ? reply({ detail: 'Error' }, 422) : undefined);
  assert.equal(unusable.submits, 1);
  assert.match(unusable.message[0], /did not accept/);
  console.log('PASS: a job that never delivers ends with the same warning, not with an endless wait or a new submission.');

  requests.length = 0;
  answer = (request, url) => url.hostname === 'v3.fal.media' ? image() : undefined;
  assert.equal(await flux.restorePhoto(input), restored);
  assert.equal(await flux.restorePhoto(input), restored);
  assert.equal(requests.filter(entry => entry.method === 'POST').length, 2);
  console.log('PASS: the next press submits again.');
  assert.deepEqual(unexpected, []);

  assert.equal(flux.closestAspectRatio(3000, 2000), '3:2');
  assert.equal(flux.closestAspectRatio(1000, 1300), '3:4');
  assert.equal(flux.closestAspectRatio(1000, 1000), '1:1');
  console.log('PASS: scans get the nearest supported aspect ratio.');
} finally {
  globalThis.fetch = originalFetch;
  await server.close();
}
