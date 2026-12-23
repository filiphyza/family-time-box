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

test.describe('cloud, offline', () => {
  const kept = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('ancestry-lens-document-edit')).length);

  for (const closed of [false, true]) test(`page edits made offline ${closed ? 'survive closing the page and ' : ''}join what others saved meanwhile`, async ({ context, browser, baseURL }) => {
    test.setTimeout(120_000);
    const archive = await devices.cloud({ context, browser, baseURL });
    const { one, two, servers: [server], stored } = archive;
    await act(one, 'create', 'letter', 4);
    for (const page of [one, two]) await act(page, 'load');
    server.online = false;
    await one.evaluate(() => {
      window.ended = 'waiting';
      window.device.save('letter', document => { const [first, second, third] = document.pages; return { ...document, notes: 'Typed offline', pages: [third, first, second] }; })
        .then(pages => { window.ended = pages; }, error => { window.ended = `refused: ${error.message}`; });
    });
    await one.waitForTimeout(500);
    await act(two, 'add', 'letter', 'B');
    await act(two, 'restore', 'letter', '1');
    await act(two, 'remove', 'letter', '2');
    if (closed) {
      await start(one);
      await act(one, 'open', 'cloud', PROJECT);
      await act(one, 'load');
      expect(await act(one, 'show', 'letter')).toBe('3 1 2'); // as it was left
    } else expect(await one.evaluate(() => window.ended)).toBe('waiting');
    expect((await stored()).records.map(show)).toEqual(['1* 3 4 B']);
    server.online = true;
    await one.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => (await stored()).records.map(show), { timeout: 40_000 }).toEqual(['3 1* B']);
    await expect.poll(async () => (await stored()).records[0].notes, { timeout: 40_000 }).toBe('Typed offline');
    if (!closed) await expect.poll(() => one.evaluate(() => window.ended)).toBe('3 1* B');
    await expect.poll(() => kept(one)).toBe(0);
    await expect(async () => expectImages(archive)).toPass({ timeout: 10_000 });
    await archive.close();
  });

  test('a refused edit is reported and not sent later', async ({ context, browser, baseURL }) => {
    const archive = await devices.cloud({ context, browser, baseURL });
    const { one, servers: [server], stored } = archive;
    await act(one, 'create', 'letter', 2);
    await act(one, 'load');
    server.denied = true;
    expect(await attempt(one, 'reorder', 'letter', '2 1')).toBe('refused');
    expect(await kept(one)).toBe(0);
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
    await one.getByRole('button', { name: 'Documents', exact: true }).first().click();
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
    await expect(description).toHaveValue('Typed while saving');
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
      storageService.adapter.saveFamilyTree = async () => { throw new Error('Full'); };
      return storageService.saveFamilyTree({ ...tree, people: [{ id: 'a', name: 'Renamed' }] }).then(() => 'saved', error => error.message);
    }, TREE)).toBe('Full');
    const { records } = await stored();
    expect(records.map(show)).toEqual(['1 2 B']);
    expect(records[0].senders).toEqual([{ name: 'Anna', personId: 'a' }]);
  });
});
