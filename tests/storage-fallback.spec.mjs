import { test, expect } from '@playwright/test';
import { serveFirestore } from './firestore-server.mjs';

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

const openSettings = async (page, tab = 'General') => {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Configuration', exact: true });
  await dialog.getByRole('button', { name: tab, exact: true }).click();
  return dialog;
};
const enterConfig = async (page, value) => {
  const dialog = await openSettings(page, 'Data Storage');
  await dialog.getByRole('textbox').fill(JSON.stringify(value));
  await dialog.getByRole('button', { name: 'Save', exact: false }).click();
};
const archiveKey = page => page.evaluate(async () => (await import('/services/storageService.ts')).storageService.archiveKey());
const sharedSettings = page => page.evaluate(async () => (await import('/services/aiKeys.ts')).getSharedAiSettings());
const countLoads = page => { const loads = { count: 0 }; page.on('load', () => { loads.count++; }); return loads; };
/** Two cloud archives; the first one shares an AI key. */
const twoArchives = async (page, context) => {
  const server = await serveFirestore(context, { 'demo-one': { photos: { one: { id: 'one', fileName: 'one.png', originalUrl: `data:image/png;base64,${PNG}`, thumbnailUrl: `data:image/png;base64,${PNG}`, thumbnailSource: 'original', uploadDate: 1, description: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false } },
    archive: { settings: { ai: { keys: { gemini: 'KEY-OF-ONE' }, restorationProvider: 'flux' } } } } });
  await start(page, cloud(config('demo-one')));
  await expect.poll(() => sharedSettings(page)).not.toBeNull();
  return server;
};

test('a changed configuration opens the project it names after one reload, in the app that keeps the sign-in and unsent changes', async ({ page, context }) => {
  await twoArchives(page, context);
  const loads = countLoads(page);
  await enterConfig(page, config('demo-two'));
  await expect.poll(() => loads.count).toBe(1);
  const pending = fresh => page.evaluate(async fresh => {
    const { storageService } = await import('/services/storageService.ts');
    const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    const { db } = storageService.adapter;
    if (fresh) { await fs.disableNetwork(db); void fs.setDoc(fs.doc(db, 'photos', 'offline'), window.newPhoto('offline')); }
    return [storageService.archiveKey(), db.app.name, (await fs.getDocsFromCache(fs.collection(db, 'photos'))).size];
  }, fresh);
  expect(await pending(true)).toEqual(['cloud demo-two', '[DEFAULT]', 1]);
  await page.reload();
  expect(await pending(false)).toEqual(['cloud demo-two', '[DEFAULT]', 1]);
});

test('a changed configuration that cannot be used is loaded once, not again and again', async ({ page, context }) => {
  await twoArchives(page, context);
  const loads = countLoads(page);
  await enterConfig(page, config('demo-two', { storageBucket: 'gs://bucket/path' }));
  await expect(notOpen(page)).toBeVisible();
  await page.waitForTimeout(1500);
  expect(loads.count).toBe(1);
  await notOpen(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await page.waitForTimeout(500);
  expect(loads.count).toBe(1);
  await enterConfig(page, config('demo-one'));
  await expect(page.locator('main img')).toHaveCount(1);
  expect(await archiveKey(page)).toBe('cloud demo-one');
});

test('unsaved work is asked about before the configuration changes, and refusing changes nothing', async ({ page, context }) => {
  await twoArchives(page, context);
  await page.evaluate(async () => { window.release = (await import('/utils/unsavedWork.ts')).holdInput(); });
  const loads = countLoads(page), questions = [];
  page.once('dialog', dialog => { questions.push(dialog.message()); void dialog.dismiss(); });
  await enterConfig(page, config('demo-two'));
  await expect.poll(() => questions.length).toBe(1);
  await page.waitForTimeout(300);
  expect([loads.count, await archiveKey(page), await page.evaluate(key => JSON.parse(localStorage.getItem(key)).firebaseConfig.projectId, KEY)]).toEqual([0, 'cloud demo-one', 'demo-one']);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: false }).click();
  await expect.poll(() => loads.count).toBe(1);
  expect(await archiveKey(page)).toBe('cloud demo-two');
});

test('Try again reloads the page when another tab has chosen another project', async ({ page, context }) => {
  await twoArchives(page, context);
  await enterConfig(page, config(undefined));
  await expect(notOpen(page)).toBeVisible();
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEY, cloud(config('demo-two'))]);
  await notOpen(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(notOpen(page)).toHaveCount(0);
  expect(await archiveKey(page)).toBe('cloud demo-two');
});

test('AI keys shared by one archive are never written into another one', async ({ page, context }) => {
  const server = await twoArchives(page, context);
  const loads = countLoads(page);
  await enterConfig(page, config('demo-two', { apiKey: 'other' }));
  await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
  server.sent.length = 0;
  const dialog = await openSettings(page);
  await expect(dialog.getByLabel('Gemini API key')).toHaveValue('');
  await dialog.getByRole('radio', { name: 'Claude', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'Claude', exact: true })).toBeChecked();
  await page.waitForTimeout(1000);
  expect(server.sent.filter(text => text.includes('KEY-OF-ONE') || text.includes('/Write/'))).toEqual([]);
  expect(await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    return fs.getDocFromCache(fs.doc(storageService.adapter.db, 'archive', 'settings')).then(found => found.data(), () => 'nothing');
  })).toBe('nothing');
  expect(loads.count).toBe(1);
});

test('AI keys shared by an archive are gone once it is not open, and a new key stays in this browser', async ({ page, context }) => {
  await twoArchives(page, context);
  await enterConfig(page, config(undefined));
  await expect(notOpen(page)).toBeVisible();
  expect(await sharedSettings(page)).toBeNull();
  const dialog = await openSettings(page);
  await dialog.getByRole('radio', { name: 'Gemini', exact: true }).first().click();
  const field = dialog.getByLabel('Gemini API key');
  await expect(field).toHaveValue('');
  await field.fill('mine');
  await field.locator('..').getByRole('button').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('ancestry-lens-gemini-key'))).toBe('mine');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('AI keys shared by an archive are gone after signing out', async ({ page, context }) => {
  await twoArchives(page, context);
  await page.getByRole('button', { name: /^Sign out/ }).click();
  await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
  expect(await sharedSettings(page)).toBeNull();
});

test('what belongs to one archive is not kept or saved in one opened meanwhile', async ({ page, context }) => {
  await twoArchives(page, context);
  expect(await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const { getSharedAiSettings } = await import('/services/aiKeys.ts');
    const { adapter } = storageService, archive = storageService.archiveKey();
    let answer; const slow = new Promise(resolve => { answer = resolve; });
    const saved = [];
    adapter.saveSharedAiSettings = () => slow;
    adapter.loadTreeSuggestions = async () => { await slow; return { suggestions: [] }; };
    adapter.saveTreeSuggestions = async () => { saved.push('suggestions'); };
    const work = [storageService.saveSharedAiSettings({ keys: { gemini: 'KEY-OF-ONE' } }), storageService.removeTreeSuggestions(['a'])];
    await new Promise(resolve => setTimeout(resolve));
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    storageService.adapter.saveTreeSuggestions = async () => { saved.push('suggestions in the other archive'); };
    answer();
    await Promise.all(work);
    const letter = { id: 'letter', pages: [], uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '' };
    const document = await storageService.saveDocument(letter, archive).then(() => 'saved', () => 'refused');
    return [getSharedAiSettings(), saved, document, (await storageService.loadDocuments()).length];
  })).toEqual([null, ['suggestions'], 'refused', 0]);
});

test('filters of one archive are not kept for another one', async ({ page, context }) => {
  await twoArchives(page, context);
  await page.getByPlaceholder('Search memories, people, places...').fill('Anna');
  await openSettings(page);
  await chooseBrowserStorage(page);
  await expect(page.getByText('No photos found')).toBeVisible();
  await expect(page.getByPlaceholder('Search memories, people, places...')).toHaveValue('');
});

test('a tab with the damaged settings does not overwrite those repaired in another tab', async ({ page }) => {
  await start(page, '{broken');
  await expect(notOpen(page)).toBeVisible();
  const repaired = JSON.parse(cloud(config('demo-one')));
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEY, JSON.stringify(repaired)]);
  const dialog = await openSettings(page);
  await dialog.getByRole('button', { name: 'Slovenský', exact: true }).click();
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), KEY)).toEqual({ ...repaired, language: 'sk' });
});

test('Try again also takes over the language of the repaired settings', async ({ page }) => {
  await start(page, '{broken');
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEY, '{"language":"sk","storageType":"local"}']);
  await notOpen(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Dokumenty', exact: true }).first()).toBeVisible();
});

test('no part of the saved settings is printed to the console', async ({ page }) => {
  const printed = [];
  page.on('console', message => printed.push(message.text()));
  page.on('pageerror', error => printed.push(error.message));
  const secret = config('SECRET', { apiKey: 'SECRET', appId: 'SECRET' });
  for (const text of ['SECRET', '{"language":"SECRET"x', '"SECRET"', '{"storageType":"SECRET"}', cloud('SECRET'), cloud({ ...secret, projectId: '' }), cloud({ ...secret, storageBucket: 'gs://SECRET/SECRET' })]) {
    await start(page, text);
    await expect(notOpen(page)).toBeVisible();
  }
  expect(printed.filter(text => text.includes('SECRET'))).toEqual([]);
  expect(printed.some(text => text.includes('settings could not be read'))).toBe(true);
});

test('another storage can be chosen from the error with the keyboard alone', async ({ page }) => {
  await start(page, '{broken');
  await notOpen(page).getByRole('button', { name: 'Settings', exact: true }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Configuration', exact: true });
  await dialog.getByRole('button', { name: 'Data Storage', exact: true }).press('Enter');
  const group = dialog.getByRole('radiogroup', { name: 'Storage Location', exact: true });
  await expect(group.getByRole('radio')).toHaveCount(3);
  await expect(group.getByRole('radio', { checked: true })).toHaveCount(0);
  await page.keyboard.press('Tab');
  const local = group.getByRole('radio', { name: 'Browser Storage (IndexedDB)', exact: true });
  await expect(local).toBeFocused();
  expect(await local.evaluate(element => getComputedStyle(element.closest('label')).outlineStyle)).toBe('solid');
  await page.keyboard.press('ArrowDown');
  await expect(group.getByRole('radio').nth(1)).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await expect(local).toBeChecked();
  await dialog.getByRole('button', { name: 'Save', exact: false }).press('Enter');
  await expect(page.getByText('No photos found')).toBeVisible();
});

test('a language that cannot be saved still holds for this visit', async ({ page }) => {
  await start(page, undefined);
  expect(await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
    try { storageService.saveSettings({ ...storageService.getSettings(), language: 'sk' }); } catch { /* not kept for the next visit */ }
    Storage.prototype.setItem = setItem;
    return storageService.getSettings().language;
  })).toBe('sk');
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

for (const visited of [true, false]) test(`cloud, offline: without documents a person is ${visited ? 'renamed when the server last said that there are none' : 'not renamed when the server was never asked'}`, async ({ page, context }) => {
  const server = await serveFirestore(context);
  await start(page, cloud(config('demo-none')));
  const load = () => page.evaluate(async () => (await import('/services/storageService.ts')).storageService.loadDocuments().then(value => value.length, () => 'failed'));
  if (visited) expect(await load()).toBe(0);
  else await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.includes('no-documents')) localStorage.removeItem(key); });
  server.online = false;
  await page.reload();
  expect(await page.evaluate(async ({ first, renamed }) => {
    const { storageService } = await import('/services/storageService.ts');
    const fs = await import((await (await fetch('/services/storageService.ts')).text()).match(/"([^"]*firebase_firestore[^"]*)"/)[1]);
    const { db } = storageService.adapter;
    await fs.disableNetwork(db);
    void fs.setDoc(fs.doc(db, 'archive', 'familyTree'), first);
    void fs.setDoc(fs.doc(db, 'photos', 'one'), { ...window.newPhoto('one'), people: ['Anna'], personIds: { Anna: 'a' } });
    const documents = await storageService.loadDocuments().then(() => 'loaded', () => 'failed'); // the page still says that it could not ask
    const result = await Promise.race([storageService.saveFamilyTree(renamed).then(() => 'done', error => error.code), new Promise(resolve => setTimeout(resolve, 3000, 'waiting'))]);
    return [documents, result, (await fs.getDocFromCache(fs.doc(db, 'photos', 'one'))).data().people[0]];
  }, { first, renamed })).toEqual(visited ? ['failed', 'waiting', 'Renamed'] : ['failed', 'documentsUnread', 'Anna']);
});
