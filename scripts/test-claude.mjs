import assert from 'node:assert/strict';
import { createServer } from 'vite';
// Offline test of the Claude caption path: every request to the API is answered here.
const originalFetch = globalThis.fetch;
let handleRequest;
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  if (request.url.startsWith('blob:')) return originalFetch(request);
  assert.ok(request.url.startsWith('https://api.anthropic.com/'), request.url);
  return handleRequest(request, await request.json());
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const message = (text, stop_reason = 'end_turn') => ({
  id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason, stop_details: null,
  content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }],
  usage: { input_tokens: 10, output_tokens: 10 },
});
const caption = { description: 'Three colored blocks.', location: '', people_count: 0 };
globalThis.localStorage = { store: new Map(), getItem(k) { return this.store.get(k) ?? null; }, setItem(k, v) { this.store.set(k, String(v)); }, removeItem(k) { this.store.delete(k); } };
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const service = await server.ssrLoadModule('/services/claudeService.ts');
  const provider = await server.ssrLoadModule('/services/aiProvider.ts');
  const { setBrowserAiKey } = await server.ssrLoadModule('/services/aiKeys.ts');
  setBrowserAiKey('claude', 'test-key');
  const input = 'data:image/png;base64,aGVsbG8=';

  let calls = 0;
  handleRequest = (request, body) => {
    calls++;
    assert.equal(request.headers.get('authorization'), 'Bearer test-key');
    assert.match(request.headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);
    assert.equal(body.model, 'claude-opus-5-5');
    assert.equal(body.fallbacks, 'default');
    assert.equal(body.output_config.effort, 'low');
    assert.equal(body.output_config.format.type, 'json_schema');
    assert.equal(body.thinking, undefined);
    assert.equal(body.temperature, undefined);
    assert.match(body.system, /factual captions for a private family photo archive/);
    const [image, text] = body.messages[0].content;
    assert.deepEqual(image.source, { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' });
    assert.match(text.text, /"language":"Slovak"/);
    return reply(message(JSON.stringify(caption)));
  };
  assert.equal(provider.getCaptionProvider(), 'gemini');
  provider.setCaptionProvider('claude');
  assert.deepEqual(await provider.analyzePhoto(input, [], undefined, undefined, 'sk'), caption);
  assert.equal(calls, 1);
  console.log('PASS: the provider switch routes captions to Claude with the shared prompt, structured output and fallbacks.');

  handleRequest = () => reply(message('', 'refusal'));
  await assert.rejects(service.analyzePhoto(input), error => error.refusal === true);
  assert.match(provider.getCaptionErrorMessage({ refusal: true }, 'en'), /declined/);
  console.log('PASS: refusals are reported, not parsed.');

  handleRequest = () => reply({ type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited' } }, 429);
  const rateLimited = await service.analyzePhoto(input).catch(error => error);
  assert.equal(rateLimited.status, 429);
  assert.match(service.getClaudeErrorMessage(rateLimited, 'en'), /rate limit/);
  console.log('PASS: rate limits show a limits explanation.');

  handleRequest = () => reply(message('{"description":"Incomplete"}'));
  await assert.rejects(service.analyzePhoto(input), /incomplete analysis/);
  console.log('PASS: incomplete model output cannot overwrite photo metadata.');

  setBrowserAiKey('claude', '');
  await assert.rejects(service.analyzePhoto(input), /Claude API key/);
  console.log('PASS: a missing key fails before any request.');
} finally {
  globalThis.fetch = originalFetch;
  await server.close();
}
