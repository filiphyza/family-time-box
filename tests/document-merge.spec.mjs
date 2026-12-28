import { test, expect } from '@playwright/test';
import { serveFirestore } from './firestore-server.mjs';

// Two devices with a copy of the same documents: each edits its own copy, not knowing what the other one saved.
const PROJECT = 'demo-merge';
const start = async page => {
  await page.goto('/');
  await page.evaluate(() => {
    const image = color => { const canvas = document.createElement('canvas'); canvas.width = 30; canvas.height = 40;
      const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 30, 40); return canvas.toDataURL(); };
    const service = async () => (await import('/services/storageService.ts')).storageService;
    window.device = {
      copies: new Map(),
      async open(storageType, projectId) {
        const storage = await service();
        if (storageType === 'filesystem') {
          const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive', { create: true });
          window.showDirectoryPicker = async () => folder;
        }
        storage.saveSettings({ language: 'en', storageType, firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId, storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
        if (storageType === 'filesystem') await storage.connectFileSystem();
      },
      async create(id, count, details = {}) {
        const storage = await service(), pages = [];
        for (let number = 1; number <= count; number++) pages.push(await storage.storeDocumentPage(id, image('#777'), String(number)));
        await storage.saveDocument({ id, uploadDate: 1, name: '', senders: [], recipients: [], date: '', location: '', description: '', notes: '', ...details, pages });
      },
      async load() { this.copies = new Map((await (await service()).loadDocuments()).map(document => [document.id, document])); return [...this.copies.keys()]; },
      show(id) { return this.copies.get(id).pages.map(page => page.fileName + (page.restoredUrl ? '*' : '')).join(' '); },
      /** `edit`: what happens to the copy of this device. Resolves to the pages it shows afterwards. */
      async save(id, edit) {
        const next = edit(structuredClone(this.copies.get(id)));
        const saved = await (await service()).saveDocument(next);
        this.copies.set(id, saved || next);
        return this.show(id);
      },
      async add(id, name) {
        const page = await (await service()).storeDocumentPage(id, image('#333'), name);
        return this.save(id, document => ({ ...document, pages: [...document.pages, page] }));
      },
      remove(id, name) { return this.save(id, document => ({ ...document, pages: document.pages.filter(page => page.fileName !== name) })); },
      reorder(id, names) { return this.save(id, document => ({ ...document, pages: names.split(' ').map(name => document.pages.find(page => page.fileName === name)) })); },
      async restore(id, name) {
        const storage = await service();
        const page = this.copies.get(id).pages.find(page => page.fileName === name);
        const change = (document, images) => ({ ...document, pages: document.pages.map(item => item.id === page.id ? { ...item, ...images } : item) });
        const images = await storage.saveDocumentResult(storage.archiveKey(), id, image('#fff'), stored => { if (!stored?.pages.some(item => item.id === page.id)) throw new Error('gone'); }, change);
        this.copies.set(id, change(this.copies.get(id), images));
      },
      async delete(id) { await (await service()).deleteDocument(id); },
    };
  });
};
const act = (page, action, ...args) => page.evaluate(({ action, args }) => window.device[action](...args), { action, args });
const attempt = (page, action, ...args) => act(page, action, ...args).then(() => 'saved', () => 'refused');

/** The records and image names exactly as they are stored. */
const inBrowser = page => page.evaluate(async () => {
  const db = await new Promise(resolve => { indexedDB.open('ancestry-lens-documents').onsuccess = event => resolve(event.target.result); });
  const all = (store, method) => new Promise(resolve => { db.transaction(store).objectStore(store)[method]().onsuccess = event => resolve(event.target.result); });
  const found = { records: await all('documents', 'getAll'), files: await all('images', 'getAllKeys') };
  db.close();
  return found;
});
const inFolder = page => page.evaluate(async () => {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
  const { readArchiveFile } = await import('/tests/archive-file.mjs');
  const files = [];
  for await (const name of (await folder.getDirectoryHandle('images')).keys()) files.push(`images/${name}`);
  return { records: await readArchiveFile(await folder.getFileHandle('ancestry_documents.json')), files };
});

const devices = {
  browser: async ({ context }) => {
    await context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort());
    const [one, two] = [await context.newPage(), await context.newPage()];
    for (const page of [one, two]) { await start(page); await act(page, 'open', 'local'); }
    return { one, two, stored: () => inBrowser(one) };
  },
  folder: async ({ context }) => {
    await context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort());
    const [one, two] = [await context.newPage(), await context.newPage()];
    for (const page of [one, two]) { await start(page); await act(page, 'open', 'filesystem'); }
    return { one, two, stored: () => inFolder(one), keepsFiles: true };
  },
  cloud: async ({ context, browser, baseURL }) => {
    const other = await browser.newContext({ baseURL });
    const data = {};
    const servers = [await serveFirestore(context, data, { writes: true }), await serveFirestore(other, data, { writes: true })];
    const [one, two] = [await context.newPage(), await other.newPage()];
    for (const page of [one, two]) { await start(page); await act(page, 'open', 'cloud', PROJECT); }
    const nameOf = url => decodeURIComponent(new URL(url).pathname.split('/o/')[1]);
    const stored = async () => ({ files: [...servers[0].files], records: Object.values(structuredClone(data[PROJECT].documents || {})).map(record => ({ ...record,
      pages: record.pages.map(page => ({ ...page, ...Object.fromEntries(['originalUrl', 'restoredUrl', 'thumbnailUrl'].filter(field => page[field]).map(field => [field, nameOf(page[field])])) })) })) });
    return { one, two, servers, data, stored, close: () => other.close() };
  },
};
const show = record => record.pages.map(page => page.fileName + (page.restoredUrl ? '*' : '')).join(' ');
const images = records => records.flatMap(record => record.pages.flatMap(page => [page.originalUrl, page.restoredUrl, page.thumbnailUrl].filter(Boolean))).sort();
/** No record points to a missing image, and no image that nothing uses is left over. */
const expectImages = async ({ stored, keepsFiles }) => {
  const { records, files } = await stored();
  if (keepsFiles) expect(files).toEqual(expect.arrayContaining(images(records)));
  else expect([...files].sort()).toEqual(images(records));
};

// Every document has the pages 1 2 3; * marks a restored one. What the first device does, then the second, then the result.
const FIRST = { add: ['add', 'A'], remove: ['remove', '2'], reorder: ['reorder', '3 1 2'], restore: ['restore', '1'] };
const SECOND = { add: ['add', 'B'], remove: ['remove', '3'], reorder: ['reorder', '2 1 3'], restore: ['restore', '2'] };
const PAIRS = {
  'add, add': '1 2 3 A B', 'add, remove': '1 2 A', 'add, reorder': '2 1 3 A', 'add, restore': '1 2* 3 A',
  'remove, add': '1 3 B', 'remove, remove': '1', 'remove, reorder': '1 3', 'remove, restore': '1 3',
  'reorder, add': '3 1 2 B', 'reorder, remove': '1 2', 'reorder, reorder': '2 1 3', 'reorder, restore': '3 1 2*',
  'restore, add': '1* 2 3 B', 'restore, remove': '1* 2', 'restore, reorder': '2 1* 3', 'restore, restore': '1* 2* 3',
};

for (const [storage, setUp] of Object.entries(devices)) test.describe(storage, () => {
  let archive;
  test.beforeEach(async ({ context, browser, baseURL }) => { archive = await setUp({ context, browser, baseURL }); });
  test.afterEach(() => archive.close?.());

  test('every pair of page edits on two devices keeps both', async () => {
    test.setTimeout(90_000);
    const { one, two, stored } = archive;
    for (const pair of Object.keys(PAIRS)) await act(one, 'create', pair, 3);
    for (const page of [one, two]) expect(await act(page, 'load')).toHaveLength(16);
    const shown = {};
    for (const pair of Object.keys(PAIRS)) {
      const [first, second] = pair.split(', ');
      const [action, value] = SECOND[second];
      await act(one, FIRST[first][0], pair, FIRST[first][1]);
      expect(await attempt(two, action, pair, value), pair).toBe(pair === 'remove, restore' ? 'refused' : 'saved');
      if (second !== 'restore') shown[pair] = await act(two, 'show', pair);
    }
    const { records } = await stored();
    expect(Object.fromEntries(Object.keys(PAIRS).map(pair => [pair, show(records.find(record => record.id === pair))]))).toEqual(PAIRS);
    // The second device shows what is stored now.
    expect(shown).toEqual(Object.fromEntries(Object.entries(PAIRS).filter(([pair]) => pair in shown)));
    await expectImages(archive);
  });

  test('a removed page takes a restoration made elsewhere with it, and nothing else', async () => {
    const { one, two, stored } = archive;
    await act(one, 'create', 'letter', 2);
    for (const page of [one, two]) await act(page, 'load');
    await act(one, 'restore', 'letter', '1');
    await act(one, 'restore', 'letter', '2');
    await act(two, 'remove', 'letter', '2');
    expect((await stored()).records.map(show)).toEqual(['1*']);
    await expectImages(archive);
    // The first device still has the page in its copy; its next edit does not bring it back.
    expect(await act(one, 'add', 'letter', 'A')).toBe('1* A');
    expect((await stored()).records.map(show)).toEqual(['1* A']);
    await expectImages(archive);
  });

  test('a document keeps its last page when two devices remove one each', async () => {
    const { one, two, stored } = archive;
    await act(one, 'create', 'letter', 2);
    for (const page of [one, two]) await act(page, 'load');
    await act(one, 'remove', 'letter', '1');
    expect(await act(two, 'remove', 'letter', '2')).toBe('2');
    expect((await stored()).records.map(show)).toEqual(['2']);
    await expectImages(archive);
  });

  test('a document deleted elsewhere is not created again by an edit of its pages', async () => {
    const { one, two, stored } = archive;
    await act(one, 'create', 'letter', 2);
    for (const page of [one, two]) await act(page, 'load');
    await act(one, 'delete', 'letter');
    expect(await attempt(two, 'reorder', 'letter', '2 1')).toBe('refused');
    expect((await stored()).records).toEqual([]);
  });

  test('people and marks entered on two devices stay', async () => {
    const { one, two, stored } = archive;
    const person = name => ({ name });
    await act(one, 'create', 'letter', 1, { date: '1950', location: 'Place', senders: [person('Anna'), person('Eva')], recipients: [person('Peter')] });
    for (const page of [one, two]) await act(page, 'load');
    const save = (page, edit) => page.evaluate(edit => window.device.save('letter', document => {
      for (const [list, { add, remove, mark }] of Object.entries(edit.people)) document[list] = [...document[list].filter(item => item.name !== remove).map(item => item.name === mark ? { ...item, unconfirmed: true } : item), ...(add ? [{ name: add }] : [])];
      return { ...document, unconfirmed: { ...document.unconfirmed, [edit.unsure]: true } };
    }), edit);
    await save(one, { people: { senders: { add: 'Ján', mark: 'Anna' }, recipients: { remove: 'Peter' } }, unsure: 'date' });
    await save(two, { people: { senders: { add: 'Mária', remove: 'Eva' }, recipients: { add: 'Pavol' } }, unsure: 'location' });
    expect((await stored()).records[0]).toMatchObject({ unconfirmed: { date: true, location: true },
      senders: [{ name: 'Anna', unconfirmed: true }, person('Ján'), person('Mária')], recipients: [person('Pavol')] });
  });
});

test.describe('cloud', () => {
  test('a refused edit is reported and not sent later', async ({ context, browser, baseURL }) => {
    const archive = await devices.cloud({ context, browser, baseURL });
    const { one, servers: [server], stored } = archive;
    await act(one, 'create', 'letter', 2);
    await act(one, 'load');
    server.denied = true;
    expect(await attempt(one, 'reorder', 'letter', '2 1')).toBe('refused');
    server.denied = false;
    await act(one, 'load');
    expect(await act(one, 'show', 'letter')).toBe('1 2');
    expect((await stored()).records.map(show)).toEqual(['1 2']);
    await archive.close();
  });

  test('the offline copy has the pages as they were last saved', async ({ context, browser, baseURL }) => {
    test.setTimeout(60_000);
    const archive = await devices.cloud({ context, browser, baseURL });
    const { one, servers: [server] } = archive;
    await act(one, 'create', 'letter', 3);
    await act(one, 'load');
    expect(await act(one, 'reorder', 'letter', '3 2 1')).toBe('3 2 1');
    await one.waitForTimeout(500);
    server.online = false;
    await start(one);
    await act(one, 'open', 'cloud', PROJECT);
    await act(one, 'load');
    expect(await act(one, 'show', 'letter')).toBe('3 2 1');
    await archive.close();
  });
});

test.describe('in the app', () => {
  const TREE = { rootId: 'a', families: [], people: [{ id: 'a', name: 'Anna' }] };
  /** One tab with the editor open on a document of two pages, another one that knows the same document. */
  const setUp = async context => {
    const archive = await devices.browser({ context });
    const { one, two } = archive;
    await one.evaluate(async tree => (await import('/services/storageService.ts')).storageService.saveFamilyTree(tree), TREE);
    await act(one, 'create', 'letter', 2, { senders: [{ name: 'Anna', personId: 'a' }] });
    await act(two, 'load');
    await one.reload();
    await one.getByRole('link', { name: 'Documents', exact: true }).first().click();
    await one.locator('.doc-tile').click();
    const editor = one.getByRole('dialog', { name: 'Document details', exact: true });
    return { ...archive, editor, pages: editor.getByRole('list', { name: 'Pages' }).getByRole('listitem'), move: () => editor.getByRole('button', { name: 'Move page later: 1', exact: true }).click() };
  };

  test('a page added elsewhere appears after a save, and text being typed stays as it is', async ({ context }) => {
    const { one, two, stored, editor, pages, move } = await setUp(context);
    await expect(pages).toHaveCount(2);
    await act(two, 'add', 'letter', 'B');
    await one.evaluate(async () => {
      const { storageService } = await import('/services/storageService.ts');
      const { saveDocument } = storageService;
      const held = new Promise(resolve => { window.release = resolve; });
      storageService.saveDocument = async (...args) => { const saved = await saveDocument.apply(storageService, args); window.saved = true; await held; return saved; };
    });
    await move();
    const description = editor.getByRole('textbox', { name: 'Description', exact: true });
    await description.fill('Typed saving');
    await description.evaluate(field => field.setSelectionRange(6, 6));
    await one.waitForFunction(() => window.saved);
    await one.evaluate(() => window.release());
    await expect(pages).toHaveCount(3);
    await one.keyboard.type('while ');
    await expect(description).toHaveValue('Typed while saving'); await description.blur();
    await expect.poll(async () => (await stored()).records[0].description).toBe('Typed while saving');
    expect((await stored()).records.map(show)).toEqual(['2 1 B']);
    await move();
    await expect.poll(async () => (await stored()).records.map(show)).toEqual(['1 2 B']);
  });

  test('renaming a person does not make a page added elsewhere look removed', async ({ context }) => {
    const { one, two, stored, pages, move } = await setUp(context);
    await act(two, 'add', 'letter', 'B');
    await one.evaluate(async tree => (await import('/services/storageService.ts')).storageService.saveFamilyTree({ ...tree, people: [{ id: 'a', name: 'Renamed' }] }), TREE);
    await move();
    await expect(pages).toHaveCount(3);
    const { records } = await stored();
    expect(records.map(show)).toEqual(['2 1 B']);
    expect(records[0].senders).toEqual([{ name: 'Renamed', personId: 'a' }]);
  });

  test('taking a failed renaming back leaves a page added elsewhere', async ({ context }) => {
    const { one, two, stored } = await setUp(context);
    await act(two, 'add', 'letter', 'B');
    expect(await one.evaluate(async tree => {
      const { storageService } = await import('/services/storageService.ts');
      const { adapter } = storageService, { changeTree } = adapter;
      adapter.changeTree = (parts, change) => changeTree.call(adapter, parts, stored => { change(stored); throw new Error('Full'); });
      return storageService.saveFamilyTree({ ...tree, people: [{ id: 'a', name: 'Renamed' }] }).then(() => 'saved', error => error.message);
    }, TREE)).toBe('Full');
    const { records } = await stored();
    expect(records.map(show)).toEqual(['1 2 B']);
    expect(records[0].senders).toEqual([{ name: 'Anna', personId: 'a' }]);
  });
});

test.describe('in the app, in the cloud', () => {
  test.describe.configure({ timeout: 60_000 });
  const signIn = (page, user) => page.evaluate(async user => {
    const { firebaseAppFor } = await import('/services/firebaseApp.ts');
    const { storageService } = await import('/services/storageService.ts');
    const auth = await import((await (await fetch('/services/firebaseApp.ts')).text()).match(/"([^"]*firebase_auth[^"]*)"/)[1]);
    await auth.signInWithCustomToken(auth.getAuth(firebaseAppFor(storageService.cloudConfig())), user);
  }, user);
  const openLetter = async page => {
    // After a reload the address opens it again.
    if (new URL(page.url()).searchParams.has('document')) { await page.getByRole('dialog', { name: 'Document details', exact: true }).waitFor(); return; }
    await page.getByRole('link', { name: 'Documents', exact: true }).first().click();
    await page.locator('.doc-tile').click();
  };
  /** The editor open on a document with the pages 1 2 3, and another device that knows it too. */
  const setUp = async ({ context, browser, baseURL }) => {
    const archive = await devices.cloud({ context, browser, baseURL });
    const { one, two, servers: [server, other], data } = archive;
    const dialogs = [];
    let answer = 'accept';
    one.on('dialog', dialog => { dialogs.push(dialog.type() === 'beforeunload' ? 'leave?' : dialog.message()); return dialog[answer](); });
    await signIn(one, 'anna');
    await signIn(two, 'eva');
    await act(one, 'create', 'letter', 3);
    await act(two, 'load');
    await one.reload();
    await openLetter(one);
    server.commits.length = 0;
    const editor = one.getByRole('dialog', { name: 'Document details', exact: true });
    const names = () => editor.getByRole('list', { name: 'Pages' }).getByRole('listitem').getByRole('button', { name: /^Go to page/ }).evaluateAll(buttons => buttons.map(button => button.title).join(' '));
    return { ...archive, server, other, dialogs, editor, names, refuseDialogs: () => { answer = 'dismiss'; }, acceptDialogs: () => { answer = 'accept'; },
      letter: () => data[PROJECT].documents.letter, pages: () => show(data[PROJECT].documents.letter),
      move: number => editor.getByRole('button', { name: `Move page later: ${number}`, exact: true }).click(),
      add: (...names) => editor.getByLabel('Add pages', { exact: true }).setInputFiles(names.map(name => ({ name, mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }))),
      description: editor.getByRole('textbox', { name: 'Description', exact: true }),
      waiting: editor.getByText('Not saved yet:'), refused: editor.getByRole('alert').filter({ hasText: 'these changes could not be saved' }) };
  };
  const online = async (page, server) => { server.online = true; await page.evaluate(() => window.dispatchEvent(new Event('online'))); };
  const settled = page => expect.poll(() => page.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork()), { timeout: 30_000 }).toBe(false);
  let archive;
  test.beforeEach(async ({ context, browser, baseURL }) => { archive = await setUp({ context, browser, baseURL }); });
  test.afterEach(() => archive.close());

  test('edits made offline are shown as not saved, and all join what others saved meanwhile', async () => {
    const { one, two, server, dialogs, refuseDialogs, acceptDialogs, names, move, editor, description, waiting, letter, pages } = archive;
    server.online = false;
    await move(1);
    await expect(waiting).toContainText('keep the page open and on the screen'); // a phone may drop it without asking
    await description.fill('Typed offline');
    await move(2);
    await editor.getByRole('button', { name: 'Remove page: 1', exact: true }).click();
    expect(await names()).toBe('3 1');
    await act(two, 'add', 'letter', 'B');
    await act(two, 'restore', 'letter', '1');
    // Closing the page asks first.
    dialogs.length = 0;
    refuseDialogs();
    await one.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs).toEqual(['leave?']);
    acceptDialogs();
    await one.keyboard.press('Escape');
    await expect(one.getByText('Typed offline: Not saved yet:')).toBeVisible();
    expect([pages(), letter().description]).toEqual(['1* 2 3 B', '']);
    await online(one, server);
    await expect.poll(() => [pages(), letter().description], { timeout: 40_000 }).toEqual(['3 1* B', 'Typed offline']);
    await settled(one);
    await expect(one.getByText('Not saved yet:')).toHaveCount(0);
    await one.locator('.doc-tile').click();
    expect(await names()).toBe('3 1 B');
    await expectImages(archive);
  });

  for (const first of ['text', 'pages']) test(`left offline all the same, ${first} first: what was typed is kept, moved pages are as stored, and nothing else is sent later`, async () => {
    const { one, server, names, move, description, waiting, letter, pages } = archive;
    server.online = false;
    if (first === 'text') await description.fill('Typed offline'); await description.blur();
    await move(1);
    await expect(waiting).toBeVisible();
    if (first === 'pages') await description.fill('Typed offline'); await description.blur();
    await one.waitForTimeout(500);
    await one.reload();
    await openLetter(one);
    expect(await names()).toBe('1 2 3');
    await expect(description).toHaveValue('Typed offline');
    await online(one, server);
    await expect.poll(() => letter().description, { timeout: 40_000 }).toBe('Typed offline');
    expect(pages()).toBe('1 2 3');
  });

  test('closing Settings offline keeps an edit that waits', async () => {
    const { one, server, names, move, waiting, pages } = archive;
    server.online = false;
    await move(1);
    await expect(waiting).toBeVisible();
    await one.keyboard.press('Escape');
    await one.getByRole('button', { name: 'Settings', exact: true }).click();
    await one.getByRole('button', { name: /^Close: / }).click();
    await expect(one.locator('.doc-tile')).toBeVisible({ timeout: 30_000 });
    await one.locator('.doc-tile').click();
    expect(await names()).toBe('2 1 3');
    await online(one, server);
    await expect.poll(pages, { timeout: 40_000 }).toBe('2 1 3');
    await settled(one);
  });

  for (const leaving of ['signing out', 'choosing another storage']) test(`${leaving} asks, and then discards an edit that waits`, async () => {
    const { one, server, dialogs, refuseDialogs, acceptDialogs, move, names, waiting, pages } = archive;
    server.online = false;
    await move(1);
    await expect(waiting).toBeVisible();
    await one.keyboard.press('Escape');
    if (leaving !== 'signing out') {
      await one.getByRole('button', { name: 'Settings', exact: true }).click();
      await one.getByRole('dialog').getByRole('button', { name: 'Data Storage', exact: true }).click();
      await one.getByRole('dialog').getByText('Browser Storage (IndexedDB)', { exact: true }).click();
    }
    const leave = () => leaving === 'signing out' ? one.getByRole('button', { name: /^Sign out/ }).click() : one.getByRole('dialog').getByRole('button', { name: 'Save', exact: false }).click();
    dialogs.length = 0;
    refuseDialogs();
    await leave();
    await expect.poll(() => dialogs, { timeout: 15_000 }).toEqual([expect.stringContaining('Not everything is saved yet')]); // asked after more than 4 s
    expect(await one.evaluate(async () => (await import('/services/storageService.ts')).storageService.archiveKey())).toBe(`cloud ${PROJECT}`);
    acceptDialogs();
    const loaded = one.waitForEvent('load');
    await leave();
    await loaded;
    expect(dialogs).toHaveLength(2); // asked once each time
    server.online = true;
    if (leaving === 'signing out') {
      await expect(one.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
      await signIn(one, 'peter');
      await one.reload();
      await openLetter(one);
      expect(await names()).toBe('1 2 3');
    }
    await one.waitForTimeout(4000);
    expect([pages(), server.commits]).toEqual(['1 2 3', []]);
  });

  test('an edit that waits is not sent or shown when another tab signs in someone else', async ({ context }) => {
    const { one, server, move, names, description, waiting, pages, letter } = archive;
    server.blocked.add(one);
    await move(1);
    await expect(waiting).toBeVisible();
    const tab = await context.newPage();
    await tab.goto('/');
    await tab.getByRole('button', { name: /^Sign out/ }).click();
    await expect(tab.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
    // Firebase looks about once a second whether another tab signed out.
    await expect.poll(() => one.evaluate(async () => (await import('/services/firebaseApp.ts')).signedInUser() ?? null)).toBe(null);
    server.blocked.clear();
    await description.fill('Typed by Anna');
    await one.waitForTimeout(3000); // nobody is signed in
    expect([pages(), letter().description]).toEqual(['1 2 3', '']);
    await expect(waiting).toBeVisible();
    const loaded = one.waitForEvent('load');
    await signIn(tab, 'peter');
    await loaded;
    await openLetter(one);
    expect(await names()).toBe('1 2 3');
    await expect(description).toHaveValue('');
    await one.waitForTimeout(3000);
    expect([pages(), letter().description, server.commits]).toEqual(['1 2 3', '', []]);
  });

  test('another tab never sends an edit, so the tab that made it does not repeat one', async ({ context }) => {
    const { one, server, move, waiting, pages } = archive;
    server.blocked.add(one);
    await move(1);
    await expect(waiting).toBeVisible();
    const tab = await context.newPage();
    await start(tab);
    await act(tab, 'open', 'cloud', PROJECT);
    await act(tab, 'load');
    expect(await act(tab, 'show', 'letter')).toBe('1 2 3');
    await tab.waitForTimeout(3000);
    expect(pages()).toBe('1 2 3');
    server.blocked.clear();
    await online(one, server);
    await expect.poll(pages, { timeout: 30_000 }).toBe('2 1 3');
    await settled(one);
    await act(tab, 'load');
    await act(tab, 'reorder', 'letter', '1 2 3');
    await one.waitForTimeout(4000);
    expect(pages()).toBe('1 2 3');
  });

  test('a change that is refused is reported and taken back, and does not hold up others', async () => {
    const { one, server, add, move, names, description, refused, waiting, pages, letter } = archive;
    server.refuse = body => body.includes('"A.png"');
    await add('A.png');
    await expect(refused).toContainText('Added pages: A.png');
    expect(await names()).toBe('1 2 3');
    await one.keyboard.press('Escape');
    await expect(one.getByRole('alert')).toContainText('Added pages: A.png'); // in the list as well
    await one.locator('.doc-tile').click();
    await description.fill('Typed');
    await move(1);
    await expect.poll(() => [pages(), letter().description]).toEqual(['2 1 3', 'Typed']);
    await expect(waiting).toHaveCount(0);
    // It stays until the user dismisses it, and leaving asks until then.
    await expect(refused).toBeVisible();
    expect(await one.evaluate(async () => (await import('/utils/unsavedWork.ts')).hasUnsavedWork())).toBe(true);
    await refused.getByRole('button', { name: 'Dismiss' }).click();
    await expect(refused).toHaveCount(0);
    await settled(one);
    // Text typed while a refused change waits is saved all the same.
    server.online = false;
    server.refuse = body => body.includes('"pages"');
    await move(1);
    await expect(waiting).toBeVisible();
    await description.fill('Typed later');
    await online(one, server);
    await expect(refused).toContainText('Order of the pages', { timeout: 40_000 });
    await expect(refused).not.toContainText('Added pages');
    await expect.poll(() => [pages(), letter().description]).toEqual(['2 1 3', 'Typed later']);
    await expect(description).toHaveValue('Typed later');
    expect(await names()).toBe('2 1 3');
    server.refuse = null;
    await one.reload();
    await openLetter(one);
    expect(await names()).toBe('2 1 3');
  });

  test('an added page whose answer was lost is not added again after someone removed it', async () => {
    const { one, two, server, add, names, refused, waiting, pages } = archive;
    server.loseCommit = 'after';
    await add('A.png');
    await expect(waiting).toBeVisible();
    server.online = false;
    await expect.poll(pages).toBe('1 2 3 A.png');
    await act(two, 'load');
    await act(two, 'remove', 'letter', 'A.png');
    await act(two, 'add', 'letter', 'B');
    await online(one, server);
    await expect(refused).toBeVisible({ timeout: 40_000 });
    expect([await names(), pages()]).toEqual(['1 2 3 B', '1 2 3 B']); // as stored, with what was added meanwhile
    await expectImages(archive);
    await refused.getByRole('button', { name: 'Dismiss' }).click();
    await settled(one);
  });

  test('a lost answer alone changes nothing, also when the page is edited before it is known', async () => {
    const { one, server, add, move, names, editor, waiting, refused, pages } = archive;
    server.loseCommit = 'after';
    await add('A.png');
    await expect(waiting).toBeVisible();
    server.online = false;
    await editor.getByRole('button', { name: 'Remove page: 4', exact: true }).click(); // it is in the archive by now
    await move(1);
    await online(one, server);
    await expect.poll(pages, { timeout: 40_000 }).toBe('2 1 3');
    await settled(one);
    expect(await names()).toBe('2 1 3');
    await expect(refused).toHaveCount(0);
    await expectImages(archive);
  });

  test('a page of a batch that was lost on the way is named until the user dismisses it', async () => {
    const { one, server, add, names, description, refused, pages, letter } = archive;
    let lost = false;
    server.refuse = body => { if (!lost && body.includes('"C.png"')) { lost = true; server.loseCommit = 'before'; } return false; };
    await add('A.png', 'B.png', 'C.png', 'D.png', 'E.png');
    await expect.poll(pages, { timeout: 40_000 }).toBe('1 2 3 A.png B.png D.png E.png');
    await expect(refused.getByRole('listitem')).toHaveText(['Added pages: C.png']);
    await description.fill('Typed'); await description.blur();
    await expect.poll(() => letter().description).toBe('Typed');
    await one.keyboard.press('Escape');
    await one.locator('.doc-tile').click();
    await expect(refused.getByRole('listitem')).toHaveText(['Added pages: C.png']);
    expect(await names()).toBe('1 2 3 A.png B.png D.png E.png');
    await add('C.png');
    await expect.poll(pages).toBe('1 2 3 A.png B.png D.png E.png C.png');
    await expect(refused).toBeVisible();
    await refused.getByRole('button', { name: 'Dismiss' }).click();
    await settled(one);
  });

  test('a new order or a removed page that was lost on the way is saved after all', async () => {
    const { one, server, move, names, editor, refused, pages } = archive;
    server.loseCommit = 'before';
    await move(1);
    await expect.poll(pages, { timeout: 30_000 }).toBe('2 1 3');
    await settled(one);
    server.loseCommit = 'before';
    await editor.getByRole('button', { name: 'Remove page: 1', exact: true }).click();
    await expect.poll(pages, { timeout: 30_000 }).toBe('1 3');
    await settled(one);
    expect(await names()).toBe('1 3');
    await expect(refused).toHaveCount(0);
    await expectImages(archive);
  });

  test('a new order that was lost on the way does not undo what another device did since', async () => {
    const { one, two, server, move, names, refused, waiting, pages } = archive;
    server.loseCommit = 'before';
    await move(1);
    await expect(waiting).toBeVisible();
    server.online = false;
    await act(two, 'reorder', 'letter', '3 1 2');
    await online(one, server);
    await expect(refused.getByRole('listitem')).toHaveText(['Order of the pages'], { timeout: 40_000 });
    expect([await names(), pages()]).toEqual(['3 1 2', '3 1 2']);
  });

  test('typing on a slow connection never says that the archive does not answer, but a save without an answer does', async () => {
    const { one, server, description, waiting, letter } = archive;
    await one.evaluate(() => {
      window.warned = 0;
      new MutationObserver(() => { if (document.body.innerText.includes('Not saved yet')) window.warned++; }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    server.delay = 300;
    const text = 'Forty letters typed at a steady speed...';
    await description.pressSequentially(text, { delay: 160 }); await description.blur();
    await expect.poll(() => letter().description, { timeout: 20_000 }).toBe(text);
    await settled(one);
    expect(await one.evaluate(() => window.warned)).toBe(0);
    server.delay = 7000;
    await description.press('End');
    await description.pressSequentially('!'); await description.blur();
    await expect(waiting).toBeVisible({ timeout: 6000 });
    server.delay = 0;
    await expect(waiting).toHaveCount(0, { timeout: 20_000 });
    await settled(one);
    expect(letter().description).toBe(`${text}!`);
  });
});
