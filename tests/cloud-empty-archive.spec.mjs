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

/** Opens the project on a new page; what loading the documents says. */
const documentsOf = async (page, projectId) => {
  await page.goto('/');
  await page.evaluate(async projectId => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'cloud', firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId, storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
  }, projectId);
  await page.reload(); // a page runs one Firebase project
  return page.evaluate(async projectId => {
    const { storageService } = await import('/services/storageService.ts');
    if (storageService.archiveKey() !== `cloud ${projectId}`) throw new Error('Another archive is open.');
    return storageService.loadDocuments().then(value => value.length, error => error.knownEmpty ? 'none when last asked' : 'not known');
  }, projectId);
};
const emptyMark = page => page.evaluate(() => localStorage.getItem('ancestry-lens-no-documents'));

test('that a project has no documents is remembered for that project only', async ({ page, context }) => {
  const server = await serveFirestore(context);
  expect(await documentsOf(page, 'demo-one')).toBe(0);
  server.online = false;
  expect(await documentsOf(page, 'demo-one')).toBe('none when last asked');
  expect(await documentsOf(page, 'demo-two')).toBe('not known');
});

test('that a project has no documents is forgotten once it has some', async ({ page, context }) => {
  const data = {};
  await serveFirestore(context, data, { writes: true });
  const letter = { id: 'letter', pages: [], uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '' };
  expect(await documentsOf(page, 'demo-one')).toBe(0);
  expect(await emptyMark(page)).toBe('demo-one');
  data['demo-one'] = { documents: { letter } }; // added on another device
  expect(await documentsOf(page, 'demo-one')).toBe(1);
  expect(await emptyMark(page)).toBeNull();

  expect(await documentsOf(page, 'demo-two')).toBe(0);
  expect(await emptyMark(page)).toBe('demo-two');
  await page.evaluate(async letter => (await import('/services/storageService.ts')).storageService.saveDocument(letter), letter);
  expect(await emptyMark(page)).toBeNull();
  expect(data['demo-two'].documents.letter).toEqual(letter);
});
