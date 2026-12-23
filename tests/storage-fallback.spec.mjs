import { test, expect } from '@playwright/test';

// The archive that is open is the one the settings name. If it cannot be opened, nothing may take its place unnoticed:
// a photo added there would be missing from the family's archive.

const KEY = 'ancestry-lens-settings', COPY = 'ancestry-lens-settings-unreadable';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const config = (projectId, more) => ({ apiKey: 'x', authDomain: 'x', projectId, storageBucket: 'x', messagingSenderId: 'x', appId: 'x', ...more });
const cloud = firebaseConfig => JSON.stringify({ language: 'en', storageType: 'cloud', firebaseConfig });

test.beforeEach(async ({ context }) => {
  await context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort());
  await context.addInitScript(png => {
    window.newPhoto = id => ({ id, fileName: `${id}.png`, originalUrl: `data:image/png;base64,${png}`, uploadDate: 1, description: `Photo ${id}`, people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false });
    // Someone who signed in on an earlier visit; without a server the session is kept as it is.
    localStorage.setItem('firebase:authUser:x:[DEFAULT]', JSON.stringify({ uid: 'u', email: 'someone@example.invalid', emailVerified: true, isAnonymous: false, providerData: [],
      stsTokenManager: { refreshToken: 'r', accessToken: 'a', expirationTime: 4e12 }, createdAt: '1', lastLoginAt: '1', apiKey: 'x', appName: '[DEFAULT]' }));
  }, PNG);
});

/** Opens the app with such saved settings (undefined: none), and with such a configuration built into the site. */
const start = async (page, settings, hosted) => {
  if (hosted !== undefined) await page.route(url => url.pathname === '/services/firebaseApp.ts', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replaceAll('import.meta.env.VITE_FIREBASE_CONFIG', JSON.stringify(hosted)) });
  });
  await page.route(url => url.pathname === '/empty', route => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('/empty');
  await page.evaluate(([key, settings]) => { if (settings !== undefined) localStorage.setItem(key, settings); }, [KEY, settings]);
  await page.goto('/');
};
const notOpen = page => page.getByRole('alert').filter({ hasText: 'The archive could not be opened.' });
const chooseBrowserStorage = async page => {
  const dialog = page.getByRole('dialog', { name: 'Configuration', exact: true });
  await dialog.getByRole('button', { name: 'Data Storage', exact: true }).click();
  await dialog.getByText('Browser Storage (IndexedDB)', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Save', exact: false }).click();
};
/** Tries every kind of save, and returns what ended up in the storage of this browser. */
const saveEverything = page => page.evaluate(async png => {
  const { storageService } = await import('/services/storageService.ts');
  const saved = [];
  const attempt = (name, work) => Promise.resolve().then(work).then(() => { saved.push(name); }, () => {});
  const tree = { rootId: 'a', people: [{ id: 'a', name: 'Anna' }], families: [] };
  await attempt('photo', () => storageService.savePhoto(window.newPhoto('one')));
  await attempt('original', () => storageService.replaceOriginal(window.newPhoto('one'), window.newPhoto('one').originalUrl));
  await attempt('deletion', () => storageService.deletePhoto('one'));
  await attempt('result', () => storageService.saveAiResult(String(storageService.archiveKey()), 'one', null, photo => photo));
  await attempt('tree', () => storageService.saveFamilyTree(tree));
  await attempt('person', () => storageService.savePersonDetails(tree, 'a'));
  await attempt('suggestions', () => storageService.saveTreeSuggestions({ suggestions: [] }));
  await attempt('page', () => storageService.storeDocumentPage('letter', `data:image/png;base64,${png}`, 'page.png'));
  await attempt('document', () => storageService.saveDocument({ id: 'letter', pages: [], uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '' }));
  const loads = ['loadPhotos', 'loadDocuments', 'loadFamilyTree', 'loadTreeSuggestions'];
  for (const load of loads) await attempt(load, () => storageService[load]());
  const databases = (await indexedDB.databases()).map(({ name }) => name).filter(name => ['ancestry-lens-archive', 'ancestry-lens-documents', 'ancestry-lens-family-tree'].includes(name));
  return { saved, databases, archive: storageService.archiveKey() };
}, PNG);
const NOTHING = { saved: [], databases: [], archive: null };

const unusable = {
  'a cloud configuration without a project': [cloud(config(undefined))],
  'a cloud configuration without a key': [cloud(config('demo-one', { apiKey: '' }))],
  'a cloud configuration with a wrong bucket': [cloud(config('demo-one', { storageBucket: 'gs://bucket/path' }))],
  'a damaged cloud configuration': [cloud('{broken')],
  'cloud storage without a configuration': [cloud(undefined)],
  'cloud storage with the empty form saved': [cloud(Object.fromEntries(Object.keys(config('')).map(name => [name, ''])))],
  'a site whose built-in configuration is damaged': [undefined, '{broken'],
  'a wrong configuration of its own on the hosted site': [cloud({ projectId: 'demo-one' }), JSON.stringify(config('demo-hosted'))],
};
for (const [name, [settings, hosted]] of Object.entries(unusable)) test(`${name} shows an error and nothing is stored in the browser instead`, async ({ page }) => {
  await start(page, settings, hosted);
  await expect(notOpen(page)).toBeVisible();
  await expect(page.getByText('No photos found')).toHaveCount(0);
  for (const view of ['Documents', 'Family tree', 'Photos']) {
    await page.getByRole('button', { name: view, exact: true }).first().click();
    await expect(notOpen(page)).toBeVisible();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
  }
  expect(await saveEverything(page)).toEqual(NOTHING);
  // Not a trap: another storage can be chosen, and is then used.
  await notOpen(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await chooseBrowserStorage(page);
  await expect(page.getByText('No photos found')).toBeVisible();
  await expect(notOpen(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Upload Photos', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'added.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
  await expect(page.getByRole('img', { name: 'Family Photo', exact: true })).toBeVisible();
});

test('a working configuration entered in Settings opens the cloud archive without a reload', async ({ page }) => {
  await start(page, cloud(config(undefined)));
  await notOpen(page).getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Configuration', exact: true });
  await dialog.getByRole('button', { name: 'Data Storage', exact: true }).click();
  await dialog.getByRole('textbox').fill(JSON.stringify(config('demo-one')));
  await dialog.getByRole('button', { name: 'Save', exact: false }).click();
  await expect(notOpen(page)).toHaveCount(0);
  expect(await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.archiveKey())).toBe('cloud demo-one');
});

test('Try again opens the archive once the settings are right, for example from another tab', async ({ page }) => {
  await start(page, cloud(undefined));
  await notOpen(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(notOpen(page)).toBeVisible();
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEY, cloud(config('demo-one'))]);
  await notOpen(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(notOpen(page)).toHaveCount(0);
  expect(await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.archiveKey())).toBe('cloud demo-one');
});

test('a changed cloud configuration opens the project it names, not the one opened before', async ({ page }) => {
  await start(page, cloud(config('demo-one')));
  expect(await page.evaluate(async configs => {
    const { storageService } = await import('/services/storageService.ts');
    const found = [];
    for (const firebaseConfig of configs) {
      storageService.saveSettings({ language: 'en', storageType: 'cloud', firebaseConfig });
      found.push([storageService.archiveKey(), storageService.adapter.db.app.options.projectId, storageService.adapter.storage.app.options.projectId]);
    }
    return found;
  }, [config('demo-two'), config('demo-one')])).toEqual([['cloud demo-two', 'demo-two', 'demo-two'], ['cloud demo-one', 'demo-one', 'demo-one']]);
});

for (const [name, text] of Object.entries({ 'cut off': '{"language":"en","storageTy', empty: '', 'not settings': '"text"', nothing: 'null', 'without a storage': '{"language":"en"}', 'naming an unknown storage': '{"language":"en","storageType":"other"}' })) {
  test(`saved settings that are ${name} do not open an archive and are kept`, async ({ page }) => {
    await start(page, JSON.stringify({ language: 'en', storageType: 'local' }));
    await page.evaluate(async () => (await import('/services/storageService.ts')).storageService.savePhoto(window.newPhoto('earlier')));
    await page.evaluate(([key, text]) => localStorage.setItem(key, text), [KEY, text]);
    await page.reload();
    await expect(notOpen(page)).toContainText('saved settings');
    const stored = () => page.evaluate(([key, copy]) => [localStorage.getItem(key), localStorage.getItem(copy)], [KEY, COPY]);
    expect(await stored()).toEqual([text, null]);
    // Another language is not a choice of a storage.
    await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' }); });
    expect((await stored())[1]).toBe(text);
    await page.reload();
    await expect(page.getByRole('alert').filter({ hasText: 'Archív sa nepodarilo otvoriť.' })).toContainText('nastavenia');
    await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), language: 'en' }); });
    await page.reload();
    await notOpen(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await chooseBrowserStorage(page);
    await expect(page.locator('main img')).toHaveCount(1);
    expect((await stored())[1]).toBe(text);
  });
}

test('an unknown language does not keep the archive from opening', async ({ page }) => {
  await start(page, JSON.stringify({ language: 'xx', storageType: 'local' }));
  await expect(page.getByText('No photos found')).toBeVisible();
});

test('settings that the browser does not let the app read show an error instead of a blank page', async ({ page }) => {
  await page.addInitScript(key => {
    const { getItem } = Storage.prototype;
    Storage.prototype.getItem = function (name) { if (name === key) throw new DOMException('Blocked', 'SecurityError'); return getItem.call(this, name); };
  }, KEY);
  await start(page, undefined);
  await expect(notOpen(page)).toContainText('saved settings');
});

test('the first visit opens the archive of this browser, and on the hosted site asks to sign in', async ({ page, context }) => {
  await start(page, undefined);
  await expect(page.getByText('No photos found')).toBeVisible();
  const hosted = await context.newPage();
  await start(hosted, undefined, JSON.stringify(config('demo-hosted', { apiKey: 'other' })));
  await expect(hosted.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
});

test('settings that cannot be saved leave the open archive and its settings as they were', async ({ page }) => {
  await start(page, undefined);
  expect(await page.evaluate(async firebaseConfig => {
    const { storageService } = await import('/services/storageService.ts');
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
    try { storageService.saveSettings({ language: 'en', storageType: 'cloud', firebaseConfig }); } catch { /* shown in Settings */ }
    Storage.prototype.setItem = setItem;
    return [storageService.getSettings().storageType, storageService.archiveKey()];
  }, config('demo-one'))).toEqual(['local', 'browser']);
});

const first = { rootId: 'a', people: [{ id: 'a', name: 'Anna' }], families: [] };
const renamed = { ...first, people: [{ id: 'a', name: 'Renamed' }] };

test('browser: a person is not renamed while the documents with the name cannot be read', async ({ page }) => {
  await start(page, undefined);
  await page.evaluate(async first => {
    const { storageService } = await import('/services/storageService.ts');
    await storageService.saveFamilyTree(first);
    await storageService.savePhoto({ ...window.newPhoto('one'), people: ['Anna'], personIds: { Anna: 'a' } });
    await storageService.saveDocument({ id: 'letter', pages: [], uploadDate: 1, senders: [{ name: 'Anna', personId: 'a' }], recipients: [], date: '', location: '', description: '', notes: '' });
  }, first);
  await page.reload();
  expect(await page.evaluate(async renamed => {
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (name, ...rest) { if (name === 'ancestry-lens-documents' && window.broken) throw new DOMException('Broken', 'UnknownError'); return open.call(this, name, ...rest); };
    window.broken = true;
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'filesystem' });
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    await storageService.loadPhotos();
    const rename = () => storageService.saveFamilyTree(renamed).then(() => 'done', error => error.code);
    const names = async () => [(await storageService.loadPhotos())[0].people[0], (await storageService.loadFamilyTree()).people[0].name];
    const found = [await rename(), ...await names()];
    window.broken = false;
    return [...found, await rename(), ...await names(), (await storageService.loadDocuments())[0].senders[0].name];
  }, renamed)).toEqual(['documentsUnread', 'Anna', 'Anna', 'done', 'Renamed', 'Renamed', 'Renamed']);
});

for (const cached of [false, true]) test(`cloud, offline: a person is ${cached ? 'renamed as before when' : 'not renamed unless'} the documents are on this device`, async ({ page }) => {
  await start(page, undefined);
  expect(await page.evaluate(async ({ first, renamed, cached, firebaseConfig }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'cloud', firebaseConfig });
    const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    const { db } = storageService.adapter;
    await fs.disableNetwork(db);
    void fs.setDoc(fs.doc(db, 'archive', 'familyTree'), first);
    void fs.setDoc(fs.doc(db, 'photos', 'one'), { ...window.newPhoto('one'), people: ['Anna'], personIds: { Anna: 'a' } });
    if (cached) void fs.setDoc(fs.doc(db, 'documents', 'letter'), { id: 'letter', pages: [], senders: [{ name: 'Anna', personId: 'a' }], recipients: [] });
    // Offline, a write is kept on the device and answered only when the server has it.
    const result = await Promise.race([storageService.saveFamilyTree(renamed).then(() => 'done', error => error.code), new Promise(resolve => setTimeout(resolve, 3000, 'waiting'))]);
    return [result, (await fs.getDocFromCache(fs.doc(db, 'photos', 'one'))).data().people[0]];
  }, { first, renamed, cached, firebaseConfig: config('demo-rename') })).toEqual(cached ? ['waiting', 'Renamed'] : ['documentsUnread', 'Anna']);
});
