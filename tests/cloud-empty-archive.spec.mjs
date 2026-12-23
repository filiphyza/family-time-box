import { test, expect } from '@playwright/test';

// The real Firestore client against a server played by this file: nothing leaves the computer.
const chunk = value => { const text = JSON.stringify(value); return `${text.length}\n${text}`; };

/** Answers every query with "no documents", the way Firestore streams it. */
const emptyServer = async page => {
  const channels = new Map();
  await page.route(url => url.hostname === 'firestore.googleapis.com', async route => {
    const request = route.request(), url = new URL(request.url());
    const headers = { 'access-control-allow-origin': request.headers().origin || '*', 'access-control-allow-credentials': 'true',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*', 'access-control-expose-headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const sid = url.searchParams.get('SID');
    const answer = body => route.fulfill({ headers: { ...headers, 'content-type': 'text/plain' }, body });
    if (request.method() === 'POST') {
      const fields = new URLSearchParams(request.postData() || '');
      const id = sid || `s${channels.size + 1}`;
      const channel = channels.get(id) || { queue: [], wake: () => {}, next: 1 };
      channels.set(id, channel);
      for (const [key, value] of fields) {
        const target = key.endsWith('___data__') && JSON.parse(value).addTarget?.targetId;
        if (!target) continue;
        const readTime = new Date().toISOString();
        for (const change of [{ targetChangeType: 'ADD', targetIds: [target] }, { targetChangeType: 'CURRENT', targetIds: [target], resumeToken: 'AA==', readTime }, { targetChangeType: 'NO_CHANGE', targetIds: [], resumeToken: 'AA==', readTime }]) {
          channel.queue.push([channel.next++, [{ targetChange: change }]]);
        }
        channel.wake();
      }
      return answer(chunk(sid ? [1, channel.next - 1, 0] : [[0, ['c', id, '', 8, 12, 30000]]]));
    }
    const channel = channels.get(sid);
    if (!channel) return route.abort();
    if (!channel.queue.length) await new Promise(resolve => { channel.wake = resolve; });
    return answer(chunk(channel.queue.splice(0))).catch(() => {});
  });
};
const read = (page, offline) => page.evaluate(async offline => {
  const { storageService } = await import('/services/storageService.ts');
  storageService.saveSettings({ language: 'en', storageType: 'cloud',
    firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId: 'demo-empty', storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
  const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
  const { db } = storageService.adapter;
  if (offline) await fs.disableNetwork(db);
  const outcome = work => work.then(value => value.length, () => 'failed');
  const found = [await outcome(storageService.loadPhotos()), await outcome(storageService.loadDocuments())];
  if (!offline) return found;
  // Records that are on the device are still shown.
  void fs.setDoc(fs.doc(db, 'photos', 'one'), { id: 'one', originalUrl: 'https://example.invalid/one', fileName: 'one.png', uploadDate: 1 });
  void fs.setDoc(fs.doc(db, 'documents', 'one'), { id: 'one', pages: [] });
  return [...found, await outcome(storageService.loadPhotos()), await outcome(storageService.loadDocuments())];
}, offline);

test.beforeEach(({ context }) => context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort()));

test('a cloud archive that is really empty opens as empty', async ({ page }) => {
  await emptyServer(page);
  await page.goto('/');
  expect(await read(page, false)).toEqual([0, 0]);
});

test('a cloud archive opened offline is not taken for an empty one unless this device has its records', async ({ page }) => {
  await page.goto('/');
  expect(await read(page, true)).toEqual(['failed', 'failed', 1, 1]);
});
