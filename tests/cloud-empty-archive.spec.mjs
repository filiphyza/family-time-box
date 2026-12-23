import { test, expect } from '@playwright/test';
import { serveFirestore } from './firestore-server.mjs';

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

test('a cloud archive that is really empty opens as empty', async ({ page, context }) => {
  await serveFirestore(context);
  await page.goto('/');
  expect(await read(page, false)).toEqual([0, 0]);
});

test('a cloud archive opened offline is not taken for an empty one unless this device has its records', async ({ page }) => {
  await page.goto('/');
  expect(await read(page, true)).toEqual(['failed', 'failed', 1, 1]);
});
